/**
 * The repository map (#411): where things live in the repository, built once per
 * scan and shared by every check that asks "does this exist, and where?".
 *
 * Command and path checks used to answer that question each with a walk of
 * their own (command-validity's package index, dead-references' manifest
 * directories) and each with its own idea of where a package starts. The map
 * is the one answer: one breadth-first walk of the tree, recording every
 * directory that holds a manifest or build file, the scripts of every
 * package.json, and whether the walk saw the whole repository.
 *
 * What the map does NOT decide is what a piece of instruction text means:
 * which directory a command runs in, or which package a path is written
 * relative to. That is the directory-context reader's job; it proposes
 * directories, and the map confirms what is in them.
 *
 * Unknown is never absent. A manifest a caller's inventory lists without its
 * bytes (`unfetched`), one that cannot be read (`unreadable`) or parsed
 * (`corrupt`), a directory that could not be listed, and a walk that stopped
 * at its bound all leave the map `incomplete` or say so per directory, so a
 * check can tell "defined nowhere" from "not seen".
 *
 * #438: the same walk also notes where the files that declare workspaces of
 * other ecosystems (cargo, uv, poetry, go.work, gradle, maven), the targets
 * that are not npm scripts (Makefile, justfile, pyproject scripts, Cargo
 * aliases) and the GitHub Actions workflows are. Those three sections
 * (`workspaces`, `targets`, `ci`) are read from the tree the first time a
 * check asks for them, once per map, so a scan no check of which needs them
 * reads none of those files. Each entry carries its own `state` and
 * `complete`: the map's `incomplete` keeps its meaning for the checks that
 * already read it.
 *
 * Deterministic and offline: directories are visited in sorted order, paths
 * are repo-relative POSIX, and nothing here reads the clock or the network.
 */

import * as path from 'node:path';
import micromatch from 'micromatch';
import type { RepoTree, TreeEntry } from './repo-tree.js';
import { makefileDefines, parseMakefileTargets } from './makefile.js';
import {
  joinRepoDir,
  parseGoWork,
  parseGradleSettings,
  parseJustfile,
  parseMavenModules,
  parseTomlSubset,
  tomlStrings,
  tomlTable,
  workflowWorkingDirectories,
} from './repo-map-formats.js';
import type { TomlTable, TomlValue, WorkflowJobDir } from './repo-map-formats.js';

// ── What the walk records ────────────────────────────────────────────────────

/**
 * Files that make a directory a package root of some ecosystem. A directory
 * holding one is where that package's own documentation writes paths from.
 */
export const PACKAGE_MANIFESTS: readonly string[] = ['package.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'Cargo.toml', 'go.mod'];

/** Manifests of other JS package managers: a repository holding one is not certainly a set of npm packages. */
export const FOREIGN_MANIFESTS: ReadonlySet<string> = new Set(['package.yaml', 'package.json5', 'rush.json']);

/**
 * JavaScript lockfiles by the package manager that writes them (#437). A directory
 * holding one is the root of a workspace that manager installs.
 */
export const LOCKFILE_MANAGERS: ReadonlyArray<readonly [string, JsPackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
];

/** Files that declare a workspace of packages, or a build entry point, recorded for the checks that read them. */
const OTHER_MAP_FILES = [
  'pnpm-workspace.yaml', 'go.work', 'deno.json', 'deno.jsonc',
  'GNUmakefile', 'makefile', 'Makefile', 'justfile', 'Justfile', '.justfile',
  ...LOCKFILE_MANAGERS.map(([file]) => file),
];

const MAP_FILES: ReadonlySet<string> = new Set([...PACKAGE_MANIFESTS, ...FOREIGN_MANIFESTS, ...OTHER_MAP_FILES]);

/** .NET solution and project files, recorded by extension (#411). */
export const DOTNET_PROJECT_RE = /\.(?:sln|slnx|csproj|fsproj|vbproj)$/i;

const isMapFile = (name: string): boolean => MAP_FILES.has(name) || DOTNET_PROJECT_RE.test(name);

/**
 * #411: directories whose projects are not the repository's own: test fixtures,
 * documentation and vendored or third-party code. A Go module under `testdata/` or a
 * .NET sample under `docs/` does not make the repository a Go or .NET project.
 */
const NOT_THE_PROJECT_DIRS: ReadonlySet<string> = new Set([
  'fixtures', 'fixture', '__fixtures__', 'testdata', 'test-data', 'test_data',
  'docs', 'doc', 'documentation', 'vendor', 'vendored', 'third_party', 'third-party', 'thirdparty',
]);

/**
 * Directories that may hold the product as well as worked examples (`samples/App` can be
 * the only project a repository has): a project file there neither proves the stack nor
 * rules it out.
 */
const MAYBE_THE_PROJECT_DIRS: ReadonlySet<string> = new Set([
  'examples', 'example', 'samples', 'sample', 'external', 'externals',
]);

/** A package.json larger than this is not read: a hostile or generated manifest must not stall a scan. */
export const MAX_MANIFEST_BYTES = 512 * 1024;

/**
 * Directories visited, and how deep. Bounded so a huge repository cannot
 * stall a scan; past either bound the map is `incomplete`. The bound is set
 * for real monorepos (tens of thousands of directories, packages twenty levels
 * down), not for a sample: a map that stops early cannot say where a nested
 * workspace's script lives.
 */
const MAX_MAP_DIRS = 50_000;
const MAX_MAP_DEPTH = 32;

/**
 * #438: files read for one lazily built section, and names kept from one
 * file. Set for real monorepos (thousands of crates or modules) like the
 * bounds above; past either the entry says so (`bounded`, or not `complete`).
 */
const MAX_MAP_READS = 5_000;
const MAX_MAP_NAMES = 5_000;

const DEFAULT_BOUNDS: MapBounds = { maxDirs: MAX_MAP_DIRS, maxDepth: MAX_MAP_DEPTH, maxReads: MAX_MAP_READS, maxNames: MAX_MAP_NAMES };

/** GNU make's lookup order when no `-f` is given, and just's. The first present is the one the tool reads. */
const MAKEFILE_NAMES = ['GNUmakefile', 'makefile', 'Makefile'];
/** just takes `justfile` or `.justfile` in any case, and refuses to pick when a directory holds several. */
const JUSTFILE_NAME_RE = /^\.?justfile$/i;
const GRADLE_SETTINGS_NAMES = ['settings.gradle', 'settings.gradle.kts'];
const CARGO_CONFIG_NAMES = ['config.toml', 'config'];
const WORKFLOW_DIR = '.github/workflows';

/**
 * Directories never walked: version control, and trees that hold installed
 * dependencies or caches, never the repository's own packages. A vendored
 * copy of a third-party package.json there is not a script this repository
 * defines, and walking them would spend the bound before the real packages.
 */
const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  '.git', 'node_modules', 'bower_components', 'jspm_packages', '.yarn',
  '.venv', 'venv', '__pycache__', '.tox', '.nox', '.mypy_cache', '.pytest_cache',
  'Pods', '.gradle', '.cache',
]);

