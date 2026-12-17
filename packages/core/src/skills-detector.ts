/**
 * Skills Detector (issue #23)
 *
 * Audits Agent Skills — `SKILL.md` files under `.claude/`, `.agents/skills/`,
 * each tool's own skills directory (`.gemini/skills/`, `.cline/skills/`,
 * `.cursor/skills/`, `.codex/skills/`, `.opencode/skills/`) and plugin
 * `skills/<name>/` directories — against filesystem reality:
 *
 *  - Frontmatter validity: closed and parseable. Every field is optional for
 *    Claude Code (`name` defaults to the directory name, `description` to the
 *    first body line) and nested maps such as `hooks` and `metadata` are valid,
 *    so a missing `name`/`description`/frontmatter block, or a `name` that
 *    differs from the directory, is only an unscored portability hint: the
 *    Agent Skills specification and Codex ask for them.
 *  - Trigger descriptions: a missing, very short or duplicated `description` is
 *    reported as an unscored hint (advice, not a documented limit).
 *  - Dead file references: paths in the skill body (scripts, references) that
 *    resolve neither beside the skill nor from the repo root.
 *
 * All checks are deterministic and offline. Findings are cautiously worded.
 *
 * #520: a skill's text is the text the scan read (`context.onDemandFiles`, or
 * `context.files` for a SKILL.md the scanner typed as something else), never a
 * second read from disk, so this check judges what every other check judges.
 *
 * #529: a SKILL.md that is a link (or a link stub on a checkout without link
 * support) and that the scan read is judged too, under the link's name, as an
 * agent reads it. One text is judged once: a link to a skill that is itself
 * judged adds nothing.
 *
 * #533: so is a skill reached through a linked directory, and a linked SKILL.md
 * outside the scanner's patterns (`aiConfig.linkedSkills`, linked-skills.ts).
 */

import * as path from 'node:path';
import micromatch from 'micromatch';
import type { RepoContext } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import {
  parseFrontmatter,
  isFileWithinRoot,
  shortHash,
  toPosix,
  withScannerPaths,
  aiConfigIssue as base,
  frontmatterStructureIssues,
} from './ai-config.js';
import type { FrontmatterSurface } from './ai-config.js';
import { fileIdPath } from './finding-id.js';
import { SKILL_GLOBS } from './discovery.js';
import { isLinkedName, textSource } from './load-model.js';
import { buildManifestDirs, creationTarget, inNonCandidateTree, isRuntimeRooted, markdownLinks, walk } from './dead-references.js';
import { UNSCORED_TAG } from './health-score.js';
import { estimateTokens } from './token-estimates.js';
import { createGitIgnoreChecker } from './gitignore.js';
import { scanFencedLines } from './markdown-fences.js';
import type { IgnoreVerdict } from './gitignore.js';
import { isAbsoluteAnywhere, treeFor } from './repo-tree.js';
import { repoMapOf } from './repo-map.js';
import type { RepoTree } from './repo-tree.js';
import {
  hasBracketPlaceholder,
  hasTemplateSegment,
  imperativeCreationTarget,
  imperativeRemovalTarget,
  isLinkLabelWithTarget,
  linkLabels,
  possessiveOwners,
  reusableWorkflowAddress,
  runtimeRootedPaths,
} from './reference-context.js';
import { notInCheckoutReader, notInCheckoutReason } from './non-checkout-paths.js';

/**
 * #378: metasyntactic file names (`src/foo.py`) are illustrations in authoring
 * guidance. Not under the skill's own bundle directories (`scripts/foo.py`,
 * `references/baz.md`): there the name may be a real bundled file, so it is
 * checked. `food.py` or `bar_chart.py` is a real name anywhere.
 */
const METASYNTACTIC_STEM_RE = /^(?:foo|bar|baz|qux)$/i;

/**
 * A skill reference that is a fill-in-the-blank example, not a file of the skill or the repo.
 * `hasBundleDir` says whether the skill has a directory of that name: #436, `scripts/foo.py` in
 * a skill with no `scripts/` directory at all is authoring guidance, not a bundled file gone.
 */
