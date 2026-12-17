/**
 * Missing `@` import targets (#609).
 *
 * Claude Code (CLAUDE.md) and Gemini CLI (GEMINI.md) load the file an `@path`
 * import names into context with the file that names it. When that file does not
 * exist the tool loads nothing in its place and says nothing in the session, so
 * the guidance it was meant to add is silently absent. This check reports such
 * an import, on by default, as an unscored hint at `warning`.
 *
 * What counts as an import is each tool's documented syntax (see
 * `importMentions` in mirror-import.ts): Claude Code reads an `@path` anywhere
 * in the text, inline in a sentence included, and skips code spans and fenced
 * code; Gemini CLI documents imports on lines of their own. Where the docs are
 * silent the check is too: an `@` after anything but whitespace, a path in
 * indented code or an HTML comment, a quoted or backslash-separated path.
 *
 * A path must look like a file to be checked: its last segment ends in a known
 * extension. Inline in a sentence that is an instruction-file extension (`.md`,
 * `.mdc`, `.mdx`, `.txt`), or a source or config extension on a path whose first
 * directory exists here, so `@scope/package`, `@username`, `@decorator`,
 * `@media`, an e-mail address and a scoped package's `@scope/pkg/dist/x.js` are
 * never read as imports.
 *
 * A target is judged as the dead-reference check judges an import line
 * (`createImportJudge`): from the importing file's directory only, inside the
 * scan root, exact case, and silent when it is gitignored, absolute, a home
 * (`~/`) or run-time path, a placeholder, a credential file, a personal
 * `*.local.md` file, outside the repository, or under a directory the scan could
 * not read. A link the tree resolves is followed like any other path. A link
 * scanned under its own name (`CLAUDE.md -> AGENTS.md`) is read from both
 * directories, and a target is missing only when it is missing from both.
 *
 * Imports of imports: an imported Markdown file the scan can read is read in
 * turn, and a missing target in it is reported at the file that names it, down
 * to the depth the tool documents. A file already visited from the same
 * starting file is not read again, so a cycle ends. A file the scan cannot read
 * (unfetched in a hosted scan, unreadable, too large) is not followed.
 *
 * With `dead-ref` also on, an occurrence that check reports is left to it, so
 * one missing import is one finding (see `detectors.ts`).
 */

import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { importMentions, importingToolFor } from './mirror-import.js';
import type { ImportMention } from './mirror-import.js';
import { RepoTree, incompleteCheckIssue } from './repo-tree.js';
import type { UncheckedRef } from './repo-tree.js';
import { textSource } from './load-model.js';
import { createImportJudge, isUncheckedImportTarget, occurrenceKey } from './dead-references.js';
import { isWithinRoot } from './path-containment.js';
import { UNSCORED_TAG } from './health-score.js';

type ImportingTool = 'claude-code' | 'gemini-cli';

const TOOL_NAME: Readonly<Record<ImportingTool, string>> = { 'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI' };

/**
 * How many import hops below the starting file are read, per tool. Claude Code:
 * "a maximum depth of four hops" (code.claude.com/docs/en/memory). Gemini CLI:
 * "a configurable maximum import depth (default: 5 levels)"; whether the
 * starting file is one of the five is not said, so the shallower reading (four
 * hops) is taken. A file this many hops down is checked to exist, and its own
 * imports are not read.
 */
export const MAX_IMPORT_HOPS: Readonly<Record<ImportingTool, number>> = { 'claude-code': 4, 'gemini-cli': 4 };

/** Extensions an instruction file is written in: a path ending in one is checked wherever it is. */
const INSTRUCTION_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.mdc', '.mdx', '.txt']);
/** Imported files read for imports of their own: Markdown only (an imported `package.json` is full of `@scope/...`). */
const FOLLOWED_EXTENSIONS: ReadonlySet<string> = new Set(['.md', '.mdc', '.mdx']);
/** Source and config extensions (the dead-reference @-file list): checked on a line of imports, or on an anchored path. */
const CODE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts', '.js', '.mjs', '.cjs', '.tsx', '.jsx', '.json', '.yml', '.yaml', '.toml', '.sh', '.py', '.cs', '.go', '.rs',
]);
/** Characters a checked path may hold. Anything else (`<>{}*?$%#:|"`) is a placeholder, pattern, URL or other syntax. */
const PATH_CHARS_RE = /^[\p{L}\p{N}_./ ()+-]+$/u;
/** A personal file each developer keeps out of the repository (`CLAUDE.local.md`). */
const PERSONAL_FILE_RE = /\.local\.md$/i;
/** Bytes read of an imported file that is not one of the scanned files. */
const MAX_IMPORTED_BYTES = 1_000_000;

/** A file whose imports are read: a scanned instruction file, or one it imports. */
type ImportNode = {
  /** Where a finding is reported: the file that names the import. */
  filePath: string;
  content: string;
  /** Directories its relative paths are read from (the link's and the real file's, for a link). */
  bases: string[];
  depth: number;
  /** Repo-relative paths from the starting file down to this one. */
  via: string[];
};