/** A JavaScript package manager a lockfile or `packageManager` field can name. */
export type JsPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** The name and scripts of a package.json, and its `packageManager` field when it has one (#437). */
export type NpmManifest = { name?: string; scripts: Record<string, string>; packageManager?: string };

/**
 * A package.json as read: its scripts; `unreadable` when it (or a directory on
 * the way) could not be read, so whether a script exists is unknown; `corrupt`
 * when it is not a JSON object; `unfetched` when a caller's inventory lists it
 * without its bytes (pcic-csf), which is nothing to report.
 */
export type NpmManifestRead = NpmManifest | 'unreadable' | 'unfetched' | 'corrupt';

/** One directory of the map: a directory holding at least one manifest or build file. */
export type MapDir = {
  /** Repo-relative POSIX path, `.` for the root. */
  dir: string;
  /** The manifest and build file names present as regular files, sorted. */
  files: readonly string[];
  /**
   * Manifest and build file names present as symbolic links, sorted. Not a
   * package root on their own (a link may point anywhere); a linked
   * package.json inside the tree is still read for its scripts.
   */
  linked: readonly string[];
  /** The package.json, when `files` has one. */
  npm?: NpmManifestRead;
};

/**
 * #438: how far the map got with one file it reads lazily. Only `read` has
 * contents; none of the others means "declares nothing":
 *  - `unreadable`: on disk and the read failed, or a link out of the repository;
 *  - `unfetched`: a caller's inventory lists it without its bytes;
 *  - `corrupt`: read, and not well formed enough to list what it declares;
 *  - `bounded`: larger than {@link MAX_MANIFEST_BYTES}, or past the map's read bound.
 */
export type MapReadState = 'read' | 'unreadable' | 'unfetched' | 'corrupt' | 'bounded';

/** The ecosystems whose workspace declarations the map reads beside npm's. */
export type WorkspaceKind = 'cargo' | 'uv' | 'poetry' | 'go' | 'gradle' | 'maven';

/**
 * One workspace declaration: a Cargo.toml `[workspace]`, a pyproject.toml
 * `[tool.uv.workspace]`, the local path dependencies of a poetry project
 * (poetry has no workspace table: path dependencies are how its monorepos are
 * wired), a go.work, a Gradle settings file, or a pom.xml with `<modules>`.
 */
export type Workspace = {
  kind: WorkspaceKind;
  /** The directory of the declaring file, repo-relative POSIX (`.` = root). */
  root: string;
  /** The declaring file, repo-relative POSIX. */
  file: string;
  state: MapReadState;
  /**
   * Member directories, repo-relative POSIX, sorted, exclusions already taken
   * out. A literal entry is listed as declared, whether or not the directory
   * exists; a glob is expanded against the directories the walk saw holding
   * that ecosystem's manifest. The root is listed only when the declaration
   * names it (`use .`). Cargo also makes every path dependency under the root
   * a member; those are not read, see {@link workspaceMembership}.
   */
  members: readonly string[];
  /** Directories the declaration excludes (cargo `exclude`, uv `exclude`), resolved the same way, sorted. */
  exclude: readonly string[];
  /**
   * False when `members` may not be every member: the file was not read, an
   * entry could not be resolved (a path out of the repository, a pattern this
   * does not expand, a computed Gradle include, a `${property}` module), a
   * glob was expanded over a walk that did not see the whole tree, or the
   * list was cut at the bound.
   */
  complete: boolean;
};

/** The kinds of targets the map reads beside npm scripts. */
export type TargetKind = 'make' | 'just' | 'pyproject-script' | 'cargo-alias';

/** The targets one file declares for the directory it applies to. */
export type TargetSet = {
  kind: TargetKind;
  /** The declaring file, repo-relative POSIX (`tools/Makefile`, `.cargo/config.toml`). */
  file: string;
  state: MapReadState;
  /** Target names, sorted. */
  names: readonly string[];
  /** Makefile pattern rules (`%.o`, `build-%`), sorted; other kinds have none. */
  patterns: readonly string[];
  /**
   * False when the file can define names this reader cannot list: it was not
   * read, a Makefile includes another or computes a target name, a justfile
   * imports another, pyproject marks `scripts` as dynamic, or the list was
   * cut at the bound.
   */
  complete: boolean;
};

/** One workflow under `.github/workflows`: where its jobs and `run:` steps start. */
export type CiWorkflow =
  | {
      state: 'read';
      /** By the 1-based line of each `run:` key: the directory the step starts in, or `null` when it cannot be known. */
      runs: ReadonlyMap<number, string | null>;
      /** The jobs, in file order, with the directory their steps default to. */
      jobs: readonly WorkflowJobDir[];
    }
  | { state: Exclude<MapReadState, 'read'> };

export type RepoMap = {
  /** Every directory holding a manifest or build file, in walk order (breadth-first, sorted). */
  dirs: ReadonlyMap<string, MapDir>;
  /**
   * The walk did not see the whole tree: a bound was reached, a directory
   * could not be listed, a package.json could not be read or parsed, or a
   * link's target could not be read.
   */
  incomplete: boolean;
  /**
   * #438: a directory was not listed (a bound was reached, or the listing
   * failed), so a file may sit where the walk never looked. Narrower than
   * `incomplete`: a package.json that does not parse hides no Makefile.
   */
  unlisted: boolean;
  /**
   * A layout the map cannot read as npm packages: another JS manifest format,
   * a deno.json with tasks, or a link that leaves the repository.
   */
  foreign: boolean;
  /** Directories whose package.json a caller's inventory lists but never fetched. */
  unfetched: readonly string[];
  /**
   * #438: every non-npm workspace declaration, in walk order. A file that
   * could not be read has an entry too (`state` says why), so "declares no
   * workspace" and "not seen" stay apart; an unread pyproject.toml has one for
   * `uv` and one for `poetry`. Read on first use.
   */
  readonly workspaces: readonly Workspace[];
  /**
   * #438: targets other than npm scripts, by the directory they apply to
   * (`.` = root; Cargo aliases belong to the directory holding `.cargo`).
   * Each directory's sets are ordered by kind, then file; a directory with
   * several justfiles (just refuses to pick one) has a set for each. Read on
   * first use.
   */
  readonly targets: ReadonlyMap<string, readonly TargetSet[]>;
  /**
   * #438: the workflows of `.github/workflows`, by repo-relative POSIX path,
   * sorted: the working directory of every job and `run:` step. Read on first use.
   */
  readonly ci: ReadonlyMap<string, CiWorkflow>;
};

/** The walk's bounds. Parameters only so tests can reach them. */
export type MapBounds = {
  maxDirs: number;
  maxDepth: number;
  /** Files read for each of `workspaces`, `targets` and `ci`; a file past it is `bounded`. */
  maxReads: number;
  /** Names kept from one file (targets, workspace members); a longer list is cut and not `complete`. */
  maxNames: number;
};

// ── Reading a package.json ───────────────────────────────────────────────────

/**
 * The name and scripts of the package.json at `packageJsonPath` (absolute);
 * `null` when there is none. Looked up through the tree (pcic-x1vl), so a
 * manifest path that leaves the root is never touched and a manifest committed
 * as a link out of the tree is not read.
 */
export function readNpmManifest(tree: RepoTree, packageJsonPath: string): NpmManifestRead | null {
  const found = tree.lookup(packageJsonPath);
  if (found.state === 'unreadable') return 'unreadable';
  if (found.state !== 'found' || found.isDir) return null;
  // pcic-csf: listed without its bytes, the scripts are unknown, not absent.
  // Oversized is treated the same (pcic-1ik0.2): nothing a user could fix.
  const read = tree.readText(packageJsonPath, { maxBytes: MAX_MANIFEST_BYTES });
  if (read.state === 'unreadable') return 'unreadable';
  if (read.state === 'unfetched' || read.state === 'too-large') return 'unfetched';
  if (read.state !== 'found') return null;
  try {
    const parsed = JSON.parse(read.content) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'corrupt';
    const scripts =
      typeof parsed.scripts === 'object' && parsed.scripts !== null && !Array.isArray(parsed.scripts)
        ? Object.fromEntries(
            Object.entries(parsed.scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
          )
        : {};
    return {
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
      scripts,
      ...(typeof parsed.packageManager === 'string' ? { packageManager: parsed.packageManager } : {}),
    };
  } catch {
    // Corrupt JSON is not "no scripts": whether a script exists is unknown.
    return 'corrupt';
  }
}

// ── Building the map ─────────────────────────────────────────────────────────

const mapCache = new WeakMap<RepoTree, RepoMap>();

/**
 * The repository map of `tree`, built on first use and shared by every check
 * of the scan (the tree is one per scan). Walks everything under the root but
 * version control and dependency or cache trees ({@link SKIPPED_DIRS}); dot
 * directories are walked (`.github/actions/release/package.json` is a
 * package). Links are not followed: one that leaves the repository marks the
 * map `foreign`.
 */
export function repoMapOf(tree: RepoTree): RepoMap {
  const cached = mapCache.get(tree);
  if (cached) return cached;
  const map = buildRepoMap(tree);
  mapCache.set(tree, map);
  return map;
}

/** The walk behind {@link repoMapOf}; the bounds are parameters only so tests can reach them. */
export function buildRepoMap(tree: RepoTree, limits: Partial<MapBounds> = {}): RepoMap {
  const bounds: MapBounds = { ...DEFAULT_BOUNDS, ...limits };
  const dirs = new Map<string, MapDir>();
  const located: Located = { workspaces: [], targets: [], workflows: [] };
  const unfetched: string[] = [];
  let incomplete = false;
  let unlisted = false;
  let foreign = false;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: '', depth: 0 }];
  for (let next = 0; next < queue.length; next++) {
    if (next >= bounds.maxDirs) {
      incomplete = true;
      unlisted = true;
      break;
    }
    const { dir, depth } = queue[next]!;
    const abs = dir ? path.join(tree.root, dir) : tree.root;
    const listing = tree.entries(abs);
    if (listing === 'unreadable') {
      incomplete = true;
      unlisted = true;
    }
    if (typeof listing === 'string') continue;
    const names = [...listing.keys()].sort();
    const files = names.filter((n) => isMapFile(n) && listing.get(n)!.isFile());
    const linked = names.filter((n) => isMapFile(n) && listing.get(n)!.isSymbolicLink());
    if (files.length > 0 || linked.length > 0) {
      const entry: MapDir = { dir: dir || '.', files, linked };
      if (files.includes('package.json') || linked.includes('package.json')) {
        const npm = readNpmManifest(tree, path.join(abs, 'package.json'));
        if (npm === 'unfetched') unfetched.push(dir || '.');
        else if (npm === 'unreadable' || npm === 'corrupt') incomplete = true;
        if (npm) entry.npm = npm;
      }
      dirs.set(dir || '.', entry);
    }
    locate(located, dir || '.', listing);
    const present = [...files, ...linked];
    if (present.some((n) => FOREIGN_MANIFESTS.has(n))) foreign = true;
    for (const deno of ['deno.json', 'deno.jsonc']) {
      if (!present.includes(deno)) continue;
      const text = tree.readText(path.join(abs, deno), { maxBytes: MAX_MANIFEST_BYTES });
      // Tasks are deno's scripts. A file that cannot be read may hold them.
      if (text.state !== 'found' || /"tasks"\s*:/.test(text.content)) foreign = true;
    }
    for (const name of names) {
      const item = listing.get(name)!;
      if (item.isSymbolicLink()) {
        // A link that leaves the repository points at content this scan never reads.
        const target = tree.lookup(path.join(abs, name)).state;
        if (target === 'outside') foreign = true;
        else if (target === 'unreadable') incomplete = true;
        continue;
      }
      if (!item.isDirectory() || SKIPPED_DIRS.has(name)) continue;
      // A directory below the depth bound could hold a manifest nobody read.
      if (depth >= bounds.maxDepth) {
        incomplete = true;
        unlisted = true;
        continue;
      }
      queue.push({ dir: dir ? `${dir}/${name}` : name, depth: depth + 1 });
    }
  }
  // #438: the sections below are read when first asked for, once, and never if no check asks.
  const lazy = <T>(build: () => T): (() => T) => {
    let built: { value: T } | undefined;
    return () => (built ??= { value: build() }).value;
  };
  const workspaces = lazy(() => readWorkspaces(tree, located.workspaces, dirs, incomplete, bounds));
  const targets = lazy(() => readTargets(tree, located.targets, bounds));
  const ci = lazy(() => readCiWorkflows(tree, located.workflows, bounds));
  return {
    dirs,
    incomplete,
    unlisted,
    foreign,
    unfetched,
    get workspaces() {
      return workspaces();
    },
    get targets() {
      return targets();
    },
    get ci() {
      return ci();
    },
  };
}

