import * as path from 'node:path';
import * as crypto from 'node:crypto';
import type { RepoContext } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { fencedBlocks, scanFencedLines } from './markdown-fences.js';
import { fileIdPath } from './finding-id.js';
import { lineStableFingerprints } from './baseline.js';
import { anyWorkspaceHasScript, hasScript, isKnownBinary, selectWorkspaces } from './workspace-manifests.js';
import { RepoTree, incompleteCheckIssue, treeFor } from './repo-tree.js';
import { closestUniqueMatch, isMechanicalRename } from './close-match.js';
import { htmlCommentLines } from './sample-text.js';
import {
  PACKAGE_MANIFESTS, dirsWith, hasTarget, npmScripts, packageRootOf, readNpmManifest, repoMapOf, targetsIn, workspaceMembership,
} from './repo-map.js';
import type { RepoMap, TargetKind, TargetSet } from './repo-map.js';
import { lineStructure } from './command-context.js';
import type { CommandContext } from './command-context.js';
import { directoryContext, resolveCwd, splitOnAmpersand, withinRoot } from './dir-context.js';
import type { Lookup, UncheckedRef } from './repo-tree.js';
import { createGitIgnoreChecker } from './gitignore.js';
import type { IgnoreVerdict } from './gitignore.js';
import { hasTemplateSegment } from './reference-context.js';
import { UNSCORED_TAG } from './health-score.js';
import { ciRuns, identifyTaskInSegment } from './ci-alignment.js';
import { placedPackageManagerHits } from './package-manager-hits.js';
import type { CiRun, CommonTask } from './ci-alignment.js';
import { PACKAGE_MANAGER_BUILTINS_TABLE } from './data-tables.js';
import { sentenceRoles } from './sentence-roles.js';

/**
 * Command Validity Detector
 *
 * Validates shell commands documented in instruction files without executing
 * them.  Checks that referenced scripts, files, and package.json script names
 * actually exist in the repository.
 *
 * Scope:
 *  - Commands extracted from fenced code blocks (```bash / ```sh / …)
 *  - Inline backtick commands
 *  - Prose patterns like "run pnpm test"
 *  - Multi-command lines joined with && are split and each segment validated
 *
 * Every path a command names is looked up through RepoTree (pcic-x1vl, the
 * dead-reference containment of pcic-xhzb): inside the scan root only, with
 * exact case. A path that leaves the root is not checked, and a directory that
 * cannot be listed leaves its commands unchecked and named in one "check
 * incomplete" warning instead of reported as missing.
 *
 * Findings are heuristic — cautious wording is intentional.
 */

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * pcic-1ik0.2: why a script rewrite must NOT be applied unseen, as a clause that
 * completes "it may be what was meant, but ...": `undefined` only when every
 * condition for an unattended edit holds. An edit lands without a person looking,
 * on a repository that is not ours: a missed fix costs nothing, a wrong one lands
 * in a stranger's repo. Heuristics over prose do not converge, so the rule is
 * default-deny and structural first:
 *  - RULE 1: the repository is a single package (see {@link singlePackageRepo}), so
 *    there is exactly one manifest the command can mean, whatever the prose says;
 *    and the closest name is in that root manifest;
 *  - RULE 2: nothing cautionary or negating frames the command, in a deliberately
 *    wide scope (the whole heading chain, block, paragraph, enclosing list items,
 *    table, blockquote and `<details>` summary, and a trailing comment);
 *  - the command is not in a comment or an indented block, and runs from the root
 *    with no `cd` before it in its block, no earlier step of its procedure that
 *    changes directory (#411) and no `--cwd`/`--prefix`/`-C`.
 */
function editBlocker(
  cmd: ExtractedCommand,
  lines: readonly string[],
  inComment: boolean,
  context: CommandContext,
  dirChange: string | undefined,
  singlePackage: boolean,
  viaRoot: boolean,
): string | undefined {
  if (inComment) return 'this command is inside an HTML comment';
  if (!cmd.fenced && /^(?: {4}|\t)/.test(lines[cmd.line - 1] ?? '')) return 'this command is in an indented block';
  if (typeof cmd.cwd === 'string' && cmd.cwd !== '.' && cmd.cwd !== '') return 'this command runs from another directory';
  // `-C site`, `-Csite`, `--cwd site`, `--cwd=site`.
  if (/\s(?:--cwd|--dir|--prefix)(?:\s|=)|\s-C/.test(cmd.text)) return 'this command runs from another directory';
  if (dirChange) return dirChange;
  if (context.cautionary) return 'the text around this command reads as an example not to follow, or as a warning';
  if (!singlePackage) return 'this repository has more than one package, which makes the manifest the command runs against uncertain';
  if (!viaRoot) return 'the closest name is not in the root manifest';
  return undefined;
}

/** Occurrences of a plain substring in one line of text (pcic-oonz). */
function countOnLine(line: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let at = line.indexOf(needle); at !== -1; at = line.indexOf(needle, at + needle.length)) count++;
  return count;
}

/** Stable per-finding ID based on file + command text. */
function issueId(filePath: string, cmdText: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${filePath}|${cmdText}`)
    .digest('hex')
    .slice(0, 12);
  return `cmd-validity-${hash}`;
}

/**
 * Returned when the verdict depends on a directory that could not be listed:
 * the command is neither validated nor reported, and the scan says what it
 * skipped (pcic-x1vl, as dead-references does since pcic-xhzb).
 */
const UNJUDGED: unique symbol = Symbol('unjudged');
type Verdict = string | null | typeof UNJUDGED;

/**
 * pcic-oonz: a missing script name together with the single close match the
 * manifest that would have run it offers. Produced only when
 * {@link closestUniqueMatch} finds exactly one candidate; zero or several
 * leave the finding advisory.
 */
type ScriptSuggestion = {
  missing: string;
  candidate: string;
  /**
   * True when the difference is a misspelling rather than a plausible
   * reference to a different script ({@link isMechanicalRename}). Only then may
   * the finding be auto-applied; otherwise the candidate is merely named in the
   * recommendation for a human to confirm.
   */
  mechanical: boolean;
  /** The candidate came from the ROOT manifest. Only then may an edit be offered (pcic-1ik0.2: default-deny). */
  viaRoot: boolean;
};

/**
 * pcic-oonz: the substitution that corrects a mistyped script name, as text to
 * look for on the command's line. The command prefix is kept in `find`
 * (`pnpm --filter web lnit`, not the bare `lnit`) so the edit cannot land on
 * another word on the same line; the caller still requires it to occur exactly
 * once there before the finding is marked auto-applicable.
 */
type ScriptRewrite = {
  find: string;
  replace: string;
  missing: string;
  candidate: string;
  /** See {@link ScriptSuggestion.mechanical}. */
  mechanical: boolean;
  /** See {@link ScriptSuggestion.viaRoot}. */
  viaRoot: boolean;
};

/**
 * pcic-x1vl: what the repository holds at `rel`, a path a command names,
 * resolved against the command's directory. The only way this detector asks
 * the filesystem about such a path. A path {@link withinRoot} cannot place is
 * `outside` before any lookup, and RepoTree never touches anything outside the
 * scan root: one through a committed link out of the tree is `outside` too.
 * Names match with exact case, so the verdict is the same on every platform,
 * and the same as on Linux and in CI.
 */
function locate(tree: RepoTree, baseDir: string, rel: string): Lookup {
  const abs = withinRoot(tree, baseDir, rel);
  return abs === null ? { state: 'outside' } : tree.lookup(abs);
}

/** One ignore checker per tree, built on first use. */
const ignoreCheckers = new WeakMap<RepoTree, (repoRelativePath: string) => IgnoreVerdict>();

/** Directory names build tools write their output to. */
const OUTPUT_DIR_NAMES: ReadonlySet<string> = new Set([
  'dist', 'build', 'out', 'target', '.next', '.nuxt', '.output', '.svelte-kit', '.turbo', 'coverage',
]);

/** A file name no ignore pattern for source files (`*.js`, `*.py`) matches: asks about the directory alone. */
const DIR_PROBE = '__promptci_dir_probe__';

/**
 * Whether a path a command runs lies in a build-output directory that the
 * repository's `.gitignore` rules ignore AS A DIRECTORY: `node dist/cli.js`
 * with `dist/` ignored is absent from every clean checkout by design. A rule
 * that matches the file another way (`*.js`, `/scripts/`) says nothing about
 * build output, so a missing `scripts/x.js` is still reported. `'unreadable'` /
 * `'unfetched'` when rules that apply were not read, answered the way the
 * dead-reference check answers them.
 */
function ignoredOutput(tree: RepoTree, baseDir: string, rel: string): IgnoreVerdict {
  const abs = withinRoot(tree, baseDir, rel);
  if (abs === null) return false;
  const repoRel = path.relative(tree.root, abs).replace(/\\/g, '/');
  if (!repoRel || repoRel.startsWith('..')) return false;
  const segments = repoRel.split('/');
  const outputAt = segments.slice(0, -1).findIndex((s) => OUTPUT_DIR_NAMES.has(s));
  if (outputAt === -1) return false;
  let isIgnored = ignoreCheckers.get(tree);
  if (!isIgnored) {
    isIgnored = createGitIgnoreChecker(tree);
    ignoreCheckers.set(tree, isIgnored);
  }
  return isIgnored(`${segments.slice(0, outputAt + 1).join('/')}/${DIR_PROBE}`);
}

/**
 * The finding for a path a command needs, by what {@link locate} found.
 * pcic-x1vl: a path outside the scan root is not judged, whether or not it
 * exists. Reporting it would claim a file is missing without having looked,
 * and checking it would tell whoever wrote the instruction file whether a path
 * on the scanning machine exists (in the hosted product, the server's). A
 * monorepo package scanned on its own can legitimately run `../../scripts/x.sh`.
 */
function missingUnless(found: Lookup, message: string): Verdict {
  if (found.state === 'missing') return message;
  if (found.state === 'unreadable') return UNJUDGED;
  return null;
}

// ── Where a script lives outside the root manifest (pcic-1ik0.2) ───────────────

/**
 * What the text around a command can tell {@link findMissingScript} when the
 * root manifest does not define the script it runs.
 */
type ScriptScope = {
  /** Repo-relative directories the surrounding text names (existing directories only); evaluated lazily. */
  hintDirs?: () => readonly string[];
  /** The text says the command runs at the repository root: no directory hint, no "defined elsewhere" note. */
  explicitRoot?: boolean;
  /** Called with the other package directories that define the script, when only those do. */
  elsewhere?: (script: string, dirs: string[]) => void;
  /** #411: called with the package directories that hold a file the command runs, when only those do. */
  fileElsewhere?: (file: string, dirs: string[]) => void;
};

/**
 * #411: a file a command run from the repository root names, missing there, may be
 * relative to another directory. A directory the text around the command points at
 * that holds it settles the command (`null`); package directories that hold it are
 * passed to `scope.fileElsewhere` and the missing-file verdict stands, for the caller
 * to word as a working-directory note. Text that says the command runs at the root
 * places it there: nothing else is tried.
 */
function fileFromContext(tree: RepoTree, file: string, scope: ScriptScope | undefined, verdict: Verdict): Verdict {
  if (!scope || scope.explicitRoot || typeof verdict !== 'string') return verdict;
  for (const dir of scope.hintDirs?.() ?? []) {
    const found = locate(tree, path.join(tree.root, dir), file);
    if (found.state === 'found') return null;
    if (found.state === 'unreadable') return UNJUDGED;
  }
  if (scope.fileElsewhere) {
    const dirs = dirsWith(repoMapOf(tree), PACKAGE_MANIFESTS).filter(
      (dir) =>
        dir !== '.' &&
        !dir.split('/').some((segment) => segment.startsWith('.')) &&
        locate(tree, path.join(tree.root, dir), file).state === 'found',
    );
    if (dirs.length > 0) scope.fileElsewhere(file, dirs);
  }
  return verdict;
}

/**
 * A script token that is a glob or placeholder (`build*`, `test:<name>`,
 * `$SCRIPT`, `${NAME}`, `%NAME%`), never a misspelled name.
 */
const SCRIPT_PATTERN_RE = /[*?<>{}[\]$`]|%\w+%/;

/** Manifests a finding relied on (named by the text, or the directory a `cd` entered) that turned out to be corrupt. */
const corruptUsed = new WeakMap<RepoTree, Set<string>>();
function noteCorrupt(tree: RepoTree, manifest: string): void {
  let set = corruptUsed.get(tree);
  if (!set) corruptUsed.set(tree, (set = new Set()));
  set.add(manifest);
}

type PackageIndex = {
  /** Scripts by repo-relative POSIX directory, for every manifest that was read. */
  scripts: Map<string, Record<string, string>>;
  /** Manifests a caller's inventory lists but never fetched: they may define anything. */
  unfetched: readonly string[];
  /** The walk did not see the whole tree (a bound, an unreadable directory or manifest). */
  incomplete: boolean;
  /**
   * Evidence of a layout the walk cannot read as one package: another manifest format
   * (package.yaml, package.json5, rush.json, a deno.json with tasks) or a link that
   * leaves the repository. The repository is then not certainly a single package.
   */
  foreign: boolean;
};
const packageIndexCache = new WeakMap<RepoTree, PackageIndex>();

