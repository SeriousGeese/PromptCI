import fg from 'fast-glob';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { FileType, InstructionFile, InstructionSection, ScanInput } from './types.js';
import { scanFencedLines } from './markdown-fences.js';
import { isWithinRoot, realPath, realPathWithinRoot } from './path-containment.js';
import { RepoTree } from './repo-tree.js';
import { hasExactCase } from './exact-case.js';
import type { ListingCache } from './exact-case.js';
import type { GitSymlinkOracle } from './git-symlinks.js';
import { linkStubTarget } from './git-symlinks.js';
import {
  SCAN_IGNORE_DIRS,
  defaultInstructionPatterns,
  MAX_FILE_SIZE,
  BINARY_CHECK_BYTES,
  ROO_MODE_SLUG,
  NESTED_MEMORY_PATTERNS,
  NESTED_MEMORY_IGNORE_GLOBS,
} from './discovery.js';
import { withoutEdgeDashes } from './linear-readers.js';

// 'worktrees'/'.worktrees' covers git worktree checkouts nested anywhere in the
// tree (e.g. Claude Code's .claude/worktrees/<name>/, or a top-level worktrees/
// dir used by other agent tooling) — these are full copies of the repo and
// would otherwise be scanned as duplicate instruction-file trees.
//
// NOTE: docs/**/*.md is intentionally excluded from the default patterns —
// docs directories typically contain project documentation (QA reports,
// plans, guides) that are not AI instruction files and cause false positive
// context-bloat and conflict findings. The patterns themselves live in
// discovery.ts (`DEFAULT_INSTRUCTION_PATTERNS`), the one place scanner.ts and
// a filesystem-free consumer (`selectScanPaths`) both read them from.
const IGNORE_DIRS = SCAN_IGNORE_DIRS;

// Re-exported so ai_config discovery (ai-config.ts) and the many other
// importers of `MAX_FILE_SIZE`/`BINARY_CHECK_BYTES` from this module keep
// their import path; the values themselves live in discovery.ts, the one
// place scanner.ts and the filesystem-free `selectScanPaths` both read them
// from — one definition of "scannable file".
export { MAX_FILE_SIZE, BINARY_CHECK_BYTES };

const PERSONA_ROOT_PATHS: ReadonlySet<string> = new Set(['/SOUL.md', '/USER.md', '/TOOLS.md']);
/** Roo Code rule files: `.roo/rules/`, `.roo/rules-<mode>/`, `.roorules` and `.roorules-<mode>`, at the root. */
const ROO_RULES_RE = new RegExp(`^/(?:\\.roo/rules(?:-[^/]+)?/|\\.roorules(?:-${ROO_MODE_SLUG})?$)`);

const COPILOT_TASK_FILE_RE =
  /^\/\.github\/(?:prompts\/(?:[^/]+\/)*[^/]+\.prompt\.md|chatmodes\/[^/]+\.chatmode\.md|agents\/[^/]+\.agent\.md)$/;

/** #278: a Copilot prompt file, custom chat mode or custom agent, by its leading-slash root-relative path. */
export function isCopilotTaskFile(norm: string): boolean {
  return COPILOT_TASK_FILE_RE.test(norm);
}

/**
 * Top-level directories an earlier release already discovered every `.md` in,
 * typed by directory ('prompt'). A GEMINI.md under one keeps that type.
 */
const PROMPT_DIRS: ReadonlySet<string> = new Set(['ai', 'ai-instructions', 'prompts', 'system-prompts']);

/**
 * #277: a subdirectory GEMINI.md Gemini CLI loads (`apps/web/GEMINI.md`), as the
 * nested memory walk finds it: not under a dot-directory, and not under a prompt
 * directory where an earlier release already read (and typed) it.
 */
function isNestedGeminiMemory(norm: string): boolean {
  if (!norm.endsWith('/GEMINI.md')) return false;
  const dirs = norm.split('/').slice(1, -1);
  return dirs.length > 0 && !dirs.some((d) => d.startsWith('.')) && !PROMPT_DIRS.has(dirs[0]!);
}

