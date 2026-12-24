import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { DIRECTIVE_FAIL_LEVELS, agentLabel, diffDirectiveInventories, readDirectiveInventory } from '@promptci/core';
import type { DirectiveChange, DirectiveDiff, DirectiveFailLevel, DirectiveInventory, DirectivePlace } from '@promptci/core';
import { loadConfig, type CliConfig } from '../config.js';
import { checkDirectory } from '../lib/directory.js';
import { addWorktree, dropGitHookEnv, git, isShallowClone, removeWorktree } from './review-diff.js';

export type DiffOptions = {
  /** A branch, tag or commit: the base side is that revision of the repository. */
  base?: string;
  /** A directory: the base side is that directory as it is, no git needed. */
  baseDir?: string;
  /** The head side: this directory as it is now, uncommitted edits included (default: the current directory). */
  scanPath?: string;
  json?: boolean;
  failOn?: DirectiveFailLevel;
};

/** What `promptci diff --json` prints. */
export type DiffJson = DiffResult & {
  base: { ref: string; commit: string } | { dir: string };
  head: { dir: string };
  /**
   * Both sides are read with the base's `.promptci/config.json`. `differs` says that the head's
   * selects files differently; `leavesOut` names the files it would no longer read that hold base
   * directives, so a change to the configuration cannot take them out of later comparisons unseen.
   */
  headConfig: { differs: boolean; leavesOut: Array<{ file: string; baseDirectives: number }> };
  failOn?: DirectiveFailLevel;
  /** True when `failOn` was given and a directive is at or above it, or the comparison is incomplete. */
  failed: boolean;
};

type DiffResult = Pick<DirectiveDiff, 'agents' | 'summary' | 'directives' | 'added' | 'incomplete'>;

/** The statuses that `--fail-on level` fails on: the level and every more severe one. */
export function failingStatuses(level: DirectiveFailLevel): DirectiveFailLevel[] {
  return DIRECTIVE_FAIL_LEVELS.slice(DIRECTIVE_FAIL_LEVELS.indexOf(level));
}

/** Whether `diff` fails a `--fail-on level` gate. An incomplete comparison fails it: what was not compared is not known to be kept. */
export function diffFails(diff: Pick<DirectiveDiff, 'directives' | 'incomplete'>, level: DirectiveFailLevel | undefined): boolean {
  if (level === undefined) return false;
  const failing = failingStatuses(level);
  return diff.incomplete.length > 0 || diff.directives.some((d) => d.changes.some((c) => failing.includes(c)));
}

