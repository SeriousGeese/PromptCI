import * as path from 'node:path';
import { commandContext, directoryTokens, earlierStepDirectives } from './command-context.js';
import type { CommandContext, LineStructure, StepDirective } from './command-context.js';
import { repoMapOf, packageRootOf } from './repo-map.js';
import { isAbsoluteAnywhere } from './repo-tree.js';
import type { RepoTree } from './repo-tree.js';
import { cdTarget } from './linear-readers.js';

/**
 * The directory-context reader (#411): where the text around a line of an
 * instruction file says that line runs. A command can be placed by
 *  - its own line (`cd dir && cmd`, read by the command extractor as its `cwd`);
 *  - an earlier line of its fenced block that changes directory;
 *  - an earlier step of the list it is a step of that says to change directory
 *    ("navigate to the `docs` subdirectory", `` `cd apps/vscode` ``);
 *  - what frames it: its paragraph or list lead-in, the comments above it, its
 *    heading, enclosing list items, a `<details>` summary, a table header;
 *  - the package the instruction file itself sits in.
 *
 * Every source yields candidate directories, never a verdict: a caller confirms a
 * candidate against the repository (that directory defines the script, or holds
 * the file) before it may settle anything, so a stray mention can only silence a
 * finding when the directory it names really is the one that works. Text that
 * says the command runs at the repository root wins over every candidate.
 */

/** Separators in a documented path: `/` everywhere, `\` too where the platform treats it as one. */
const PATH_SEPARATORS = path.sep === '\\' ? /[\\/]/ : /\//;

/**
 * pcic-x1vl: `rel`, a path a command names, joined to `fromDir` (inside the
 * root) one segment at a time; `null` when the path cannot be placed inside
 * the scan root without knowing where the root is. That is:
 * - absolute in any platform's form (`/x`, `C:\x`, `C:x`, `\\host\x`), even
 *   when it happens to point into the root: its verdict would depend on where
 *   the repository is checked out;
 * - computed from the environment (`~/x`, `$HOME/x`, `%APPDATA%\x`, backticks);
 * - climbing above the root at any point, even when a later segment names the
 *   root's own directory again (`../<root name>/x`): resolving it would make
 *   the verdict depend on, and so reveal, the name of the directory the scan
 *   runs in.
 */