// Takes the repo-root-relative path (not the absolute path): classification must
// depend only on where a file sits INSIDE the scanned repo. Using the absolute
// path let the checkout location leak in — a repo checked out under an external
// `.../.claude/worktrees/<branch>/` path (e.g. a Claude Code worktree) made every
// scanned file match `/.claude/` and get classified 'claude', producing bogus
// findings like "No behavioral guidance in CLAUDE.md" against README.md.
//
// A root-relative path has no leading slash (e.g. `.claude/foo.md`), so normalise
// to a leading-slash, forward-slash form before the directory-substring checks.
export function deriveFileType(relPath: string): FileType {
  const norm = '/' + relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const base = norm.slice(norm.lastIndexOf('/') + 1);

  // pcic-k1t3.10: one tool's rule directories, anchored at the root like they
  // are discovered, and typed before the AGENTS.md basename rule below: Junie's
  // `.junie/AGENTS.md` is Junie's own guidelines file (read instead of the root
  // AGENTS.md), and an AGENTS.md inside `.roo/rules-<mode>/` is a Roo Code mode
  // rule, not a directory's AGENTS.md. None of these paths was discovered by
  // default before, so no file an earlier release scanned changes type.
  if (norm.startsWith('/.junie/')) return 'junie';
  if (norm.startsWith('/.kiro/steering/')) return 'kiro';
  if (ROO_RULES_RE.test(norm)) return 'roo';
  if (norm.startsWith('/.amazonq/rules/')) return 'amazonq';
  // Devin Local (Windsurf) rule files.
  if (norm.startsWith('/.windsurf/rules/') || norm.startsWith('/.devin/rules/') || norm === '/.devin/global_rules.md') {
    return 'windsurf';
  }
  // Codex reads AGENTS.override.md in place of AGENTS.md in the same directory;
  // a root AGENT.md is read as always-on rules by Devin Local and Roo Code.
  if (base === 'AGENTS.md' || base === 'AGENTS.override.md' || norm === '/AGENT.md') return 'agents';
  if (base === '.cursorrules' || norm.includes('/.cursor/rules/')) return 'cursor';
  // BUG-19: `.windsurfrules` is in DEFAULT_PATTERNS above, so it was always read
  // and counted toward context-bloat totals — but with no branch here it fell
  // through to 'unknown', which every filetype-gated detector's allowlist omits.
  // The file was scanned and then silently ignored by ~6 detectors.
  if (base === '.windsurfrules') return 'windsurf';
  // Copilot loads path-specific files only when the name ends `.instructions.md`
  // (GitHub Docs); a plain .md there is not a live Copilot instruction file, so
  // it falls through to the generic types below instead of being scored as one.
  if (base === 'copilot-instructions.md' || (norm.includes('/.github/instructions/') && base.endsWith('.instructions.md'))) return 'copilot';
  // #278: Copilot prompt files, chat modes and custom agents load when invoked or
  // selected: task prompts, like a Claude Code slash command.
  if (isCopilotTaskFile(norm)) return 'command';
  // Gemini/Cline/persona files are matched anchored at the scan ROOT (`norm` is
  // leading-slash root-relative), never by basename or directory substring.
  // That is what they are discovered as, and it guarantees no file an earlier
  // release already discovered changes type: `.claude/skills/x/GEMINI.md` stays
  // an on-demand 'skill', `prompts/USER.md` stays 'prompt'.
  if (norm === '/GEMINI.md' || isNestedGeminiMemory(norm)) return 'gemini';
  if (norm === '/.clinerules' || norm.startsWith('/.clinerules/')) return 'cline';
  if (PERSONA_ROOT_PATHS.has(norm)) return 'persona';
  // Load-on-demand Claude Code config surfaces. Classified before the generic
  // '/.claude/' → 'claude' rule below so a skill's SKILL.md and its reference
  // files (and every agent definition) are treated as on-demand, not as
  // always-loaded prose — the ai_config detectors audit them structurally.
  if (norm.includes('/.claude/agents/')) return 'agent';
  if (norm.includes('/.claude/skills/')) return 'skill';
  // #270: of the rest of `.claude/`, only memory files (CLAUDE.md, CLAUDE.local.md,
  // `.claude/CLAUDE.md`) and `.claude/rules/` are loaded by Claude Code on its own.
  // A custom slash command's body is loaded when the command is invoked and an
  // output style's when it is selected ('command'): task prompts, not the rulebook.
  // Anything else there (plans, notes) is a document no agent loads unless a memory
  // file imports it ('docs'). Before #270 all of these were 'claude' and counted as
  // context every turn.
  if (base === 'CLAUDE.md' || base === 'CLAUDE.local.md' || norm.includes('/.claude/rules/')) return 'claude';
  if (norm.includes('/.claude/commands/') || norm.includes('/.claude/output-styles/')) return 'command';
  if (norm.includes('/.claude/')) return 'docs';
  if (base === 'README.md') return 'readme';
  if (norm.includes('/docs/') && base.endsWith('.md')) return 'docs';
  if ((norm.includes('/ai/') || norm.includes('/prompts/')) && base.endsWith('.md')) return 'prompt';
  return 'unknown';
}