// ── The lazily read sections (#438) ──────────────────────────────────────────

type WorkspaceSource = 'Cargo.toml' | 'pyproject.toml' | 'go.work' | 'gradle' | 'pom.xml';

/** Where the walk saw the files the lazy sections read. `dir` is the directory the file applies to. */
type Located = {
  workspaces: Array<{ dir: string; file: string; source: WorkspaceSource }>;
  targets: Array<{ dir: string; file: string; kind: TargetKind }>;
  workflows: string[];
};

/** Note the workspace, target and workflow files of one listed directory (`.` = root). Reads nothing. */
function locate(located: Located, dir: string, listing: ReadonlyMap<string, TreeEntry>): void {
  // A link is read through the tree, which follows it only inside the repository.
  const has = (name: string): boolean => {
    const entry = listing.get(name);
    return entry !== undefined && (entry.isFile() || entry.isSymbolicLink());
  };
  const at = (name: string): string => (dir === '.' ? name : `${dir}/${name}`);

  const makefile = MAKEFILE_NAMES.find(has);
  if (makefile) located.targets.push({ dir, file: at(makefile), kind: 'make' });
  for (const name of [...listing.keys()].filter((n) => JUSTFILE_NAME_RE.test(n) && has(n)).sort()) {
    located.targets.push({ dir, file: at(name), kind: 'just' });
  }
  if (has('pyproject.toml')) {
    located.targets.push({ dir, file: at('pyproject.toml'), kind: 'pyproject-script' });
    located.workspaces.push({ dir, file: at('pyproject.toml'), source: 'pyproject.toml' });
  }
  if (has('Cargo.toml')) located.workspaces.push({ dir, file: at('Cargo.toml'), source: 'Cargo.toml' });
  if (has('go.work')) located.workspaces.push({ dir, file: at('go.work'), source: 'go.work' });
  const settings = GRADLE_SETTINGS_NAMES.find(has);
  if (settings) located.workspaces.push({ dir, file: at(settings), source: 'gradle' });
  if (has('pom.xml')) located.workspaces.push({ dir, file: at('pom.xml'), source: 'pom.xml' });

  // `.cargo/config.toml` configures cargo for the directory that holds `.cargo`.
  if (path.posix.basename(dir) === '.cargo') {
    const config = CARGO_CONFIG_NAMES.find(has);
    if (config) located.targets.push({ dir: path.posix.dirname(dir), file: at(config), kind: 'cargo-alias' });
  }
  if (dir === WORKFLOW_DIR) {
    // The same files the workflow reader takes: regular `.yml` / `.yaml` files, sorted.
    for (const name of [...listing.keys()].sort()) {
      if (listing.get(name)!.isFile() && /\.ya?ml$/i.test(name)) located.workflows.push(at(name));
    }
  }
}

