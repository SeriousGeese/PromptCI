/**
 * Shared support for the AI-setup config detectors (issue #23).
 *
 * These detectors audit the non-markdown surfaces of a 2026 AI setup — skills,
 * subagents, hooks/permissions, MCP servers, and Cursor rules — against
 * filesystem reality, the same way `command-validity` verifies documented
 * commands. Everything here is deterministic and offline: no network, no LLM,
 * identical output for identical input.
 *
 * This module holds the pieces every one of those detectors needs: a minimal
 * YAML-frontmatter parser, root-relative path helpers that refuse to escape the
 * repo, a stable file lister, and issue path normalization.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import fg from 'fast-glob';
import micromatch from 'micromatch';
import { MAX_FILE_SIZE, BINARY_CHECK_BYTES, isBinary } from './scanner.js';
import { resolveReadableWithinRoot, resolveWithinRoot } from './path-containment.js';
import { RepoTree } from './repo-tree.js';
import { hasExactCase } from './exact-case.js';
import { createGitSymlinkOracle, readLinkStub } from './git-symlinks.js';
import type { GitSymlinkOracle } from './git-symlinks.js';
import { discoverLinkedSkills, discoverNestedSkills, discoverSkillLinks } from './linked-skills.js';
import type { LinkedSkill } from './linked-skills.js';
import type { PromptCiIssue, ScanInput } from './types.js';
import { lineStableFingerprints } from './baseline.js';
import {
  SKILL_GLOBS,
  DISCOVERY_IGNORE_DIRS,
  isSkillContainerDir,
  BUNDLE_SKIP_DIRS,
  MAX_BUNDLED_FILES_PER_SKILL,
  MAX_DEPENDENCY_MANIFESTS,
  isPriorityBundleFile,
  dependencyManifestCandidates,
} from './discovery.js';
import { dashItem } from './linear-readers.js';

export { isSkillContainerDir, isPriorityBundleFile, MAX_BUNDLED_FILES_PER_SKILL } from './discovery.js';

// ── Path helpers ──────────────────────────────────────────────────────────────

/** Convert a filesystem path to forward-slash form for stable, portable output. */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

// Re-exported so the many `resolveWithinRoot` importers under core keep their
// import path while the implementation lives in the shared path-containment
// module. Every filesystem read below routes through it so a hostile config
// value cannot point the detector at `/etc/passwd`.
export { resolveWithinRoot, resolveReadableWithinRoot };

/**
 * True when a repo-relative path exists and is a regular file.
 *
 * pcic-e6xa: pass the scan's {@link RepoTree} (`treeFor(context)`) rather than
 * the root string wherever the answer feeds a finding. The tree looks the path
 * up by listing the root downwards, so a committed link out of the repository
 * is never followed and names match with exact case on every platform; it also
 * lets a caller's file inventory answer (pcic-csf). The root-string form
 * remains for callers inside file DISCOVERY, which walks the real filesystem.
 */