type Found = {
  filePath: string;
  fileRel: string;
  targetRel: string;
  lines: number[];
  written: string[];
  tools: Set<ImportingTool>;
  via: string[];
  bases: string[];
};

function issueId(key: string): string {
  return `missing-import-${crypto.createHash('sha1').update(`missing-import:${key}`).digest('hex').slice(0, 12)}`;
}

/** Whether a reading of an import is a path this check judges (see the module comment). */
function isCheckablePath(target: string, mention: ImportMention, fromDirs: readonly string[], tree: RepoTree): boolean {
  if (!PATH_CHARS_RE.test(target) || target.startsWith('/') || isUncheckedImportTarget(target)) return false;
  const segments = target.split('/').filter((s) => s !== '' && s !== '.');
  const last = segments[segments.length - 1];
  if (last === undefined || last === '..' || PERSONAL_FILE_RE.test(last)) return false;
  const ext = path.extname(last).toLowerCase();
  if (INSTRUCTION_EXTENSIONS.has(ext)) return true;
  if (!CODE_EXTENSIONS.has(ext)) return false;
  if (mention.ownLine) return true;
  // Inline, a source or config path must name part of this tree: its first directory exists.
  const firstDir = segments.findIndex((s) => s !== '..');
  if (firstDir === -1 || firstDir === segments.length - 1) return false;
  const anchor = segments.slice(0, firstDir + 1).join('/');
  return fromDirs.some((dir) => {
    const abs = path.resolve(dir, anchor);
    return isWithinRoot(tree.root, abs) && tree.isDir(abs);
  });
}

/**
 * Report `@` imports in CLAUDE.md and GEMINI.md files (and the files they
 * import) whose target does not exist. `aliasFiles` are links scanned under the
 * real file's name: a `CLAUDE.md -> AGENTS.md` link makes Claude Code read
 * AGENTS.md's imports. `reportedByDeadRef` holds the occurrences the
 * dead-reference check reported in the same scan (`occurrenceKey`): those are
 * left to it. `reportIncomplete` adds one warning naming the imports a part of
 * the tree that could not be read left unchecked.
 */