/** Repository text on one terminal line: control characters would otherwise reach the terminal as written. */
function oneLine(text: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function reachWord(reach: string): string {
  return reach === 'on_demand' ? 'on demand' : reach === 'not_loaded' ? 'not loaded' : 'always';
}

function placeLine(place: DirectivePlace): string {
  return `${place.file}:${place.line}  ${place.kind}`;
}

function formatChange(change: DirectiveChange): string[] {
  const lines = [`${change.status.toUpperCase().padEnd(9)} ${placeLine(change.before)}`, `  ${oneLine(change.before.text)}`];
  if (change.after && (change.status !== 'unchanged' || change.match?.how !== 'same_text')) {
    lines.push(`  now ${placeLine(change.after)}`, `  ${oneLine(change.after.text)}`);
  }
  lines.push(`  ${change.agents.map((a) => `${agentLabel(a.agent)}: ${reachWord(a.before)} -> ${reachWord(a.after)}`).join('; ')}`);
  lines.push(`  ${oneLine(change.reason, 400)}`);
  return lines;
}

/** The human report: every directive that is not unchanged, most severe first. */
export function formatDiff(result: DiffJson): string {
  const lines: string[] = [];
  const baseLabel = 'ref' in result.base ? `${result.base.ref} (${result.base.commit.slice(0, 8)})` : result.base.dir;
  lines.push(`Directive diff: ${baseLabel} -> ${result.head.dir}`);
  lines.push(`Agents: ${result.agents.map(agentLabel).join(', ') || 'none'}`);
  const s = result.summary;
  lines.push(
    `Base directives: ${result.directives.length} (${s.unchanged} unchanged, ${s.reworded} reworded, ${s.moved} moved, ${s.weakened} weakened, ${s.lost} lost). ` +
      `New on the head side: ${s.added ?? 'not counted, the comparison is incomplete'}.`,
  );
  if (result.headConfig.differs) {
    lines.push(
      '',
      "Note: the head's .promptci/config.json selects files differently from the base's. Both sides were read with the base's, so a change to it cannot hide a directive from this comparison.",
    );
    for (const left of result.headConfig.leavesOut) {
      lines.push(`  The head's configuration would leave out ${oneLine(left.file)}, which holds ${left.baseDirectives} base directive(s).`);
    }
  }
  const changed = result.directives.filter((d) => d.status !== 'unchanged');
  for (const change of changed) lines.push('', ...formatChange(change));
  if (changed.length === 0) lines.push('', 'Every base directive is still reachable in the same or stronger words.');
  else if (s.unchanged > 0) lines.push('', `${s.unchanged} unchanged directive(s) are not listed; --json lists every one.`);
  for (const note of result.incomplete) lines.push('', `Incomplete: ${note}`);
  if (result.failOn !== undefined) {
    lines.push(
      '',
      result.failed
        ? `Failed: a directive is ${failingStatuses(result.failOn).join(' or ')}${result.incomplete.length > 0 ? ', or the comparison is incomplete' : ''} (--fail-on ${result.failOn}).`
        : `Passed: no directive is ${failingStatuses(result.failOn).join(' or ')} (--fail-on ${result.failOn}).`,
    );
  }
  lines.push('', 'Matching is by wording and is a heuristic: read each entry before acting on it.');
  return lines.join('\n') + '\n';
}

type Source = Pick<CliConfig, 'projectType' | 'include' | 'exclude'>;

function sourceOf(config: Source): Source {
  return { projectType: config.projectType, include: config.include, exclude: config.exclude };
}

/**
 * Compare two directories' directives. The base of `promptci diff`, and what its fixtures test.
 *
 * Both sides are read with `config`, the configuration of the base side. The head side's own
 * configuration is part of the change under review: read with it, a change that adds
 * `"exclude": ["AGENTS.md"]` would hide every rule it deletes. `headConfig`, when it selects files
 * differently, is used only to name the files it would leave out.
 */
export async function diffDirectories(baseDir: string, headDir: string, config: Source, headConfig: Source = config): Promise<DiffResult & Pick<DiffJson, 'headConfig'>> {
  const source = sourceOf(config);
  const base: DirectiveInventory = await readDirectiveInventory({ repoPath: baseDir, ...source });
  const head: DirectiveInventory = await readDirectiveInventory({ repoPath: headDir, ...source });
  const diff = diffDirectiveInventories(base, head);

  const differs = JSON.stringify(sourceOf(headConfig)) !== JSON.stringify(source);
  const leavesOut: DiffJson['headConfig']['leavesOut'] = [];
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

async function configOf(dir: string): Promise<CliConfig> {
  try {
    return await loadConfig(dir);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

export async function runDiff(options: DiffOptions): Promise<void> {
  if ((options.base === undefined) === (options.baseDir === undefined)) {
    console.error('Error: give the base side with exactly one of --base <ref> or --base-dir <dir>.');
    process.exit(1);
  }
  dropGitHookEnv();
  const headDir = path.resolve(options.scanPath ?? process.cwd());
  const headError = await checkDirectory(headDir);
  if (headError !== null) {
    console.error(`Error: ${headError}`);
    process.exit(1);
  }
  const headConfig = await configOf(headDir);

  let result: DiffResult & Pick<DiffJson, 'headConfig'>;
  let base: DiffJson['base'];
  if (options.baseDir !== undefined) {
    const baseDir = path.resolve(options.baseDir);
    const baseError = await checkDirectory(baseDir);
    if (baseError !== null) {
      console.error(`Error: ${baseError}`);
      process.exit(1);
    }
    base = { dir: baseDir };
    result = await diffDirectories(baseDir, headDir, await configOf(baseDir), headConfig);
  } else {
    const ref = options.base!;
    if (ref.startsWith('-')) {
      console.error(`Error: The base ref "${ref}" starts with "-", so git would read it as an option. Give a branch, tag or commit.`);
      process.exit(1);
    }
    // git names real directories. A head path that keeps a link ("/home" for "/var/home") is not
    // below the repository root by name, and its base side would be read from the wrong place.
    const realHead = await fs.realpath(headDir);
    let repoRoot: string;
    try {
      repoRoot = await fs.realpath(git(['rev-parse', '--show-toplevel'], realHead));
    } catch {
      console.error(`Error: Path "${headDir}" is not inside a git repository, or git is not installed. Use --base-dir to compare two directories.`);
      process.exit(1);
    }
    const relFromRoot = path.relative(repoRoot, realHead);
    if (relFromRoot === '..' || relFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relFromRoot)) {
      console.error(`Error: Path "${headDir}" is not below the root of its git repository, "${repoRoot}", so the same directory of the base cannot be found.`);
      process.exit(1);
    }
    let commit: string;
    try {
      commit = git(['rev-parse', '--verify', `${ref}^{commit}`], repoRoot);
    } catch {
      console.error(`Error: Could not resolve base ref "${ref}".`);
      console.error(
        isShallowClone(repoRoot)
          ? 'This checkout is shallow, so the base ref is not present locally. In GitHub Actions, use `actions/checkout` with `fetch-depth: 0`; locally, run `git fetch --unshallow`.'
          : 'Fetch it first, or pass a ref that exists in this checkout via --base.',
      );
      process.exit(1);
    }
    base = { ref, commit };
    const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-diff-'));
    const worktree = path.join(tempParent, 'base');
    let added = false;
    try {
      try {
        addWorktree(repoRoot, commit, worktree);
        added = true;
      } catch (err) {
        console.error(`Error: Could not check out a temporary worktree: ${err instanceof Error ? err.message : String(err)}`);
        // Not process.exit(): that would skip the finally below.
        process.exitCode = 1;
        return;
      }
      // A directory the base revision does not have holds no directive there.
      let baseDir = path.join(worktree, relFromRoot);
      if ((await checkDirectory(baseDir)) !== null) {
        baseDir = path.join(tempParent, 'empty-base');
        await fs.mkdir(baseDir, { recursive: true });
      }
      let baseConfig: CliConfig;
      try {
        baseConfig = await loadConfig(baseDir);
      } catch (err) {
        console.error(`Error: the base revision's configuration could not be read: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
        return;
      }
      result = await diffDirectories(baseDir, headDir, baseConfig, headConfig);
    } finally {
      if (added) removeWorktree(repoRoot, worktree);
      await fs.rm(tempParent, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  const failed = diffFails(result, options.failOn);
  const out: DiffJson = { base, head: { dir: headDir }, ...result, ...(options.failOn !== undefined ? { failOn: options.failOn } : {}), failed };
  process.stdout.write(options.json ? JSON.stringify(out, null, 2) + '\n' : formatDiff(out));
  if (failed) process.exitCode = 1;
}
