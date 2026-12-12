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
 * Deterministic and offline: directories are visited in sorted order, paths
 * are repo-relative POSIX, and nothing here reads the clock or the network.
 */

import * as path from 'node:path';
import type { RepoTree } from './repo-tree.js';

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
   * A layout the map cannot read as npm packages: another JS manifest format,
   * a deno.json with tasks, or a link that leaves the repository.
   */
  foreign: boolean;
  /** Directories whose package.json a caller's inventory lists but never fetched. */
  unfetched: readonly string[];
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
export function buildRepoMap(tree: RepoTree, bounds = { maxDirs: MAX_MAP_DIRS, maxDepth: MAX_MAP_DEPTH }): RepoMap {
  const dirs = new Map<string, MapDir>();
  const unfetched: string[] = [];
  let incomplete = false;
  let foreign = false;
  const queue: Array<{ dir: string; depth: number }> = [{ dir: '', depth: 0 }];
  for (let next = 0; next < queue.length; next++) {
    if (next >= bounds.maxDirs) {
      incomplete = true;
      break;
    }
    const { dir, depth } = queue[next]!;
    const abs = dir ? path.join(tree.root, dir) : tree.root;
    const listing = tree.entries(abs);
    if (listing === 'unreadable') incomplete = true;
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
        continue;
      }
      queue.push({ dir: dir ? `${dir}/${name}` : name, depth: depth + 1 });
    }
  }
  return { dirs, incomplete, foreign, unfetched };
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