export function isFileWithinRoot(repoRootOrTree: string | RepoTree, relativePath: string): boolean {
  if (typeof repoRootOrTree !== 'string') return repoRootOrTree.isFile(relativePath);
  const abs = resolveReadableWithinRoot(repoRootOrTree, relativePath);
  if (!abs) return false;
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

/** Read a repo-relative text file, or `undefined` if it is absent/unreadable. */
export function readTextWithinRoot(repoRoot: string, relativePath: string): string | undefined {
  // Symlink-aware: a committed link whose target leaves the repo is not read.
  const abs = resolveReadableWithinRoot(repoRoot, relativePath);
  if (!abs) return undefined;
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Directory names excluded when discovering config files: dependency trees and
 * vendored copies whose own `.claude/` must never pollute the scan. This is a
 * *discovery* policy — do not reuse it to answer "does glob X match anything in
 * the repo" (see detectCursorRules, which needs `dist/`/`build/` visible).
 */
const DISCOVERY_IGNORE = DISCOVERY_IGNORE_DIRS.map((d) => `**/${d}/**`);

/**
 * List files under `repoRoot` matching `patterns`, returned as repo-relative
 * POSIX paths in sorted order. Dotfiles are included (these configs all live in
 * dot-directories). Pass `ignore` to override the default discovery excludes.
 */
export function listFiles(repoRoot: string, patterns: string[], ignore: string[] = DISCOVERY_IGNORE): string[] {
  let matches: string[];
  try {
    matches = fg.sync(patterns, {
      cwd: repoRoot,
      dot: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      // A FILE where a pattern's fixed prefix expects a directory makes fast-glob
      // throw ENOTDIR for the whole call, and the catch below would then drop
      // every pattern's matches. `.agents/skills` is such a file on a checkout
      // without symlink support, when the repository links it to a shared
      // `skills/` folder: one stub hid every skill in the repository.
      suppressErrors: true,
      ignore,
    });
  } catch {
    return [];
  }
  const found = matches.map(toPosix);
  // #389: a fixed name or directory prefix (`.mcp.json`, `.claude/settings.json`) is
  // matched only with the case the directory records. A walk from the root
  // (`**/*`) reads every name from a listing already, so it is not checked again.
  if (!patterns.some((p) => !p.startsWith('**') && !p.startsWith('!'))) return found.sort();
  const listings = new Map();
  return found.filter((rel) => hasExactCase(repoRoot, rel, listings)).sort();
}

// ── Config-file discovery ─────────────────────────────────────────────────────

/** Repo-relative globs for each config surface the ai_config detectors audit. */
const AI_CONFIG_GLOBS = {
  // The structural skills detector audits the same locations the supply-chain
  // scan reads (it used to stop at `.claude/`, so `.agents/skills/` and plugin
  // skills never got frontmatter, description or dead-reference checks).
  skills: SKILL_GLOBS,
  allSkills: SKILL_GLOBS,
  agents: ['.claude/agents/**/*.md'],
  settings: ['.claude/settings.json', '.claude/settings.local.json'],
  mcp: ['.mcp.json'],
  cursorRules: ['.cursor/rules/**/*.mdc'],
  // GitHub Copilot per-file instructions. The legacy single-file
  // `.github/copilot-instructions.md` has no `applyTo` support, so it is NOT
  // discovered here — only the per-file format under `.github/instructions/`.
  // Copilot loads a path-specific file only when its name ends `.instructions.md`
  // (GitHub Docs), so only those are audited as live instruction files.
  copilotInstructions: ['.github/instructions/**/*.instructions.md'],
  // Plain `.md` files in the same directory: Copilot will not load them as
  // path-specific instructions. Discovered only to report that (cautiously).
  copilotPlainMd: ['.github/instructions/**/*.md'],
} as const;

/** Pre-discovered config files per surface, as sorted repo-relative POSIX paths. */
export type AiConfigFiles = {
  /**
   * Agent Skills audited structurally by the skills detector, in every
   * supported skill location: `.claude/**\/SKILL.md`, `.agents/skills/**`,
   * each tool's own skills directory (discovery.ts `SKILL_GLOBS`),
   * plugin `skills/*` and marketplace `plugins/*\/skills/*`, and since #553 the
   * ordinary files at a nested skill location (`nestedSkills`). Subject to the
   * size/binary guards.
   */
  skills: string[];
  /**
   * Every SKILL.md in the same locations as `skills`, read by the skill
   * supply-chain scan. Honors include/exclude but NOT the size/binary guards:
   * the supply-chain scan must see — and report — an oversized or NUL-bearing
   * SKILL.md rather than silently lose the skill.
   * Optional so hand-built contexts from older releases keep working.
   */
  allSkills?: string[];
  /**
   * Files bundled alongside a skill in `allSkills` (scripts, references,
   * manifests): every file under the skill's directory except SKILL.md files,
   * include/exclude applied, capped per skill BEFORE any file I/O. Read as text
   * by the supply-chain scan — never executed. Optional (see `allSkills`).
   */
  skillFiles?: string[];
  /** Bundled files dropped by the per-skill cap — reported, never silently lost. */
  skillFilesOverCap?: string[];
  /**
   * Parts of a skill bundle the listing did not enumerate, so the supply-chain
   * scan can name them: dependency/VCS directories, files an `include` config
   * left out, and bundles too large to list.
   */
  skillBundleSkips?: SkillBundleSkip[];
  /**
   * #533: skills an agent reaches only through a committed link (a linked skill directory, or a
   * linked SKILL.md), under the link's name. Not in `skills`/`allSkills`, which list what a walk
   * without links finds. A link to a skill those already list is left out, so one text is judged
   * once. Their bundled files are in `skillFiles`, under the real directory. Since #553 a link at
   * a nested skill location (`nestedSkillLinks`) is among them under the same rule, after the
   * root's links. Optional (see `allSkills`).
   */
  linkedSkills?: LinkedSkill[];
  /**
   * #545: every skill link at the root's skill locations, whether or not its skill is judged
   * under that name: the root's `linkedSkills` plus the links to a skill already judged. The load
   * model reads it to count a skill in the listing of each agent that reaches it by a link.
   * Optional (see `allSkills`).
   */
  skillLinks?: LinkedSkill[];
  /**
   * #550: every skill link at a skill location below the root (`pkg/.claude/skills/x`,
   * `pkg/.agents/skills/x`), whether or not its skill is judged under that name. The load model
   * counts each in the listing of an agent working inside `pkg`. None is in `skillLinks`; the
   * ones judged (#553) are also in `linkedSkills`. Optional (see `allSkills`).
   */
  nestedSkillLinks?: LinkedSkill[];
  /**
   * #551: every SKILL.md that is an ordinary file at a skill location below the root
   * (`pkg/.claude/skills/x/SKILL.md`, `pkg/.agents/skills/x/SKILL.md`), under the size/binary
   * guards. The load model counts each in the listing of an agent working inside `pkg`. Since
   * #553 each is judged too, so each is also in `skills` and `allSkills`. Optional (see
   * `allSkills`).
   */
  nestedSkills?: string[];
  /**
   * Subagent definitions: `.claude/agents/**\/*.md`. No check reads this list since #520: the
   * subagents check judges the scan's files of type `agent` (`RepoContext.onDemandFiles`). Kept
   * for the same reason as `cursorRules`.
   */
  agents: string[];
  /** Claude Code settings: `.claude/settings.json` and `.claude/settings.local.json`. */
  settings: string[];
  /** Project MCP servers: `.mcp.json`. */
  mcp: string[];
  /**
   * Cursor project rules: `.cursor/rules/**\/*.mdc`. No check reads this list since #520: the
   * Cursor rules check judges the rules the scan read (`RepoContext.files`, `onDemandFiles` and
   * `aliasFiles`). Kept because this type and `discoverAiConfigFiles` are exported from
   * `@promptci/core`, so a caller may read the field or build the type by hand, and because
   * discovery.test.ts checks `selectScanPaths`'s `aiConfigFiles` against it. Removing it is a
   * breaking change to the public type (#529).
   */
  cursorRules: string[];
  /**
   * GitHub Copilot per-file instructions: `.github/instructions/**\/*.instructions.md`. The
   * Copilot check judges the scan's text and uses this list only to tell a file with its own
   * text from one the scanner's patterns matched for another reason.
   */
  copilotInstructions: string[];
  /** Plain `.md` files under `.github/instructions/` (not `*.instructions.md`), which Copilot does not load as path-specific instructions. */
  copilotPlainMd?: string[];
};

export type SkillBundleSkip = {
  /** Repo-relative path: the skipped directory, or the skill directory for counts. */
  path: string;
  kind: 'dependency-dir' | 'include' | 'listing-limit';
  /** Files affected, when known. */
  count?: number;
};

/** An AiConfigFiles with every surface empty — for contexts built without discovery. */
export function emptyAiConfigFiles(): AiConfigFiles {
  return {
    skills: [], allSkills: [], skillFiles: [], skillFilesOverCap: [], skillBundleSkips: [],
    agents: [], settings: [], mcp: [], cursorRules: [], copilotInstructions: [],
  };
}

/** Directory entries visited per skill before the listing stops (and says so). */
const MAX_BUNDLE_LISTING = 20_000;
/** Over-cap file names kept for reporting; the rest are counted. */
const MAX_OVER_CAP_NAMES = 1_000;

/**
 * `node_modules/<pkg>/package.json` and `node_modules/@scope/<pkg>/package.json`,
 * bounded. The ORDER and cap this applies (`dependencyManifestCandidates`) is
 * shared with discovery.ts's path-only equivalent, so a filesystem scan and
 * the pure `selectScanPaths` cannot drift on which manifests get read first
 * when a skill's `node_modules` holds more than the cap.
 */
function listPackageManifests(repoRoot: string, nodeModules: string): string[] {
  const read = (rel: string): fs.Dirent[] => {
    const abs = resolveReadableWithinRoot(repoRoot, rel);
    if (!abs) return [];
    try { return fs.readdirSync(abs, { withFileTypes: true }); } catch { return []; }
  };
  const topLevelNames = read(nodeModules).filter((e) => e.isDirectory()).map((e) => e.name);
  const scopedNamesOf = (scope: string): string[] =>
    read(`${nodeModules}/${scope}`).filter((e) => e.isDirectory()).map((e) => e.name);
  return dependencyManifestCandidates(topLevelNames, scopedNamesOf, (rel) => isFileWithinRoot(repoRoot, rel), nodeModules);
}

/** True when `rel` or any ancestor directory matches an `exclude` pattern (glob-ignore semantics). */
function isExcluded(rel: string, exclude: string[]): boolean {
  if (exclude.length === 0) return false;
  const parts = rel.split('/');
  const candidates = [rel];
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    candidates.push(dir, `${dir}/`);
  }
  return candidates.some((c) => micromatch.isMatch(c, exclude, { dot: true }));
}

/**
 * Enumerate the files bundled with each skill with a bounded, deterministic
 * directory walk: everything under the SKILL.md's directory, minus SKILL.md
 * files and anything owned by a nested skill (a file belongs to its nearest
 * enclosing skill directory). Symlinks are not followed. `exclude` always
 * applies; files an `include` list leaves out are counted and reported. The
 * per-skill cap is applied here, before any file is opened, and everything it
 * drops is reported — nothing in a bundle disappears silently.
 */
function discoverSkillFiles(
  repoRoot: string,
  skills: string[],
  policy: { include?: string[]; exclude: string[] },
): { files: string[]; overCap: string[]; skips: SkillBundleSkip[] } {
  const skillDirs = [...new Set(
    skills.map((s) => path.posix.dirname(s)).filter((dir) => !isSkillContainerDir(dir)),
  )].sort();
  const skillDirSet = new Set(skillDirs);
  const files: string[] = [];
  const overCap: string[] = [];
  const skips: SkillBundleSkip[] = [];

  for (const dir of skillDirs) {
    const owned: string[] = [];
    const dependencyManifests: string[] = [];
    let includeDropped = 0;
    let visited = 0;
    let truncated = false;
    const stack = [dir];
    while (stack.length > 0) {
      const current = stack.pop()!;
      const abs = resolveReadableWithinRoot(repoRoot, current);
      if (!abs) continue;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(abs, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0)); // reversed: stack pops in order
      for (const entry of entries) {
        if (++visited > MAX_BUNDLE_LISTING) { truncated = true; break; }
        const rel = `${current}/${entry.name}`;
        if (entry.isSymbolicLink()) continue;
        if (isExcluded(rel, policy.exclude)) continue;
        if (entry.isDirectory()) {
          if (skillDirSet.has(rel)) continue; // a nested skill owns its own subtree
          if (BUNDLE_SKIP_DIRS.has(entry.name)) {
            skips.push({ path: rel, kind: 'dependency-dir' });
            if (entry.name === 'node_modules') dependencyManifests.push(...listPackageManifests(repoRoot, rel));
            continue;
          }
          stack.push(rel);
        } else if (entry.isFile() && entry.name !== 'SKILL.md') {
          if (policy.include && !micromatch.isMatch(rel, policy.include, { dot: true })) { includeDropped++; continue; }
          owned.push(rel);
        }
      }
      if (truncated) break;
    }
    // Executable content first, so the cap drops documents before it drops scripts.
    owned.sort((a, b) => Number(isPriorityBundleFile(b)) - Number(isPriorityBundleFile(a)) || (a < b ? -1 : a > b ? 1 : 0));
    files.push(...owned.slice(0, MAX_BUNDLED_FILES_PER_SKILL));
    // Dependency package manifests are read (install scripts, `bin`) even though the tree is not walked.
    files.push(...dependencyManifests.sort().slice(0, MAX_DEPENDENCY_MANIFESTS));
    const dropped = owned.slice(MAX_BUNDLED_FILES_PER_SKILL);
    overCap.push(...dropped.slice(0, MAX_OVER_CAP_NAMES));
    if (dropped.length > MAX_OVER_CAP_NAMES || truncated) {
      skips.push({ path: dir, kind: 'listing-limit', count: Math.max(0, dropped.length - MAX_OVER_CAP_NAMES) });
    }
    if (includeDropped > 0) skips.push({ path: dir, kind: 'include', count: includeDropped });
  }
  return { files: files.sort(), overCap: overCap.sort(), skips };
}