type LocatedRead = { state: 'read'; content: string } | { state: Exclude<MapReadState, 'read'> };

/** One located file through the tree, against the section's read bound; `null` when it is no longer there. */
function readLocated(tree: RepoTree, file: string, budget: { left: number }): LocatedRead | null {
  if (budget.left <= 0) return { state: 'bounded' };
  budget.left--;
  const read = tree.readText(path.join(tree.root, ...file.split('/')), { maxBytes: MAX_MANIFEST_BYTES });
  switch (read.state) {
    case 'found':
      return { state: 'read', content: read.content };
    case 'too-large':
      return { state: 'bounded' };
    case 'unfetched':
      return { state: 'unfetched' };
    case 'unreadable':
    case 'outside':
      return { state: 'unreadable' };
    default:
      return null;
  }
}

/** `names` without repeats, sorted, cut at `max`. */
function sortedNames(names: Iterable<string>, max: number): { names: string[]; cut: boolean } {
  const sorted = [...new Set(names)].sort();
  return sorted.length > max ? { names: sorted.slice(0, max), cut: true } : { names: sorted, cut: false };
}

const isAtOrUnder = (dir: string, parent: string): boolean => parent === '.' || dir === parent || dir.startsWith(`${parent}/`);

// Targets.

type DeclaredTargets = { names: string[]; patterns: string[]; complete: boolean };

