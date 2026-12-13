import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildRepoContext } from '../src/repo-context.js';
import type { RepoContext } from '../src/repo-context.js';
import type { ScanInput } from '../src/types.js';

/** Create an isolated temp repo directory for a detector test. */
export function makeTempRepo(prefix = 'promptci-aiconfig-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Write a file under `root`, creating parent directories as needed. */
export function writeFile(root: string, relativePath: string, content: string): void {
  const abs = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

/**
 * The context a real scan of `repoRoot` builds (`buildRepoContext`): the scanned files
 * (`files`, `onDemandFiles`, `aliasFiles`), the load model and the discovered `aiConfig` lists.
 * The checks moved in #520 judge the text the scan read, so a context without scanned files
 * has nothing for them to judge. `policy` is the scan's include/exclude (or any other scan
 * input), so tests can exercise scoping.
 */
export function ctx(repoRoot: string, policy: Omit<ScanInput, 'repoPath'> = {}): Promise<RepoContext> {
  return buildRepoContext({ repoPath: repoRoot, ...policy });
}

/** Create a file symlink, or return false where the OS refuses (Windows without the privilege). */
export function trySymlink(target: string, linkPath: string): boolean {
  try {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    fs.symlinkSync(target, linkPath, 'file');
    return true;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') return false;
    throw err;
  }
}

function symlinksSupported(): boolean {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-symlink-probe-'));
  try {
    fs.writeFileSync(path.join(dir, 'target'), '');
    return trySymlink(path.join(dir, 'target'), path.join(dir, 'link'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** True where this OS lets the test process create file symlinks (CI on Linux; not default Windows). */
export const canSymlink = symlinksSupported();
