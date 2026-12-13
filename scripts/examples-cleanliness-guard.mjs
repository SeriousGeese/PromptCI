// Vitest global setup (#508): fails the run when a test leaves something behind under examples/.
//
// The fixtures in examples/ are scanned in place by many tests. A test that lets the CLI write its
// reports into a fixture's .promptci/ changes what the next scan of that fixture sees (the reports
// are gitignored, so nothing shows in `git status`), and results then depend on what ran before.
//
// The check is what `git status --porcelain --ignored examples` reports, file by file, taken before
// the first test and again after the last. Only entries that were not there before fail the run, so
// leftovers already in a developer's checkout do not. A test that rewrites a leftover that already
// existed is not caught locally; CI starts from a clean checkout, so it is caught there.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function git(repoRoot, args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split('\0')
    .filter((entry) => entry !== '');
}

/**
 * Every modified, untracked or ignored file under examples/, one `XY path` entry each, as
 * `git status --porcelain --ignored` prints them. Ignored files come from `git ls-files` because
 * `git status` folds a wholly ignored directory into one entry, which would hide a file added to a
 * directory that was already there.
 */
export function examplesStatus(repoRoot = REPO_ROOT) {
  return [
    ...git(repoRoot, ['status', '--porcelain', '-z', '--untracked-files=all', '--', 'examples']).filter(
      (entry) => !entry.startsWith('!! '),
    ),
    ...git(repoRoot, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', 'examples']).map(
      (file) => `!! ${file}`,
    ),
  ];
}

/** The entries in `after` that were not in `before`, sorted. */
export function newEntries(before, after) {
  const seen = new Set(before);
  return after.filter((entry) => !seen.has(entry)).sort();
}

export function failureMessage(added) {
  return [
    'The test run changed examples/ (#508). New entries in `git status --porcelain --ignored examples`:',
    ...added.map((entry) => `  ${entry}`),
    'A test that scans a fixture must not write into it: pass --output with a temp path, or copy the',
    'fixture to a temp dir first. Remove these paths before the next run.',
  ].join('\n');
}

export default function setup() {
  let before;
  try {
    before = examplesStatus();
  } catch (error) {
    // No git, or not a checkout (a source tarball): there is nothing to compare against. CI always
    // has both, so a failure there is a broken guard, not a reason to skip it.
    if (process.env.CI) throw error;
    console.warn(`examples/ cleanliness guard skipped: git status failed (${error.message.split('\n')[0]})`);
    return;
  }
  return () => {
    const added = newEntries(before, examplesStatus());
    if (added.length > 0) throw new Error(failureMessage(added));
  };
}
