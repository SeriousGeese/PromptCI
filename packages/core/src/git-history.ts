/**
 * #398: what git history says happened to a path that is missing at HEAD.
 *
 * One `git log` pass per scan, read lazily the first time a dead reference
 * asks, records every file deletion and rename in the most recent
 * {@link HISTORY_COMMIT_LIMIT} commits. A missing path is then looked up by its
 * exact repo-relative path (never by basename): renamed, following a chain of
 * renames to a path that exists now, or removed.
 *
 * Nothing is read, and the answer is "no history", when any of these holds:
 * git is not installed or fails; the scan root is not the top level of a work
 * tree (a fixture or package directory inside some other repository would
 * otherwise consult that repository's history); the clone is shallow (its
 * history is cut off, so "never deleted" and "deleted" would both be guesses).
 *
 * No network and no clock: lazy fetching of missing objects is switched off,
 * and a partial clone (`--filter=blob:none`) detects exact renames only
 * (`-M100%`, which compares object ids), so the answer does not depend on which
 * blobs happen to be cached locally. Settings that could change the output or
 * run other programs (`diff.renameLimit`, `core.quotepath`, external diff,
 * textconv, signature checks, fsmonitor) are pinned on the command line. The
 * same repository state gives the same answer. A timeout and an output cap are
 * failsafes only: hitting either reads as "no history".
 */

import { execFileSync } from 'node:child_process';

/** Commits walked from HEAD, newest first. Older history is not consulted. */
export const HISTORY_COMMIT_LIMIT = 10_000;
/** Renames followed from one path before giving up (guards a cycle). */
const MAX_RENAME_CHAIN = 32;
/** Characters of a commit id quoted in a finding: fixed, unlike `%h`. */
const SHORT_SHA = 12;
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Runs `git <args>` in `cwd` and returns its stdout, or `undefined` when git is
 * missing, exits non-zero, times out or overflows. Injectable for tests.
 */
export type GitRunner = (args: readonly string[], cwd: string) => string | undefined;

export const runGit: GitRunner = (args, cwd) => {
  try {
    return execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      env: {
        ...process.env,
        // Never fetch a missing object from a promisor remote, never prompt, never take a lock.
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_OPTIONAL_LOCKS: '0',
      },
    });
  } catch {
    return undefined;
  }
};

/** One rename hop: `from` became `to` in `commit`. */
export type RenameStep = { from: string; to: string; commit: string; date: string };

/** What history says about a path that is missing at HEAD. */
export type PathFate =
  /** Renamed (possibly several times) and the last name exists now. */
  | { kind: 'renamed'; to: string; steps: RenameStep[] }
  /** Removed in `commit`, possibly after one or more renames (`steps`). */
  | { kind: 'deleted'; path: string; commit: string; date: string; steps: RenameStep[] };

export type PathHistory = {
  /**
   * The fate of `rel` (repo-relative, forward slashes, case as written), or
   * `undefined` when the walked history never removed or renamed it.
   * `exists` says whether a repo-relative path is present now (and usable as a
   * suggestion); a rename chain stops at the first name for which it is true.
   */
  fate(rel: string, exists: (rel: string) => boolean): PathFate | undefined;
  /** True when HEAD has more commits than {@link HISTORY_COMMIT_LIMIT}: older history was not read. */
  capped: boolean;
  /** Commits walked. */
  limit: number;
  /**
   * A partial clone: only renames without edits are detected, so a move with
   * edits reads as a removal (and the add of its new name is not linked to it).
   */
  exactRenamesOnly: boolean;
};

/** A deletion or rename-away of a path, `order` 0 = newest commit. */
type Departure = { order: number; commit: string; date: string; to?: string };