/** What one target file declares; `null` when it is not well formed, `undefined` when it declares no targets at all. */
function declaredTargets(kind: TargetKind, content: string): DeclaredTargets | null | undefined {
  if (kind === 'make') {
    const facts = parseMakefileTargets(content);
    return { names: facts.targets, patterns: facts.patterns, complete: !facts.unverifiable };
  }
  if (kind === 'just') return { ...parseJustfile(content), patterns: [] };
  const toml = parseTomlSubset(content);
  if (!toml) return null;
  if (kind === 'cargo-alias') {
    const alias = tomlTable(toml, 'alias');
    return alias ? { names: [...alias.keys()], patterns: [], complete: true } : undefined;
  }
  // PEP 621 console scripts and poetry's own table. A build backend fills in `dynamic` scripts.
  const tables = [tomlTable(toml, 'project', 'scripts'), tomlTable(toml, 'tool', 'poetry', 'scripts')].filter((t) => t !== undefined);
  const dynamic = tomlStrings(tomlTable(toml, 'project')?.get('dynamic'))?.includes('scripts') ?? false;
  if (tables.length === 0 && !dynamic) return undefined;
  return { names: tables.flatMap((t) => [...t.keys()]), patterns: [], complete: !dynamic };
}

const TARGET_KIND_ORDER: readonly TargetKind[] = ['make', 'just', 'pyproject-script', 'cargo-alias'];

function readTargets(tree: RepoTree, files: Located['targets'], bounds: MapBounds): Map<string, TargetSet[]> {
  const byDir = new Map<string, TargetSet[]>();
  const budget = { left: bounds.maxReads };
  for (const { dir, file, kind } of files) {
    const read = readLocated(tree, file, budget);
    if (!read) continue;
    const declared = read.state === 'read' ? declaredTargets(kind, read.content) : null;
    if (declared === undefined) continue;
    let set: TargetSet;
    if (declared === null) {
      set = { kind, file, state: read.state === 'read' ? 'corrupt' : read.state, names: [], patterns: [], complete: false };
    } else {
      const names = sortedNames(declared.names, bounds.maxNames);
      const patterns = sortedNames(declared.patterns, bounds.maxNames);
      set = { kind, file, state: 'read', names: names.names, patterns: patterns.names, complete: declared.complete && !names.cut && !patterns.cut };
    }
    const list = byDir.get(dir) ?? [];
    list.push(set);
    byDir.set(dir, list);
  }
  for (const list of byDir.values()) {
    list.sort((a, b) => TARGET_KIND_ORDER.indexOf(a.kind) - TARGET_KIND_ORDER.indexOf(b.kind) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  }
  return byDir;
}

// Workspaces.

type DeclaredWorkspace = {
  kind: WorkspaceKind;
  members: string[];
  exclude: string[];
  complete: boolean;
  /** The manifest a member directory holds: what a glob is expanded against. None: globs are not expanded. */
  manifest?: string;
};

/** A key that should hold a list of strings: absent is an empty list, anything else is not readable. */
function stringList(table: TomlTable, key: string): { values: string[]; ok: boolean } {
  const value = table.get(key);
  if (value === undefined) return { values: [], ok: true };
  const values = tomlStrings(value);
  return values ? { values, ok: true } : { values: [], ok: false };
}

/** The local directories a poetry dependency table points at (`{ path = "../lib" }`), archives left out. */
function poetryPathDependencies(table: TomlTable | undefined): string[] {
  const out: string[] = [];
  const visit = (value: TomlValue): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value instanceof Map) {
      const target = value.get('path');
      if (typeof target === 'string' && !/\.(?:whl|zip|tar\.gz|tar\.bz2|tgz|egg)$/i.test(target)) out.push(target);
    }
  };
  for (const value of table?.values() ?? []) visit(value);
  return out;
}