export function detectMissingImports(
  files: readonly InstructionFile[],
  repoRoot: string,
  /** The scan's tree (`context.tree`); omitted, a filesystem-backed one over `repoRoot`. */
  sharedTree: RepoTree | undefined,
  options: {
    aliasFiles?: readonly InstructionFile[];
    reportedByDeadRef?: ReadonlySet<string>;
    reportIncomplete?: boolean;
  } = {},
): PromptCiIssue[] {
  const tree = sharedTree ?? new RepoTree(repoRoot);
  const judge = createImportJudge(tree);
  const rel = (abs: string) => tree.relative(abs);
  const scanned = new Map<string, string>();
  for (const f of files) scanned.set(path.resolve(f.path), f.content);

  const roots: Array<{ tool: ImportingTool; node: ImportNode }> = [];
  // A link read under its own name (`CLAUDE.md -> AGENTS.md`) holds the real file's text: its
  // imports are read from both directories, and reported at the real file, which names them.
  const rootOf = (f: InstructionFile, via: string[]): ImportNode | undefined => {
    const own = path.resolve(f.path);
    const real = path.resolve(tree.root, textSource(f));
    if (!isWithinRoot(tree.root, real)) return undefined;
    const filePath = scanned.has(real) ? real : own;
    const bases = [...new Set([path.dirname(own), path.dirname(real)])];
    return { filePath, content: f.content, bases, depth: 0, via };
  };
  for (const f of files) {
    const tool = importingToolFor(f.path);
    const node = tool === undefined ? undefined : rootOf(f, []);
    if (tool !== undefined && node !== undefined) roots.push({ tool, node: { ...node, filePath: path.resolve(f.path) } });
  }
  for (const alias of options.aliasFiles ?? []) {
    const tool = importingToolFor(alias.path);
    const node = tool === undefined ? undefined : rootOf(alias, [rel(path.resolve(alias.path))]);
    if (tool !== undefined && node !== undefined) roots.push({ tool, node });
  }

  const found = new Map<string, Found>();
  const unjudged = new Map<string, UncheckedRef>();
  const readCache = new Map<string, string | undefined>();
  const contentOf = (abs: string): string | undefined => {
    const own = scanned.get(abs);
    if (own !== undefined) return own;
    if (!readCache.has(abs)) {
      const read = tree.readText(abs, { maxBytes: MAX_IMPORTED_BYTES });
      readCache.set(abs, read.state === 'found' ? read.content : undefined);
    }
    return readCache.get(abs);
  };
  // Many CLAUDE.md files can import one large file: read its mentions once per tool.
  const mentionCache = new Map<string, ImportMention[]>();
  const mentionsOf = (node: ImportNode, tool: ImportingTool): ImportMention[] => {
    const key = `${tool}\0${node.filePath}`;
    let mentions = mentionCache.get(key);
    if (mentions === undefined) {
      mentions = importMentions(node.content, tool);
      mentionCache.set(key, mentions);
    }
    return mentions;
  };

  for (const { tool, node: root } of roots) {
    const visited = new Set<string>([root.filePath]);
    const queue: ImportNode[] = [root];
    for (let q = 0; q < queue.length; q++) {
      const node = queue[q]!;
      if (node.depth >= MAX_IMPORT_HOPS[tool]) continue;
      for (const mention of mentionsOf(node, tool)) {
        const primary = mention.readings[0]!;
        if (!isCheckablePath(primary, mention, node.bases, tree)) continue;
        const verdicts = mention.readings.flatMap((reading) => node.bases.map((base) => ({ reading, base, verdict: judge(reading, base) })));
        if (verdicts.some((v) => v.verdict === 'resolves')) {
          // Read the imported file in turn, when it is Markdown the scan holds or can read.
          for (const { reading, base, verdict } of verdicts) {
            if (verdict !== 'resolves' || !FOLLOWED_EXTENSIONS.has(path.extname(reading).toLowerCase())) continue;
            const abs = path.resolve(base, reading);
            if (!isWithinRoot(tree.root, abs)) continue;
            const at = tree.lookup(abs);
            if (at.state !== 'found' || at.isDir) continue;
            if (visited.has(abs)) break;
            visited.add(abs);
            const content = contentOf(abs);
            if (content === undefined) break;
            queue.push({
              filePath: abs,
              content,
              bases: [...new Set([path.dirname(abs), path.dirname(at.path)])],
              depth: node.depth + 1,
              via: [...node.via, rel(node.filePath)],
            });
            break;
          }
          continue;
        }
        const fileRel = rel(node.filePath);
        if (verdicts.some((v) => v.verdict === 'unjudged')) {
          const evidence = `Not checked: @${mention.written}`;
          const entry = unjudged.get(evidence) ?? { filePaths: new Set<string>(), fileLines: new Map<string, number>(), evidence };
          entry.filePaths.add(node.filePath);
          const seen = entry.fileLines.get(node.filePath);
          if (seen === undefined || mention.line < seen) entry.fileLines.set(node.filePath, mention.line);
          unjudged.set(evidence, entry);
          continue;
        }
        if (mention.readings.some((r) => options.reportedByDeadRef?.has(occurrenceKey(node.filePath, mention.line, r)))) continue;
        const target = path.resolve(node.bases[0]!, primary);
        const targetRel = rel(target);
        const key = `${fileRel}\u0000${targetRel}`;
        const entry = found.get(key) ?? {
          filePath: node.filePath,
          fileRel,
          targetRel,
          lines: [],
          written: [],
          tools: new Set<ImportingTool>(),
          via: node.via,
          bases: node.bases,
        };
        if (!entry.lines.includes(mention.line)) entry.lines.push(mention.line);
        if (!entry.written.includes(mention.written)) entry.written.push(mention.written);
        entry.tools.add(tool);
        found.set(key, entry);
      }
    }
  }

  const issues: PromptCiIssue[] = [];
  for (const [key, f] of [...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const lines = [...f.lines].sort((a, b) => a - b);
    const tools = [...f.tools].sort().map((t) => TOOL_NAME[t]).join(' and ');
    const dir = rel(f.bases[0]!);
    const where = dir === '.' ? 'the repository root' : `${dir}/`;
    const nested = f.via.length > 0
      ? ` ${tools} reaches ${f.fileRel} through ${[...f.via, f.fileRel].join(' -> ')}, so it reads this import too.`
      : '';
    issues.push({
      id: issueId(key),
      severity: 'warning',
      category: 'structure',
      title: `Import target may not exist: @${f.written[0]}`,
      summary:
        `${f.fileRel} imports "@${f.written[0]}" (line ${lines.join(', ')}), which ${tools} reads from ${where}: ` +
        `"${f.targetRel}" does not appear to exist there. An imported file is loaded into context with the file that ` +
        `imports it, so the instructions it was meant to add are possibly missing from every session.${nested}`,
      filePaths: [f.filePath],
      locations: [{ filePath: f.filePath, startLine: lines[0]! }],
      evidence: [
        ...lines.map((line) => `Import on line ${line}: @${f.written.length === 1 ? f.written[0] : f.written.join(' / @')}`),
        `Resolved from ${where}: ${f.targetRel}`,
        ...(f.via.length > 0 ? [`Read through: ${[...f.via, f.fileRel].join(' -> ')}`] : []),
      ],
      recommendation:
        `Correct the path (it is read relative to ${f.fileRel}, not to the repository root or the working directory), ` +
        'restore the file it names, or remove the import.',
      confidence: 0.85,
      // #609: an unscored hint until the benchmark holds enough right examples to score it.
      tags: [UNSCORED_TAG],
    });
  }

  if (options.reportIncomplete && unjudged.size > 0) {
    issues.push({
      ...incompleteCheckIssue(tree, [...unjudged.values()], {
        id: issueId('(missing-import check incomplete)'),
        category: 'structure',
        title: 'Missing-import check incomplete: part of the repository could not be read',
        unit: 'import',
        unknown: 'Their targets may or may not exist',
        finding: 'missing-import',
      }),
      tags: [UNSCORED_TAG],
    });
  }
  return issues;
}