/** Parse `git log -z --name-status --format=%x01%H %cs` into departures per path. */
function parseLog(out: string): { departures: Map<string, Departure[]>; commits: number } {
  const departures = new Map<string, Departure[]>();
  const chunks = out.split('\x01');
  let order = -1;
  for (const chunk of chunks) {
    if (!chunk) continue;
    order++;
    const headerEnd = chunk.indexOf('\0');
    const header = headerEnd === -1 ? chunk : chunk.slice(0, headerEnd);
    const [sha = '', date = ''] = header.trim().split(' ');
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const commit = sha.slice(0, SHORT_SHA);
    if (headerEnd === -1) continue;
    const tokens = chunk.slice(headerEnd + 1).replace(/^\n/, '').split('\0');
    for (let i = 0; i < tokens.length; ) {
      const status = tokens[i++] ?? '';
      if (!status) continue;
      const letter = status[0];
      // Renames and copies carry two paths, everything else one.
      const first = tokens[i++];
      const second = letter === 'R' || letter === 'C' ? tokens[i++] : undefined;
      if (first === undefined) break;
      if (letter === 'D') add(departures, first, { order, commit, date });
      else if (letter === 'R' && second !== undefined) add(departures, first, { order, commit, date, to: second });
    }
  }
  return { departures, commits: order + 1 };
}

function add(map: Map<string, Departure[]>, key: string, value: Departure): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Read the history of the repository whose work tree top level is `repoRoot`,
 * or `undefined` when there is none to read (see the module comment).
 */
export function readPathHistory(repoRoot: string, run: GitRunner = runGit, limit = HISTORY_COMMIT_LIMIT): PathHistory | undefined {
  const probe = run(['rev-parse', '--is-inside-work-tree', '--is-shallow-repository', '--show-prefix'], repoRoot);
  if (probe === undefined) return undefined;
  const [inside, shallow, prefix] = probe.split(/\r?\n/);
  if (inside !== 'true' || shallow !== 'false' || (prefix ?? '') !== '') return undefined;

  // A partial clone holds only some blobs: compare object ids only, so the
  // renames found never depend on which blobs are cached.
  const promisor = run(['config', '--get-regexp', String.raw`^(extensions\.partialclone|remote\..*\.promisor)$`], repoRoot);
  const renames = promisor !== undefined && promisor.trim() !== '' ? '-M100%' : '-M';

  const out = run(
    [
      '-c', 'core.quotepath=false',
      '-c', 'core.fsmonitor=false',
      '-c', 'diff.renameLimit=1000',
      '--no-pager',
      'log',
      '-z',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-show-signature',
      '--no-relative',
      '--name-status',
      renames,
      '--format=%x01%H %cs',
      `--max-count=${limit + 1}`,
      'HEAD',
      '--',
    ],
    repoRoot,
  );
  if (out === undefined) return undefined;
  const { departures, commits } = parseLog(out);
  const capped = commits > limit;
  if (capped) {
    // The extra commit only says the limit was reached: drop what it recorded.
    for (const [key, list] of departures) {
      const kept = list.filter((d) => d.order < limit);
      if (kept.length === 0) departures.delete(key);
      else departures.set(key, kept);
    }
  }

  return {
    capped,
    limit,
    exactRenamesOnly: renames === '-M100%',
    fate(rel, exists) {
      const steps: RenameStep[] = [];
      const seen = new Set<string>([rel]);
      let current = rel;
      // The missing path's own latest departure; after a rename, the new name's
      // FIRST departure after that rename (an older order number is an earlier commit).
      let before = Number.POSITIVE_INFINITY;
      for (let hop = 0; hop <= MAX_RENAME_CHAIN; hop++) {
        const list = departures.get(current);
        const event = hop === 0
          ? list?.reduce<Departure | undefined>((a, d) => (a === undefined || d.order < a.order ? d : a), undefined)
          : list?.filter((d) => d.order < before).reduce<Departure | undefined>((a, d) => (a === undefined || d.order > a.order ? d : a), undefined);
        if (event === undefined) return undefined;
        if (event.to === undefined) return { kind: 'deleted', path: current, commit: event.commit, date: event.date, steps };
        steps.push({ from: current, to: event.to, commit: event.commit, date: event.date });
        if (exists(event.to)) return { kind: 'renamed', to: event.to, steps };
        if (seen.has(event.to)) return undefined;
        seen.add(event.to);
        current = event.to;
        before = event.order;
      }
      return undefined;
    },
  };
}
