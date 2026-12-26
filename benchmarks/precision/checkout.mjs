// Checkout and build resolution for the precision benchmark: shallow, pinned
// clones in a cache outside the repository, and the built core to scan with.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * `--cache`, else $PROMPTCI_BENCH_CACHE, else promptci-bench in the user's cache directory:
 * $XDG_CACHE_HOME (when absolute), %LOCALAPPDATA% on Windows, else ~/.cache. Not the system temp
 * dir: the corpus is hundreds of thousands of files, and a tmpfs /tmp runs out of inodes.
 */
export function defaultCacheDir(arg) {
  return path.resolve(arg ?? process.env.PROMPTCI_BENCH_CACHE ?? path.join(userCacheDir(), 'promptci-bench'));
}

function userCacheDir() {
  const xdg = process.env.XDG_CACHE_HOME;
  if (xdg && path.isAbsolute(xdg)) return xdg;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  return path.join(os.homedir(), '.cache');
}

/** Resolves --core to the built core entry: a worktree, a package dir, a dist dir or the file. */
export function resolveCore(arg) {
  const base = path.resolve(arg);
  const candidates = [
    base,
    path.join(base, 'index.js'),
    path.join(base, 'dist', 'index.js'),
    path.join(base, 'packages', 'core', 'dist', 'index.js'),
  ];
  const entry = candidates.find((c) => c.endsWith('.js') && fs.existsSync(c) && fs.statSync(c).isFile());
  if (!entry) throw new Error(`no built @promptci/core at ${base}: run \`pnpm build\` there first`);
  let version = 'unknown';
  for (let dir = path.dirname(entry); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg)) {
      const json = JSON.parse(fs.readFileSync(pkg, 'utf8'));
      if (json.name === '@promptci/core') version = json.version;
      break;
    }
  }
  return { entry, version };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function headOf(dir) {
  try {
    return git(['rev-parse', 'HEAD'], dir);
  } catch {
    return null;
  }
}

const PINNED_CONFIG = [
  ['core.longpaths', 'true'],
  ['core.autocrlf', 'true'],
  ['core.symlinks', 'false'],
  ['advice.detachedHead', 'false'],
];

/** True when `dir` is a clean checkout of `commit` made with the pinned config. */
function isReusable(dir, commit) {
  if (headOf(dir) !== commit) return false;
  try {
    for (const [k, v] of PINNED_CONFIG) if (git(['config', '--local', '--get', k], dir) !== v) return false;
    return git(['status', '--porcelain', '--untracked-files=no'], dir) === '';
  } catch {
    return false;
  }
}

/**
 * Ensures `<cache>/<set>/<name>` is a clean checkout of the pinned commit.
 * Clones are shallow, with long paths on and line endings and symlinks pinned
 * so every platform reads the same bytes: the labels were made from Windows
 * checkouts (CRLF text, symlinks as plain files), and finding ids hash file
 * contents. A clone is built in a private temp directory and renamed into
 * place, so two runs sharing a cache never see each other's half-built clone.
 */
export function ensureClone(repo, cacheDir, offline) {
  const root = path.resolve(cacheDir);
  const dir = path.resolve(root, repo.set, repo.name);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${repo.set}/${repo.name}: not a path inside the cache`);
  if (isReusable(dir, repo.commit)) return dir;
  if (offline) throw new Error(`${repo.set}/${repo.name}: no clean checkout of ${repo.commit} in ${dir} (--offline)`);
  const tmp = `${dir}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  process.stderr.write(`cloning ${repo.url} @ ${repo.commit.slice(0, 12)}\n`);
  try {
    git(['init', '-q'], tmp);
    for (const [k, v] of PINNED_CONFIG) git(['config', k, v], tmp);
    git(['remote', 'add', 'origin', '--', repo.url], tmp);
    git(['fetch', '-q', '--depth', '1', '--no-tags', '--', 'origin', repo.commit], tmp);
    git(['checkout', '-q', '--detach', 'FETCH_HEAD'], tmp);
    if (headOf(tmp) !== repo.commit) throw new Error(`${repo.name}: checkout is not at ${repo.commit}`);
    if (isReusable(dir, repo.commit)) return dir; // another run finished first
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  } catch (err) {
    if (isReusable(dir, repo.commit)) return dir;
    throw err;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return dir;
}
