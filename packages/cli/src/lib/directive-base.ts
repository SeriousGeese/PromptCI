import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { diffDirectiveInventories, readDirectiveInventory } from '@promptci/core';
import type { DirectiveDiff, DirectiveInventory } from '@promptci/core';
import { loadConfig, type CliConfig } from '../config.js';
import { checkDirectory } from './directory.js';
import { addWorktree, dropGitHookEnv, git, isShallowClone, removeWorktree } from '../commands/review-diff.js';

/** The base side of a directive comparison: a git revision of the head's repository, or a directory. */
export type BaseSide = { ref: string; commit: string } | { dir: string };

export type DirectiveComparison = Pick<DirectiveDiff, 'agents' | 'summary' | 'directives' | 'added' | 'incomplete'> & {
  /**
   * Both sides are read with the base's `.promptci/config.json`. `differs` says that the head's
   * selects files differently; `leavesOut` names the files it would no longer read that hold base
   * directives, so a change to the configuration cannot take them out of later comparisons unseen.
   */
  headConfig: { differs: boolean; leavesOut: Array<{ file: string; baseDirectives: number }> };
};

type Source = Pick<CliConfig, 'projectType' | 'include' | 'exclude'>;

function sourceOf(config: Source): Source {
  return { projectType: config.projectType, include: config.include, exclude: config.exclude };
}

/**
 * Compare two directories' directives. The base of `promptci diff` and of `promptci scan --base`,
 * and what their fixtures test.
 *
 * Both sides are read with `config`, the configuration of the base side. The head side's own
 * configuration is part of the change under review: read with it, a change that adds
 * `"exclude": ["AGENTS.md"]` would hide every rule it deletes. `headConfig`, when it selects files
 * differently, is used only to name the files it would leave out.
 */
export async function diffDirectories(baseDir: string, headDir: string, config: Source, headConfig: Source = config): Promise<DirectiveComparison> {
  const source = sourceOf(config);
  const base: DirectiveInventory = await readDirectiveInventory({ repoPath: baseDir, ...source });
  const head: DirectiveInventory = await readDirectiveInventory({ repoPath: headDir, ...source });
  const diff = diffDirectiveInventories(base, head);

  const differs = JSON.stringify(sourceOf(headConfig)) !== JSON.stringify(source);
  const leavesOut: DirectiveComparison['headConfig']['leavesOut'] = [];
  if (differs) {
    const own = await readDirectiveInventory({ repoPath: headDir, ...sourceOf(headConfig) });
    const read = new Set(own.files.map((f) => f.file));
    const held = new Map<string, number>();
    for (const d of diff.directives) {
      for (const place of [d.before, ...(d.beforeCopies ?? [])]) held.set(place.file, (held.get(place.file) ?? 0) + 1);
    }
    for (const { file } of head.files) {
      const baseDirectives = held.get(file);
      if (baseDirectives !== undefined && !read.has(file)) leavesOut.push({ file, baseDirectives });
    }
    leavesOut.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));
  }
  return { agents: diff.agents, summary: diff.summary, directives: diff.directives, added: diff.added, incomplete: diff.incomplete, headConfig: { differs, leavesOut } };
}

/** The comparison of a head directory with its base, or the lines of the error that stopped it. */
export type BaseComparison = { ok: true; base: BaseSide; result: DirectiveComparison } | { ok: false; error: string[] };

function failed(...error: string[]): BaseComparison {
  return { ok: false, error };
}