/** The workspaces one file declares (none is `[]`); `null` when it is not well formed. */
function declaredWorkspaces(source: WorkspaceSource, content: string): DeclaredWorkspace[] | null {
  if (source === 'go.work') {
    const uses = parseGoWork(content);
    return uses && [{ kind: 'go', members: uses, exclude: [], complete: true }];
  }
  if (source === 'gradle') {
    const settings = parseGradleSettings(content);
    return [{ kind: 'gradle', members: settings.names, exclude: [], complete: settings.complete }];
  }
  if (source === 'pom.xml') {
    const modules = parseMavenModules(content);
    if (!modules) return null;
    // A pom with no modules is one project, not an aggregator.
    return modules.names.length === 0 && modules.complete ? [] : [{ kind: 'maven', members: modules.names, exclude: [], complete: modules.complete }];
  }
  const toml = parseTomlSubset(content);
  if (!toml) return null;
  if (source === 'Cargo.toml') {
    const workspace = tomlTable(toml, 'workspace');
    if (!workspace) return [];
    const members = stringList(workspace, 'members');
    const exclude = stringList(workspace, 'exclude');
    return [{ kind: 'cargo', members: members.values, exclude: exclude.values, complete: members.ok && exclude.ok, manifest: 'Cargo.toml' }];
  }
  const out: DeclaredWorkspace[] = [];
  const uv = tomlTable(toml, 'tool', 'uv', 'workspace');
  if (uv) {
    const members = stringList(uv, 'members');
    const exclude = stringList(uv, 'exclude');
    out.push({ kind: 'uv', members: members.values, exclude: exclude.values, complete: members.ok && exclude.ok, manifest: 'pyproject.toml' });
  }
  const poetry = tomlTable(toml, 'tool', 'poetry');
  const paths = [
    ...poetryPathDependencies(poetry && tomlTable(poetry, 'dependencies')),
    ...poetryPathDependencies(poetry && tomlTable(poetry, 'dev-dependencies')),
    ...[...(poetry && tomlTable(poetry, 'group') ? tomlTable(poetry, 'group')!.values() : [])].flatMap((group) =>
      group instanceof Map ? poetryPathDependencies(tomlTable(group, 'dependencies')) : [],
    ),
  ];
  if (paths.length > 0) out.push({ kind: 'poetry', members: paths, exclude: [], complete: true });
  return out;
}

const GLOB_CHARS_RE = /[*?[\]{}!]/;
/** Globs expanded for one list, and how long and how wild one may be; past any of these the list is not complete. */
const MAX_GLOBS_PER_LIST = 64;
const MAX_GLOB_LENGTH = 256;
const MAX_GLOB_WILDCARDS = 8;

