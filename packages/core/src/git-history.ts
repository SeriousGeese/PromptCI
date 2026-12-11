/**
 * #398: what git history says happened to a path that is missing at HEAD.
 *
 * One history pass per scan (a `git log`, after two small probes), read lazily
 * the first time a dead reference asks, records every file deletion and rename
 * in the most recent {@link HISTORY_COMMIT_LIMIT} commits (topological order,
 * first-parent diffs: a rename made only while resolving a merge is not seen).
 * A missing path is then looked up by its exact repo-relative path (never by
 * basename): renamed, following a chain of renames to a path that exists now,
 * or removed.
 *
 * Nothing is read, and the answer is "no history", when any of these holds:
 * git is not installed or fails; the scan root is not the top level of a work
 * tree (a fixture or package directory inside some other repository would
 * otherwise consult that repository's history); the clone is shallow (its
 * history is cut off, so "never deleted" and "deleted" would both be guesses);
 * the clone is partial with a filter other than a blob filter (reading its
 * trees could need the network).
 *
 * No network and no clock. Lazy fetching of missing objects is switched off
 * (git 2.44+), and a blob-filtered partial clone detects exact renames only
 * (`-M100%`, which compares object ids and reads no blob), so the answer does
 * not depend on which blobs happen to be cached locally, and an older git never
 * fetches either (`protocol.allow=never` refuses every transport besides).
 *
 * The scanned repository may be hostile, its `.git/config` and
 * `.gitattributes` included. Every inherited `GIT_*` variable is dropped, the
 * user's global and the system config are switched off, and every setting
 * that could run a program or change the output (external diff, textconv,
 * pager, hooks, fsmonitor, signature checks, replace refs, rename detection
 * limits, path quoting) is pinned on the command line, which outranks the
 * repository's config (see {@link PINNED}). One consequence: a repository owned
 * by another user is refused by git's ownership check (a `safe.directory`
 * entry lives in the global config, which is not read), and reads as no history.
 * The same repository state gives the same answer. A timeout and an output cap are failsafes only (the
 * output at the commit limit is a few MB on the largest repositories measured):
 * hitting either reads as "no history".
 */

import { execFileSync } from 'node:child_process';

/** Commits walked from HEAD, newest first. Older history is not consulted. */
export const HISTORY_COMMIT_LIMIT = 10_000;
/**
 * Lowest rename similarity (git's percentage) at which a rename is trusted
 * enough to rewrite the reference. Below it the finding names the new path, with
 * the similarity, as text only: two small files sharing boilerplate can pair up
 * as a rename at git's default 50%.
 */
export const EDIT_SIMILARITY = 90;
/** Renames followed from one path before giving up (guards a cycle). */
const MAX_RENAME_CHAIN = 32;
/** Characters of a commit id quoted in a finding: fixed, unlike `%h`. */
const SHORT_SHA = 12;
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * The null device as git spells it on every platform (Git for Windows maps
 * `/dev/null` itself, and does NOT accept Node's `\\.\nul`).
 */
const GIT_NULL = '/dev/null';

/**
 * Settings pinned on every git call, ahead of the subcommand. The scanned
 * repository's own `.git/config` and `.gitattributes` may be hostile (a pull
 * request head, a customer repository): none of these lets them run a program,
 * reach the network or change the output. Command-line `-c` outranks repository
 * config. `--no-ext-diff`, `--no-textconv` and `--no-show-signature` on the log
 * itself cover attribute-selected diff drivers.
 */
const PINNED = [
  '--no-replace-objects',
  '--no-pager',
  '-c', 'core.fsmonitor=false',
  '-c', `core.hooksPath=${GIT_NULL}`,
  '-c', 'diff.external=',
  '-c', 'core.pager=cat',
  '-c', 'protocol.allow=never',
  '-c', 'log.showSignature=false',
  '-c', 'core.quotepath=false',
  '-c', 'diff.renames=true',
  '-c', 'diff.renameLimit=1000',
];

/**
 * Runs `git <args>` in `cwd` and returns its stdout, or `undefined` when git is
 * missing, exits non-zero, times out or overflows. Injectable for tests.
 */
export type GitRunner = (args: readonly string[], cwd: string) => string | undefined;

/**
 * The environment git runs with: every inherited `GIT_*` variable dropped (none
 * can then point git at another repository, index or object store, inject
 * config, or name an external diff, pager, editor or ssh command), the user's
 * global and the system config switched off so the same repository gives the
 * same answer on any machine, and our own settings added. The repository's own
 * config is still read: that is where a partial clone says it is one.
 */
export function gitEnv(base: Readonly<Record<string, string | undefined>> = process.env): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  // Case-insensitive on Windows: `Git_Dir` is GIT_DIR there.
  for (const [key, value] of Object.entries(base)) if (!key.toUpperCase().startsWith('GIT_')) env[key] = value;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_SYSTEM = GIT_NULL;
  env.GIT_CONFIG_GLOBAL = GIT_NULL;
  // Never fetch a missing object from a promisor remote, never prompt, never take a lock, no replace refs.
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  return env;
}