async function configOrError(dir: string, what: string): Promise<CliConfig | string> {
  try {
    return await loadConfig(dir);
  } catch (err) {
    return `${what}${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * Compare `headDir`, as it is now, with a base: `base`, a branch, tag or commit of the repository
 * `headDir` is in, or `baseDir`, another directory. Exactly one of the two is given. A git base is
 * checked out into a temporary worktree, which is removed again before this returns.
 *
 * Nothing is printed and the process is never ended here: a caller prints `error`, each line with
 * its own "Error: " where it wants one, and sets the exit code.
 */
export async function compareWithBase(headDir: string, headConfig: CliConfig, options: { base?: string; baseDir?: string }): Promise<BaseComparison> {
  if (options.baseDir !== undefined) {
    const baseDir = path.resolve(options.baseDir);
    const baseError = await checkDirectory(baseDir);
    if (baseError !== null) return failed(baseError);
    const baseConfig = await configOrError(baseDir, '');
    if (typeof baseConfig === 'string') return failed(baseConfig);
    return { ok: true, base: { dir: baseDir }, result: await diffDirectories(baseDir, headDir, baseConfig, headConfig) };
  }

  const ref = options.base!;
  if (ref.startsWith('-')) {
    return failed(`The base ref "${ref}" starts with "-", so git would read it as an option. Give a branch, tag or commit.`);
  }
  dropGitHookEnv();
  // git names real directories. A head path that keeps a link ("/home" for "/var/home") is not
  // below the repository root by name, and its base side would be read from the wrong place.
  const realHead = await fs.realpath(headDir);
  let repoRoot: string;
  try {
    repoRoot = await fs.realpath(git(['rev-parse', '--show-toplevel'], realHead));
  } catch {
    return failed(`Path "${headDir}" is not inside a git repository, or git is not installed. Use --base-dir to compare two directories.`);
  }
  const relFromRoot = path.relative(repoRoot, realHead);
  if (relFromRoot === '..' || relFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relFromRoot)) {
    return failed(`Path "${headDir}" is not below the root of its git repository, "${repoRoot}", so the same directory of the base cannot be found.`);
  }
  let commit: string;
  try {
    commit = git(['rev-parse', '--verify', `${ref}^{commit}`], repoRoot);
  } catch {
    return failed(
      `Could not resolve base ref "${ref}".`,
      isShallowClone(repoRoot)
        ? 'This checkout is shallow, so the base ref is not present locally. In GitHub Actions, use `actions/checkout` with `fetch-depth: 0`; locally, run `git fetch --unshallow`.'
        : 'Fetch it first, or pass a ref that exists in this checkout via --base.',
    );
  }
  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-diff-'));
  const worktree = path.join(tempParent, 'base');
  let added = false;
  try {
    try {
      addWorktree(repoRoot, commit, worktree);
      added = true;
    } catch (err) {
      return failed(`Could not check out a temporary worktree: ${err instanceof Error ? err.message : String(err)}`);
    }
    // A directory the base revision does not have holds no directive there.
    let baseDir = path.join(worktree, relFromRoot);
    if ((await checkDirectory(baseDir)) !== null) {
      baseDir = path.join(tempParent, 'empty-base');
      await fs.mkdir(baseDir, { recursive: true });
    }
    const baseConfig = await configOrError(baseDir, "the base revision's configuration could not be read: ");
    if (typeof baseConfig === 'string') return failed(baseConfig);
    return { ok: true, base: { ref, commit }, result: await diffDirectories(baseDir, headDir, baseConfig, headConfig) };
  } finally {
    if (added) removeWorktree(repoRoot, worktree);
    await fs.rm(tempParent, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * A base directory as a scan report names it: its path from the scanned directory, so the report
 * carries no path of this machine and reads the same in another checkout. Where there is no such
 * path (another drive or a network share on Windows, where `path.relative` gives the absolute
 * path back) it is named without one.
 */
export function baseDirLabel(scanDir: string, baseDir: string, pathOf: Pick<typeof path, 'relative' | 'isAbsolute'> = path): string {
  const rel = pathOf.relative(scanDir, baseDir);
  if (pathOf.isAbsolute(rel)) return 'the --base-dir directory';
  return rel.replace(/\\/g, '/') || '.';
}

/** The base side in a few words, for a report line: "origin/main (1a2b3c4d)", or the directory. */
export function baseLabel(base: BaseSide): string {
  return 'ref' in base ? `${base.ref} (${base.commit.slice(0, 8)})` : base.dir;
}