function resolveWorkspace(
  declared: DeclaredWorkspace,
  root: string,
  file: string,
  dirs: ReadonlyMap<string, MapDir>,
  walkIncomplete: boolean,
  bounds: MapBounds,
): Workspace {
  let complete = declared.complete;
  const resolve = (entries: string[]): string[] => {
    const out: string[] = [];
    const globs: Array<(dir: string) => boolean> = [];
    // Sorted before the cut, so which entries survive the bound does not depend on the order they were written in.
    for (const entry of [...entries].sort().slice(0, bounds.maxNames)) {
      if (!GLOB_CHARS_RE.test(entry)) {
        const dir = joinRepoDir(root, entry);
        if (dir === null) complete = false; // out of the repository, or not a path
        else out.push(dir);
        continue;
      }
      const pattern = entry.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
      const wild = pattern.match(/[*?[{]/g)?.length ?? 0;
      const readable =
        declared.manifest !== undefined && globs.length < MAX_GLOBS_PER_LIST && pattern.length <= MAX_GLOB_LENGTH &&
        wild <= MAX_GLOB_WILDCARDS && !pattern.startsWith('/') && !pattern.split('/').includes('..');
      if (!readable) {
        complete = false;
        continue;
      }
      try {
        // cargo's `*` matches a dot directory; uv's (Python's glob) does not.
        globs.push(micromatch.matcher(pattern, { dot: declared.kind === 'cargo' }));
      } catch {
        complete = false;
      }
    }
    if (entries.length > bounds.maxNames) complete = false;
    if (globs.length > 0) {
      // A directory the walk never reached could match too.
      if (walkIncomplete) complete = false;
      for (const { dir, files } of dirs.values()) {
        if (dir === root || !isAtOrUnder(dir, root) || !files.includes(declared.manifest!)) continue;
        const relative = root === '.' ? dir : dir.slice(root.length + 1);
        if (globs.some((matches) => matches(relative))) out.push(dir);
      }
    }
    return out;
  };
  const exclude = sortedNames(resolve(declared.exclude), bounds.maxNames);
  const members = sortedNames(
    resolve(declared.members).filter((dir) => !exclude.names.some((excluded) => isAtOrUnder(dir, excluded))),
    bounds.maxNames,
  );
  return {
    kind: declared.kind,
    root,
    file,
    state: 'read',
    members: members.names,
    exclude: exclude.names,
    complete: complete && !members.cut && !exclude.cut,
  };
}

const UNREAD_KINDS: Readonly<Record<WorkspaceSource, readonly WorkspaceKind[]>> = {
  'Cargo.toml': ['cargo'],
  'pyproject.toml': ['uv', 'poetry'],
  'go.work': ['go'],
  gradle: ['gradle'],
  'pom.xml': ['maven'],
};

function readWorkspaces(
  tree: RepoTree,
  files: Located['workspaces'],
  dirs: ReadonlyMap<string, MapDir>,
  walkIncomplete: boolean,
  bounds: MapBounds,
): Workspace[] {
  const out: Workspace[] = [];
  const budget = { left: bounds.maxReads };
  for (const { dir, file, source } of files) {
    const read = readLocated(tree, file, budget);
    if (!read) continue;
    const declared = read.state === 'read' ? declaredWorkspaces(source, read.content) : null;
    if (declared === null) {
      // Whether it declares a workspace is not known: one entry per kind it could declare.
      const state = read.state === 'read' ? 'corrupt' : read.state;
      for (const kind of UNREAD_KINDS[source]) out.push({ kind, root: dir, file, state, members: [], exclude: [], complete: false });
      continue;
    }
    for (const one of declared) out.push(resolveWorkspace(one, dir, file, dirs, walkIncomplete, bounds));
  }
  return out;
}

// CI.

function readCiWorkflows(tree: RepoTree, files: readonly string[], bounds: MapBounds): Map<string, CiWorkflow> {
  const out = new Map<string, CiWorkflow>();
  const budget = { left: bounds.maxReads };
  for (const file of files) {
    const read = readLocated(tree, file, budget);
    if (!read) continue;
    out.set(file, read.state === 'read' ? { state: 'read', ...workflowWorkingDirectories(read.content) } : { state: read.state });
  }
  return out;
}

// ── Queries ──────────────────────────────────────────────────────────────────

/** The package.json scripts of every directory whose package.json was read, by directory (`.` = root). */
export function npmScripts(map: RepoMap): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const { dir, npm } of map.dirs.values()) {
    if (npm && typeof npm === 'object') out.set(dir, npm.scripts);
  }
  return out;
}

/**
 * #411: whether the repository itself is a project of a stack, judged by where its
 * project files sit: `present` when one is at the root or in a directory that is not an
 * example, fixture, documentation, vendored or hidden tree; `absent` only when the map
 * saw the whole tree and found none; otherwise `unknown`.
 */
export function stackPresence(map: RepoMap, isProjectFile: (name: string) => boolean): 'present' | 'absent' | 'unknown' {
  let unsure = map.incomplete;
  for (const { dir, files, linked } of map.dirs.values()) {
    const segments = dir === '.' ? [] : dir.split('/');
    if (segments.some((s) => s.startsWith('.') || NOT_THE_PROJECT_DIRS.has(s.toLowerCase()))) continue;
    // A linked project file (`go.mod` -> `build/go.mod`) may well be the project's own.
    if (linked.some(isProjectFile)) unsure = true;
    if (!files.some(isProjectFile)) continue;
    if (segments.some((s) => MAYBE_THE_PROJECT_DIRS.has(s.toLowerCase()))) unsure = true;
    else return 'present';
  }
  return unsure ? 'unknown' : 'absent';
}

/** Repo-relative directories (`.` = root) holding one of `manifests`, in walk order. */
export function dirsWith(map: RepoMap, manifests: readonly string[]): string[] {
  const out: string[] = [];
  for (const { dir, files } of map.dirs.values()) if (files.some((f) => manifests.includes(f))) out.push(dir);
  return out;
}

/**
 * The nearest directory at or above `dir` (repo-relative POSIX) holding one of
 * `manifests`, or `.` when only the root does or none does: the package a file
 * in `dir` belongs to.
 */
export function packageRootOf(map: RepoMap, dir: string, manifests: readonly string[] = PACKAGE_MANIFESTS): string {
  for (let d = dir; d !== '.' && d !== '' && !d.startsWith('..'); d = path.posix.dirname(d)) {
    const entry = map.dirs.get(d);
    if (entry && entry.files.some((f) => manifests.includes(f))) return d;
  }
  return '.';
}

/**
 * #437: the package manager a directory of the map declares for itself: its
 * package.json's `packageManager` field, else its lockfiles. `undefined` when it
 * declares none; `unknown` when the field names another tool, or lockfiles of two
 * managers sit there with no field to choose between them.
 */
export function declaredPackageManager(entry: MapDir): JsPackageManager | 'unknown' | undefined {
  const field = entry.npm && typeof entry.npm === 'object' ? entry.npm.packageManager : undefined;
  if (field !== undefined) {
    const name = /^(npm|pnpm|yarn|bun)@/.exec(field.trim())?.[1];
    return (name as JsPackageManager | undefined) ?? 'unknown';
  }
  const found = new Set(LOCKFILE_MANAGERS.filter(([file]) => entry.files.includes(file)).map(([, pm]) => pm));
  if (found.size === 0) return undefined;
  return found.size === 1 ? [...found][0]! : 'unknown';
}