function isIllustrativeRef(ref: string, hasBundleDir: (name: string) => boolean): boolean {
  if (hasTemplateSegment(ref)) return true;
  const firstSegment = ref.replace(/^\.?\//, '').split('/')[0]!;
  const base = ref.slice(ref.lastIndexOf('/') + 1);
  if (!METASYNTACTIC_STEM_RE.test(base.replace(/\.[^.]*$/, ''))) return false;
  return !BUNDLE_DIRS.has(firstSegment.toLowerCase()) || !hasBundleDir(firstSegment);
}

/** A description shorter than this (after trimming) is treated as effectively empty. */
const MIN_DESCRIPTION_CHARS = 12;

/**
 * The Agent Skills specification's two size recommendations for a SKILL.md body:
 * under 5,000 tokens of instructions, and under 500 lines with detail moved to
 * separate files. The whole body enters the conversation each time the skill is used.
 */
export const SKILL_BODY_MAX_TOKENS = 5_000;
export const SKILL_BODY_MAX_LINES = 500;

const SURFACE: FrontmatterSurface = {
  idPrefix: 'skill',
  noun: 'Skill',
  why:
    'Claude Code does not need frontmatter (the directory name becomes the command and the first line of the ' +
    'body the description), but the Agent Skills specification and Codex ask for `name` and `description`.',
  recommendation:
    'If the skill should also work in other Agent Skills tools, add a frontmatter block with `name` and ' +
    '`description` at the top of the SKILL.md file.',
  // Optional for Claude Code itself, so a missing block is a portability hint, not a defect.
  noFrontmatterSeverity: 'info',
};

/** Frontmatter-structure findings for a skill, with the Claude Code-valid cases removed or softened. */
function skillStructureIssues(
  filePath: string,
  content: string,
  parsedFm: ReturnType<typeof parseFrontmatter>,
): PromptCiIssue[] {
  // `hooks` and `metadata` are documented nested maps in skill frontmatter, so the parser's
  // "nested key" errors are not findings here.
  const fm = { ...parsedFm, errors: parsedFm.errors.filter((e) => !e.startsWith('Nested frontmatter key')) };
  return frontmatterStructureIssues(filePath, content, fm, SURFACE).map((issue) => {
    if (issue.id.startsWith('ai-config-skill-no-frontmatter-')) return { ...issue, tags: [UNSCORED_TAG] };
    if (issue.id.startsWith('ai-config-skill-fm-error-')) {
      return { ...issue, recommendation: 'Fix the frontmatter so it is valid YAML with unique keys.' };
    }
    return issue;
  });
}

type ParsedSkill = {
  filePath: string;
  description: string;
  /** The skill's name (frontmatter `name`, else its directory) and its whole text, line endings evened out. */
  name: string;
  text: string;
};

function id(kind: string, filePath: string, extra = ''): string {
  return `ai-config-skill-${kind}-${shortHash(`${filePath}|${extra}`)}`;
}

function normalizeDescription(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    // Letters and digits of every script: a description in Chinese or Japanese is not reduced to its
    // ASCII fragments (two different Chinese descriptions that both name `f2s-doc` are not identical).
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// ── Dead-reference extraction (scoped to a skill body) ────────────────────────

/**
 * Looks like a file reference (a bundled resource or a repo file), not prose or
 * a URL. A leading `/` is kept: the detector reads it as repo-root-relative and
 * only checks it when its first segment exists at the repo root.
 */
function isBundledFileRef(ref: string): boolean {
  if (!ref) return false;
  const r = ref.trim();
  if (/^(https?:|mailto:|#|\/\/)/i.test(r)) return false; // URL / anchor
  if (/^[a-zA-Z]:[\\/]/.test(r)) return false; // Windows absolute
  if (/[<>{}*?|"\s]/.test(r)) return false; // placeholder / glob / whitespace
  if (/^!?\[/.test(r) && r.includes('](')) return false; // #436: a code span holding link syntax is sample text
  if (r.includes('..')) return false; // don't chase parent escapes
  const withoutAnchor = r.split('#')[0]!;
  const hasSlash = withoutAnchor.includes('/');
  // A letter in the extension: `openrouter/z-ai/glm-5.3` is a model id, not a file.
  const hasExt = /\.(?=[a-z0-9]{0,5}[a-z])[a-z0-9]{1,6}$/i.test(withoutAnchor);
  // Require a directory segment AND an extension — high-confidence file paths only.
  return hasSlash && hasExt;
}

export function extractFileRefs(content: string): Array<{ ref: string; line: number }> {
  const refs: Array<{ ref: string; line: number }> = [];
  // Keyed on the anchor-STRIPPED path — `docs/x.md#one` and `docs/x.md#two`
  // name the same file and must yield one finding, not two with equal ids.
  const seen = new Set<string>();
  const record = (target: string, line: number) => {
    if (!isBundledFileRef(target)) return;
    const ref = target.split('#')[0]!;
    if (seen.has(ref)) return;
    seen.add(ref);
    refs.push({ ref, line });
  };
  const lines = content.split(/\r?\n/);
  // #436: link syntax inside a fenced block is sample text, not a link (the dead-reference
  // check reads it the same way): "![Before](/abs/path/before.mp4)" in a ```md template.
  // A code span on a fenced line is still read.
  const fenceLines = scanFencedLines(content);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // Markdown links: [text](path)
    if (fenceLines[i]?.inFence !== true) {
      // #436: link syntax inside a code span is sample text too ("a `![alt](./file.png)`
      // reference in the body"): a code span is read before a link (CommonMark 6.1).
      const spans = line.includes('`') ? [...line.matchAll(/`[^`]+`/g)].map((m) => [m.index, m.index + m[0].length] as const) : [];
      // The linear reader, not /\[[^\]]*\]\(([^)]+)\)/g: that regex is quadratic on a long line of
      // "[" or of "[]((" (pcic-1ik0.25). Same matches, in the same order.
      let span = 0;
      for (const link of markdownLinks(line)) {
        // Both lists are in line order: one pass.
        while (span < spans.length && spans[span]![1] <= link.index) span++;
        if (span < spans.length && link.index > spans[span]![0]) continue;
        record(link.target.split(/\s+/)[0]!.replace(/^<|>$/g, ''), i + 1);
      }
    }
    // Inline code paths: `scripts/foo.py`
    const labels = linkLabels(line);
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      // `[`crates/x/NOTES.md`](../../../crates/x/NOTES.md)`: the label is display
      // text; the link target above is the reference.
      if (isLinkLabelWithTarget(line, m.index, labels)) continue;
      record(m[1]!.trim(), i + 1);
    }
  }
  return refs;
}

/**
 * Repo-relative paths a skill's file reference may resolve to, in lookup order,
 * or `undefined` when the reference should not be checked at all.
 *
 *  - `/Docs/x.md` is repo-root-relative and is always checked, unless its first
 *    segment is a well-known OS root (`/usr/local/bin/tool.sh`): an absolute
 *    system path says nothing about this repository.
 *  - `scripts/x.py` is looked up beside the SKILL.md, then (for a
 *    `…/skills/<name>/` layout) at the plugin root, then at the repo root.
 */
export function resolutionCandidates(skillDir: string, ref: string): string[] | undefined {
  if (ref.startsWith('/')) {
    const rooted = ref.slice(1);
    return SYSTEM_ROOTS.has(rooted.split('/')[0]!) ? undefined : [rooted];
  }
  // `.claude/` and `.agents/` are skill containers, not plugin roots.
  const pluginRoot = /^(.*?)\/?skills\/[^/]+$/.exec(skillDir)?.[1];
  const isPlugin = pluginRoot && pluginRoot !== '.claude' && pluginRoot !== '.agents';
  const bases = [skillDir, ...(isPlugin ? [pluginRoot] : []), '.'];
  const candidates = bases.map((b) => (b === '.' || b === '' ? ref : `${b}/${ref}`));
  // #436: `@packages/app/src/App.tsx` is a file mention: the path after `@`, from the root.
  if (/^@[^/@]/.test(ref)) candidates.push(ref.slice(1));
  return [...new Set(candidates)];
}

/**
 * First segments of a skill's own bundled resources. A missing
 * `scripts/run.py` is the skill's own file gone, so it is never resolved
 * against some other directory that happens to end the same way.
 */
const BUNDLE_DIRS: ReadonlySet<string> = new Set([
  'scripts', 'script', 'references', 'reference', 'assets', 'templates', 'template', 'examples', 'resources', 'bin',
]);

/**
 * Whether a skill reference names a file this repository has under a longer
 * path (`reactivity/batch.js` for `packages/x/src/reactivity/batch.js`).
 * `'unknown'` when the walk could not list everything. A copy inside any
 * skill directory does not count: one skill's bundled file never stands in
 * for another's.
 */
function resolvesAsRepoSuffix(
  files: () => { paths: readonly string[]; complete: boolean },
  ref: string,
  skillDirs: readonly string[],
): boolean | 'unknown' {
  if (ref.startsWith('/')) return false;
  const segments = ref.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length < 2 || BUNDLE_DIRS.has(segments[0]!.toLowerCase())) return false;
  const suffix = `/${segments.join('/')}`;
  const { paths, complete } = files();
  const outsideSkills = paths.some(
    (rel) => rel.endsWith(suffix) && !skillDirs.some((dir) => rel.startsWith(`${dir}/`)),
  );
  if (outsideSkills) return true;
  return complete ? false : 'unknown';
}

/** #436: one of `owners` (names the text gives, read from `bases`) holds `ref`, in its directory when it is a file. */
function ownerHoldsSkillRef(tree: RepoTree, bases: readonly string[], owners: readonly string[], ref: string): boolean {
  if (ref.startsWith('/')) return false;
  for (const owner of owners) {
    if (owner.startsWith('/') || owner.startsWith('~') || isAbsoluteAnywhere(owner)) continue;
    for (const base of bases) {
      const rel = path.posix.normalize(path.posix.join(base, owner.replace(/\\/g, '/')));
      if (rel === '.' || rel === '..' || rel.startsWith('../')) continue;
      const dir = tree.isDir(path.join(tree.root, rel)) ? rel : isFileWithinRoot(tree, rel) ? path.posix.dirname(rel) : undefined;
      if (dir !== undefined && isFileWithinRoot(tree, path.posix.join(dir, ref))) return true;
    }
  }
  return false;
}

/** Linked documents read per skill when looking for run-time paths: bounded so a skill cannot fan a scan out. */
const MAX_LINKED_DOCS = 20;
const MAX_LINKED_DOC_BYTES = 256 * 1024;

/**
 * #411: a relative skill path that resolves from a directory the layout gives it,
 * confirmed by the repository:
 *  - a subdirectory of the skill that the skill's own text names as a base
 *    (`references/tools/REFERENCE.md` read as `tools/REFERENCE.md` after "Cross-cutting
 *    concepts in `./references/<concept>/`");
 *  - the root of exactly one package that holds it right there
 *    (`scripts/generate-index.mjs` for `packages/db/scripts/generate-index.mjs`):
 *    a skill about a package writes paths from that package's root.
 * Two packages holding the path, or a copy deeper inside one, stay reported.
 */
function resolvesInLayout(tree: RepoTree, skillDir: string, ref: string, layout: SkillLayout): boolean {
  const rel = ref.replace(/\\/g, '/').replace(/^\.\//, '');
  if (rel === '' || rel.startsWith('/') || rel.startsWith('~') || isAbsoluteAnywhere(rel) || rel.split('/').includes('..')) return false;
  for (const name of layout.namedDirs()) {
    if (tree.isFile(path.join(tree.root, skillDir, name, rel))) return true;
  }
  // An incomplete map may hide a second holder: then this leniency is lost.
  if (!rel.includes('/') || repoMapOf(tree).incomplete) return false;
  let holders = 0;
  for (const dir of layout.packageDirs()) {
    if (tree.isFile(path.join(tree.root, dir, rel)) && ++holders > 1) return false;
  }
  return holders === 1;
}

/** #411: per skill, the subdirectories its text names; per scan, the package roots. */
type SkillLayout = { namedDirs: () => string[]; packageDirs: () => string[] };

function skillLayout(tree: RepoTree, skillDir: string, content: string, packageDirs: () => string[]): SkillLayout {
  let named: string[] | undefined;
  return {
    packageDirs,
    namedDirs: () => {
      if (named !== undefined) return named;
      named = [];
      const listing = tree.entries(path.join(tree.root, skillDir));
      if (typeof listing === 'string') return named;
      for (const [name, entry] of listing) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        // Written as a base (`./references/`, `` `references/` ``), not inside a URL or a longer path.
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(?:^|[\\s\`'"(])(?:\\./)?${escaped}/`, 'm').test(content)) named.push(name);
      }
      return named;
    },
  };
}

/**
 * Paths the skill's text writes under a run-time directory it creates
 * (`work_dir="$(mktemp -d)"` … `$work_dir/report/x.json` gives
 * `report/x.json`), from SKILL.md and the markdown files it links inside its
 * own directory, where a skill usually keeps its download steps. Matched
 * whole, never as a suffix.
 */
function skillRuntimePaths(tree: RepoTree, skillDir: string, content: string): Set<string> {
  const texts = [content];
  const linked = new Set<string>();
  for (const m of content.matchAll(/\]\(<?([^()\s<>#]+\.md)(?:#[^()\s]*)?>?\)/gi)) {
    const target = m[1]!;
    if (target.startsWith('/') || target.includes('..') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    linked.add(path.posix.join(skillDir, target.replace(/^\.\//, '')));
    if (linked.size >= MAX_LINKED_DOCS) break;
  }
  for (const doc of linked) {
    // Through the scan's tree: size-capped, and a link out of the repository is not followed.
    const read = tree.readText(doc, { maxBytes: MAX_LINKED_DOC_BYTES });
    if (read.state === 'found') texts.push(read.content);
  }
  // Read as one text: one file may create the directory another one reads from.
  return new Set(runtimeRootedPaths(texts.join('\n')));
}

/** Every file in the repository, from one walk (same ignore list as the dead-reference search). */
function repoFiles(tree: RepoTree): { paths: string[]; complete: boolean } {
  const { entries, complete } = walk(tree, ['**/*'], true);
  return { paths: entries.map((e) => `/${toPosix(e)}`), complete };
}

// ── Detector ──────────────────────────────────────────────────────────────────

/** First path segments of absolute OS paths; a leading-slash ref under one is not a repo file. */
const SYSTEM_ROOTS: ReadonlySet<string> = new Set([
  'usr', 'var', 'etc', 'opt', 'tmp', 'home', 'Users', 'Library', 'bin', 'sbin', 'dev', 'proc', 'mnt',
  'private', 'System',
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * "Never commit `.beads/issues.jsonl`", "do not stage `out/report.html`": a
 * prohibition on committing a file is not a claim that it exists. Deliberately
 * narrow — the prohibition must be directly followed by commit/stage/check in/
 * add/push/track and the ref must be that verb's object (possibly one of a
 * short list). "Never skip `scripts/validate.sh`" or "don't edit generated
 * files; run `scripts/regen.py`" still ask the reader to use the file.
 */
function isCommitProhibition(lineText: string, ref: string): boolean {
  const bt = '`';
  const gap = `[^${bt};\\n]{0,40}`; // a few words, never crossing a backtick or clause boundary
  const re = new RegExp(
    `\\b(?:do\\s+not|don'?t|never|must\\s+not|should\\s+not|shouldn'?t)\\s+(?:\\w+\\s+)?` +
      `(?:commit|stage|check\\s+in|add|push|track)\\b` +
      // up to a few earlier backticked items of the same list, then the ref itself
      `(?:${gap}${bt}[^${bt}\\n]{1,100}${bt}){0,4}${gap}${bt}?${escapeRegExp(ref)}`,
    'i',
  );
  return re.test(lineText);
}

/**
 * #520: the scan's text for each scanned path. `aiConfig.skills` says where a skill lives;
 * the text comes from here. A SKILL.md under `.claude/skills/` and one the scanner's patterns
 * do not cover (`.agents/skills/`, plugin `skills/`) are in `onDemandFiles`; one elsewhere under
 * `.claude/` is in `files`; a second name for a scanned file is in `aliasFiles`, with its text.
 */
function scannedText(context: RepoContext): Map<string, string> {
  const text = new Map<string, string>();
  // The scanned file last, so it wins over an alias of the same path.
  for (const file of [...(context.aliasFiles ?? []), ...context.files, ...(context.onDemandFiles ?? [])]) {
    text.set(fileIdPath(file), file.content);
  }
  return text;
}

/**
 * #529: the SKILL.md paths to judge, in path order: the ones discovery lists (`aiConfig.skills`),
 * then each linked SKILL.md the scan read. Discovery leaves a link out of its listing, but the
 * scanner reads one its patterns cover (`.claude/**`): as the file it points at, under the link's
 * name, or as an alias when the target is scanned too. An agent opens the skill by that name.
 * #533: the scan also reads the skills behind a linked directory and a linked SKILL.md outside
 * those patterns (`aiConfig.linkedSkills`), under the link's name too.
 *
 * One text is judged once, as for Cursor rule aliases (#524): a link is skipped when its target is
 * a skill already judged, or when an earlier link carries the same file's text. The scanner has
 * already applied `exclude` and the size cap to what it read.
 *
 * #553: a skill at a nested skill location (`pkg/.claude/skills/x`) is judged the same way: the
 * ordinary files are in `aiConfig.skills`, and a link there is judged when the scan read it.
 */
function judgedSkills(context: RepoContext): { paths: string[]; sourceOf: Map<string, string> } {
  const paths = context.aiConfig.skills.map(toPosix);
  const judged = new Set(paths);
  const sourceOf = new Map<string, string>();
  // #553: a linked skill at a nested skill location is outside the root's patterns; discovery names it.
  const nestedLinks = new Set((context.aiConfig.nestedSkillLinks ?? []).map((skill) => skill.path));
  const isLinkedSkill = (file: InstructionFile): boolean =>
    isLinkedName(file) && (micromatch.isMatch(fileIdPath(file), SKILL_GLOBS, { dot: true }) || nestedLinks.has(fileIdPath(file)));
  const linked = [...context.files, ...(context.onDemandFiles ?? []), ...(context.aliasFiles ?? [])]
    .filter(isLinkedSkill)
    .sort((a, b) => (fileIdPath(a) < fileIdPath(b) ? -1 : fileIdPath(a) > fileIdPath(b) ? 1 : 0));
  for (const file of linked) {
    const filePath = fileIdPath(file);
    const source = toPosix(textSource(file));
    if (judged.has(filePath) || judged.has(source)) continue;
    judged.add(filePath);
    judged.add(source);
    sourceOf.set(filePath, source);
    paths.push(filePath);
  }
  return { paths: paths.sort(), sourceOf };
}

export function detectSkills(context: RepoContext): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  const parsed: ParsedSkill[] = [];
  let isIgnored: ((repoRelativePath: string) => IgnoreVerdict) | undefined;
  // pcic-e6xa: every existence check below goes through the scan's tree, so a
  // skill cannot point the scan outside the repository through a committed link
  // and a caller's file inventory answers first (pcic-csf).
  const tree = treeFor(context);
  // #411: package roots for package-relative skill paths, read once per scan. Test,
  // fixture, example and vendored packages are left out, as for instruction-file
  // references. The root is not a candidate here because a root-relative path was
  // already looked up (resolutionCandidates) before this runs.
  let packageDirs: string[] | undefined;
  const packageDirsOf = (): string[] =>
    (packageDirs ??= [...buildManifestDirs(tree)].filter((dir) => dir !== '' && !inNonCandidateTree(dir)).sort());
  // Leading `/` on both sides so `a/b.js` never matches `xa/b.js`.
  const { paths: skillPaths, sourceOf } = judgedSkills(context);
  // #533: a linked skill's files live in the directory its link leads to. That directory is read
  // for the layout (a link stub at the end of a path is not a directory to list), and a copy in
  // it is the skill's own file, as one beside any other SKILL.md is.
  const realDirOf = new Map((context.aiConfig.linkedSkills ?? []).map((skill) => [skill.path, skill.bundleDir] as const));
  const skillDirs = [
    ...skillPaths.map((f) => `/${toPosix(path.dirname(f))}`),
    ...[...realDirOf.values()].filter((dir) => dir !== '').map((dir) => `/${dir}`),
  ];
  // One walk, and only when some reference does not resolve directly.
  let fileList: { paths: string[]; complete: boolean } | undefined;
  const files = () => (fileList ??= repoFiles(tree));
  // #436: whether no file here is named with a bracket; read on first need.
  let noBracketNames: boolean | undefined;

  const scanned = scannedText(context);

  for (const filePath of skillPaths) {
    // A skill the scan did not read (unreadable, or over the scanner's size cap) is not judged.
    const content = scanned.get(toPosix(filePath));
    if (content === undefined) continue;

    const dirName = toPosix(path.dirname(filePath)).split('/').pop() ?? '';
    const fm = parseFrontmatter(content);

    issues.push(...skillStructureIssues(filePath, content, fm));

    // Body size (advice from the specification, not a limit any tool enforces).
    // Lines as an editor counts them: CRLF and LF checkouts agree, a BOM and the
    // newline that ends the file add nothing.
    const sizeLines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (sizeLines.length > 1 && sizeLines[sizeLines.length - 1] === '') sizeLines.pop();
    const bodyStart = fm.present && fm.fenceEndLine > 0 ? fm.fenceEndLine : 0;
    const bodyLineCount = sizeLines.length - bodyStart;
    const bodyTokens = estimateTokens(sizeLines.slice(bodyStart).join('\n').length);
    if (bodyTokens > SKILL_BODY_MAX_TOKENS || bodyLineCount > SKILL_BODY_MAX_LINES) {
      const fmt = (n: number): string => n.toLocaleString('en-US');
      issues.push(base({
        id: id('large-body', filePath),
        severity: 'info',
        title: 'Skill body is larger than the Agent Skills specification recommends',
        summary:
          `${filePath}: the body is about ${fmt(bodyTokens)} tokens over ${fmt(bodyLineCount)} lines. The Agent Skills specification ` +
          `recommends under ${fmt(SKILL_BODY_MAX_TOKENS)} tokens and under ${fmt(SKILL_BODY_MAX_LINES)} lines, because the whole body is ` +
          'loaded each time the skill is used. This may cost more context than the task needs (advice, not an enforced limit).',
        filePaths: [filePath],
        locations: [{ filePath, startLine: bodyStart + 1, endLine: sizeLines.length }],
        evidence: [`Body: ~${fmt(bodyTokens)} tokens, ${fmt(bodyLineCount)} lines`],
        recommendation:
          'Consider moving detailed reference material into separate files in the skill directory and linking them from ' +
          'SKILL.md, so the agent reads them only when a step needs them.',
        confidence: 0.5,
        tags: [UNSCORED_TAG, 'cost', 'context'],
      }));
    }

    if (!fm.present) continue;

    const name = typeof fm.data.name === 'string' ? fm.data.name.trim() : undefined;
    const description = typeof fm.data.description === 'string' ? fm.data.description.trim() : undefined;

    // Claude Code: every frontmatter field is optional; `name` defaults to the directory name and
    // sets the /command (the directory name still invokes the skill), so neither of the next two is
    // a defect there. The Agent Skills specification requires `name` and requires it to match the
    // parent directory, and Codex asks for `name` too, so they stay as unscored portability hints.
    if (!name) {
      issues.push(base({
        id: id('missing-name', filePath),
        severity: 'info',
        title: 'Skill frontmatter is missing `name`',
        summary:
          `${filePath} has no \`name\` field. Claude Code uses the directory name${dirName ? ` (\`${dirName}\`)` : ''} as the ` +
          'skill\'s command, so this only matters for other tools: the Agent Skills specification and Codex ask for `name`.',
        filePaths: [filePath],
        locations: [{ filePath, startLine: 1, endLine: fm.fenceEndLine > 0 ? fm.fenceEndLine : 1 }],
        evidence: [`Keys present: ${Object.keys(fm.data).join(', ') || '(none)'}`],
        recommendation: 'If the skill should also work in other Agent Skills tools, add a `name` field that matches the skill directory name.',
        confidence: 0.5,
        tags: [UNSCORED_TAG],
      }));
    } else if (name !== dirName && dirName) {
      issues.push(base({
        id: id('name-dir-mismatch', filePath),
        severity: 'info',
        title: 'Skill `name` does not match its directory',
        summary:
          `${filePath}: frontmatter \`name: ${name}\` differs from the skill directory \`${dirName}/\`. Claude Code accepts this ` +
          '(`name` sets the command and the directory name still invokes the skill); the Agent Skills specification says ' +
          '`name` must match the parent directory, so another Agent Skills tool may treat the skill as invalid.',
        filePaths: [filePath],
        locations: [{ filePath, startLine: fm.keyLines.name ?? 1, endLine: fm.keyLines.name ?? 1 }],
        evidence: [`name: ${name}`, `directory: ${dirName}`],
        recommendation: 'If the skill should also work in other Agent Skills tools, make the directory name and `name` match; otherwise ignore this hint.',
        confidence: 0.4,
        tags: [UNSCORED_TAG],
      }));
    }

    // Description hints (advice, not a documented defect): without a `description` Claude Code falls
    // back to the first non-empty line of the body, and it truncates `description` plus `when_to_use`
    // at 1,536 characters in the skill listing, so the key use case belongs first.
    if (!description) {
      issues.push(base({
        id: id('missing-description', filePath),
        severity: 'info',
        title: 'Skill frontmatter is missing `description`',
        summary:
          `${filePath} has no \`description\`. Claude Code falls back to the first non-empty line of the body for the skill ` +
          'listing, and the Agent Skills specification and Codex ask for a description, so an explicit one may help the agent pick the skill.',
        filePaths: [filePath],
        locations: [{ filePath, startLine: 1, endLine: fm.fenceEndLine > 0 ? fm.fenceEndLine : 1 }],
        evidence: [`Keys present: ${Object.keys(fm.data).join(', ') || '(none)'}`],
        recommendation:
          'Consider adding a `description` that says what the skill does and when to use it, with the key use case first ' +
          '(Claude Code truncates `description` plus `when_to_use` at 1,536 characters in its skill listing).',
        confidence: 0.5,
        tags: [UNSCORED_TAG],
      }));
    } else if (description.length < MIN_DESCRIPTION_CHARS) {
      issues.push(base({
        id: id('empty-description', filePath),
        severity: 'info',
        title: 'Skill `description` is too short to trigger reliably',
        summary: `${filePath}: \`description\` is only ${description.length} characters. The description is what the agent reads to decide when to use the skill, so a very short one may give it little to match on (advice, not a documented limit).`,
        filePaths: [filePath],
        locations: [{ filePath, startLine: fm.keyLines.description ?? 1, endLine: fm.keyLines.description ?? 1 }],
        evidence: [`description: ${description}`],
        recommendation:
          'Consider expanding the description to say what the skill does and when to use it, with the key use case first ' +
          '(Claude Code truncates `description` plus `when_to_use` at 1,536 characters in its skill listing).',
        confidence: 0.4,
        tags: [UNSCORED_TAG],
      }));
    }

    // Dead file references in the body. A skill may point at its own bundled
    // files (`scripts/run.py`) or at files of the repository it documents
    // (`Docs/contract.md`, `.github/workflows/ci.yml`), so a relative reference
    // is only dead when it resolves from NEITHER the skill directory NOR the
    // repo root. A leading slash (`/Docs/contract.md`) means repo root.
    const skillDir = toPosix(path.dirname(filePath));
    const source = sourceOf.get(filePath);
    const linkedFrom = source !== undefined ? path.posix.dirname(source) : undefined;
    const bodyLines = content.split(/\r?\n/);
    // Paths the skill's own text writes under a shell variable, read only when a
    // reference would otherwise be reported.
    let runtimePaths: Set<string> | undefined;
    let layout: SkillLayout | undefined;
    const runtimePathsOf = (): Set<string> => (runtimePaths ??= skillRuntimePaths(tree, skillDir, content));
    let notInCheckout: ReturnType<typeof notInCheckoutReader> | undefined;
    for (const { ref, line } of extractFileRefs(content)) {
      // Files that are not part of a checkout by nature: the reader's home
      // directory, run-time paths (`$RUN/session.log`, #345), git internals,
      // and "never commit `X`"-style prohibitions.
      if (isRuntimeRooted(ref) || /^\/?\.git\//.test(ref)) continue;
      // `path/to/file.ts`, `scripts/foo.py`: an example of the form, not a file.
      if (isIllustrativeRef(ref, (name) => tree.isDir(path.join(tree.root, skillDir, name)))) continue;
      const candidates = resolutionCandidates(skillDir, ref);
      if (!candidates) continue; // e.g. `/usr/bin/tool.sh` — a system path, not a repo file
      if (candidates.some((candidate) => isFileWithinRoot(tree, candidate))) continue;
      // #529: a linked SKILL.md may write its paths from the directory of the file it points at.
      if (linkedFrom !== undefined && isFileWithinRoot(tree, path.posix.join(linkedFrom, ref))) continue;
      // #436: `other-skill/reference.md` names a file of a skill beside this one, skill name
      // first: read from the directory that holds both skills.
      const container = path.posix.dirname(skillDir);
      if (/^[A-Za-z0-9_]/.test(ref) && container !== '.' && isFileWithinRoot(tree, path.posix.join(container, ref))) continue;
      // #436: `owner/repo/.github/workflows/x.yml` is how a workflow calls a reusable one: this
      // repository's own file when it has it, another repository's when the name is not ours.
      const workflow = reusableWorkflowAddress(ref);
      if (
        workflow !== undefined &&
        (isFileWithinRoot(tree, workflow.path) || workflow.repo.toLowerCase() !== path.basename(tree.root).toLowerCase())
      ) {
        continue;
      }
      // #436: `src/inputs/[name].ts` is a placeholder where no file is named with brackets.
      if (hasBracketPlaceholder(ref)) {
        noBracketNames ??= files().complete && !files().paths.some((rel) => rel.includes('['));
        if (noBracketNames) continue;
      }
      // #436: "load the `depot-ci` skill. Its `references/x.md` ...": read from what the text
      // has just named (a path, a link, or a skill beside this one), when the file is there.
      if (ownerHoldsSkillRef(tree, [skillDir, '.', container], possessiveOwners(bodyLines, line, ref), ref)) continue;
      // Local/generated state the repo's own ignore rules say is never checked in.
      isIgnored ??= createGitIgnoreChecker(tree);
      // pcic-csf: `'unknown'` means an applicable `.gitignore` exists whose text
      // the scan does not have — the reference may be ignored local state, so
      // say nothing rather than report it broken on unread rules.
      if (candidates.some((candidate) => isIgnored!(candidate) !== false)) continue;
      const lineText = bodyLines[line - 1] ?? '';
      if (isCommitProhibition(lineText, ref)) continue;
      // "Create `.github/workflows/security.yml`:" — a file the skill has the agent write.
      // "Remove `notes/draft.md` before you finish" — a file the skill wants gone.
      const created = imperativeCreationTarget(lineText) ?? creationTarget(lineText) ?? imperativeRemovalTarget(lineText);
      if (created !== undefined && created.replace(/^\.\//, '') === ref.replace(/^\.\//, '')) continue;
      // `report/diff.json` where the skill downloads into `$work_dir/report`: the
      // run-time copy, not a bundled file. The skill's own `scripts/`,
      // `references/`… files are always checked, whatever a variable points at.
      const firstSegment = ref.replace(/^\.\//, '').split('/')[0]!.toLowerCase();
      if (!BUNDLE_DIRS.has(firstSegment) && runtimePathsOf().has(ref.replace(/^\.\//, ''))) continue;
      // #436: output the skill describes, another repository's or an installed package's
      // file, a path inside an archive or a run-time folder: not a bundled file.
      notInCheckout ??= notInCheckoutReader(content, path.basename(tree.root));
      const existsForSkill = (rel: string, asDir: boolean): boolean =>
        (resolutionCandidates(skillDir, rel) ?? []).some((c) =>
          asDir ? tree.isDir(path.join(tree.root, c)) : tree.exists(path.join(tree.root, c)),
        );
      if (notInCheckoutReason(notInCheckout, line, ref, existsForSkill) !== undefined) continue;
      // `reactivity/batch.js` for `packages/x/src/internal/reactivity/batch.js`: a
      // shortened path to a file this repository has, not a missing one.
      const suffix = resolvesAsRepoSuffix(files, ref, skillDirs);
      if (suffix !== false) continue;
      const layoutDir = realDirOf.get(filePath) ?? skillDir;
      layout ??= skillLayout(tree, layoutDir, content, packageDirsOf);
      if (resolvesInLayout(tree, layoutDir, ref, layout)) continue;
      const leadingSlash = ref.startsWith('/');
      issues.push(base({
        id: id('dead-ref', filePath, ref),
        title: 'Skill references a bundled file that does not exist',
        summary: leadingSlash
          ? `${filePath} references \`${ref}\`, but no such file exists at that path from the repository root.`
          : `${filePath} references \`${ref}\`, but no such file exists relative to the skill directory or the repository root.`,
        filePaths: [filePath],
        locations: [{ filePath, startLine: line, endLine: line }],
        evidence: [`Reference: ${ref}`, `Looked in: ${candidates.join(', ')}`],
        recommendation: 'Add the referenced file, fix the path, or remove the reference.',
        confidence: 0.75,
        // #395: an unscored hint until the check is about 80% right on repositories it was not tuned on.
        tags: [UNSCORED_TAG],
      }));
    }

    if (description) {
      const text = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimEnd();
      parsed.push({ filePath, description, name: name || dirName, text });
    }
  }

  // Overlapping / duplicate trigger descriptions across skills.
  issues.push(...detectOverlappingDescriptions(parsed));

  // Scanner-form paths so inline suppressions can match (see withScannerPaths).
  return withScannerPaths(context.repoRoot, issues);
}

/** The package a nested skill location is in (`pkg` for `pkg/.claude/skills/x/SKILL.md`), `''` for a root skill. */
function nestedPackageOf(filePath: string): string {
  return /^(.{1,4000}?)\/\.(?:claude|agents)\/skills\/[^/]{1,255}\/SKILL\.md$/.exec(toPosix(filePath))?.[1] ?? '';
}

/** Whether one agent session can list both skills: same package, or one's package holds the other's. */
function listedTogether(a: string, b: string): boolean {
  const pa = nestedPackageOf(a);
  const pb = nestedPackageOf(b);
  return pa === pb || pa === '' || pb === '' || pa.startsWith(`${pb}/`) || pb.startsWith(`${pa}/`);
}

function detectOverlappingDescriptions(skills: ParsedSkill[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  const byNorm = new Map<string, ParsedSkill[]>();
  for (const skill of skills) {
    if (skill.description.length < MIN_DESCRIPTION_CHARS) continue;
    const norm = normalizeDescription(skill.description);
    if (!norm) continue;
    const group = byNorm.get(norm) ?? [];
    group.push(skill);
    byNorm.set(norm, group);
  }

  for (const group of byNorm.values()) {
    if (group.length < 2) continue;
    // #553: two skills share a listing only when one agent lists both. A skill at a nested
    // skill location is listed for a session inside its package, so two skills in packages
    // beside each other never meet; each meets the root's skills and those of a package it is in.
    const together = group.filter((skill) => group.some((other) => other !== skill && listedTogether(skill.filePath, other.filePath)));
    if (together.length < 2) continue;
    // Copies of one skill (same name, same text), as a repository keeps for each tool's own skill
    // folder, leave nothing to choose between: whichever copy is invoked does the same thing.
    const variants = new Set(together.map((skill) => `${skill.name}\u0000${skill.text}`));
    if (variants.size < 2) continue;
    const sorted = [...together].sort((a, b) => a.filePath.localeCompare(b.filePath));
    const paths = sorted.map((s) => s.filePath);
    issues.push(base({
      id: id('overlap', paths.join('|')),
      severity: 'info',
      title: 'Multiple skills share the same trigger description',
      summary: `${paths.length} skills have effectively identical \`description\` text, so the agent may find it hard to tell which to invoke for a given request.`,
      filePaths: paths,
      locations: sorted.map((s) => ({ filePath: s.filePath, startLine: 1, endLine: 1 })),
      evidence: [`Shared description: ${sorted[0]!.description}`, `Skills: ${paths.join(', ')}`],
      recommendation: 'Consider giving each skill a distinct description that states its unique trigger conditions.',
      confidence: 0.5,
      tags: [UNSCORED_TAG],
    }));
  }

  return issues;
}