/**
 * Same size/binary gate the markdown scanner applies before reading a file
 * (scanner.ts): regular file, at most MAX_FILE_SIZE bytes, no NUL byte in the
 * leading BINARY_CHECK_BYTES.
 */
function passesScanGuards(repoRoot: string, relativePath: string): boolean {
  const abs = resolveReadableWithinRoot(repoRoot, relativePath);
  if (!abs) return false;
  try {
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > MAX_FILE_SIZE) return false;
    const fd = fs.openSync(abs, 'r');
    try {
      const head = Buffer.alloc(Math.min(stat.size, BINARY_CHECK_BYTES));
      const read = fs.readSync(fd, head, 0, head.length, 0);
      return !isBinary(head.subarray(0, read));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * Discover the config files the ai_config detectors audit, honoring the same
 * user-facing scan policy the markdown scanner applies: `exclude` patterns
 * always remove files, an explicit `include` list bounds the scan scope (when
 * unset, each surface's own globs are the scope — these configs are not in the
 * scanner's DEFAULT_PATTERNS), and oversized or binary files are skipped.
 *
 * Called from buildRepoContext so detectors consume pre-discovered lists; a
 * `--exclude` that silences a markdown finding for a file silences that file's
 * ai_config findings too, instead of the detectors re-walking the repo with a
 * policy of their own.
 */
export function discoverAiConfigFiles(
  repoRoot: string,
  policy: Pick<ScanInput, 'include' | 'exclude'> = {},
  /** The scan's view of git's index (`RepoTree.gitSymlinks`), so it is read once per scan. */
  symlinks: GitSymlinkOracle = createGitSymlinkOracle(repoRoot),
  /** The scan's tree, so links are followed as every other check follows them (#533). */
  tree: RepoTree = new RepoTree(repoRoot),
): AiConfigFiles {
  const ignore = [...DISCOVERY_IGNORE, ...(policy.exclude ?? [])];
  const include = policy.include && policy.include.length > 0 ? policy.include : undefined;
  // A committed symlink is not listed (fast-glob, links not followed). On a checkout
  // without symlink support git writes the link as a small file holding its target;
  // that file is not listed either, so both checkouts audit the same files.
  // The shape is checked first, so git's index is read only when some file looks like a stub.
  const isLinkStub = (rel: string): boolean =>
    readLinkStub(path.join(repoRoot, rel)) !== undefined && symlinks.isSymlink(rel);
  /** include/exclude and link stubs only — no other file I/O. */
  const list = (patterns: readonly string[]): string[] => {
    const files = listFiles(repoRoot, [...patterns], ignore).filter((file) => !isLinkStub(file));
    return include ? micromatch(files, include, { dot: true }).sort() : files;
  };
  const discover = (patterns: readonly string[]): string[] =>
    list(patterns).filter((file) => passesScanGuards(repoRoot, file));
  // #533: a SKILL.md listed through a linked directory (fast-glob starts at a pattern's base
  // directory even when that is a link, `.agents/skills -> ../skills`) is a linked skill, not a
  // second file: it goes through the same judge-once rule as every other link, and a checkout
  // without link support, where the base is a stub, lists the same skills.
  const direct = (file: string): boolean => {
    const real = tree.lookup(file);
    return real.state !== 'found' || tree.relative(real.path) === file;
  };
  const linkPolicy = { include, exclude: policy.exclude ?? [] };
  // #550, #551: the skills at a nested skill location (`pkg/.claude/skills/x`). The load model
  // counts each in the listing of an agent working inside `pkg`.
  const nested = discoverNestedSkills(tree, linkPolicy);
  const nestedSkillLinks = nested.links;
  // An ordinary SKILL.md there, under the scan's size and binary guards.
  const nestedSkills = nested.skills.filter((file) => passesScanGuards(repoRoot, file));
  // #553: a nested skill is judged as a root one is, so it is listed with them. The supply-chain
  // list takes it without the guards, as it takes a root skill.
  // The root's skills keep their order and their place at the head of the scan budget.
  const rootSkills = list(AI_CONFIG_GLOBS.allSkills).filter(direct);
  const atRoot = new Set(rootSkills);
  const allSkills = [...rootSkills, ...nested.skills.filter((file) => !atRoot.has(file))];
  const listedSkills = new Set(rootSkills);
  const skillLinks = discoverSkillLinks(tree, linkPolicy);
  // One text is judged once: the root links come first, so a nested link adds a skill only when
  // no listed skill, root link or earlier nested link carries its text.
  const linkedSkills = discoverLinkedSkills(tree, allSkills, linkPolicy, [...skillLinks, ...nestedSkillLinks]);
  const bundled = discoverSkillFiles(
    repoRoot,
    [...allSkills, ...linkedSkills.map((skill) => `${skill.bundleDir || '.'}/SKILL.md`)],
    { include, exclude: policy.exclude ?? [] },
  );
  return {
    skills: [
      ...discover(AI_CONFIG_GLOBS.skills).filter((file) => listedSkills.has(file)),
      ...nestedSkills.filter((file) => !atRoot.has(file)),
    ],
    allSkills,
    ...(linkedSkills.length > 0 ? { linkedSkills } : {}),
    ...(skillLinks.length > 0 ? { skillLinks } : {}),
    ...(nestedSkillLinks.length > 0 ? { nestedSkillLinks } : {}),
    ...(nestedSkills.length > 0 ? { nestedSkills } : {}),
    skillFiles: bundled.files,
    skillFilesOverCap: bundled.overCap,
    skillBundleSkips: bundled.skips,
    agents: discover(AI_CONFIG_GLOBS.agents),
    settings: discover(AI_CONFIG_GLOBS.settings),
    mcp: discover(AI_CONFIG_GLOBS.mcp),
    cursorRules: discover(AI_CONFIG_GLOBS.cursorRules),
    copilotInstructions: discover(AI_CONFIG_GLOBS.copilotInstructions),
    copilotPlainMd: discover(AI_CONFIG_GLOBS.copilotPlainMd).filter(
      (f) => !f.endsWith('.instructions.md') && !/(^|\/)readme\.md$/i.test(f),
    ),
  };
}

/** Stable short hash for building per-finding IDs. */
export function shortHash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 12);
}

/**
 * Rewrite an issue's `filePaths`/`locations` from the detectors' repo-relative
 * POSIX form to the absolute form the scanner stores in `InstructionFile.path`.
 * Inline `promptci-ignore` suppressions match on exact path equality with the
 * scanned file, so detector output must speak the same dialect or the
 * `ai_config` category is unsuppressable. Display strings (titles, summaries,
 * evidence) keep the friendly relative form; baseline fingerprints re-normalize
 * absolute paths back to repo-relative, so they are unaffected.
 */
export function withScannerPaths(repoRoot: string, issues: PromptCiIssue[]): PromptCiIssue[] {
  const abs = (p: string) => path.resolve(repoRoot, p);
  return issues.map((issue) => ({
    ...issue,
    filePaths: issue.filePaths.map(abs),
    locations: issue.locations.map((loc) => ({ ...loc, filePath: abs(loc.filePath) })),
  }));
}

/** Extensions treated as invokable local scripts in hook/MCP command strings. */
export const SCRIPT_EXT_RE = /\.(sh|bash|zsh|js|mjs|cjs|ts|py|rb|ps1)$/i;

/**
 * 1-based line where `needle` first appears in `raw`, or 1 when not found.
 * JSON sources store strings escaped, so a parsed command containing quotes or
 * backslashes never appears verbatim — fall back to the JSON-escaped form
 * before giving up on a real line number.
 */
export function lineOf(raw: string, needle: string): number {
  let idx = raw.indexOf(needle);
  if (idx < 0) idx = raw.indexOf(JSON.stringify(needle).slice(1, -1));
  if (idx < 0) return 1;
  return raw.slice(0, idx).split(/\r?\n/).length;
}

// ── Frontmatter parsing ─────────────────────────────────────────────────────

export type FrontmatterValue = string | string[] | boolean | number | null;

export type Frontmatter = {
  /** An opening `---` fence was present on the first content line. */
  present: boolean;
  /** A closing `---` (or `...`) fence was found. */
  closed: boolean;
  /** Top-level key → parsed value. Last write wins on duplicate keys. */
  data: Record<string, FrontmatterValue>;
  /** 1-based line of each top-level key (first occurrence). */
  keyLines: Record<string, number>;
  /** 1-based line of the closing fence, or -1 when unterminated. */
  fenceEndLine: number;
  /** 1-based first line of the document body after the closing fence. */
  bodyStartLine: number;
  /** Structural problems found while parsing (duplicate keys, etc.). */
  errors: string[];
};

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/**
 * A closing fence must sit at column 0. An indented `---` is content — most
 * commonly a markdown horizontal rule inside a `|` block-scalar description —
 * and must not terminate the frontmatter.
 */
const FENCE_RE = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * Strip a YAML trailing comment (` #` onward) from a raw value, tracking quote
 * state so a `#` inside a quoted string survives. A quote only *opens* at the
 * start of the value or after whitespace/`[`/`{`/`(`/`,` — an apostrophe inside
 * a word (o'brien) is content, not a quote.
 */
function stripTrailingComment(raw: string): string {
  let quote = '';
  let prev = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote) {
      if (c === quote) quote = '';
    } else if ((c === '"' || c === "'") && (prev === '' || /[\s[{(,]/.test(prev))) {
      quote = c;
    } else if (c === '#' && (prev === '' || /\s/.test(prev))) {
      return raw.slice(0, i).trimEnd();
    }
    prev = c;
  }
  return raw;
}

/**
 * Split on top-level `,` only — commas inside quotes or `[]`/`{}`/`()` are left
 * alone. Without this, a glob with a brace-expansion pattern such as a
 * `{ts,tsx}` suffix would be shredded at the inner comma, producing bogus
 * dead-glob findings. A quote only opens at the start of an item, so an
 * apostrophe inside a path does not swallow the following commas.
 */
function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  for (const c of inner) {
    if (quote) {
      cur += c;
      if (c === quote) quote = '';
      continue;
    }
    if ((c === '"' || c === "'") && cur.trim() === '') { quote = c; cur += c; continue; }
    if (c === '[' || c === '{' || c === '(') { depth++; cur += c; continue; }
    if (c === ']' || c === '}' || c === ')') { if (depth > 0) depth--; cur += c; continue; }
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts.map((s) => unquote(s.trim())).filter((s) => s !== '');
}

function unquote(s: string): string {
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseScalar(raw: string): FrontmatterValue {
  // Comment stripping happens BEFORE dispatch so `globs: ["*.ts"] # note` is
  // still recognized as a sequence, not left behind as a raw bracketed string.
  const value = stripTrailingComment(raw).trim();
  if (value === '') return null;
  // Fully-quoted string: contents verbatim (a `#` inside was preserved above).
  const unquoted = unquote(value);
  if (unquoted !== value) return unquoted;
  // Inline flow sequence: [a, b, c]
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim();
    if (inner === '') return [];
    return splitTopLevelCommas(inner);
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null' || value === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

/** State of a flow collection (`[...]` / `{...}`) read across lines. */
type FlowScan = { stack: string[]; quote: string; lastSig: string; parts: string[] };

/**
 * Feed one line of a flow collection. Returns the index just past the bracket
 * that closes the outermost collection, -1 while it is still open, or -2 on a
 * closing bracket that does not match its opener. Quotes open only at the
 * start of a flow item (after `[`, `{`, `,` or `:`), so an apostrophe inside a
 * plain word is content; a `#` after whitespace starts a comment.
 */
function feedFlow(s: FlowScan, text: string): number {
  let prev = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (s.quote) {
      if (s.quote === '"' && c === '\\') { i++; prev = ''; continue; }
      if (c === s.quote) {
        if (s.quote === "'" && text[i + 1] === "'") { i++; continue; }
        s.quote = '';
        s.lastSig = c;
      }
      prev = c;
      continue;
    }
    if (c === '#' && (prev === '' || /\s/.test(prev))) {
      s.parts.push(text.slice(0, i).trim());
      return -1;
    }
    if (/\s/.test(c)) { prev = c; continue; }
    if ((c === '"' || c === "'") && (s.lastSig === '' || '[{,:'.includes(s.lastSig))) {
      s.quote = c;
    } else if (c === '[' || c === '{') {
      s.stack.push(c);
    } else if (c === ']' || c === '}') {
      if (s.stack.pop() !== (c === ']' ? '[' : '{')) return -2;
      if (s.stack.length === 0) {
        s.parts.push(text.slice(0, i + 1).trim());
        return i + 1;
      }
    }
    s.lastSig = c;
    prev = c;
  }
  s.parts.push(text.trim());
  return -1;
}

/**
 * Index just past the quote that closes a quoted scalar, scanning `text` from
 * `from` (already inside the quotes), or -1 when the line ends first. `\x`
 * escapes inside double quotes and `''` inside single quotes are content.
 */
function closingQuote(text: string, quote: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (quote === '"' && c === '\\') { i++; continue; }
    if (c === quote) {
      if (quote === "'" && text[i + 1] === "'") { i++; continue; }
      return i + 1;
    }
  }
  return -1;
}

/** YAML line folding: lines join with a space, and each blank line between them becomes a newline. */
function foldLines(parts: string[]): string {
  let out = '';
  let breaks = 0;
  let started = false;
  for (const p of parts) {
    if (p === '') {
      if (started) breaks++;
      continue;
    }
    out = started ? out + (breaks ? '\n'.repeat(breaks) : ' ') + p : p;
    started = true;
    breaks = 0;
  }
  return out;
}

type SpanningValue =
  | { kind: 'single' }
  | { kind: 'ok'; end: number; value: FrontmatterValue }
  | { kind: 'error'; error: string };

/**
 * A flow collection or quoted scalar that opens in `text` on line `start` (0-based) and
 * closes on a later line, as valid YAML allows. 'single' means the value is not one of
 * those or closes on its own line, so the one-line reading applies. A multi-line flow
 * sequence of scalars becomes a string list; a flow mapping keeps its text, folded onto one
 * line. Reaching the closing fence first, a mismatched bracket, or text after the close is
 * an error that names the key and the line.
 */
function readSpanningValue(lines: string[], start: number, text: string, key: string): SpanningValue {
  const t = text.trim();
  const first = t[0];
  const opened = `key \`${key}\` opened on line ${start + 1}`;
  if (first === '[' || first === '{') {
    const s: FlowScan = { stack: [], quote: '', lastSig: '', parts: [] };
    if (feedFlow(s, t) !== -1) return { kind: 'single' };
    for (let j = start + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (FENCE_RE.test(line)) break;
      const r = feedFlow(s, line);
      if (r === -2) return { kind: 'error', error: `Mismatched bracket on frontmatter line ${j + 1} in the flow value of ${opened}` };
      if (r === -1) continue;
      if (stripTrailingComment(line.slice(r)).trim() !== '') {
        return { kind: 'error', error: `Unexpected text after the flow value of ${opened}, on line ${j + 1}` };
      }
      const joined = s.parts.filter((p) => p !== '').join(' ');
      return { kind: 'ok', end: j, value: first === '[' ? parseScalar(joined) : joined };
    }
    return { kind: 'error', error: `Unclosed flow ${first === '[' ? 'sequence' : 'mapping'} for ${opened}` };
  }
  if (first === '"' || first === "'") {
    if (closingQuote(t, first, 1) !== -1) return { kind: 'single' };
    const parts = [t.slice(1).trim()];
    for (let j = start + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (FENCE_RE.test(line)) break;
      const r = closingQuote(line, first, 0);
      if (r === -1) { parts.push(line.trim()); continue; }
      if (stripTrailingComment(line.slice(r)).trim() !== '') {
        return { kind: 'error', error: `Unexpected text after the quoted value of ${opened}, on line ${j + 1}` };
      }
      parts.push(line.slice(0, r - 1).trim());
      return { kind: 'ok', end: j, value: foldLines(parts) };
    }
    return { kind: 'error', error: `Unclosed quoted value for ${opened}` };
  }
  return { kind: 'single' };
}

/** An indented line that YAML would read as a mapping key (`key:` / `key: value`), not scalar text. */
const MAPPING_INDICATOR_RE = /:(?:\s|$)/;
/** Indented with spaces only: YAML forbids tabs in indentation, so a tab keeps the old reading. */
const SPACE_INDENTED_RE = /^ +\S/;
/** A plain scalar can continue on the next indented line; these first characters start something else. */
const NOT_PLAIN_START_RE = /^["'[{|>&*!%@`]/;

/**
 * Parse a minimal YAML frontmatter block from the top of a document.
 *
 * Handles the subset these config files actually use: top-level `key: value`
 * scalars, quoted strings, booleans/numbers, inline `[a, b]` sequences, block
 * lists (`  - item`), and `|`/`>` block scalars. As YAML allows, a plain scalar
 * may continue on more-indented lines, a quoted scalar or flow collection
 * (`[...]` / `{...}`, trailing commas included) may span lines, and a key's
 * value may start on the indented line after it. Nested block mappings are
 * recorded as errors rather than silently dropped, since most audited surfaces
 * do not use them and a nested block is far more likely to be a mistake.
 *
 * This is deliberately not a full YAML engine — it exists to answer "is the
 * frontmatter structurally sane and what are its top-level keys", not to load
 * arbitrary YAML.
 */
export function parseFrontmatter(content: string): Frontmatter {
  const text = stripBom(content);
  const lines = text.split(/\r?\n/);
  const result: Frontmatter = {
    present: false,
    closed: false,
    data: {},
    keyLines: {},
    fenceEndLine: -1,
    bodyStartLine: 1,
    errors: [],
  };

  if (lines.length === 0 || lines[0]!.trim() !== '---') {
    return result; // no frontmatter — whole file is body
  }
  result.present = true;

  let lastListKey: string | null = null;
  // Plain scalar that may continue on following indented lines, its folded text so far, and
  // the blank lines seen since its last line (each folds to a newline). Appended in place, so
  // a long continuation stays linear.
  let plainKey: string | null = null;
  let plainText = '';
  let plainBreaks = 0;
  // After one spanning value fails to close, later ones are read one line at a time, so a
  // hostile block of unclosed brackets cannot make the parse quadratic.
  let spanningFailed = false;
  let blockScalarKey: string | null = null;
  let blockScalarFold = false;
  let blockScalarLines: string[] = [];

  const flushBlockScalar = () => {
    if (blockScalarKey === null) return;
    const joined = blockScalarFold ? blockScalarLines.join(' ') : blockScalarLines.join('\n');
    result.data[blockScalarKey] = joined.trim();
    blockScalarKey = null;
    blockScalarLines = [];
  };

  let i = 1;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (blockScalarKey !== null) {
      // Block scalar continues while lines are indented or blank; the closing
      // fence (column 0 only) or a non-indented line ends it.
      if (FENCE_RE.test(line)) {
        flushBlockScalar();
        result.closed = true;
        result.fenceEndLine = i + 1;
        result.bodyStartLine = i + 2;
        break;
      }
      if (trimmed === '' || /^\s/.test(line)) {
        blockScalarLines.push(trimmed);
        continue;
      }
      flushBlockScalar();
      // fall through to normal handling of this line
    }

    if (FENCE_RE.test(line)) {
      result.closed = true;
      result.fenceEndLine = i + 1;
      result.bodyStartLine = i + 2;
      break;
    }
    if (trimmed === '') {
      if (plainKey !== null) plainBreaks++;
      continue;
    }
    if (trimmed.startsWith('#')) {
      plainKey = null; // a comment line ends a plain scalar
      continue;
    }

    const isScalarText = SPACE_INDENTED_RE.test(line) && !/^-(?:\s|$)/.test(trimmed) &&
      !MAPPING_INDICATOR_RE.test(trimmed);

    // More-indented text after `key: plain words` continues that scalar.
    if (plainKey !== null && isScalarText) {
      const text = stripTrailingComment(trimmed);
      plainText += (plainBreaks ? '\n'.repeat(plainBreaks) : ' ') + text;
      plainBreaks = 0;
      result.data[plainKey] = plainText;
      if (text !== trimmed) plainKey = null; // a comment ends a plain scalar
      continue;
    }
    plainKey = null;

    // The value of an empty-valued key may start on the next indented line: a flow
    // collection, a quoted scalar, or plain text.
    if (lastListKey !== null && result.data[lastListKey] === null && SPACE_INDENTED_RE.test(line) &&
        /^["'[{]/.test(trimmed)) {
      const spanning: SpanningValue = spanningFailed
        ? { kind: 'single' }
        : readSpanningValue(lines, i, trimmed, lastListKey);
      if (spanning.kind === 'ok') {
        result.data[lastListKey] = spanning.value;
        lastListKey = null;
        i = spanning.end;
        continue;
      }
      // A one-line value must close and be the whole line: `"a": 1` is a quoted mapping key,
      // and `[a] b` or `[a}` is not YAML.
      const q = trimmed[0]!;
      const close = q === '"' || q === "'"
        ? closingQuote(trimmed, q, 1)
        : feedFlow({ stack: [], quote: '', lastSig: '', parts: [] }, trimmed);
      const whole = close >= 0 && stripTrailingComment(trimmed.slice(close)).trim() === '';
      if (spanning.kind === 'single' && whole) {
        result.data[lastListKey] = parseScalar(trimmed);
        lastListKey = null;
        continue;
      }
      if (spanning.kind === 'error') {
        result.errors.push(spanning.error);
        spanningFailed = true;
        lastListKey = null;
      }
      // fall through: the line keeps its old reading
    } else if (lastListKey !== null && result.data[lastListKey] === null && isScalarText) {
      const text = stripTrailingComment(trimmed);
      plainText = text;
      plainBreaks = 0;
      result.data[lastListKey] = parseScalar(text);
      plainKey = text === trimmed ? lastListKey : null;
      lastListKey = null;
      continue;
    }

    // Block list item belonging to the most recent empty-valued key.
    const listItem = dashItem(line);
    if (listItem !== undefined && lastListKey) {
      const arr = result.data[lastListKey];
      const item = unquote(stripTrailingComment(listItem).trim());
      if (item !== '') {
        if (Array.isArray(arr)) arr.push(item);
        else result.data[lastListKey] = [item];
      }
      continue;
    }

    const kvMatch = /^(\s*)([^:\s][^:]*):\s?(.*)$/.exec(line);
    if (!kvMatch) {
      result.errors.push(`Unparseable frontmatter line ${i + 1}: ${trimmed.slice(0, 60)}`);
      continue;
    }
    const indent = kvMatch[1]!.length;
    const key = kvMatch[2]!.trim();
    const rawValue = kvMatch[3]!;

    if (indent > 0) {
      // Nested mapping — outside the supported subset.
      result.errors.push(`Nested frontmatter key "${key}" on line ${i + 1} is not supported`);
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(result.data, key)) {
      result.errors.push(`Duplicate frontmatter key "${key}" (line ${i + 1})`);
    } else {
      // #507: assigning to `__proto__` would set the object's prototype instead of a key.
      if (key === '__proto__') {
        for (const table of [result.data, result.keyLines]) {
          Object.defineProperty(table, key, { value: undefined, writable: true, enumerable: true, configurable: true });
        }
      }
      result.keyLines[key] = i + 1; // first occurrence
    }

    const valueTrimmed = rawValue.trim();
    if (valueTrimmed === '|' || valueTrimmed === '|-' || valueTrimmed === '|+' ||
        valueTrimmed === '>' || valueTrimmed === '>-' || valueTrimmed === '>+') {
      blockScalarKey = key;
      blockScalarFold = valueTrimmed.startsWith('>');
      blockScalarLines = [];
      lastListKey = null;
      continue;
    }

    if (valueTrimmed === '') {
      // Either an empty scalar or the header of a block list on following lines.
      result.data[key] = null;
      lastListKey = key;
      continue;
    }

    lastListKey = null;
    const spanning: SpanningValue = spanningFailed
      ? { kind: 'single' }
      : readSpanningValue(lines, i, rawValue, key);
    if (spanning.kind === 'ok') {
      result.data[key] = spanning.value;
      i = spanning.end;
      continue;
    }
    if (spanning.kind === 'error') {
      result.errors.push(spanning.error);
      spanningFailed = true;
    }
    result.data[key] = parseScalar(rawValue);
    // A plain value with no trailing comment may continue on the next indented lines.
    if (spanning.kind === 'single' && !NOT_PLAIN_START_RE.test(valueTrimmed) &&
        stripTrailingComment(valueTrimmed) === valueTrimmed) {
      plainKey = key;
      plainText = valueTrimmed;
      plainBreaks = 0;
    }
  }

  if (blockScalarKey !== null) flushBlockScalar();

  if (!result.closed) {
    // Unterminated frontmatter — the whole remainder was consumed as fm.
    result.bodyStartLine = lines.length + 1;
  }

  return result;
}

/** Coerce a frontmatter value that may be a list or comma/newline string into a string[]. */
export function asStringList(value: FrontmatterValue): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    // Top-level commas only — `*.{ts,tsx}` is one glob, not two fragments.
    return value.split('\n').flatMap((line) => splitTopLevelCommas(line));
  }
  return [String(value)];
}

// ── Shared finding shapes ─────────────────────────────────────────────────────

/** Fill in the defaults every ai_config finding shares. */
export function aiConfigIssue(issue: Omit<PromptCiIssue, 'severity' | 'category' | 'confidence'> &
  Partial<Pick<PromptCiIssue, 'severity' | 'category' | 'confidence'>>): PromptCiIssue {
  return {
    severity: 'warning',
    category: 'ai_config',
    confidence: 0.8,
    ...issue,
  };
}

/** Per-surface wording for the shared frontmatter-structure findings. */
export type FrontmatterSurface = {
  /** Id segment: findings get ids of the form `ai-config-<idPrefix>-<kind>-<hash>`. */
  idPrefix: string;
  /** Noun opening each finding title, e.g. 'Skill' or 'Cursor rule'. */
  noun: string;
  /** No-frontmatter summary tail: what a valid frontmatter block provides. */
  why: string;
  /** Recommendation for the no-frontmatter finding. */
  recommendation: string;
  /** Title override when the default `<noun> is missing YAML frontmatter` is wrong. */
  noFrontmatterTitle?: string;
  /** A missing block defaults to 'high' — Cursor rules soften it (metadata is optional-ish). */
  noFrontmatterSeverity?: PromptCiIssue['severity'];
  noFrontmatterConfidence?: number;
};

/**
 * The three structural frontmatter findings every frontmatter-bearing surface
 * (skills, subagents, Cursor rules) shares: block missing entirely, block never
 * closed, and parse errors inside the block. When the block is missing the
 * caller should skip its per-surface field checks, keyed off `fm.present` as
 * before — this helper only builds the findings.
 */
export function frontmatterStructureIssues(
  filePath: string,
  content: string,
  fm: Frontmatter,
  surface: FrontmatterSurface,
): PromptCiIssue[] {
  const sid = (kind: string, key: string) =>
    `ai-config-${surface.idPrefix}-${kind}-${shortHash(key)}`;

  if (!fm.present) {
    return [aiConfigIssue({
      id: sid('no-frontmatter', filePath),
      severity: surface.noFrontmatterSeverity ?? 'high',
      title: surface.noFrontmatterTitle ?? `${surface.noun} is missing YAML frontmatter`,
      summary: `${filePath} has no \`---\` frontmatter block. ${surface.why}`,
      filePaths: [filePath],
      locations: [{ filePath, startLine: 1, endLine: 1 }],
      evidence: [`First line: ${content.split(/\r?\n/)[0]?.slice(0, 60) ?? '(empty)'}`],
      // #504: the evidence quotes line 1, so a line added above it changed the fingerprint.
      // Identity is the surface and the file: a file has no frontmatter block once.
      ...lineStableFingerprints()(`ai-config-${surface.idPrefix}-no-frontmatter`, [filePath.replace(/\\/g, '/')], []),
      recommendation: surface.recommendation,
      confidence: surface.noFrontmatterConfidence ?? 0.85,
    })];
  }

  const issues: PromptCiIssue[] = [];

  if (!fm.closed) {
    issues.push(aiConfigIssue({
      id: sid('unterminated', filePath),
      severity: 'high',
      title: `${surface.noun} frontmatter is not closed`,
      summary: `${filePath} opens a \`---\` frontmatter block that is never closed.`,
      filePaths: [filePath],
      locations: [{ filePath, startLine: 1, endLine: 1 }],
      evidence: ['Opening `---` on line 1 has no closing `---`.'],
      recommendation: 'Close the frontmatter block with a `---` line.',
      confidence: 0.9,
    }));
  }

  // #504: each parse error states its frontmatter line ("line 4", "on line 5"). Identity is the
  // surface, the file and the error without those numbers; two errors that then read the same
  // (the same bad line twice) are numbered apart.
  const stableKey = lineStableFingerprints();
  for (const err of fm.errors) {
    // BUG-007: surface a clear, user-facing finding that names the offending
    // key and points at the offending line, rather than a generic "structural
    // problem" anchored to the whole fence. The parser embeds the key (in
    // quotes) and the line number in each error string; lift both out so the
    // title and location are specific. Nested maps are the common trigger —
    // e.g. `tools:` followed by an indented `read: true`.
    const offendingKey = /"([^"]+)"/.exec(err)?.[1];
    const errLine = Number(/\bline (\d+)\b/.exec(err)?.[1]);
    const anchorLine = Number.isInteger(errLine) && errLine > 0
      ? errLine
      : (fm.fenceEndLine > 0 ? fm.fenceEndLine : 1);
    issues.push(aiConfigIssue({
      id: sid('fm-error', `${filePath}|${err}`),
      title: offendingKey
        ? `${surface.noun} frontmatter has an unsupported key "${offendingKey}"`
        : `${surface.noun} frontmatter has a structural problem`,
      summary: `${filePath}: ${err}.`,
      filePaths: [filePath],
      locations: [{ filePath, startLine: anchorLine, endLine: anchorLine }],
      evidence: [err],
      ...stableKey(`ai-config-${surface.idPrefix}-fm-error`, [filePath.replace(/\\/g, '/')], [err.replace(/\bline \d+\b/g, 'line')]),
      recommendation:
        'Fix the frontmatter so it is valid YAML with flat, unique keys. ' +
        'Nested maps are not supported — flatten the offending key or move it into the body.',
      confidence: 0.7,
    }));
  }

  return issues;
}