export const runGit: GitRunner = (args, cwd) => {
  const env = gitEnv();
  try {
    return execFileSync('git', [...PINNED, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      env,
    });
  } catch {
    return undefined;
  }
};

/** One rename hop: `from` became `to` in `commit`, `similarity` percent alike (100 = unedited). */
export type RenameStep = { from: string; to: string; commit: string; date: string; similarity: number };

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
   * suggestion); a rename chain ends at a name that exists and that history
   * does not move or remove again afterwards.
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
type Departure = { order: number; commit: string; date: string; to?: string; similarity?: number };

/** A commit header token, `%x01%H %cs`: the 0x01 marker, then the full id and the committer date. */
const HEADER_MARK = '\u0001';
const HEADER = /^([0-9a-f]{40,64}) (\d{4}-\d{2}-\d{2})$/;

/**
 * Parse `git log -z --name-status --format=%x01%H %cs` into departures per path.
 * Positional: a header is only ever read where a status is expected, and a
 * status is followed by exactly its one or two paths, so no path (whatever
 * bytes it holds) can be taken for a header or a status.
 */
function parseLog(out: string): { departures: Map<string, Departure[]>; commits: number } {
  const departures = new Map<string, Departure[]>();
  const tokens = out.split('\0');
  let order = -1;
  let commit = '';
  let date = '';
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i++]!;
    const header = token.startsWith(HEADER_MARK) ? HEADER.exec(token.slice(1)) : null;
    if (header) {
      order++;
      commit = header[1]!.slice(0, SHORT_SHA);
      date = header[2]!;
      continue;
    }
    const status = token.replace(/^\n/, '');
    if (!status || order < 0) continue;
    const letter = status[0];
    // Renames and copies carry two paths, everything else one.
    const first = tokens[i++];
    const second = letter === 'R' || letter === 'C' ? tokens[i++] : undefined;
    if (first === undefined) break;
    if (letter === 'D') add(departures, first, { order, commit, date });
    else if (letter === 'R' && second !== undefined) {
      const similarity = Number.parseInt(status.slice(1), 10);
      add(departures, first, { order, commit, date, to: second, similarity: Number.isNaN(similarity) ? 0 : similarity });
    }
  }
  return { departures, commits: order + 1 };
}

function add(map: Map<string, Departure[]>, key: string, value: Departure): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** The departure of `path` closest after commit order `before` (newer commits have smaller orders). */
function nextDeparture(departures: Map<string, Departure[]>, path: string, before: number): Departure | undefined {
  let best: Departure | undefined;
  for (const d of departures.get(path) ?? []) if (d.order < before && (best === undefined || d.order > best.order)) best = d;
  return best;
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

  // A partial clone holds only some objects. With a blob filter, compare object
  // ids only, so the renames found never depend on which blobs are cached and
  // no blob is ever needed. Any other filter (trees left out) is not read at all.
  const partial = run(
    ['config', '--local', '--get-regexp', String.raw`^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$`],
    repoRoot,
  );
  const settings = (partial ?? '').split(/\r?\n/).filter(Boolean);
  const filters = settings.filter((line) => /^remote\..*\.partialclonefilter /i.test(line)).map((line) => line.slice(line.indexOf(' ') + 1));
  if (filters.some((filter) => !filter.startsWith('blob:'))) return undefined;
  const exactRenamesOnly = settings.length > 0;

  const out = run(
    [
      'log',
      '-z',
      '--topo-order',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-show-signature',
      '--no-relative',
      '--name-status',
      exactRenamesOnly ? '-M100%' : '-M',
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
    exactRenamesOnly,
    fate(rel, exists) {
      // The missing path's own latest departure.
      let event = nextDeparture(departures, rel, Number.POSITIVE_INFINITY);
      const steps: RenameStep[] = [];
      const seen = new Set<string>([rel]);
      for (let hop = 0; event !== undefined && hop <= MAX_RENAME_CHAIN; hop++) {
        const { to } = event;
        if (to === undefined) return { kind: 'deleted', path: steps.at(-1)?.to ?? rel, commit: event.commit, date: event.date, steps };
        steps.push({ from: steps.at(-1)?.to ?? rel, to, commit: event.commit, date: event.date, similarity: event.similarity ?? 0 });
        if (seen.has(to)) return undefined;
        seen.add(to);
        // The new name's FIRST departure after this rename. Followed even when a
        // file of that name exists now: it was re-created later, it is not where
        // this content went.
        const next = nextDeparture(departures, to, event.order);
        if (next === undefined) return exists(to) ? { kind: 'renamed', to, steps } : undefined;
        event = next;
      }
      return undefined;
    },
  };
}