export function withinRoot(tree: RepoTree, fromDir: string, rel: string): string | null {
  if (isAbsoluteAnywhere(rel) || /^~|[$`%]/.test(rel)) return null;
  const parts = path.relative(tree.root, fromDir).split(path.sep).filter(Boolean);
  if (parts.includes('..') || path.isAbsolute(parts.join(path.sep))) return null;
  for (const segment of rel.split(PATH_SEPARATORS)) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') parts.push(segment);
    else if (parts.pop() === undefined) return null;
  }
  return path.join(tree.root, ...parts);
}

/**
 * CV6: Resolves a `cd <target>` against the current repo-relative directory so
 * that a `cd apps/web && pnpm test:e2e` line validates `test:e2e` against
 * `apps/web/package.json` rather than the repo-root manifest. Returns the new
 * repo-relative POSIX directory ('.' for root), or `null` when the target
 * escapes the repo or is absolute/home (an unknown location we won't validate).
 */
export function resolveCwd(current: string | null, target: string): string | null {
  if (current === null) return null;
  const cleaned = target.replace(/^['"]|['"]$/g, '').trim();
  // Absolute in any platform's form (`/x`, `C:\x`, drive-relative `C:x`, `\\host\x`)
  // or home: not resolvable to a repo-relative dir (pcic-x1vl: on every platform alike).
  if (!cleaned || isAbsoluteAnywhere(cleaned) || cleaned.startsWith('~')) return null;
  // `cd -`, `cd $DIR`, `cd "$(git rev-parse --show-toplevel)"`, `cd %TEMP%`,
  // `cd <dir>`: computed or placeholder targets name no knowable directory.
  if (/^-|[$`%<>{}*?]/.test(cleaned)) return null;
  const parts: string[] = current === '.' ? [] : current.split('/');
  for (const seg of cleaned.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null; // escapes repo root
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length === 0 ? '.' : parts.join('/');
}

/**
 * Splits a command string on `&&`, `||`, `;`, and newlines, yielding
 * individual segments. This allows a single `run:` block or backtick
 * expression like `pnpm lint && pnpm test` — or `pnpm lint; pnpm bogus`, or
 * `cmd1 || cmd2` — to be validated command-by-command.
 *
 * CV4: previously only `&&`/newline were split, so `;` and `||` joined
 * commands stayed as ONE segment — `pnpm lint; pnpm bogus` read as tool
 * "pnpm", subcommand "lint;" (a false-positive missing-script report on the
 * literal string "lint;"), and the second command was never validated at all.
 */
export function splitOnAmpersand(cmd: string): string[] {
  return cmd
    .split(/&&|\|\||;|\n/)
    .map((s) => unwrapSubshell(s.trim()))
    .filter(Boolean);
}

/** `(cd site` and `npm run dev)`: the parentheses of a subshell belong to the shell, not to a word of the command. */
function unwrapSubshell(segment: string): string {
  let out = segment;
  while (out.startsWith('(')) out = out.slice(1).trim();
  while (out.endsWith(')') && (out.match(/\)/g)?.length ?? 0) > (out.match(/\(/g)?.length ?? 0)) out = out.slice(0, -1).trim();
  return out;
}

/**
 * pcic-1ik0.2: what the earlier lines of the fenced block holding line `line` do to
 * the working directory: whether any `cd`, `pushd` or `popd` came first, and the
 * directory they leave (`null` when it cannot be known). The detector still judges
 * each line from the root (CV6); this only feeds the text-names-a-directory logic
 * and withholds edits.
 */
export function earlierCd(s: LineStructure, line: number): { any: boolean; dir: string | null } {
  const open = s.opener.get(line);
  if (open === undefined) return { any: false, dir: '.' };
  let blocks = BLOCK_CD.get(s);
  if (!blocks) BLOCK_CD.set(s, (blocks = new Map()));
  let at = blocks.get(open);
  // A line above the one last asked about: read the block again from its opening fence.
  if (!at || at.before > line) blocks.set(open, (at = { before: open + 1, any: false, dir: '.' }));
  for (; at.before < line; at.before++) {
    const text = (s.lines[at.before - 1] ?? '').trim().replace(/^\$\s*/, '');
    if (!text || text.startsWith('#')) continue;
    for (const segment of splitOnAmpersand(text)) {
      const change = cdTarget(segment, true);
      if (change !== undefined) {
        at.any = true;
        at.dir = resolveCwd(at.dir, change.trim());
      } else if (/^(?:cd|pushd|popd)$/.test(segment) || segment.startsWith('popd ')) {
        at.any = true;
        at.dir = null;
      }
    }
  }
  return { any: at.any, dir: at.dir };
}

/**
 * #535: how far `earlierCd` has read each fenced block of a document, keyed by the line
 * of its opening fence: `any` and `dir` are what the lines above line `before` leave.
 * The callers ask line after line down a block, so each line is read once per document
 * and not once for every line below it; a fence of thousands of `cd` lines took time
 * quadratic in its length. The answer for a line is the same either way.
 */
const BLOCK_CD = new WeakMap<LineStructure, Map<number, { before: number; any: boolean; dir: string | null }>>();

/**
 * The existing directories among the tokens the text around a command names,
 * as repo-relative POSIX paths: resolved from the repository root and, failing
 * that, from the instruction file's own directory. Whether a named directory
 * defines the script is the caller's check, so a stray mention can only silence
 * a finding when that directory really holds the script.
 */
export function resolveHintDirs(tokens: readonly string[], fileDir: string, tree: RepoTree): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    for (const base of fileDir === '.' ? ['.'] : ['.', fileDir]) {
      const abs = withinRoot(tree, tree.root, base === '.' ? token : `${base}/${token}`);
      if (abs === null) continue;
      const rel = path.relative(tree.root, abs).split(path.sep).join('/');
      if (!rel || seen.has(rel)) continue;
      const found = tree.lookup(abs);
      if (found.state !== 'found' || !found.isDir) continue;
      seen.add(rel);
      dirs.push(rel);
    }
  }
  return dirs;
}