function slugify(text: string): string {
  return withoutEdgeDashes(
    text
      .toLowerCase()
      .replace(/[^\w\s-]/g, '')
      .replace(/[\s_]+/g, '-'),
  );
}

// `content.split('\n')` produces a phantom trailing empty element whenever the
// file ends with a newline (the common case). Drop it so line counts/endLine
// values refer to real lines, not one past EOF.
function splitLines(content: string): string[] {
  const rawLines = content.split('\n');
  if (content.length > 0 && content.endsWith('\n')) {
    rawLines.pop();
  }
  return rawLines;
}

/**
 * Splits markdown into heading-delimited sections.
 *
 * Exported because context-optimizer previously carried a forked copy with a
 * naive fence toggle (any ``` line flipped the flag, so ~~~ fences and longer
 * ``` runs desynchronised it) — and that copy decided which sections get moved
 * out of a user's instruction files.
 */
export function parseSections(
  content: string,
  filePath: string,
  relativePath?: string,
): InstructionSection[] {
  const lines = splitLines(content);
  const sections: InstructionSection[] = [];

  let currentHeading: string | undefined = undefined;
  let currentStartLine = 1;
  let currentLines: string[] = [];

  const flush = (endLine: number) => {
    const text = currentLines.join('\n');
    const id = currentHeading !== undefined ? slugify(currentHeading) : `${filePath}:0`;
    sections.push({
      id,
      filePath,
      ...(relativePath !== undefined ? { relativePath } : {}),
      heading: currentHeading,
      startLine: currentStartLine,
      endLine,
      text,
      normalizedText: text.toLowerCase().trim(),
    });
  };

  // Fenced lines are kept in the section text but never read as headings —
  // otherwise a bash comment (`# text`) inside a code block splits the section.
  const fenceLines = scanFencedLines(content);

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const line = lines[i] ?? '';

    if (fenceLines[i]?.inFence) {
      currentLines.push(line);
      continue;
    }

    const headingMatch = /^ {0,3}(#{1,3})\s+(.+)/.exec(line);

    if (headingMatch) {
      if (currentLines.length > 0 || currentHeading !== undefined) {
        flush(lineNum - 1);
      }
      currentHeading = headingMatch[2].trim();
      currentStartLine = lineNum;
      currentLines = [line];
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.length > 0 || currentHeading !== undefined) {
    flush(lines.length);
  }

  return sections;
}

export function isBinary(buffer: Buffer): boolean {
  const end = Math.min(buffer.length, BINARY_CHECK_BYTES);
  for (let i = 0; i < end; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

/**
 * discovery.ts's `DEFAULT_INSTRUCTION_PATTERNS`, minus the `.clinerules/`
 * directory globs unless `.clinerules` really is a directory. fast-glob
 * scandirs `.clinerules` to expand them, and a FILE of that name (Cline's
 * single-file form) makes it throw ENOTDIR — which scanFiles' catch turned
 * into an empty scan of the WHOLE repo. `suppressErrors` now contains that
 * too; dropping the globs keeps the default scan from relying on it.
 */
function defaultPatterns(tree: RepoTree): string[] {
  // pcic-e6xa: `.clinerules` is a fixed name, but whether it is a FILE or a
  // DIRECTORY changes what the scan reads — so it is asked through the tree,
  // which never follows a link out of the root and lets a caller's inventory
  // answer when the repository is not on disk (pcic-csf).
  // pcic-k1t3.10: `.roorules-<mode>` files are added by name from the root
  // listing rather than as a root-level glob (see discovery.ts).
  const root = tree.entries('.');
  const rootNames = typeof root === 'string' ? [] : [...root.keys()];
  return [...defaultInstructionPatterns(tree.isDir('.clinerules'), rootNames)];
}

/**
 * What {@link scanFilesWithAliases} found: `files` holds each distinct file's
 * content exactly once; `aliases` holds the extra symlinked names that resolve
 * to a file already in `files` (each carries `aliasOf`).
 */
export type ScanFilesResult = {
  files: InstructionFile[];
  aliases: InstructionFile[];
  /**
   * Root-relative paths the scan selected and was refused when it opened them (permission
   * denied), sorted. Absent when there is none. Their text is in no finding, so a caller that
   * compares two trees cannot tell such a file from one that holds nothing (#624).
   */
  unreadable?: string[];
};

/** The canonical real path, or null when it does not exist. Kept apart from `realPath` (used only to group names). */
function resolveReal(p: string): string | null {
  try {
    return fsSync.realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * Read one instruction file.
 *
 * Threat model: the scanner runs on checkouts it does not trust (a fork's PR in
 * CI), where the committer controls every symlink in the tree. A link must never
 * make the scanner read a file outside the repo. So the path is resolved to its
 * real path ONCE, that real path is checked against the repo root, and the file
 * is then opened by the REAL path (never the link) with O_NOFOLLOW where the OS
 * has it, and stat'ed and read from that one handle. A link swapped in after the
 * check cannot redirect the read. What remains is a race against a writer that
 * can already modify the working tree during the scan, which is outside this
 * guard's scope.
 */
async function readInstructionFile(
  repoRoot: string,
  realRoot: string,
  absPath: string,
  typeRelPath: string,
  denied?: string[],
): Promise<InstructionFile | undefined> {
  const real = resolveReal(absPath);
  if (real === null || !isWithinRoot(realRoot, real)) return undefined;

  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    const noFollow = (fsSync.constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
    handle = await fs.open(real, fsSync.constants.O_RDONLY | noFollow);
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    if (stat.size > MAX_FILE_SIZE) return undefined;

    const buffer = await handle.readFile();
    if (isBinary(buffer)) return undefined;

    const content = buffer.toString('utf-8');
    // Root-relative, forward slashes: the location-independent form finding
    // ids hash (finding-id.ts), identical on every OS and checkout path.
    const relativePath = path.relative(repoRoot, absPath).replace(/\\/g, '/');
    // #411: a link scanned under its own name keeps where its text really lives.
    const realRelativePath = path.relative(realRoot, real).replace(/\\/g, '/');
    const sections = parseSections(content, absPath, relativePath);
    const lineCount = splitLines(content).length;
    const charCount = content.length;

    return {
      path: absPath,
      relativePath,
      ...(realRelativePath !== relativePath ? { realRelativePath } : {}),
      fileType: deriveFileType(typeRelPath),
      content,
      sections,
      lineCount,
      charCount,
      estimatedTokens: Math.round(charCount / 4),
    };
  } catch (err) {
    // skip unreadable files, and say which ones the system refused: EACCES, or EPERM on Windows
    const code = (err as { code?: unknown } | null)?.code;
    if (code === 'EACCES' || code === 'EPERM') denied?.push(path.relative(repoRoot, absPath).replace(/\\/g, '/'));
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

type GlobEntry = { path: string; dirent: { isFile(): boolean; isSymbolicLink(): boolean } };

/**
 * Longest trimmed content (characters) of a file that stands in for a symlink.
 * A path longer than this is not a link target anyone wrote by hand (MAX_PATH).
 */
const MAX_TEXT_SYMLINK_CHARS = 260;
/** A chain of text symlinks followed to the real file (`A -> B -> C`); longer chains are left as plain files. */
const MAX_TEXT_SYMLINK_HOPS = 8;

/**
 * The repo-relative path a "text symlink" points to, or undefined when the file
 * is not one. A checkout without link support (Windows without `core.symlinks`)
 * materializes a committed symlink as a small regular file whose whole content
 * is the link's target path (`CLAUDE.md` containing `AGENTS.md`). Such a file is
 * recognised only when ALL of these hold, so a genuine short instruction file is
 * never mistaken for one:
 *  - its trimmed content is a single line of at most {@link MAX_TEXT_SYMLINK_CHARS} characters;
 *  - that line is a relative path (no absolute or drive prefix, no backslashes, no `..` out of the repo);
 *  - the path, resolved relative to the link's own directory exactly as git stores a link
 *    target (`../AGENTS.md` from `docs/CLAUDE.md`, `./AGENTS.md` from the root), is EXACTLY the
 *    repo-relative path of another discovered file;
 *  - the repository itself says the file is a symlink (see git-symlinks.ts): its index entry has
 *    mode 120000 in an index that could be read in full; nothing else makes it one.
 *    A hand-written one-line pointer file in a repository that tracks it as a regular file
 *    stays a real file.
 */
function textSymlinkTarget(
  file: InstructionFile,
  discovered: ReadonlyMap<string, InstructionFile>,
  oracle: GitSymlinkOracle,
): string | undefined {
  const rel = file.relativePath;
  if (rel === undefined || file.charCount > MAX_TEXT_SYMLINK_CHARS + 16) return undefined;
  const text = file.content.replace(/^\u{FEFF}/u, '').trim();
  if (text === '' || text.length > MAX_TEXT_SYMLINK_CHARS || /[\r\n]/.test(text)) return undefined;
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text) || text.includes('\\')) return undefined;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), text));
  if (target === '..' || target.startsWith('../') || target === rel || !discovered.has(target)) return undefined;
  return oracle.isSymlink(rel) ? target : undefined;
}

/** `{ realRelativePath }` when the text's own file is not the name it is listed under. */
function realPathOf(real: string | undefined, listed: string | undefined): { realRelativePath?: string } {
  return real !== undefined && real !== listed ? { realRelativePath: real } : {};
}

/** `link` as an alias of `real`: the real content and sections (parsed under the link's own path), the link's name and type. */
function aliasOfReal(link: InstructionFile, real: InstructionFile): InstructionFile {
  return {
    ...real,
    path: link.path,
    relativePath: link.relativePath,
    fileType: link.fileType,
    sections: parseSections(real.content, link.path, link.relativePath),
    aliasOf: real.relativePath,
    ...realPathOf(real.realRelativePath ?? real.relativePath, link.relativePath),
  };
}

/**
 * Make the text symlinks among `files` aliases of the file they name, so a
 * Windows checkout without link support scans like the Linux one: the real file
 * is scanned once, the link name is an alias carrying the real content (so tool-
 * specific checks run for it under its own type) and is listed with zeroed counts.
 * Chains (`A -> B -> C`) resolve to the final real file; a cycle, an over-long chain
 * or a target that is not a discovered file leaves the file as it was. Aliases that
 * pointed at a file which turned out to be a link are re-pointed at the real one.
 */
export function foldTextSymlinks(files: InstructionFile[], aliases: InstructionFile[], oracle: GitSymlinkOracle): ScanFilesResult {
  const byRelativePath = new Map<string, InstructionFile>();
  for (const file of files) if (file.relativePath !== undefined) byRelativePath.set(file.relativePath, file);

  const links = new Map<string, string>();
  for (const file of files) {
    const target = textSymlinkTarget(file, byRelativePath, oracle);
    if (target !== undefined) links.set(file.relativePath!, target);
  }
  if (links.size === 0) return { files, aliases };

  // Follow each link to its real file: at most MAX_TEXT_SYMLINK_HOPS links in a row.
  const real = new Map<string, InstructionFile>();
  for (const rel of links.keys()) {
    let current = links.get(rel)!;
    let hops = 1;
    while (links.has(current) && hops < MAX_TEXT_SYMLINK_HOPS) {
      current = links.get(current)!;
      hops++;
    }
    if (!links.has(current)) real.set(rel, byRelativePath.get(current)!);
  }
  if (real.size === 0) return { files, aliases };

  const folded = files.filter((file) => file.relativePath === undefined || !real.has(file.relativePath));
  // An alias that pointed at a file which turned out to be a link now stands for the real file: rebuilt in full, never left with the stub's text.
  const out = aliases.map((alias) => {
    const target = alias.aliasOf === undefined ? undefined : real.get(alias.aliasOf);
    return target === undefined ? alias : aliasOfReal(alias, target);
  });
  for (const [rel, target] of real) out.push(aliasOfReal(byRelativePath.get(rel)!, target));
  return { files: folded, aliases: out };
}

/** `file` with `content` read in its place, every derived field rebuilt. */
export function withContent(file: InstructionFile, content: string): InstructionFile {
  return {
    ...file,
    content,
    sections: parseSections(content, file.path, file.relativePath),
    lineCount: splitLines(content).length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

/** True when the first {@link BINARY_CHECK_BYTES} of decoded text hold a NUL: at least as many raw bytes as {@link isBinary} reads. */
export function isBinaryText(content: string): boolean {
  return content.slice(0, BINARY_CHECK_BYTES).includes('\0');
}

/**
 * #410: a link stub {@link foldTextSymlinks} could not fold, because its target
 * is not a discovered file, reads as a link does on a checkout with link
 * support:
 *  - the first stub (by path) to an in-repository file gets that file's text,
 *    scanned under the link's name, as readInstructionFile does for a real link;
 *  - a further stub to the same file is an alias of the first, as two real
 *    links to one file are (grouped by real path in scanFilesWithAliases);
 *  - an alias that stood for a re-read stub is rebuilt with the new text.
 * A stub that dangles, names a directory, cycles, leaves the repository or
 * reaches a discovered file (the fold declined it: a chain over
 * MAX_TEXT_SYMLINK_HOPS) is left as it was: dropping a file on the index's word alone is the riskier
 * error. Only a file git records as a link (mode 120000) is a stub; a
 * hand-written one-line file stays a file. A hosted scan from an inventory has
 * no index, so it has no stubs either.
 */
export function readUnfoldedStubs(result: ScanFilesResult, tree: RepoTree): ScanFilesResult {
  const oracle = tree.gitSymlinks();
  const isStub = (file: InstructionFile) =>
    file.relativePath !== undefined && file.charCount <= MAX_TEXT_SYMLINK_CHARS + 16 &&
    linkStubTarget(file.content) !== undefined && oracle.isSymlink(file.relativePath);
  const stubs = result.files.filter(isStub);
  if (stubs.length === 0) return result;
  const stubSet = new Set(stubs);
  const files = result.files.filter((f) => !stubSet.has(f));
  const aliases = [...result.aliases];
  // Resolved target (absolute, as the tree resolves it) -> the file that stands for it.
  const byTarget = new Map<string, InstructionFile>();
  const discovered = new Set(files.flatMap((f) => (f.relativePath !== undefined ? [path.resolve(tree.root, f.relativePath)] : [])));
  const replaced = new Map<string, InstructionFile>();
  for (const stub of [...stubs].sort((x, y) => x.relativePath!.localeCompare(y.relativePath!))) {
    const rel = stub.relativePath!;
    const found = tree.lookup(rel, { followLinkedFile: true });
    const target = found.state === 'found' && !found.isDir && !discovered.has(found.path) ? found.path : undefined;
    const held = target !== undefined ? byTarget.get(target) : undefined;
    if (held) {
      aliases.push(aliasOfReal(stub, held));
      replaced.set(rel, held);
      continue;
    }
    const read = target !== undefined ? tree.readText(rel, { maxBytes: MAX_FILE_SIZE }) : undefined;
    if (read?.state === 'found' && !isBinaryText(read.content)) {
      const real = path.relative(tree.root, target!).split(path.sep).join('/');
      const file = { ...withContent(stub, read.content), ...realPathOf(real, rel) };
      files.push(file);
      byTarget.set(target!, file);
      replaced.set(rel, file);
    } else {
      files.push(stub);
    }
  }
  return {
    files,
    aliases: aliases.map((alias) => {
      const real = alias.aliasOf !== undefined ? replaced.get(alias.aliasOf) : undefined;
      return real ? aliasOfReal(alias, real) : alias;
    }),
  };
}

/**
 * Discover and read instruction files, plus the symlinked names that point at
 * them.
 *
 * fast-glob with `followSymbolicLinks: false` never lists a symlinked FILE as
 * a file (its dirent is a symlink), so `CLAUDE.md -> AGENTS.md` — a very common
 * way to share one rule set between tools — used to be skipped entirely. Names
 * are grouped by REAL path, so the same content is scanned once whether it is
 * reached through a symlinked file or a linked directory
 * (`.clinerules -> .cursor/rules`):
 *
 *  - A name whose real path leaves the repo is skipped (never read).
 *  - A name that resolves to a file already discovered is an ALIAS: it is
 *    returned in `aliases` (with `aliasOf` naming the canonical file) and its
 *    content is NOT scanned a second time, so findings are not double-counted
 *    and a file is never reported as a duplicate of its own symlink. The
 *    canonical name is the one that reaches the file without crossing a symlink.
 *  - A link whose target was not discovered (an in-repo file outside the
 *    patterns, or excluded) is scanned under the LINK's path and typed by the
 *    link's name. Several links to the same such target: the first (by path)
 *    is scanned, the rest are aliases of it.
 *  - A small regular file that is nothing but the repo-relative path of another
 *    discovered file (`CLAUDE.md` containing `AGENTS.md`) is how a checkout without
 *    symlink support (Windows without `core.symlinks`) materializes a link; it is
 *    folded into an alias of that file, so both platforms scan the same repo alike
 *    (see {@link foldTextSymlinks}).
 */
export async function scanFilesWithAliases(input: ScanInput, tree?: RepoTree): Promise<ScanFilesResult> {
  const repoRoot = path.resolve(input.repoPath);
  const realRoot = resolveReal(repoRoot) ?? repoRoot;
  // The scan's tree when the caller has one (buildRepoContext); otherwise a
  // plain one over this root, carrying any inventory the input named.
  const repoTree = tree ?? new RepoTree(repoRoot, {
    ...(input.knownPaths !== undefined ? { knownPaths: input.knownPaths } : {}),
    ...(input.knownPathsComplete !== undefined ? { knownPathsComplete: input.knownPathsComplete } : {}),
  });
  const patterns = (input.include && input.include.length > 0)
    ? input.include
    : defaultPatterns(repoTree);
  const ignorePatterns = [
    ...IGNORE_DIRS.map((d) => `**/${d}/**`),
    ...(input.exclude ?? []),
  ];

  let entries: GlobEntry[];
  try {
    entries = await fg(patterns, {
      cwd: repoRoot,
      ignore: ignorePatterns,
      dot: true,
      absolute: false,
      // `onlyFiles: false` + `objectMode` so symlinked entries are listed;
      // regular files and links are told apart by dirent below.
      onlyFiles: false,
      objectMode: true,
      followSymbolicLinks: false,
      // Skip unreadable entries instead of failing the whole glob: an explicit
      // `include: [".clinerules/**"]` with a `.clinerules` FILE (ENOTDIR), or
      // one permission-denied directory, used to empty the entire scan via the
      // catch below.
      suppressErrors: true,
    });
  } catch {
    return { files: [], aliases: [] };
  }

  // #277: memory files below the root, in a second walk with its own extra
  // ignores (fixtures, vendored trees, templates, skill bundles, dot-directories) so those
  // ignores never drop a file the default patterns above discover.
  if (!(input.include && input.include.length > 0)) {
    let nested: GlobEntry[];
    try {
      nested = await fg([...NESTED_MEMORY_PATTERNS], {
        cwd: repoRoot,
        ignore: [...ignorePatterns, ...NESTED_MEMORY_IGNORE_GLOBS],
        dot: true,
        absolute: false,
        onlyFiles: false,
        objectMode: true,
        followSymbolicLinks: false,
        suppressErrors: true,
      });
    } catch {
      nested = [];
    }
    const seen = new Set(entries.map((e) => e.path));
    for (const e of nested) if (!seen.has(e.path)) entries.push(e);
  }

  const fileRels: string[] = [];
  const linkRels: string[] = [];
  // #389: a fixed name (`TOOLS.md`) matched only with the case the directory
  // records, so a lowercase `tools.md` is not read as the persona file on a
  // case-insensitive filesystem, exactly as a Linux checkout behaves.
  const listings: ListingCache = new Map();
  for (const entry of entries) {
    if (!hasExactCase(repoRoot, entry.path, listings)) continue;
    if (entry.dirent.isSymbolicLink()) linkRels.push(entry.path);
    else if (entry.dirent.isFile()) fileRels.push(entry.path);
  }
  linkRels.sort();

  const files: InstructionFile[] = [];
  const aliases: InstructionFile[] = [];
  const denied: string[] = [];
  // Real path -> the file whose content represents it.
  const canonicalByReal = new Map<string, InstructionFile>();

  // Path traversal guard: skip anything a glob result resolves outside the
  // root — lexically, or through a symlink. With `followSymbolicLinks: false`
  // fast-glob never descends into a linked directory, but it does START its
  // walk at a pattern's base directory even when that directory is a link
  // (`.cursor/rules -> /elsewhere`), and every file below it would then be
  // read through.
  const regular: Array<{ relPath: string; absPath: string; real: string | null; direct: boolean }> = [];
  for (const relPath of fileRels) {
    const absPath = path.resolve(repoRoot, relPath);
    if (!isWithinRoot(repoRoot, absPath) || !realPathWithinRoot(repoRoot, absPath)) continue;
    const real = realPath(absPath);
    // "Direct": reaches the file without crossing a symlink, so it is the natural canonical name
    // when a linked directory makes the same file visible under two paths.
    regular.push({ relPath, absPath, real, direct: real !== null && real === path.join(realRoot, relPath) });
  }
  regular.sort((a, b) => Number(b.direct) - Number(a.direct) || a.relPath.localeCompare(b.relPath));

  for (const { relPath, absPath, real } of regular) {
    const file = await readInstructionFile(repoRoot, realRoot, absPath, relPath, denied);
    if (!file) continue;
    const canonical = real !== null ? canonicalByReal.get(real) : undefined;
    if (canonical) {
      aliases.push({ ...file, aliasOf: canonical.relativePath });
      continue;
    }
    files.push(file);
    if (real !== null) canonicalByReal.set(real, file);
  }

  for (const relPath of linkRels) {
    const absPath = path.resolve(repoRoot, relPath);
    // Out-of-repo targets are skipped. A dangling link has nothing to read
    // (readInstructionFile fails on it) and a link to a directory is not a file.
    if (!isWithinRoot(repoRoot, absPath) || !realPathWithinRoot(repoRoot, absPath)) continue;

    const file = await readInstructionFile(repoRoot, realRoot, absPath, relPath, denied);
    if (!file) continue;
    const real = realPath(absPath);
    const canonical = real !== null ? canonicalByReal.get(real) : undefined;
    if (canonical) {
      aliases.push({ ...file, aliasOf: canonical.relativePath });
      continue;
    }
    files.push(file);
    if (real !== null) canonicalByReal.set(real, file);
  }

  const linked = readUnfoldedStubs(foldTextSymlinks(files, aliases, repoTree.gitSymlinks()), repoTree);
  linked.files.sort((a, b) => a.path.localeCompare(b.path));
  linked.aliases.sort((a, b) => a.path.localeCompare(b.path));
  if (denied.length === 0) return linked;
  // By code unit, so the order is the same under every locale.
  return { ...linked, unreadable: [...new Set(denied)].sort() };
}

/**
 * The files of {@link scanFilesWithAliases}, without the symlinked names. Each text is there once,
 * under the name that crosses no link, so for `AGENTS.md -> CLAUDE.md` the result holds only
 * `CLAUDE.md`. Anything that asks which agent loads a file needs the names too: a load model built
 * from this result alone has no file for Codex there. Use `scanFilesWithAliases` for that.
 */
export async function scanFiles(input: ScanInput): Promise<InstructionFile[]> {
  return (await scanFilesWithAliases(input)).files;
}