/**
 * Scripts of every package.json under the root outside `.git` and `node_modules`,
 * read from the repository map (#411), which says when it is not the whole
 * picture so that a caller can tell "defined nowhere" from "not seen".
 */
function packageIndex(tree: RepoTree): PackageIndex {
  const cached = packageIndexCache.get(tree);
  if (cached) return cached;
  const map = repoMapOf(tree);
  const index: PackageIndex = { scripts: npmScripts(map), unfetched: map.unfetched, incomplete: map.incomplete, foreign: map.foreign };
  packageIndexCache.set(tree, index);
  return index;
}

/** Repo-relative directories (never the root) of the packages that define `script`, sorted. */
function packagesDefining(context: RepoContext, tree: RepoTree, script: string): string[] {
  const dirs = new Set<string>();
  for (const ws of context.workspaces ?? []) if (ws.dir !== '.' && hasScript(ws.scripts, script)) dirs.add(ws.dir);
  for (const [dir, scripts] of packageIndex(tree).scripts) {
    if (dir !== '.' && !dir.split('/').some((segment) => segment.startsWith('.')) && hasScript(scripts, script)) dirs.add(dir);
  }
  return [...dirs].sort();
}

/** Files at the repository root that declare a multi-package layout. */
const WORKSPACE_FILES = ['pnpm-workspace.yaml', 'lerna.json', 'nx.json', 'turbo.json', 'rush.json', '.gitmodules'];
const singlePackageCache = new WeakMap<RepoTree, boolean>();

/**
 * pcic-1ik0.2 (RULE 1, structural): true only when the repository is certainly ONE
 * package: the inventory is complete and fully fetched (no unread manifest, no
 * unlisted directory, no partial caller inventory), the root package.json is the
 * only package.json, and nothing declares workspaces (`workspaces` field,
 * pnpm-workspace.yaml, lerna.json, nx.json, turbo.json, or, #438, a cargo, uv,
 * poetry, go, gradle or maven workspace the map found, read or not). The unattended typo edit
 * is offered only then: in any other repository which manifest a command runs
 * against depends on prose, and prose heuristics do not converge.
 */
function singlePackageRepo(context: RepoContext, tree: RepoTree): boolean {
  const cached = singlePackageCache.get(tree);
  if (cached !== undefined) return cached;
  const index = packageIndex(tree);
  let single =
    !index.incomplete &&
    !index.foreign &&
    index.unfetched.length === 0 &&
    index.scripts.size === 1 &&
    index.scripts.has('.') &&
    (tree.inventory === undefined || tree.inventory.complete);
  if (single && /"workspaces"\s*:/.test(context.packageJson.raw ?? '')) single = false;
  if (single) {
    for (const file of WORKSPACE_FILES) {
      if (tree.lookup(path.join(tree.root, file)).state !== 'missing') single = false;
    }
  }
  // #438: asked last, so the map reads those manifests only when everything else says "one package".
  if (single && repoMapOf(tree).workspaces.length > 0) single = false;
  singlePackageCache.set(tree, single);
  return single;
}

function pnpmFilterValue(parts: string[]): string | undefined {
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '--filter' || part === '-F') return parts[i + 1];
    if (part.startsWith('--filter=')) return part.slice('--filter='.length);
    if (part.startsWith('-F=')) return part.slice('-F='.length);
  }
  return undefined;
}

function normalizePnpmFilter(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value
    .replace(/^['"]|['"]$/g, '')
    .replace(/^\.\.\./, '')
    .replace(/\.\.\.$/, '')
    .replace(/^!/, '')
    .trim();
}

/**
 * The package.json files a workspace selector may name. `complete` is false
 * when a workspace directory could not be listed (pcic-x1vl): a selector that
 * matches nothing may still name a package in it.
 */
function workspacePackageJsonCandidates(tree: RepoTree, selector: string): { candidates: string[]; complete: boolean } {
  const candidates = new Set<string>();
  let complete = true;
  const selectorAsPath = selector.replace(/\\/g, '/');
  if (selectorAsPath.startsWith('.') || selectorAsPath.includes('/')) {
    // pcic-x1vl: a selector path that leaves the root is not looked up.
    const dir = withinRoot(tree, tree.root, selectorAsPath);
    if (dir !== null) candidates.add(path.join(dir, 'package.json'));
  }

  for (const dir of ['apps', 'packages', 'libs']) {
    const absDir = path.join(tree.root, dir);
    const entries = tree.entries(absDir);
    if (entries === 'unreadable') complete = false;
    if (typeof entries === 'string') continue; // workspace directory absent (or not inside the root)
    for (const entry of entries.values()) {
      if (entry.isDirectory()) {
        candidates.add(path.join(absDir, entry.name, 'package.json'));
      }
    }
  }

  return { candidates: [...candidates], complete };
}

/**
 * True when the workspace(s) a selector names define the script; `unknown` when
 * none found does but a manifest or workspace directory could not be read;
 * `silent` when the only thing in the way was a manifest a caller's inventory
 * listed without fetching (pcic-csf), which is not a failure to report.
 */
type ScopeVerdict = boolean | 'unknown' | 'silent';

function workspaceHasScript(
  context: RepoContext,
  tree: RepoTree,
  selector: string | undefined,
  scriptName: string,
): ScopeVerdict {
  const normalizedSelector = normalizePnpmFilter(selector);
  if (!normalizedSelector) return false;

  // Workspace manifests discovered while building the context (declared
  // `workspaces` globs, any layout). The path-based lookup below is only for
  // contexts built without them.
  if (context.workspaces) {
    return selectWorkspaces(context, normalizedSelector).some((ws) => hasScript(ws.scripts, scriptName));
  }

  const { candidates, complete } = workspacePackageJsonCandidates(tree, normalizedSelector);
  let unknown = !complete;
  let silent = false;
  for (const candidate of candidates) {
    const pkg = readNpmManifest(tree, candidate);
    if (pkg === 'unreadable') unknown = true;
    if (pkg === 'unfetched' || pkg === 'corrupt') silent = true;
    if (!pkg || pkg === 'unreadable' || pkg === 'unfetched' || pkg === 'corrupt') continue;
    const packageDir = path.dirname(candidate).replace(/\\/g, '/');
    const relDir = path.relative(context.repoRoot, packageDir).replace(/\\/g, '/');
    const selectorMatches =
      pkg.name === normalizedSelector ||
      relDir === normalizedSelector ||
      relDir.endsWith(`/${normalizedSelector}`);
    if (selectorMatches && hasScript(pkg.scripts, scriptName)) return true;
  }

  if (unknown) return 'unknown';
  // A manifest that exists but was never fetched could define the script.
  return silent ? 'silent' : false;
}

/** Returns true when a path string looks like a file reference (not a flag). */
function isLikelyFilePath(str: string): boolean {
  if (!str) return false;
  if (str.startsWith('-')) return false; // CLI flag
  // Looks like a path if it has a directory separator or a file extension
  return str.includes('/') || str.includes('\\') || /\.[a-z]{1,5}$/i.test(str);
}

// ── Standard subcommands that are NOT user-defined package scripts ─────────────

/** A package manager's own subcommands, from the package-manager-builtins table (data/package-manager-builtins.json). */
function builtinsOf(tool: 'pnpm' | 'npm' | 'yarn' | 'bun'): Set<string> {
  return new Set(PACKAGE_MANAGER_BUILTINS_TABLE.entries.find((entry) => entry.tool === tool)?.commands ?? []);
}

const PNPM_BUILTINS = builtinsOf('pnpm');

const NPM_BUILTINS = builtinsOf('npm');

const YARN_BUILTINS = builtinsOf('yarn');

/** `bun <name>` runs a script (or file) only when <name> is not one of bun's own commands. */
export const BUN_BUILTINS: ReadonlySet<string> = builtinsOf('bun');

/** npm and pnpm treat `run-script` as an alias of `run`. */
const RUN_ALIASES = new Set(['run', 'run-script']);

// ── Command extraction ────────────────────────────────────────────────────────

type ExtractedCommand = {
  text: string;
  line: number;
  /**
   * Repo-relative directory the command runs in. '.' = repo root; `undefined`
   * (prose commands, which never carry a `cd`) also means the repo root.
   * `null` means the working directory is unknown — an unresolvable `cd` (an
   * absolute, home, out-of-repo or variable path) — and every script, file and
   * make-target check is skipped: the command is unverifiable, NOT validated
   * against the repo root.
   */
  cwd?: string | null;
  /** Came from a shell code fence (a line meant to be run), not an inline code span. */
  fenced?: boolean;
};

/** Returns true if a text looks like it could be a shell command to validate. */
function isPotentialCommand(text: string): boolean {
  const KNOWN_PREFIXES = [
    'npm', 'pnpm', 'yarn', 'bun',
    'node', 'tsx', 'ts-node', 'bash', 'sh', 'python', 'python3',
    // #399: `just` is checked in a code span or a shell fence only, never in prose ("just run it").
    'dotnet', 'docker', 'make', 'just',
    // #438: judged only for a misspelled Cargo alias or pyproject script, in a code span or a shell fence.
    'cargo', 'uv', 'poetry',
    'git', 'ls', 'cd', 'mkdir', 'rm', 'cp', 'mv',
    './', '../',
  ];
  const first = text.trim().split(/\s+/)[0] ?? '';
  if (KNOWN_PREFIXES.some((p) => first === p || first.startsWith('./'))) return true;
  // ./scripts/something.sh style
  if (first.startsWith('./') || first.startsWith('../')) return true;
  return false;
}

/**
 * Fence languages whose content is treated as shell commands. A bare fence
 * (no language) is also treated as shell — that matches the historical
 * behavior of the old regex, where the language group was optional.
 */
const SHELL_FENCE_LANGS = new Set([
  'bash', 'sh', 'shell', 'powershell', 'pwsh', 'zsh', 'command-line', 'cmd',
]);

/** Extracts commands from a single instruction-file content string. */
export function extractCommands(content: string): ExtractedCommand[] {
  const commands: ExtractedCommand[] = [];

  // Fenced blocks first, prose second, then sorted back into document order
  // below — findings quote the first occurrence of a command, so the order the
  // two passes produce has to match the order a single interleaved pass did.
  //
  // Only CLOSED blocks contribute: an unclosed fence is a malformed document,
  // and its tail was never meant to read as example commands. Non-shell fences
  // (```json, ```ts, …) are skipped by language — tracking them at all is what
  // keeps a ```json block's bare ``` closer from being misread as an opener,
  // which used to invert the in-block state for the rest of the file.
  for (const block of fencedBlocks(content)) {
    // The shared scanner reports the full info string ('{.bash}', 'json,');
    // classify on its leading identifier run, matching the historical opener
    // regex `([a-zA-Z0-9_-]*)`. That keeps a pandoc-attribute fence like
    // ```{.bash} classified as bare-and-therefore-shell (identifier run is
    // empty) instead of being silently skipped as an unknown language.
    const lang = /^[a-zA-Z0-9_-]*/.exec(block.lang)![0];
    const isShell = lang === '' || SHELL_FENCE_LANGS.has(lang);
    if (!isShell || !block.closed) continue;

    // Each entry's index corresponds 1:1 to its physical line offset from the
    // block's first content line, so blank leading lines cannot shift the
    // reported line number.
    for (let j = 0; j < block.lines.length; j++) {
      const rawTrimmed = block.lines[j]!.trim();
      if (rawTrimmed.startsWith('#')) continue;
      const trimmed = rawTrimmed.replace(/^\$\s*/, '');
      if (!trimmed) continue;
      // CV6: each documented line is treated as an independent example run
      // from the repo root, so `cd` only affects commands chained after it
      // on the SAME line (e.g. `cd apps/web && pnpm test:e2e`). Setup blocks
      // are written this way — repeating `cd apps/web` on separate lines —
      // so a standalone `cd` must not bleed into later lines.
      let lineCwd: string | null = '.';
      for (const seg of splitOnAmpersand(trimmed)) {
        const cdMatch = /^cd\s+(.+)$/.exec(seg);
        if (cdMatch) {
          lineCwd = resolveCwd(lineCwd, cdMatch[1]!.trim());
        }
        commands.push({ text: seg, line: block.contentStartLine + j, cwd: lineCwd, fenced: true });
      }
    }
  }

  for (const fenceLine of scanFencedLines(content)) {
    if (fenceLine.inFence) continue;
    const i = fenceLine.lineNumber - 1;
    // A trailing CR would block the prose patterns below: `.` does not match
    // it, so the end-of-line lookahead never fires on a CRLF file.
    const line = fenceLine.text.replace(/\r$/, '');

    // Inline backticks
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      const inner = m[1]!.trim();
      // CV6: an inline backtick expression is one shell line, so `cd` inside it
      // affects the commands chained after it (e.g. `cd apps/web && pnpm test:e2e`).
      let lineCwd: string | null = '.';
      // Split on && inside backticks
      for (const seg of splitOnAmpersand(inner)) {
        const cdMatch = /^cd\s+(.+)$/.exec(seg);
        if (cdMatch) {
          lineCwd = resolveCwd(lineCwd, cdMatch[1]!.trim());
        }
        if (isPotentialCommand(seg)) {
          commands.push({ text: seg, line: i + 1, cwd: lineCwd });
        }
      }
    }

    // Prose "run pnpm test" / "run npm run build" patterns
    for (const m of line.matchAll(
      /\brun\s+(pnpm|npm|yarn|bun|node|tsx|ts-node|bash|python|dotnet|docker)\s+(.+?)(?=[.!?](?:\s|$)|[,;!]|$)/gi,
    )) {
      const args = (m[2] ?? '').trim().replace(/[.!?]+$/, '');
      const fullCmd = `${m[1]} ${args}`.trim();
      commands.push({ text: fullCmd, line: i + 1 });
    }
  }

  // Stable sort: segments split from one line keep their left-to-right order.
  return commands.sort((a, b) => a.line - b.line);
}

/** A directory written deeper than this is not one the map walks: nothing is asked about it. */
const MAX_COMMAND_DIR_DEPTH = 64;

/**
 * #438: the directories whose `target/` a `cargo build` run in `cwd` writes to, by
 * where the crate stands among the repository's cargo workspaces: a workspace
 * member builds into its workspace root's `target/`; a workspace root, a crate no
 * workspace lists and an excluded crate build into their own. An unknown
 * membership names every directory it could be, since the answer only ever
 * excuses a file that a checkout is not meant to hold.
 */
function cargoTargetRoots(tree: RepoTree, cwd: string): string[] {
  // From the root nothing encloses the build, and the map is not asked.
  if (cwd === '.' || cwd === '') return ['.'];
  if (cwd.split('/').length > MAX_COMMAND_DIR_DEPTH) return [];
  const map = repoMapOf(tree);
  // cargo builds the nearest crate at or above the directory it is run in.
  const crate = packageRootOf(map, cwd, ['Cargo.toml']);
  if (crate === '.') return ['.'];
  const membership = workspaceMembership(map, crate, 'cargo');
  if (membership.role === 'member') return [membership.workspace.root];
  if (membership.role !== 'unknown') return [crate];
  const roots = new Set([crate]);
  for (const workspace of map.workspaces) {
    if (workspace.kind === 'cargo' && (workspace.root === '.' || crate.startsWith(`${workspace.root}/`))) roots.add(workspace.root);
  }
  return [...roots].sort();
}

/**
 * #388: the output directories that this file's own `cargo build` lines write to,
 * keyed by the directory holding `target/` (#438: the workspace root for a build run
 * in a member, see {@link cargoTargetRoots}). Cargo's documented layout puts a
 * build's binaries in `target/<profile-dir>/` (`--target <triple>` adds
 * `<triple>/`): `debug` for the default `dev` profile, `release` for `--release`,
 * and the profile's own name for `--profile <name>`. Only a fenced shell line counts
 * (a prose mention like "use `cargo check` instead of `cargo build`" runs nothing),
 * and a build that moves the target directory (`--target-dir`, `--out-dir`,
 * `--artifact-dir`) records nothing.
 */
function cargoBuildOutputs(commands: readonly ExtractedCommand[], tree: RepoTree): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const rootsByCwd = new Map<string, string[]>();
  for (const cmd of commands) {
    if (cmd.fenced !== true || typeof cmd.cwd !== 'string') continue;
    const parts = cmd.text.split(/\s+/);
    if (parts[0] !== 'cargo' || (parts[1] !== 'build' && parts[1] !== 'b')) continue;
    let profile = 'debug';
    let triple = '';
    let moved = false;
    for (let i = 2; i < parts.length; i++) {
      const p = parts[i]!;
      const [flag, inline] = p.split('=', 2) as [string, string | undefined];
      const value = inline ?? parts[i + 1];
      if (p === '--release' || p === '-r') profile = 'release';
      else if (flag === '--profile' && value) profile = value === 'dev' || value === 'test' ? 'debug' : value === 'bench' ? 'release' : value;
      else if (flag === '--target' && value) triple = `${value}/`;
      else if (flag === '--target-dir' || flag === '--out-dir' || flag === '--artifact-dir') moved = true;
    }
    if (moved || (triple !== '' && !/^[\w.-]+\/$/.test(triple)) || !/^[\w-]+$/.test(profile)) continue;
    let roots = rootsByCwd.get(cmd.cwd);
    if (!roots) rootsByCwd.set(cmd.cwd, (roots = cargoTargetRoots(tree, cmd.cwd)));
    for (const root of roots) {
      let dirs = out.get(root);
      if (!dirs) out.set(root, (dirs = new Set()));
      dirs.add(`target/${triple}${profile}`);
    }
  }
  return out;
}