/**
 * #411: where the earlier steps of a procedure leave the reader, as existing directories
 * (none for the repository root or an unknown place). Directives apply in order: a `cd`
 * resolves against where the steps before it left (`cd docs` then `cd ..` is the root
 * again), a prose directive names its directory afresh, and `popd` or a bare `cd` leaves
 * an unknown place.
 */
export function stepDirs(directives: readonly StepDirective[], fileDir: string, tree: RepoTree): string[] {
  let here: string[] | null = ['.'];
  for (const d of directives) {
    if (d.kind === 'leave') here = null;
    else if (d.kind === 'prose') here = resolveHintDirs(d.tokens, fileDir, tree);
    else if (here !== null) {
      const next: string[] = here.map((base: string) => resolveCwd(base, d.target)).filter((dir): dir is string => dir !== null);
      here = next.length > 0 ? next : null;
    }
  }
  if (here === null) return [];
  return resolveHintDirs(here.filter((dir) => dir !== '.'), fileDir, tree);
}

/** Where a candidate directory came from, nearest to the command first. */
export type DirSource = 'file' | 'block-cd' | 'earlier-step' | 'framing';

export type DirectoryContext = {
  /** The text framing the command (caution, explicit root, package-folder phrasing), read on first use. */
  framing(): CommandContext;
  /** What the earlier lines of the command's fenced block do to the working directory. */
  readonly blockCd: { any: boolean; dir: string | null };
  /** The directives the earlier steps of the command's procedure give, in document order. */
  earlierSteps(): readonly StepDirective[];
  /**
   * Existing directories the context points at, without duplicates, in this order:
   * the instruction file's own directory and its package root, the directory an
   * earlier `cd` of the block left, those its earlier steps say to change into, then
   * the directories its framing text names.
   */
  candidates(): readonly { dir: string; source: DirSource }[];
};

/**
 * The directory context of the command `command` at line `line` (1-based) of an
 * instruction file whose repo-relative directory is `fileDir` ('.' = root, or a
 * file outside the root).
 */
export function directoryContext(
  s: LineStructure,
  line: number,
  command: string,
  tree: RepoTree,
  fileDir: string,
): DirectoryContext {
  const namesDirectory = (text: string): boolean => resolveHintDirs(directoryTokens([text]), fileDir, tree).length > 0;
  let framing: CommandContext | undefined;
  const framingOf = (): CommandContext => (framing ??= commandContext(s, line, command, namesDirectory));
  const blockCd = earlierCd(s, line);
  let candidates: { dir: string; source: DirSource }[] | undefined;
  let steps: StepDirective[] | undefined;
  const stepsOf = (): StepDirective[] => (steps ??= earlierStepDirectives(s, line));
  return {
    framing: framingOf,
    blockCd,
    earlierSteps: stepsOf,
    candidates() {
      if (candidates) return candidates;
      const out: { dir: string; source: DirSource }[] = [];
      const seen = new Set<string>();
      const add = (dirs: readonly string[], source: DirSource): void => {
        for (const dir of dirs) {
          if (seen.has(dir)) continue;
          seen.add(dir);
          out.push({ dir, source });
        }
      };
      // A nested instruction file (`packages/x/AGENTS.md`) documents the package
      // it sits in, so its own directory places a script as a named one would,
      // the way the `make` check reads the Makefile beside it.
      // #378: so does the package it sits deeper inside (`<pkg>/tests/x/AGENTS.md`):
      // the nearest directory above it with a package.json, below the root.
      if (fileDir !== '.') {
        const root = packageRootOf(repoMapOf(tree), fileDir, ['package.json']);
        add(root === '.' ? [fileDir] : [fileDir, root], 'file');
      }
      if (blockCd.dir !== null && blockCd.dir !== '.') add(resolveHintDirs([blockCd.dir], fileDir, tree), 'block-cd');
      add(stepDirs(stepsOf(), fileDir, tree), 'earlier-step');
      add(resolveHintDirs(directoryTokens(framingOf().text), fileDir, tree), 'framing');
      return (candidates = out);
    },
  };
}