/**
 * #437: the workspace root that decides which package manager installs `dir`
 * (repo-relative POSIX): the nearest directory at or above it that declares one
 * ({@link declaredPackageManager}), with what it declares. A nested workspace with
 * its own lockfile is its own root, kept apart from the repository's.
 * `undefined` when no directory on the way declares a manager.
 */
export function packageManagerRoot(
  map: RepoMap,
  dir: string,
): { dir: string; manager: JsPackageManager | 'unknown' } | undefined {
  for (let d = dir === '' ? '.' : dir; !d.startsWith('..'); d = path.posix.dirname(d)) {
    const entry = map.dirs.get(d);
    const manager = entry && declaredPackageManager(entry);
    if (manager !== undefined) return { dir: d, manager };
    if (d === '.' || d === '/') break;
  }
  return undefined;
}

/** #438: the target sets that apply to `dir` (repo-relative POSIX, `.` = root), of one kind when given. */
export function targetsIn(map: RepoMap, dir: string, kind?: TargetKind): readonly TargetSet[] {
  const sets = map.targets.get(dir) ?? [];
  return kind ? sets.filter((s) => s.kind === kind) : sets;
}

/** The names of a target set as a set, built once: a check may ask about one file for every command of a scan. */
const targetNameSets = new WeakMap<TargetSet, ReadonlySet<string>>();
function namesOf(set: TargetSet): ReadonlySet<string> {
  let names = targetNameSets.get(set);
  if (!names) targetNameSets.set(set, (names = new Set(set.names)));
  return names;
}

/**
 * #438: whether `dir` defines the target `name` of `kind`: `defined` when a
 * set lists it (or a Makefile pattern rule matches it); `absent` only when
 * every set of that kind there is complete, or there is none and the walk
 * listed every directory and enters `dir`; otherwise `unknown`. Asks about `dir` alone: a caller that
 * wants cargo's parent-directory configs asks for each ancestor.
 */
export function hasTarget(map: RepoMap, dir: string, kind: TargetKind, name: string): 'defined' | 'absent' | 'unknown' {
  const sets = targetsIn(map, dir, kind);
  // No set, and a directory the walk never listed or does not enter: the file may be where nobody looked.
  let unsure = sets.length === 0 && (map.unlisted || dir.split('/').some((segment) => SKIPPED_DIRS.has(segment)));
  for (const set of sets) {
    if (namesOf(set).has(name) || makefileDefines({ targets: [], patterns: set.patterns }, name)) return 'defined';
    if (!set.complete) unsure = true;
  }
  return unsure ? 'unknown' : 'absent';
}

/** #438: where a package directory stands among the workspaces of one ecosystem. */
export type WorkspaceMembership =
  /** An enclosing workspace lists it. */
  | { role: 'member'; workspace: Workspace }
  /** It declares a workspace and no enclosing one lists it: the top one, or a nested independent one. */
  | { role: 'root'; workspace: Workspace }
  /** The nearest enclosing workspace that mentions it excludes it. */
  | { role: 'excluded'; workspace: Workspace }
  /** No workspace of that ecosystem lists, excludes or is declared by it. */
  | { role: 'independent' }
  /** A declaration that could settle it was not read in full. Never read this as "not a member". */
  | { role: 'unknown' };

/**
 * #438: the role of `dir` (repo-relative POSIX, `.` = root) among the `kind`
 * workspaces of the map, nearest enclosing workspace first. A directory that
 * declares its own workspace and that no enclosing workspace lists is a
 * `root`, which is how a nested independent workspace is told apart from a
 * `member`.
 *
 * Unknown is never absent: an enclosing declaration that was not read, or
 * whose member list is not complete, leaves an unlisted directory `unknown`.
 * So does a cargo workspace that neither lists nor excludes a crate under it,
 * since cargo also takes path dependencies as members and those are not read.
 */
export function workspaceMembership(map: RepoMap, dir: string, kind: WorkspaceKind): WorkspaceMembership {
  const ofKind = map.workspaces.filter((w) => w.kind === kind);
  const own = ofKind.find((w) => w.root === dir);
  const enclosing = ofKind
    .filter((w) => w.root !== dir && isAtOrUnder(dir, w.root))
    .sort((a, b) => b.root.length - a.root.length || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  let unsure = false;
  for (const workspace of enclosing) {
    if (workspace.members.includes(dir)) return { role: 'member', workspace };
    if (workspace.exclude.some((excluded) => isAtOrUnder(dir, excluded))) {
      return own?.state === 'read' ? { role: 'root', workspace: own } : { role: 'excluded', workspace };
    }
    if (!workspace.complete || kind === 'cargo') unsure = true;
  }
  if (own) {
    if (own.state !== 'read') return { role: 'unknown' };
    // A maven aggregator or a poetry project can also be a module of an enclosing one;
    // a directory with its own cargo, uv, go or gradle workspace is that workspace's root.
    return unsure && (kind === 'maven' || kind === 'poetry') ? { role: 'unknown' } : { role: 'root', workspace: own };
  }
  return unsure || map.incomplete ? { role: 'unknown' } : { role: 'independent' };
}