/** `./target/debug/deno` -> `target/debug`: the directory a direct invocation runs a binary from. */
function binaryDir(tool: string): string {
  return path.posix.dirname(tool.replace(/^\.\//, ''));
}

// ── Command validation ────────────────────────────────────────────────────────

/** Placeholder patterns that indicate a command is intentionally abstract. */
const PLACEHOLDER_RE = /[<{]|\.{3,}|your-file|your-script|example|placeholder/i;

/**
 * #435: a script or file name that stands for "your script" rather than naming one:
 * a single capital letter or a capitalised meta-word (`bun run X`, `pnpm run NAME`),
 * a generic file name with no directory (`bun file.ts`, `python script.py`), or a
 * `path/to/` path. Narrow on purpose: a real name such as `lint` or `scripts/check.py`
 * is never one, so a missing real script is still reported.
 */
const PLACEHOLDER_WORD_RE = /^(?:[A-Z]|NAME|SCRIPT|FILE|TASK|TARGET|COMMAND|CMD|FOO|BAR)$/;
const GENERIC_FILE_RE = /^(?:file|script|foo|bar|baz|my[-_]?(?:file|script))\.[a-z0-9]{1,4}$/i;
const PATH_TO_RE = /(?:^|\/)path\/to\//i;

function isPlaceholderName(token: string): boolean {
  const name = token.replace(/^\.\//, '');
  return PLACEHOLDER_WORD_RE.test(name) || GENERIC_FILE_RE.test(name) || PATH_TO_RE.test(name);
}

/** A sentence that opens as a sample ("Example:", "For example,", "e.g."), not "Usage:" or "Output:". */
const EXAMPLE_START_RE = /^(?:for example|for instance|e\.g\.|examples?|sample)\b/i;
/**
 * The words right before a command that call the file it runs the reader's own or an
 * arbitrary one: "run your script with `python train.py`", "an example: `bun demo.ts`".
 * Only "your", "a"/"an" or "an example" directly before the noun, so "the release script
 * with `node scripts/release.mjs`" is not read as one.
 */
const GENERIC_NAMING_RE =
  /\b(?:(?:your(?:\s+own)?|an?)\s+(?:script|file|program|module)|an\s+example(?:\s+(?:script|file|program|module|command))?)\s*(?:[,:(]|\blike|\bsuch\s+as|\be\.g\.,?|\bnamed|\bcalled|\bwith|\busing|\bvia)?\s*$/i;

/**
 * #435: a command in prose that its sentence (#412's sentence roles) offers as an example
 * ("For example, run `npm run demo`", "Example: `bun demo.ts`") or as the reader's own
 * or an arbitrary script ("run your script with `python train.py`"). It illustrates how a
 * command is written; it is not an instruction to run that one.
 */
function illustrativeMention(content: string, line: number, command: string): boolean {
  for (const s of sentenceRoles(content).sentences) {
    if (s.endLine < line) continue;
    if (s.startLine > line) break;
    const at = s.text.indexOf(command);
    if (at < 0) continue;
    // An example by its lead, not one only because it is a bare code span ("Build: `pnpm build`").
    if (s.role === 'example' && (s.reason === 'example lead' || EXAMPLE_START_RE.test(s.text.trimStart()))) return true;
    // Only a file the command runs is named this way: a package script (`pnpm run lint`) is
    // still judged whatever the words before it say.
    const runsFile = command.split(/\s+/).slice(1).some((t) => !t.startsWith('-') && isLikelyFilePath(t));
    return runsFile && GENERIC_NAMING_RE.test(s.text.slice(0, at).replace(/`$/, ''));
  }
  return false;
}

/**
 * #378: a standalone `…` stands for arguments left out (`yarn …`). It is
 * dropped and the rest is judged, so `pnpm run nope …` still names a missing
 * script; a `…` inside a word (`build:…`) is not dropped.
 */
function withoutElidedArgs(seg: string): string {
  return seg.replace(/(^|\s)…(?=\s|$)/g, '$1').trim();
}

/**
 * CV3/CV5: CLI flags that take a following value argument, keyed by the flag
 * text. Used to skip PAST both the flag and its value when hunting for the
 * "real" subcommand/script-name or file-path argument — without this, a flag
 * like `--filter` or `--loader` gets mistaken for the subcommand, and its
 * VALUE (a package name or loader module) gets mistaken for a file path.
 */
const FLAGS_WITH_VALUE = new Set([
  '--filter', '-F', '--cwd', '-C', '--dir', '--loader', '--require', '-r', '--workspace', '--prefix',
]);

function flagTakesValue(tool: string, flag: string): boolean {
  if (tool === 'pnpm' && flag === '-r') return false;
  // npm `-w <workspace>` takes a value; pnpm's `-w` (workspace root) does not.
  if (flag === '-w') return tool === 'npm';
  return FLAGS_WITH_VALUE.has(flag);
}

/**
 * Returns the index of the first token in `parts` (starting after the tool
 * name at index 0) that is NOT a flag and not a known flag's value.
 *
 * CV3: `pnpm --filter @promptci/core test` previously read parts[1]
 * ("--filter") as the script name, reporting a false-positive missing
 * script. `pnpm -r build` and `yarn --cwd app build` had the same problem.
 * CV5: `node --loader ts-node/esm src/x.ts` previously matched
 * "ts-node/esm" (the loader flag's VALUE, which happens to contain a slash)
 * as the file being executed, instead of the real target "src/x.ts".
 */
function firstNonFlagArgIndex(parts: string[], startIdx = 1): number {
  let idx = startIdx;
  const tool = parts[0] ?? '';
  while (idx < parts.length) {
    const p = parts[idx]!;
    if (!p.startsWith('-')) break;
    idx++;
    if (flagTakesValue(tool, p) && parts[idx] && !parts[idx]!.startsWith('-')) {
      idx++; // also skip the flag's value token
    }
  }
  return idx;
}

/**
 * CV6/CV7: Validates one or more package-manager script names, honoring both a
 * `cd`-established working directory and slash-joined shorthand.
 *
 * CV6 (cwd): when a command runs after `cd <subdir>`, its scripts live in
 * `<subdir>/package.json`, NOT the repo-root manifest — so
 * `cd apps/web && pnpm test:e2e` is valid whenever apps/web defines `test:e2e`.
 *
 * CV7 (slash shorthand): `pnpm lint/typecheck/test/build` is a documentation
 * shorthand for four separate scripts, not one literal script named
 * "lint/typecheck/test/build". Each `/`-separated part is validated on its own.
 *
 * Returns an error string for the first genuinely-missing script, or null.
 */
type ScriptLookup = {
  /**
   * The command form falls through to an installed binary when no script of
   * that name exists: bare `pnpm <bin>` / `yarn <bin>`, `yarn run <bin>`, and
   * `bun run <bin>`. `npm run` and `pnpm run` accept scripts only.
   */
  allowBinary: boolean;
  /** Workspace named by `yarn workspace <name> …`. */
  workspaceName?: string;
};

/** The `--filter`/`-F` (pnpm, bun) or `-w`/`--workspace` (npm) selector, if any. */
function workspaceSelector(tool: string, parts: string[]): string | undefined {
  const filter = pnpmFilterValue(parts);
  if (filter) return filter;
  if (tool !== 'npm') return undefined;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '-w' || part === '--workspace') return parts[i + 1];
    if (part.startsWith('--workspace=')) return part.slice('--workspace='.length);
  }
  return undefined;
}

/** `pnpm -r` / `pnpm --recursive` / `npm --workspaces`: the script may live in any workspace. */
function runsInAllWorkspaces(tool: string, parts: string[]): boolean {
  if (tool === 'pnpm') return parts.some((p) => p === '-r' || p === '--recursive');
  if (tool === 'npm') return parts.some((p) => p === '--workspaces' || p === '-ws');
  return false;
}

/** A directory override (`--cwd`, `-C`, `--prefix`) re-roots the command like a `cd` would. */
function cwdOverride(parts: string[]): string | undefined {
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '--cwd' || part === '-C' || part === '--dir' || part === '--prefix') return parts[i + 1];
    const eq = /^(?:--cwd|--dir|--prefix)=(.+)$/.exec(part);
    if (eq) return eq[1];
  }
  return undefined;
}

function findMissingScript(
  context: RepoContext,
  tree: RepoTree,
  cwd: string | null,
  parts: string[],
  scriptName: string,
  builtins: Set<string>,
  tool: string,
  lookup: ScriptLookup,
  onScript?: (name: string) => void,
  suggest?: (suggestion: ScriptSuggestion) => void,
  scope?: ScriptScope,
): Verdict {
  const names = scriptName.includes('/')
    ? scriptName.split('/').map((s) => s.trim()).filter(Boolean)
    : [scriptName];
  // Recorded before any early return so callers know this command was judged —
  // including when it could not be checked (unknown working directory).
  for (const name of names) onScript?.(name);

  // Unknown working directory (unresolvable `cd`) — cannot verify.
  if (cwd === null) return null;

  const override = cwdOverride(parts);
  if (override !== undefined) {
    const resolved = resolveCwd(cwd, override);
    if (resolved === null) return null;
    cwd = resolved;
  }

  const selector = lookup.workspaceName ?? workspaceSelector(tool, parts);
  const allWorkspaces = runsInAllWorkspaces(tool, parts);
  const inWorkspaceScope = (name: string): ScopeVerdict =>
    allWorkspaces ? anyWorkspaceHasScript(context, name) : workspaceHasScript(context, tree, selector, name);

  // With discovered workspaces, an explicit selector means ONLY the selected
  // packages: the root manifest's same-named script is not what runs, and a
  // selector that matches no package is itself the error.
  const selectedWorkspaces =
    selector && context.workspaces && !allWorkspaces
      ? selectWorkspaces(context, selector.replace(/^['"]|['"]$/g, '').replace(/^\.\.\./, '').replace(/\.\.\.$/, '').trim())
      : undefined;

  /**
   * pcic-oonz: offers the one close match for a name that is about to be
   * reported missing, from the manifest(s) that would actually have run it.
   *
   * Deliberately silent for the slash shorthand (`pnpm lint/typecheck`): the
   * rewrite would have to edit one component of a token that documents several
   * scripts, which is not the mechanical single-token substitution the fix
   * engine applies. Silent too whenever a workspace selector is in play
   * without discovered workspaces to resolve it against — the candidate pool
   * would then be the root manifest, which is not where the script would run.
   */
  const propose = (name: string, pool: Iterable<string>, viaRoot = false): void => {
    if (!suggest || names.length !== 1) return;
    const candidate = closestUniqueMatch(name, pool);
    if (candidate !== undefined) {
      suggest({ missing: name, candidate, mechanical: isMechanicalRename(name, candidate), viaRoot });
    }
  };
  const scopedToWorkspaces = selector !== undefined || allWorkspaces;

  const inSubdir = cwd !== '.' && cwd !== '';
  const dirPkg = inSubdir
    ? readNpmManifest(tree, path.join(tree.root, cwd, 'package.json'))
    : null;
  // pcic-csf: the manifest is there but was never fetched. Nothing failed and
  // there is no location to name, so say nothing at all — a "check incomplete"
  // warning here would name zero locations and tell the reader nothing.
  if (dirPkg === 'unfetched') return null;
  // A corrupt manifest in the directory the command names: nothing to judge it against.
  if (dirPkg === 'corrupt') {
    noteCorrupt(tree, path.join(tree.root, cwd, 'package.json'));
    return null;
  }
  // pcic-x1vl: a directory on the way could not be listed — say so, don't guess.
  if (dirPkg === 'unreadable') return UNJUDGED;
  // cd'd into a directory whose package.json we can't read — don't guess.
  if (inSubdir && !dirPkg) return null;
  const rootScriptsLoaded = Object.keys(context.packageJson.scripts).length > 0;
  // No manifest we can check anywhere — stay silent.
  if (!dirPkg && !rootScriptsLoaded) return null;

  let pendingElsewhere: { name: string; dirs: string[] } | undefined;
  for (const name of names) {
    if (builtins.has(name)) continue;
    // `pnpm vitest run`, `yarn tsc --noEmit`: no script of that name, but it is
    // an installed dependency's binary — the package manager runs that instead.
    if (lookup.allowBinary && isKnownBinary(context, name)) continue;

    if (selectedWorkspaces) {
      if (selectedWorkspaces.length === 0) {
        if (context.workspacesTruncated) continue; // only a sample of the workspace was read
        return `no workspace matches "${selector}" for ${tool} script "${name}"`;
      }
      if (selectedWorkspaces.some((ws) => hasScript(ws.scripts, name))) continue;
      const target = selectedWorkspaces.length === 1
        ? `${selectedWorkspaces[0]!.name ?? selectedWorkspaces[0]!.dir} (${selectedWorkspaces[0]!.dir}/package.json)`
        : `the ${selectedWorkspaces.length} workspaces selected by "${selector}"`;
      // The selected packages ARE the manifests that would run the script — all
      // of them, so a candidate only SOME of them define would still leave the
      // command broken where it is missing. The pool is therefore the
      // intersection of their script names (which for one selected package is
      // simply that package's scripts).
      const pools = selectedWorkspaces.map((ws) => Object.keys(ws.scripts));
      propose(
        name,
        pools.slice(1).reduce((shared, pool) => shared.filter((n) => pool.includes(n)), pools[0] ?? []),
      );
      return `${tool} script "${name}" does not appear in ${target} scripts`;
    }

    if (dirPkg) {
      // A command that runs inside a subdir resolves scripts ONLY from that
      // subdir's manifest (pnpm/npm/yarn do not search parent directories) or
      // from an explicit --filter workspace target. A same-named root script is
      // NOT reachable here, so it must not mask a genuinely missing subdir
      // script.
      if (hasScript(dirPkg.scripts, name)) continue;
      const inWorkspace = inWorkspaceScope(name);
      if (inWorkspace === true || inWorkspace === 'silent') continue;
      if (inWorkspace === 'unknown') return UNJUDGED;
      if (!scopedToWorkspaces) propose(name, Object.keys(dirPkg.scripts));
      return `${tool} script "${name}" does not appear in ${cwd}/package.json scripts`;
    }

    // Repo-root context: the workspace target(s) or the root manifest.
    const inWorkspace = inWorkspaceScope(name);
    if (inWorkspace === true || inWorkspace === 'silent') continue;
    if (hasScript(context.packageJson.scripts, name)) continue;
    // pcic-x1vl: a selected workspace may define it in a directory that could not be read.
    if (inWorkspace === 'unknown') return UNJUDGED;
    if (!scopedToWorkspaces) {
      // pcic-1ik0.2: the root manifest is not the only place a documented
      // script can live. A directory the text names that defines it settles the
      // command; a package elsewhere that defines it turns the finding into a
      // note and withdraws the typo suggestion (the name is not misspelled).
      //
      // Each name of a slash-joined list is judged on its own: one that is
      // settled or only elsewhere must not hide a sibling that is missing.
      // Text that says "at the repo root" is an explicit root: no hint applies.
      let settled = false;
      if (!scope?.explicitRoot) {
        for (const dir of scope?.hintDirs?.() ?? []) {
          const pkg = readNpmManifest(tree, path.join(tree.root, dir, 'package.json'));
          // Listed by a caller's inventory but never fetched: the script may be there. Say nothing.
          if (pkg === 'unfetched') settled = true;
          else if (pkg === 'corrupt') {
            noteCorrupt(tree, path.join(tree.root, dir, 'package.json'));
            settled = true;
          } else if (pkg === 'unreadable') return UNJUDGED;
          else if (pkg && hasScript(pkg.scripts, name)) settled = true;
        }
        if (settled) continue;
        const elsewhere = packagesDefining(context, tree, name);
        if (elsewhere.length > 0) {
          pendingElsewhere ??= { name, dirs: elsewhere };
          continue;
        }
      }
      propose(name, Object.keys(context.packageJson.scripts), true);
    }
    return `${tool} script "${name}" does not appear in package.json scripts`;
  }
  if (pendingElsewhere) {
    scope?.elsewhere?.(pendingElsewhere.name, pendingElsewhere.dirs);
    return `${tool} script "${pendingElsewhere.name}" does not appear in package.json scripts`;
  }
  return null;
}

/** Closing quotes, backticks and brackets trailing a token (pcic-1ik0.12). */
const TRAILING_CLOSERS_RE = /["'`)\]}]+$/;

/**
 * The opener that a closer pairs with. Square brackets and braces are left
 * out: `[script]` and `{name}` are placeholders, and the bracket is what
 * SCRIPT_PATTERN_RE / PLACEHOLDER_RE recognise them by (PR #209 review).
 */
const OPENER_FOR: Readonly<Record<string, string>> = { '"': '"', "'": "'", ')': '(' };

/** Any quote, backtick or bracket. */
const PUNCTUATION_RE = /["'`()[\]{}]/;

/**
 * pcic-1ik0.12: the script name inside a token, with trailing closers removed
 * and, when the outermost removed closer pairs with the token's first
 * character, that opener too (`"build"`, `'typecheck'`, `(build)` are `build` /
 * `typecheck`). Only one pair is matched: `"'build'"` is `'build`.
 * `punctuated` says whether anything was removed: the token as written is then
 * not the bare name, so no rewrite built from the bare name may touch it.
 */
function scriptNameOf(token: string): { name: string; punctuated: boolean } {
  let name = token.replace(TRAILING_CLOSERS_RE, '');
  const closers = token.slice(name.length);
  const opener = closers ? OPENER_FOR[closers[closers.length - 1]!] : undefined;
  if (opener && name.startsWith(opener)) name = name.slice(1);
  return { name, punctuated: name !== token };
}

/** Each package manager's own commands: a bare `<pm> <word>` with one of these runs the command, not a script. */
export const BUILTINS_BY_TOOL: Record<'pnpm' | 'npm' | 'yarn' | 'bun', Set<string>> = {
  pnpm: PNPM_BUILTINS,
  npm: NPM_BUILTINS,
  yarn: YARN_BUILTINS,
  // bun's own commands are filtered before this lookup (bare form only), so
  // `bun run test` is judged against the manifest like any other script.
  bun: new Set(),
};

/**
 * Resolves which script (or file, for bun) a `pnpm`/`npm`/`yarn`/`bun` command
 * invokes and checks it. Handles the `run` / `run-script` forms, the bare
 * `pnpm <script>` / `yarn <script>` / `bun <script>` forms (which fall through
 * to an installed binary), `yarn workspace <name> <script>`, and workspace or
 * directory selectors.
 */
function validatePackageManagerScript(
  tool: 'pnpm' | 'npm' | 'yarn' | 'bun',
  parts: string[],
  context: RepoContext,
  tree: RepoTree,
  cwd: string | null,
  baseDir: string | null,
  onScript?: (name: string) => void,
  suggest?: (rewrite: ScriptRewrite) => void,
  scope?: ScriptScope,
): Verdict {
  const subIdx = firstNonFlagArgIndex(parts);
  const sub = parts[subIdx];
  if (!sub) return null;

  let explicitRun = false;
  let nameIdx = subIdx;
  let workspaceName: string | undefined;
  if (RUN_ALIASES.has(sub)) {
    explicitRun = true;
    nameIdx = firstNonFlagArgIndex(parts, subIdx + 1);
  } else if (tool === 'npm') {
    return null; // a bare `npm <x>` is an npm command, never a script
  } else if (tool === 'yarn' && sub === 'workspace') {
    workspaceName = parts[subIdx + 1];
    nameIdx = subIdx + 2;
    if (RUN_ALIASES.has(parts[nameIdx] ?? '')) {
      explicitRun = true;
      nameIdx++;
    }
  }

  // pcic-1ik0.12: a command quoted inside prose or config text
  // (`beforeBuildCommand: "npm run build:renderer && npm run build-frontend"`)
  // leaves the closing quote, backtick or bracket on the last token. It closes
  // the surrounding text, so it is not part of the script name: judged with it,
  // an existing script reads as missing, and the "fix" deletes the quote. A
  // matched opening quote or bracket goes too (`npm run "build"`).
  const { name: scriptName, punctuated } = scriptNameOf(parts[nameIdx] ?? '');
  if (!scriptName || scriptName.startsWith('-')) return null;

  // pcic-qc33: `pnpm build*` means every script that starts with `build`, and
  // `npm run test:<name>` is a template. A pattern is never a misspelling, so
  // there is nothing to report and nothing to rewrite. Recorded as judged so
  // manifest-consistency does not read the same token as a missing script.
  if (SCRIPT_PATTERN_RE.test(scriptName)) {
    onScript?.(scriptName);
    return null;
  }
  // #435: `bun run X`, `bun file.ts`: a placeholder for the reader's own script or file.
  // Recorded as judged for the same reason as a pattern.
  if (isPlaceholderName(scriptName)) {
    onScript?.(scriptName);
    return null;
  }

  if (tool === 'bun') {
    // `bun <x>` / `bun run <x>` also run files — a path is not a script name.
    if (!explicitRun && BUN_BUILTINS.has(scriptName)) return null;
    if (isLikelyFilePath(scriptName)) {
      if (baseDir && /\.[cm]?[jt]sx?$/.test(scriptName)) {
        const verdict = missingUnless(
          locate(tree, baseDir, scriptName),
          `File "${scriptName}" referenced by "bun" does not appear to exist in the repository`,
        );
        return cwd === '.' ? fileFromContext(tree, scriptName, scope, verdict) : verdict;
      }
      return null;
    }
  }

  // pcic-oonz: the rewrite keeps everything up to and including the script
  // name, so the text looked for on the line is the command as documented
  // (`npm run bulid`, `pnpm --filter web lnit`) rather than a bare word.
  const prefix = parts.slice(0, nameIdx).join(' ');
  const onSuggestion = suggest
    ? ({ missing, candidate, mechanical, viaRoot }: ScriptSuggestion): void =>
        suggest({
          find: prefix ? `${prefix} ${missing}` : missing,
          replace: prefix ? `${prefix} ${candidate}` : candidate,
          missing,
          candidate,
          // pcic-1ik0.12 (PR #209 review): the edit is built from the bare
          // name, so it is never mechanical when the token as written carried
          // a quote or bracket, or when either name still holds one.
          mechanical: mechanical && !punctuated && !PUNCTUATION_RE.test(missing + candidate),
          viaRoot,
        })
    : undefined;

  return findMissingScript(
    context,
    tree,
    cwd,
    parts,
    scriptName,
    BUILTINS_BY_TOOL[tool],
    tool,
    // npm/pnpm `run` only run scripts; every other form can fall through to a binary.
    { allowBinary: !(explicitRun && (tool === 'npm' || tool === 'pnpm')), workspaceName },
    onScript,
    onSuggestion,
    scope,
  );
}

// ── make targets ──────────────────────────────────────────────────────────────

/** make options whose value is the NEXT token (unless attached: `-Cdir`, `-j4`). */
const MAKE_FLAGS_WITH_VALUE = new Set([
  '-C', '-f', '-o', '-W', '-I', '-E', '--directory', '--file', '--makefile', '--old-file', '--what-if',
  '--include-dir', '--new-file', '--assume-old', '--assume-new', '--eval',
]);
/** Words that follow "make" in English prose (`make sure`), never checked as targets in a code span. */
const MAKE_PROSE_WORDS: ReadonlySet<string> = new Set([
  'sure', 'it', 'this', 'that', 'them', 'these', 'those', 'certain', 'sense', 'changes', 'room', 'use', 'way',
]);
/** make options with an OPTIONAL numeric value (`-j`, `-j 4`, `-l 2.5`). */
const MAKE_FLAGS_WITH_OPTIONAL_NUMBER = new Set(['-j', '-l', '--jobs', '--load-average', '--max-load']);

/**
 * pcic-2b6.10: `make <target>` against the Makefile make would read, as the
 * repository map holds it (#438). Reports a target only when the map has a
 * Makefile for the command's directory and says the target is `absent`: the file
 * was read, every target it defines could be listed (no `include`, no computed
 * names), and neither an explicit target, a `.PHONY` name nor a pattern rule
 * covers it. `unknown` is never reported.
 * Variable assignments (`make X=1`), file-path goals (`make build/app.o`) and
 * names make could build from a same-stem source via its built-in implicit
 * rules (`make hello` next to `hello.c`) are never reported.
 */
function validateMakeTargets(
  parts: string[],
  tree: RepoTree,
  cwd: string,
): string | null {
  let dir: string | null = cwd;
  const goals: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    // Shell plumbing ends the make invocation.
    if (/^(?:[|&<>#]|\d*>)/.test(p)) break;
    if (p.startsWith('-')) {
      const eq = p.indexOf('=');
      const name = eq === -1 ? p : p.slice(0, eq);
      if (name === '-f' || name === '--file' || name === '--makefile' || /^-f./.test(p)) return null; // another file
      let value: string | undefined;
      if (MAKE_FLAGS_WITH_VALUE.has(name)) {
        value = eq !== -1 ? p.slice(eq + 1) : parts[++i];
      } else if (/^-C./.test(p)) {
        value = p.slice(2);
      } else if (MAKE_FLAGS_WITH_OPTIONAL_NUMBER.has(p) && /^\d+(?:\.\d+)?$/.test(parts[i + 1] ?? '')) {
        i++;
      }
      if ((name === '-C' || name === '--directory' || /^-C./.test(p)) && value !== undefined) {
        dir = resolveCwd(dir, value);
      }
      continue;
    }
    if (p.includes('=')) continue; // `make CC=clang build`
    goals.push(p);
  }
  if (dir === null || goals.length === 0) return null;

  const map = repoMapOf(tree);
  // No Makefile the map saw there: nothing to hold the target against.
  const makefile = targetsIn(map, dir, 'make')[0];
  if (!makefile) return null;

  let entries: string[] | undefined;
  for (const goal of goals) {
    const target = goal.replace(/^['"]|['"]$/g, '');
    if (!target || isLikelyFilePath(target) || !/^[A-Za-z0-9_.+-]+$/.test(target)) continue;
    const defined = hasTarget(map, dir, 'make', target);
    if (defined === 'defined') continue;
    if (defined === 'unknown') return null;
    // make can build `target` from `target.c` etc. with its built-in rules.
    // Listed through the tree (pcic-x1vl), like the Makefile it found there;
    // a directory it cannot list leaves those rules unknowable, so stay silent.
    if (entries === undefined) {
      const listing = tree.entries(dir);
      if (typeof listing === 'string') return null;
      entries = [...listing.keys()];
    }
    if (entries.some((e) => e === target || e.startsWith(`${target}.`))) continue;
    return `make target "${target}" does not appear in ${makefile.file}`;
  }
  return null;
}

// ── just recipes (#399) ───────────────────────────────────────────────────────

/** just options that take a value; one that ends the recipe list or changes which justfile is read returns `null`. */
const JUST_FLAGS_WITH_VALUE = new Set([
  '--set', '--shell', '--shell-arg', '--dotenv-filename', '--dotenv-path', '--color', '--chooser', '--list-heading', '--list-prefix',
]);
const JUST_FLAGS_PLAIN = new Set([
  '-n', '--dry-run', '-q', '--quiet', '-v', '--verbose', '--yes', '--no-deps', '--timestamp', '--explain',
  '--highlight', '--no-highlight', '--no-dotenv', '--unstable', '-u', '--unsorted', '--clear-shell-args', '--shell-command',
]);

/**
 * #399: `just <recipe>` against the justfile just would read: the nearest one at
 * or above the command's directory, as just searches, each as the repository map
 * holds it (#438). `searchAll` (a root command in a nested instruction file)
 * accepts the recipe from any justfile between the file's directory and the root,
 * since either may be the one meant. Only the first recipe is checked: words after
 * it may be its arguments. Reported only when the map says `absent` for every
 * directory asked: a justfile that takes recipes from elsewhere (`import`, `mod`,
 * `set fallback`) or was not read, a directory with several justfiles (just
 * refuses to pick), any option this does not know, a module path (`a::b`) or a
 * recipe in another directory (`dir/recipe`) is not judged.
 */
function validateJustRecipe(parts: string[], tree: RepoTree, start: string, searchAll: boolean): string | null {
  let goal: string | undefined;
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (/^(?:[|&<>#]|\d*>)/.test(p)) break;
    if (p.startsWith('-')) {
      const name = p.split('=', 1)[0]!;
      if (JUST_FLAGS_PLAIN.has(p)) continue;
      if (JUST_FLAGS_WITH_VALUE.has(name)) {
        if (!p.includes('=')) i += name === '--set' ? 2 : 1;
        continue;
      }
      return null; // --justfile, --working-directory, --list, --command, ...: not a recipe run here
    }
    if (p.includes('=')) continue; // `just mode=release build`: a variable override
    goal = p.replace(/^['"]|['"]$/g, '');
    break;
  }
  if (!goal || !/^[A-Za-z_][\w-]*$/.test(goal)) return null;
  const chain = ancestry(start);
  if (!chain) return null;
  const map = repoMapOf(tree);
  let nearest: TargetSet | undefined;
  for (const dir of chain) {
    const sets = targetsIn(map, dir, 'just');
    if (sets.length > 1) return null;
    if (hasTarget(map, dir, 'just', goal) !== 'absent') return null;
    if (sets.length === 0) continue;
    nearest ??= sets[0];
    if (!searchAll) break;
  }
  return nearest ? `just recipe "${goal}" does not appear in ${nearest.file}` : null;
}

/** `dir` (repo-relative POSIX) and every directory above it, nearest first, the root (`.`) last; `null` when it is too deep to ask about. */
function ancestry(dir: string): string[] | null {
  const segments = dir === '.' || dir === '' ? [] : dir.split('/');
  if (segments.length > MAX_COMMAND_DIR_DEPTH) return null;
  const chain: string[] = [];
  for (let n = segments.length; n > 0; n--) chain.push(segments.slice(0, n).join('/'));
  chain.push('.');
  return chain;
}

// ── Cargo aliases and pyproject scripts (#438) ────────────────────────────────

/**
 * cargo's own commands. Any other `cargo <name>` is an alias or an installed
 * `cargo-<name>` plugin, and which of the two the repository cannot say.
 */
const CARGO_BUILTINS: ReadonlySet<string> = new Set([
  'add', 'b', 'bench', 'build', 'c', 'check', 'clean', 'clippy', 'config', 'd', 'doc', 'fetch', 'fix', 'fmt',
  'generate-lockfile', 'git-checkout', 'help', 'info', 'init', 'install', 'locate-project', 'login', 'logout',
  'metadata', 'miri', 'new', 'owner', 'package', 'pkgid', 'publish', 'r', 'read-manifest', 'remove', 'report',
  'rm', 'run', 'rustc', 'rustdoc', 'search', 't', 'test', 'tree', 'uninstall', 'update', 'vendor',
  'verify-project', 'version', 'yank',
]);

/** `uv run` options that take no value, and those whose value is the next token. Any other option: not judged. */
const UV_RUN_FLAGS_PLAIN: ReadonlySet<string> = new Set([
  '-q', '--quiet', '-v', '--verbose', '--frozen', '--locked', '--no-sync', '--isolated', '--exact', '--offline',
  '--all-extras', '--all-groups', '--dev', '--no-dev', '--no-cache', '-n', '--no-progress', '--refresh', '-U', '--upgrade',
]);
const UV_RUN_FLAGS_WITH_VALUE: ReadonlySet<string> = new Set([
  '--extra', '--group', '--no-group', '--only-group', '--with', '--with-editable', '--with-requirements',
  '-p', '--python', '--env-file', '--color',
]);

/** A target name longer than this is not compared: no misspelling is that long. */
const MAX_TYPO_NAME_LENGTH = 64;
/** More names than this in the files that apply: no misspelling is looked for. */
const MAX_TYPO_POOL = 1024;

/** The name `cargo <name>` runs when it is not one of cargo's own commands. An option first (`cargo -Z ...`): not judged. */
function cargoAliasName(parts: string[]): string | undefined {
  const sub = parts[parts[1]?.startsWith('+') ? 2 : 1];
  return sub !== undefined && /^[A-Za-z][\w-]*$/.test(sub) && !CARGO_BUILTINS.has(sub) ? sub : undefined;
}

/** The command `uv run <name>` or `poetry run <name>` runs, when it is a bare name and not a file. */
function pythonRunName(tool: string, parts: string[]): string | undefined {
  if (parts[1] !== 'run') return undefined;
  let i = 2;
  for (; i < parts.length; i++) {
    const p = parts[i]!;
    if (p === '--') {
      i++;
      break;
    }
    if (!p.startsWith('-')) break;
    if (tool !== 'uv') return undefined;
    const eq = p.indexOf('=');
    if (eq !== -1 && UV_RUN_FLAGS_WITH_VALUE.has(p.slice(0, eq))) continue;
    if (UV_RUN_FLAGS_WITH_VALUE.has(p)) i++;
    else if (!UV_RUN_FLAGS_PLAIN.has(p)) return undefined; // --package, --directory, --module, ...: runs something else
  }
  const name = (parts[i] ?? '').replace(/^['"]|['"]$/g, '');
  return /^[A-Za-z0-9][\w.-]*$/.test(name) && !isLikelyFilePath(name) ? name : undefined;
}

/** `name` with each single character left out, and `name` itself: two names one slip apart share one of these. */
function deletionVariants(name: string): string[] {
  const out = [name];
  for (let i = 0; i < name.length; i++) out.push(name.slice(0, i) + name.slice(i + 1));
  return out;
}

/** The names the target files of one chain of directories define, indexed so a misspelling is found without comparing every name. */
type TypoIndex = {
  /** By {@link deletionVariants} and by lowercased name without separators: the names that could be `name` misspelled. */
  near: Map<string, Set<string>>;
  /** The file that defines each name: the nearest one. */
  fileOf: Map<string, string>;
};

type TargetFacts = {
  /** Every name a set of the kind defines, anywhere in the repository. */
  everywhere: Set<string>;
  /** A set of the kind somewhere may define names the map could not list. */
  unsure: boolean;
  /** By the files of the sets a chain of directories holds; `null` when there are too many names. */
  indexes: Map<string, TypoIndex | null>;
};
const targetFactsCache = new WeakMap<RepoMap, Map<TargetKind, TargetFacts>>();

function targetFacts(map: RepoMap, kind: TargetKind): TargetFacts {
  let byKind = targetFactsCache.get(map);
  if (!byKind) targetFactsCache.set(map, (byKind = new Map()));
  let facts = byKind.get(kind);
  if (!facts) {
    facts = { everywhere: new Set(), unsure: false, indexes: new Map() };
    for (const sets of map.targets.values()) {
      for (const set of sets) {
        if (set.kind !== kind) continue;
        if (!set.complete) facts.unsure = true;
        for (const name of set.names) facts.everywhere.add(name);
      }
    }
    byKind.set(kind, facts);
  }
  return facts;
}

const separatorless = (name: string): string => name.toLowerCase().replace(/[-_:]/g, '');

function typoIndex(facts: TargetFacts, sets: readonly TargetSet[]): TypoIndex | null {
  const key = sets.map((set) => set.file).join('\u0000');
  let index = facts.indexes.get(key);
  if (index !== undefined) return index;
  index = { near: new Map(), fileOf: new Map() };
  for (const set of sets) for (const name of set.names) if (!index.fileOf.has(name)) index.fileOf.set(name, set.file);
  if (index.fileOf.size > MAX_TYPO_POOL) index = null;
  else {
    for (const name of index.fileOf.keys()) {
      if (name.length > MAX_TYPO_NAME_LENGTH) continue;
      for (const variant of [...deletionVariants(name), separatorless(name)]) {
        let names = index.near.get(variant);
        if (!names) index.near.set(variant, (names = new Set()));
        names.add(name);
      }
    }
  }
  facts.indexes.set(key, index);
  return index;
}

/**
 * #438: a Cargo alias or pyproject script name that the repository does not
 * define and that is one slip of the fingers from exactly one name it does
 * define, in the files that apply to a command run in `start`: those of that
 * directory and of every directory above it (cargo reads each `.cargo/config.toml`
 * on the way up; uv and poetry take the project they find there).
 *
 * `cargo <name>` may be an installed plugin and `uv run <name>` any program of
 * the environment, so a name the repository does not define is not a finding. A
 * misspelling of a name it does define is: {@link isMechanicalRename}, the rule
 * the package-script rename uses. Nothing is reported unless the map says the
 * name is `absent` in every directory asked, no file of that kind anywhere in
 * the repository defines it, and every such file was read in full.
 */
function misspelledTarget(
  map: RepoMap,
  kind: 'cargo-alias' | 'pyproject-script',
  start: string,
  name: string,
): { candidate: string; file: string } | undefined {
  if (name.length > MAX_TYPO_NAME_LENGTH) return undefined;
  const chain = ancestry(start);
  if (!chain) return undefined;
  const sets: TargetSet[] = [];
  for (const dir of chain) {
    if (hasTarget(map, dir, kind, name) !== 'absent') return undefined;
    sets.push(...targetsIn(map, dir, kind));
  }
  if (sets.length === 0) return undefined;
  const facts = targetFacts(map, kind);
  if (facts.unsure || facts.everywhere.has(name)) return undefined;
  const index = typoIndex(facts, sets);
  if (!index) return undefined;
  const close = new Set<string>();
  for (const variant of [...deletionVariants(name), separatorless(name)]) {
    for (const candidate of index.near.get(variant) ?? []) if (isMechanicalRename(name, candidate)) close.add(candidate);
  }
  if (close.size !== 1) return undefined;
  const candidate = [...close][0]!;
  return { candidate, file: index.fileOf.get(candidate)! };
}

// ── Commands CI runs (#399) ───────────────────────────────────────────────────

/**
 * What a package-manager command runs: the directory, the workspace scope (every
 * `--filter`/`-w` value as written, and `-r`), and the script; a command of the
 * manager's own (`pnpm exec tsc`, `yarn workspace web build`, `npm install x`) keeps
 * all its arguments, so two such commands match only when they are the same.
 * `script` is the bare script name only when the command runs a package script.
 */
function packageManagerRun(
  tool: 'pnpm' | 'npm' | 'yarn' | 'bun',
  parts: string[],
  cwd: string,
): { dir: string; scope: string; script: string; runsScript: boolean } | null {
  const override = cwdOverride(parts);
  const dir = override === undefined ? cwd : resolveCwd(cwd, override);
  if (dir === null) return null;
  const subIdx = firstNonFlagArgIndex(parts);
  const rawSub = parts[subIdx];
  if (!rawSub) return null;
  const rest = parts.slice(subIdx + 1).join(' ');
  let script: string;
  let runsScript = true;
  if (RUN_ALIASES.has(rawSub)) {
    const name = parts[firstNonFlagArgIndex(parts, subIdx + 1)];
    if (!name) return null;
    script = scriptNameOf(name).name;
  } else {
    const sub = scriptNameOf(rawSub).name;
    // `npm t`, `npm tst` and `npm test` run the `test` script; `npm start` / `stop` / `restart` theirs.
    if (tool === 'npm' && /^(?:t|tst|test)$/.test(sub)) script = 'test';
    else if (tool === 'npm' && /^(?:start|stop|restart)$/.test(sub)) script = sub;
    else if (
      tool === 'npm' ||
      // `bun test` is bun's own test runner, not the `test` script.
      (tool === 'bun' && BUN_BUILTINS.has(sub)) ||
      (tool !== 'bun' && sub !== 'test' && (BUILTINS_BY_TOOL[tool].has(sub) || sub === 'workspace'))
    ) {
      script = `${tool}:${sub} ${rest}`;
      runsScript = false;
    } else script = sub;
  }
  const filters: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    const eq = /^(?:--filter|-F|--workspace|-w)=(.*)$/.exec(p);
    if (eq) filters.push(eq[1]!);
    else if (p === '--filter' || p === '-F' || ((p === '--workspace' || p === '-w') && tool === 'npm')) filters.push(parts[++i] ?? '');
  }
  const scope = `${filters.map((f) => f.replace(/^['"]|['"]$/g, '')).sort().join(',')}|${runsInAllWorkspaces(tool, parts) ? 'r' : ''}`;
  return { dir, scope, script, runsScript };
}

/**
 * What a command runs, as keys that ignore how it is spelled: `pnpm test`,
 * `pnpm run test` and `pnpm run-script test` are one key, in the directory they
 * run in (a `cd`, `--dir`/`--prefix`/`-C`, a workflow's `working-directory`). Two
 * commands with a shared key run the same thing. `make a b` has a key per goal.
 * `null` when the directory is unknown.
 */
function invocationKeys(text: string, cwd: string | null): string[] | null {
  if (cwd === null) return null;
  const parts = withoutElidedArgs(text).split(/\s+/).filter(Boolean);
  while (parts.length > 0 && /^[A-Za-z_]\w*=/.test(parts[0]!)) parts.shift();
  const tool = parts[0];
  if (!tool) return null;
  if (tool === 'pnpm' || tool === 'npm' || tool === 'yarn' || tool === 'bun') {
    const run = packageManagerRun(tool, parts, cwd);
    return run ? [`${tool}|${run.dir}|${run.scope}|${run.script}`] : null;
  }
  if (tool === 'make') {
    let dir: string | null = cwd;
    const goals: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i]!;
      if (/^(?:[|&<>#]|\d*>)/.test(p)) break;
      if (p === '-C' || p === '--directory') dir = resolveCwd(dir, parts[++i] ?? '');
      else if (/^-C./.test(p)) dir = resolveCwd(dir, p.slice(2));
      else if (/^--directory=/.test(p)) dir = resolveCwd(dir, p.slice('--directory='.length));
      else if (p === '-f' || p.startsWith('-f') || p.startsWith('--file') || p.startsWith('--makefile')) return null;
      else if (!p.startsWith('-') && !p.includes('=')) goals.push(p.replace(/^['"]|['"]$/g, ''));
    }
    if (dir === null) return null;
    return (goals.length > 0 ? goals : ['']).map((g) => `make|${dir}|${g}`);
  }
  return [`${tool}|${cwd}|${parts.slice(1).join(' ')}`];
}

/** The keys of every command CI runs in a known directory, built once per scan. */
const ciKeyCache = new WeakMap<RepoContext, ReadonlySet<string>>();
function ciInvocationKeys(context: RepoContext): ReadonlySet<string> {
  let keys = ciKeyCache.get(context);
  if (!keys) {
    const set = new Set<string>();
    for (const run of ciRuns(context)) for (const key of invocationKeys(run.segment, run.cwd) ?? []) set.add(key);
    ciKeyCache.set(context, (keys = set));
  }
  return keys;
}

/** #399: CI runs this command, spelled any way, in the same directory: it works, whatever this check thinks. */
function ciVerified(context: RepoContext, text: string, cwd: string | null): boolean {
  const keys = invocationKeys(text, cwd);
  if (!keys) return false;
  const ci = ciInvocationKeys(context);
  return keys.every((key) => ci.has(key));
}

/** Tags that say which kind of command finding this is, so each can be measured on its own (#399). */
export const COMMAND_TIER_TAGS = {
  /** The manifest for the command's directory exists and does not define the script, target, recipe or alias. */
  manifest: 'command-tier:manifest',
  /** CI performs the same task in the same directory with another package manager, which the lockfile agrees with. */
  ciContradiction: 'command-tier:ci-contradiction',
  /** Anything else: a file a command names, a script defined only in another package. */
  hint: 'command-tier:hint',
} as const;

/** The tier of a finding by the verdict text {@link validateSegment} produced. */
function tierOf(error: string): string {
  return /^(?:(?:pnpm|npm|yarn|bun) script "|no workspace matches|make target "|just recipe "|cargo alias "|pyproject script ")/.test(error)
    ? COMMAND_TIER_TAGS.manifest
    : COMMAND_TIER_TAGS.hint;
}

/** Lockfiles by the package manager they belong to. */
const LOCKFILE_MANAGER: ReadonlyArray<[string, string]> = [
  ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
];

/**
 * The package manager the nearest lockfile at or above `dir` belongs to (the root
 * also reads package.json's `packageManager` field); `undefined` when none is
 * found or one directory holds lockfiles of two managers.
 */
function lockfileManager(context: RepoContext, tree: RepoTree, dir: string): string | undefined {
  for (let d = dir; ; d = path.posix.dirname(d)) {
    if (d === '.' || d === '' || d === '/') {
      const name = context.packageJson.packageManagerName;
      return name === 'unknown' ? undefined : name;
    }
    const found = new Set(
      LOCKFILE_MANAGER.filter(([file]) => tree.isFile(path.join(tree.root, d, file))).map(([, pm]) => pm),
    );
    if (found.size > 1) return undefined;
    if (found.size === 1) return [...found][0];
  }
}

/**
 * #399: the package manager CI performs `task` with in `dir`, when CI does it
 * there with exactly one manager, and the step that runs the script named after the
 * task (`pnpm test`); `undefined` otherwise. Only workflows that gate a change count,
 * read with ci-alignment's task identification. A run whose directory is unknown
 * may be this one: one with `instructionPm` settles nothing.
 */
function ciTaskManager(
  context: RepoContext,
  task: CommonTask,
  dir: string,
  instructionPm: string,
): { pm: string; run: CiRun } | undefined {
  let pm: string | undefined;
  let exact: CiRun | undefined;
  for (const run of ciRuns(context)) {
    if (!run.gating) continue;
    const parts = run.segment.split(/\s+/);
    const runPm = parts[0]!;
    if (!Object.hasOwn(BUILTINS_BY_TOOL, runPm) || identifyTaskInSegment(run.segment) !== task) continue;
    if (run.cwd === null) {
      if (runPm === instructionPm) return undefined;
      continue;
    }
    if (run.cwd !== dir) continue;
    if (pm !== undefined && pm !== runPm) return undefined;
    pm = runPm;
    const what = packageManagerRun(runPm as keyof typeof BUILTINS_BY_TOOL, parts, run.cwd);
    if (!exact && what?.runsScript && what.script === task) exact = run;
  }
  return pm !== undefined && exact ? { pm, run: exact } : undefined;
}

type CiContradiction = { tool: string; task: CommonTask; ciPm: string; run: CiRun };

/**
 * #399: a package-manager command that runs the script named after a task (test,
 * lint, build, typecheck, format) which CI performs in the same directory only
 * with another package manager, when the lockfile (or `packageManager` field) for
 * that directory names CI's manager too, and so does the one for the instruction
 * file's own directory (a nested project may keep its own lockfile). Never a
 * command CI itself runs, and nothing around it may read as a caution.
 */
function ciContradiction(
  context: RepoContext,
  tree: RepoTree,
  text: string,
  cwd: string | null,
  fileDir: string,
  framing: () => CommandContext,
): CiContradiction | undefined {
  if (cwd === null || PLACEHOLDER_RE.test(text)) return undefined;
  const parts = withoutElidedArgs(text).split(/\s+/);
  const tool = parts[0]!;
  if (!Object.hasOwn(BUILTINS_BY_TOOL, tool)) return undefined;
  const task = identifyTaskInSegment(text);
  if (!task) return undefined;
  const what = packageManagerRun(tool as keyof typeof BUILTINS_BY_TOOL, parts, cwd);
  // `npm run test:e2e` reads as a test task, but it is not the `test` script CI runs.
  if (!what?.runsScript || what.script !== task) return undefined;
  const ci = ciTaskManager(context, task, what.dir, tool);
  if (!ci || ci.pm === tool) return undefined;
  if (lockfileManager(context, tree, what.dir) !== ci.pm || lockfileManager(context, tree, fileDir) !== ci.pm) return undefined;
  if (ciVerified(context, text, cwd)) return undefined;
  if (framing().cautionary) return undefined;
  return { tool, task, ciPm: ci.pm, run: ci.run };
}

/**
 * #399 (PR #405): the scored package-manager-mismatch finding (manifest-consistency)
 * already tells this file to use CI's manager instead of this one: the repository's
 * manager is CI's, and it counts a mention of this manager here. The CI
 * contradiction then stands down, so one mismatch is reported once.
 */
function mismatchReported(context: RepoContext, file: InstructionFile, c: CiContradiction): boolean {
  const preferred = context.packageJson.packageManagerName;
  if (preferred === 'unknown' || preferred !== c.ciPm) return false;
  const own = new RegExp(`^${c.tool}\\s`, 'i');
  return placedPackageManagerHits(context, preferred)(file, file.content).some((hit) => own.test(hit.text));
}

function ciContradictionIssue(file: InstructionFile, cmd: ExtractedCommand, c: CiContradiction): PromptCiIssue {
  const ciCommand = c.run.segment.length > 120 ? `${c.run.segment.slice(0, 117)}...` : c.run.segment;
  return {
    id: issueId(fileIdPath(file), `(ci-contradiction ${c.tool})`),
    severity: 'warning',
    category: 'command_validity',
    title: `Command may not match CI: \`${cmd.text.split(/\s+/).slice(0, 3).join(' ')}\``,
    summary:
      `This instruction runs the \`${c.task}\` script with ${c.tool}, but CI runs it here with ${c.ciPm} ` +
      `(\`${ciCommand}\` in ${c.run.filePath}, line ${c.run.line}), and the lockfile or \`packageManager\` field names ${c.ciPm} too.`,
    filePaths: [file.path],
    locations: [{ filePath: file.path, startLine: cmd.line, endLine: cmd.line }],
    evidence: [`Command: \`${cmd.text}\``, `In file: ${file.path}`, `CI command: \`${ciCommand}\` in ${c.run.filePath} (line ${c.run.line})`],
    // #504: the evidence states the CI command's line. Identity is the file, the tool, the
    // command and the CI command it differs from; the caller reports one per file and tool.
    ...lineStableFingerprints()(
      'cmd-validity-ci-contradiction',
      [fileIdPath(file)],
      [c.tool, cmd.text, c.run.filePath, c.run.segment],
    ),
    recommendation:
      `If ${c.ciPm} is the project's package manager, write the command the way CI runs it so an agent ` +
      `uses the same tool and lockfile. If ${c.tool} is meant here on purpose, say why next to the command.`,
    confidence: 0.7,
    tags: [UNSCORED_TAG, COMMAND_TIER_TAGS.ciContradiction],
  };
}

/**
 * Validates a single command segment against the repo context.
 * Returns a human-readable error string, or null if the command looks valid.
 *
 * @param cwd Repo-relative directory the command runs in ('.' = root, null =
 *            unknown after an unresolvable `cd` — validation is skipped).
 */
function validateSegment(
  seg: string,
  context: RepoContext,
  cwd: string | null = '.',
  onScript?: (name: string) => void,
  opts: {
    fenced?: boolean;
    /** Repo-relative POSIX directory of the instruction file ('.' = root). */
    fileDir?: string;
    /** The scan's view of the repository; one per analysis, so listings are shared. */
    tree?: RepoTree;
    /**
     * pcic-oonz: called at most once, with the mechanical rewrite that would
     * correct a mistyped package-manager script name. The caller decides
     * whether to attach it to the finding.
     */
    suggestScript?: (rewrite: ScriptRewrite) => void;
    /** pcic-1ik0.2: what the text around the command says about where its script lives. */
    scope?: ScriptScope;
    /** #388: `target/<profile>` directories a `cargo build` in the same file writes to, from this command's cwd. */
    cargoOutputs?: ReadonlySet<string>;
  } = {},
): Verdict {
  if (PLACEHOLDER_RE.test(seg)) return null;

  const parts = withoutElidedArgs(seg).split(/\s+/);
  if (parts.length === 0) return null;
  const tool = parts[0]!;
  if (tool === '') return null;
  const tree = opts.tree ?? treeFor(context);

  // Base directory for file-existence checks — respects a `cd`-established cwd.
  const baseDir = cwd === null
    ? null
    : cwd !== '.' && cwd !== ''
      ? path.join(tree.root, cwd)
      : tree.root;

  // ── Package manager scripts ────────────────────────────────────────────────
  if (tool === 'pnpm' || tool === 'npm' || tool === 'yarn' || tool === 'bun') {
    return validatePackageManagerScript(tool, parts, context, tree, cwd, baseDir, onScript, opts.suggestScript, opts.scope);
  }

  // ── File-executing commands ────────────────────────────────────────────────
  const FILE_EXECUTORS = ['node', 'tsx', 'ts-node', 'bash', 'sh', 'python', 'python3'];
  if (baseDir && FILE_EXECUTORS.includes(tool) && parts[1]) {
    // Skip flags (and known flags' values, e.g. `--loader ts-node/esm`) to
    // find the actual script/file argument.
    const filePart = parts[firstNonFlagArgIndex(parts)];
    // #435: `python script.py` stands for the reader's own script.
    if (filePart && isPlaceholderName(filePart)) return null;
    if (filePart && isLikelyFilePath(filePart)) {
      const found = locate(tree, baseDir, filePart);
      // `node dist/cli.js` after a build: the repository's own ignore rules say
      // the file is generated, so a checkout without it is not missing anything.
      if (found.state === 'missing') {
        const ignored = ignoredOutput(tree, baseDir, filePart);
        if (ignored === true || ignored === 'unfetched') return null;
        if (ignored === 'unreadable') return UNJUDGED;
      }
      const missing = missingUnless(
        found,
        `File "${filePart}" referenced by "${tool}" does not appear to exist in the repository`,
      );
      const verdict = cwd === '.' ? fileFromContext(tree, filePart, opts.scope, missing) : missing;
      if (verdict !== null) return verdict;
    }
  }

  // ── make <target> ──────────────────────────────────────────────────────────
  if (tool === 'make' && cwd !== null) {
    // An instruction file that sits next to its own Makefile (`tools/AGENTS.md`
    // beside `tools/Makefile`) documents that one, not the root's.
    const fileDir = opts.fileDir ?? '.';
    const makeCwd = cwd === '.' && fileDir !== '.' && targetsIn(repoMapOf(tree), fileDir, 'make').length > 0 ? fileDir : cwd;
    // A code span like `make sure` is English, not a make invocation.
    if (!opts.fenced && parts.length === 2 && MAKE_PROSE_WORDS.has(parts[1]!.toLowerCase())) return null;
    return validateMakeTargets(parts, tree, makeCwd);
  }

  // A root command in a nested instruction file may be meant for the file's own directory.
  const nested = cwd === '.' && opts.fileDir !== undefined && opts.fileDir !== '.';
  const startDir = nested ? opts.fileDir! : cwd;

  // ── just <recipe> (#399) ─────────────────────────────────────────────────────
  // Prose never reaches here: only code spans and shell fences yield a `just` command.
  if (tool === 'just' && startDir !== null) return validateJustRecipe(parts, tree, startDir, nested);

  // ── cargo <alias>, uv run <script>, poetry run <script> (#438) ────────────────
  // A misspelling of a name the repository defines, and nothing else: see misspelledTarget.
  if (tool === 'cargo' && startDir !== null) {
    const name = cargoAliasName(parts);
    const typo = name === undefined ? undefined : misspelledTarget(repoMapOf(tree), 'cargo-alias', startDir, name);
    return typo ? `cargo alias "${name}" does not appear in ${typo.file}, which defines "${typo.candidate}"` : null;
  }
  if ((tool === 'uv' || tool === 'poetry') && startDir !== null) {
    const name = pythonRunName(tool, parts);
    const typo = name === undefined ? undefined : misspelledTarget(repoMapOf(tree), 'pyproject-script', startDir, name);
    return typo ? `pyproject script "${name}" does not appear in ${typo.file}, which defines "${typo.candidate}"` : null;
  }

  // ── Direct script invocations: ./scripts/foo.sh ───────────────────────────
  if (baseDir && (tool.startsWith('./') || tool.startsWith('../'))) {
    // `./my_project/pyproject.toml`: an example project's file, not one of this checkout.
    if (hasTemplateSegment(tool)) return null;
    // #435: `./path/to/script.sh`, `./script.sh`: a placeholder, not a file of this checkout.
    if (isPlaceholderName(tool)) return null;
    // #378: a lone `./types.ts` in a prose code span of a nested instruction
    // file names the file beside it, the way a relative link would; a fenced
    // line, or one with arguments, is still run from the working directory.
    if (
      !opts.fenced &&
      parts.length === 1 &&
      cwd === '.' &&
      opts.fileDir !== undefined &&
      opts.fileDir !== '.' &&
      locate(tree, path.join(tree.root, opts.fileDir), tool).state === 'found'
    ) {
      return null;
    }
    const found = locate(tree, baseDir, tool);
    // pcic-2b6.8: a bare `./src` or `./docs/` in an inline code span is a
    // directory mention, not a script invocation — it is dead-references' to
    // judge. Only a shell-fence line (meant to be run) still reports an absent
    // extensionless `./gradlew`; an existing directory is never a missing script.
    if (parts.length === 1 && path.extname(tool.replace(/\/+$/, '')) === '') {
      if (found.state === 'found' && found.isDir) return null;
      if (!opts.fenced || tool.endsWith('/')) return null;
    }
    // #388: `./target/debug/<bin>` after the same file's `cargo build` is that build's
    // output, beside the Cargo.toml it builds: not a file a checkout is meant to hold.
    if (
      found.state === 'missing' &&
      tool.startsWith('./') &&
      opts.cargoOutputs?.has(binaryDir(tool)) === true &&
      locate(tree, baseDir, 'Cargo.toml').state === 'found'
    ) {
      return null;
    }
    const verdict = missingUnless(found, `Script "${tool}" does not appear to exist in the repository`);
    if (verdict !== null) return verdict;
  }

  // ── docker compose -f <file> ───────────────────────────────────────────────
  if (baseDir && tool === 'docker' && parts[1] === 'compose' && parts.includes('-f')) {
    const fIdx = parts.indexOf('-f');
    const composeFile = parts[fIdx + 1];
    if (composeFile && isLikelyFilePath(composeFile)) {
      const verdict = missingUnless(
        locate(tree, baseDir, composeFile),
        `Docker Compose file "${composeFile}" does not appear to exist in the repository`,
      );
      if (verdict !== null) return verdict;
    }
  }

  // ── dotnet test <project-or-solution> ─────────────────────────────────────
  if (baseDir && tool === 'dotnet' && parts[1] === 'test' && parts[2]) {
    const target = parts[2];
    if (isLikelyFilePath(target)) {
      const found = locate(tree, baseDir, target);
      // Outside the root: not judged at all, so the extension check below
      // cannot tell an existing outside file from a missing one either.
      if (found.state === 'outside') return null;
      const verdict = missingUnless(found, `dotnet test target "${target}" does not appear to exist`);
      if (verdict !== null) return verdict;
      if (!/\.(sln|csproj|fsproj)$/.test(target)) {
        return `dotnet test target "${target}" should be a .sln, .csproj, or .fsproj file`;
      }
    }
  }

  return null;
}

// ── Public detector ───────────────────────────────────────────────────────────

/**
 * Validates commands documented in instruction files against the repository's
 * actual scripts and file structure.
 *
 * Returns findings only for high-confidence breakages — missing package
 * scripts and missing file references.  Executable binary availability is
 * out of scope.
 */
export function detectCommandValidity(context: RepoContext): PromptCiIssue[] {
  // Copies: the cached analysis is shared with manifest-consistency.
  return analyzeCommands(context).issues.map((issue) => ({ ...issue }));
}

export type CommandAnalysis = {
  issues: PromptCiIssue[];
  /**
   * Every package-manager script occurrence this detector judged — valid,
   * broken, or uncheckable — as `"<line>:<script name>"`, keyed by
   * `InstructionFile.path`. The manifest-consistency script check uses it to
   * stay silent on the occurrences command-validity already owns, so one
   * command never yields two findings. Keyed by occurrence, not name: another
   * mention of the same script elsewhere in the file is still that check's to
   * judge.
   */
  evaluatedScripts: Map<string, Set<string>>;
};

/**
 * Both command-validity and manifest-consistency need the analysis; compute it
 * once per context.
 */
const analysisCache = new WeakMap<RepoContext, CommandAnalysis>();

export function analyzeCommands(context: RepoContext): CommandAnalysis {
  let analysis = analysisCache.get(context);
  if (!analysis) {
    analysis = computeCommandAnalysis(context);
    analysisCache.set(context, analysis);
  }
  return analysis;
}

function computeCommandAnalysis(context: RepoContext): CommandAnalysis {
  const issues: PromptCiIssue[] = [];
  const evaluatedScripts = new Map<string, Set<string>>();
  const reported = new Set<string>();
  const tree = treeFor(context);
  // pcic-x1vl: commands left unchecked because part of the tree could not be listed.
  const unchecked = new Map<string, UncheckedRef>();
  const workspaceDirs = new Set((context.workspaces ?? []).map((ws) => ws.dir).filter((dir) => dir !== '.'));
  // #399: one CI-contradiction finding per instruction file and package manager.
  const contradicted = new Set<string>();

  for (const file of context.files) {
    const commands = extractCommands(file.content);
    // #388: the cargo profiles this file's own `cargo build` commands write to.
    const cargoOutputs = cargoBuildOutputs(commands, tree);
    // pcic-oonz: the file's own lines, to confirm a rewrite's `find` text is
    // unambiguous there before the finding claims to be auto-applicable.
    const contentLines = file.content.split(/\r?\n/);
    const commentLines = htmlCommentLines(file.content);
    const structure = lineStructure(file.content);
    const evaluated = new Set<string>();
    const fileDir = path.relative(context.repoRoot, path.dirname(file.path)).replace(/\\/g, '/') || '.';
    const nearDir = fileDir.startsWith('..') ? '.' : fileDir;
    evaluatedScripts.set(file.path, evaluated);

    for (const cmd of commands) {
      // pcic-2b6.13: `cmd.cwd ?? '.'` used to turn an unknown directory (null,
      // after `cd /srv/app` or `cd $DIR`) into the repo root and validate the
      // command against the root manifest. Only a command with no cwd at all
      // (prose, which never carries a `cd`) runs from the root; null stays
      // unverifiable.
      const cwd = cmd.cwd === undefined ? '.' : cmd.cwd;
      let rewrite: ScriptRewrite | undefined;
      let elsewhere: { script: string; dirs: string[] } | undefined;
      let fileElsewhere: { file: string; dirs: string[] } | undefined;
      // pcic-1ik0.2: what the text around the command says, read only when it is needed (#411: dir-context.ts).
      const dc = directoryContext(structure, cmd.line, cmd.text, tree, nearDir);
      const framingOf = (): CommandContext => dc.framing();
      const blockCd = dc.blockCd;
      // Only a command run from the repo root is placed by the text around it.
      const hintDirs = (): string[] => (cwd === '.' ? dc.candidates().map((c) => c.dir) : []);
      const error = validateSegment(cmd.text, context, cwd, (name) => evaluated.add(`${cmd.line}:${name}`), {
        fenced: cmd.fenced === true,
        fileDir: nearDir,
        tree,
        ...(cwd !== null && cargoOutputs.has(cwd) ? { cargoOutputs: cargoOutputs.get(cwd)! } : {}),
        suggestScript: (r) => { rewrite = r; },
        scope: {
          hintDirs,
          get explicitRoot() { return cwd === '.' && framingOf().explicitRoot; },
          elsewhere: (script, dirs) => { elsewhere = { script, dirs }; },
          fileElsewhere: (file, dirs) => { fileElsewhere = { file, dirs }; },
        },
      });
      if (!error) {
        // #399: a command that names what exists can still contradict what CI does.
        if (commentLines[cmd.line - 1] !== true) {
          const contradiction = ciContradiction(context, tree, cmd.text, cwd, nearDir, framingOf);
          const key = contradiction && `${file.path}|${contradiction.tool}`;
          if (contradiction && key && !contradicted.has(key)) {
            contradicted.add(key);
            if (!mismatchReported(context, file, contradiction)) issues.push(ciContradictionIssue(file, cmd, contradiction));
          }
        }
        continue;
      }
      // A command in an HTML comment is text no reader sees: judged (so no other
      // detector re-reads it), never reported.
      if (commentLines[cmd.line - 1] === true) continue;
      // #435: likewise a prose command its sentence offers as an example of how to write one.
      if (cmd.fenced !== true && illustrativeMention(file.content, cmd.line, cmd.text)) continue;
      // #399: CI runs this command, however it is spelled, in the same directory, so it
      // works: whatever this check made of it, it is never reported.
      if (ciVerified(context, cmd.text, cwd)) continue;
      if (error === UNJUDGED) {
        const evidence = `Not checked: \`${cmd.text}\``;
        const entry = unchecked.get(evidence) ?? { filePaths: new Set(), fileLines: new Map(), evidence };
        entry.filePaths.add(file.path);
        const seen = entry.fileLines.get(file.path);
        if (seen === undefined || cmd.line < seen) entry.fileLines.set(file.path, cmd.line);
        unchecked.set(evidence, entry);
        continue;
      }

      // Deduplicate same command text appearing twice in the same file
      const dedupeKey = `${file.path}|${cmd.text}`;
      if (reported.has(dedupeKey)) continue;
      reported.add(dedupeKey);

      // pcic-oonz: a MISSPELLED script name with exactly one close match in the
      // manifest that would have run it is a mechanical rewrite — provided the
      // difference is a typo rather than a reference to a real sibling script
      // (`isMechanicalRename`; `test:api` vs `test:app` is not), and the text
      // to replace appears exactly once on the line, so the edit cannot land on
      // another command that shares it.
      //
      // Only where the edit cannot change what the sentence means (editBlocker):
      // an edit is applied unseen in a fix PR on someone else's repository.
      const mechanical =
        rewrite?.mechanical === true && countOnLine(contentLines[cmd.line - 1] ?? '', rewrite.find) === 1;
      const editContext = mechanical
        ? editBlocker(
            cmd,
            contentLines,
            commentLines[cmd.line - 1] === true,
            framingOf(),
            blockCd.any
              ? 'an earlier line of its block changes directory'
              : dc.earlierSteps().length > 0
                ? 'an earlier step of its procedure changes directory'
                : undefined,
            singlePackageRepo(context, tree),
            rewrite?.viaRoot === true,
          )
        : undefined;
      const fix = mechanical && editContext === undefined ? rewrite : undefined;
      // A candidate too close to a different script to apply is still worth
      // naming — cautiously, and in the recommendation rather than the summary,
      // so nothing reads as a verdict.
      const hint =
        rewrite && !fix
          ? ` The manifest defines "${rewrite.candidate}", which is close to "${rewrite.missing}"; ` +
            (editContext
              ? `it may be what was meant, but ${editContext}, so it was left unedited; check before changing it.`
              : 'it may be what was meant, but it is near enough to be a different script, so check before changing it.')
          : '';

      if (elsewhere) {
        // #388: "run `pnpm build:watch` in the package folder" places the command in a
        // workspace package without naming one; when a declared workspace package
        // defines the script, the text already says where it runs.
        if (framingOf().inPackageDir && elsewhere.dirs.some((dir) => workspaceDirs.has(dir))) continue;
        // pcic-1ik0.2: the script exists, in a package the text does not point at.
        const named = elsewhere.dirs.slice(0, 3).map((d) => `${d}/package.json`);
        const more = elsewhere.dirs.length - named.length;
        const where = `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
        const dir = elsewhere.dirs[0]!;
        issues.push({
          id: issueId(fileIdPath(file), cmd.text),
          severity: 'info',
          category: 'command_validity',
          title: `Command may need a working directory: \`${cmd.text.split(/\s+/).slice(0, 3).join(' ')}\``,
          summary:
            `${error}, but ${where} defines "${elsewhere.script}". ` +
            'Nothing near the command names that directory, so it may be meant to run from there.',
          filePaths: [file.path],
          locations: [{ filePath: file.path, startLine: cmd.line, endLine: cmd.line }],
          evidence: [`Command: \`${cmd.text}\``, `In file: ${file.path}`, `Defined in: ${where}`],
          recommendation:
            `If the command runs from \`${dir}/\`, say so next to it (for example "from \`${dir}/\`", or \`cd ${dir} && ${cmd.text}\`) ` +
            'so a reader or an agent runs it in the right place. If the script was renamed or removed, update the instruction file.',
          confidence: 0.6,
          // #399: the script exists, only elsewhere: a hint, not a manifest miss.
          tags: [UNSCORED_TAG, COMMAND_TIER_TAGS.hint],
        });
        continue;
      }

      if (fileElsewhere) {
        // #411: the file exists, relative to a package directory the text does not point at.
        const named = fileElsewhere.dirs.slice(0, 3).map((d) => `${d}/${fileElsewhere!.file}`);
        const more = fileElsewhere.dirs.length - named.length;
        const where = `${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
        const dir = fileElsewhere.dirs[0]!;
        issues.push({
          // The same id as the missing-file finding it replaces, as for a script found elsewhere.
          id: issueId(fileIdPath(file), cmd.text),
          severity: 'info',
          category: 'command_validity',
          title: `Command may need a working directory: \`${cmd.text.split(/\s+/).slice(0, 3).join(' ')}\``,
          summary:
            `"${fileElsewhere.file}" is not at the repository root, but ${where} exists. ` +
            'Nothing near the command names that directory, so it may be meant to run from there.',
          filePaths: [file.path],
          locations: [{ filePath: file.path, startLine: cmd.line, endLine: cmd.line }],
          evidence: [`Command: \`${cmd.text}\``, `In file: ${file.path}`, `Found at: ${where}`],
          recommendation:
            `If the command runs from \`${dir}/\`, say so next to it (for example "from \`${dir}/\`", or \`cd ${dir} && ${cmd.text}\`) ` +
            'so a reader or an agent runs it in the right place. If the file moved or was removed, update the instruction file.',
          confidence: 0.6,
          tags: [UNSCORED_TAG, COMMAND_TIER_TAGS.hint],
        });
        continue;
      }

      const id = issueId(fileIdPath(file), cmd.text);
      issues.push({
        id,
        severity: 'warning',
        category: 'command_validity',
        title: `Possible reference to missing command or file: \`${cmd.text.split(/\s+/).slice(0, 3).join(' ')}\``,
        summary: fix
          ? `${error}. The closest script name the manifest defines is "${fix.candidate}".`
          : error,
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: cmd.line, endLine: cmd.line }],
        evidence: [`Command: \`${cmd.text}\``, `In file: ${file.path}`],
        recommendation:
          'Verify the command. If the script was renamed, update the instruction file. ' +
          'If it is an illustrative example, wrap it in a placeholder like <script-name> to suppress this finding.' +
          (fix ? ` If "${fix.candidate}" is what was meant, \`promptci fix --issue ${id}\` makes the rename.` : '') +
          hint,
        ...(fix
          ? {
              fixRecipe: `Rename the script in this command: \`${fix.find}\` -> \`${fix.replace}\`.`,
              // pcic-1ik0.18: OPT-IN ONLY. A slip inside one word can still
              // turn a command into a different, existing one (`test:from` ->
              // `test:form`, `db:seed` -> `db:speed`), and no rule over two
              // names can tell which was meant. So the edit is never applied
              // unattended: `promptci fix` and an autopilot skip it, and
              // `applyFixRecipe` applies it only with `optIn` (the caller named
              // the finding: `promptci fix --issue <id>`), replacing that one
              // occurrence on that one line.
              autoApplySafe: false,
              fixEdits: [{ filePath: file.path, line: cmd.line, find: fix.find, replace: fix.replace }],
            }
          : {}),
        confidence: 0.8,
        // #395: an unscored hint until the check is about 80% right on repositories it was not tuned on.
        // #399: the tier after it, so each kind of finding can be measured on its own.
        tags: [UNSCORED_TAG, tierOf(error)],
      });
    }
  }

  // One info finding per manifest the check relied on and could not parse: about the manifest, not
  // about anyone's instructions, so it never carries the weight of a warning.
  for (const manifest of [...(corruptUsed.get(tree) ?? [])].sort()) {
    const rel = path.relative(tree.root, manifest).split(path.sep).join('/');
    issues.push({
      id: issueId('', `(unparsable ${rel})`),
      severity: 'info',
      category: 'command_validity',
      title: `Could not parse ${rel}`,
      summary: `${rel} is not a valid JSON object, so the commands that depend on its scripts were not checked.`,
      filePaths: [manifest],
      locations: [{ filePath: manifest }],
      evidence: [`File: ${rel}`],
      recommendation: `Fix the syntax of ${rel}; commands documented to run there are checked once it parses.`,
      confidence: 0.9,
      tags: [UNSCORED_TAG, COMMAND_TIER_TAGS.hint],
    });
  }

  if (unchecked.size > 0) {
    // Stands in for command findings, so it is unscored like them (#395).
    issues.push({ ...incompleteCheckIssue(tree, [...unchecked.values()], {
      id: issueId('', '(command check incomplete)'),
      category: 'command_validity',
      title: 'Command check incomplete: part of the repository could not be read',
      unit: 'command',
      unknown: 'The files they name may or may not exist',
      finding: 'missing-command',
    }), tags: [UNSCORED_TAG, COMMAND_TIER_TAGS.hint] });
  }

  return { issues, evaluatedScripts };
}
