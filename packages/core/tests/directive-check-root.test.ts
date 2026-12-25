import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isOutsideRoot } from '../src/directive-check.js';

/** A changed file's path relative to the root, as the directive check works it out. */
function relOf(paths: typeof path.win32, root: string, file: string): string {
  return paths.relative(paths.resolve(root), paths.resolve(file)).replace(/\\/g, '/');
}

describe('isOutsideRoot', () => {
  it('keeps a file inside the root', () => {
    expect(isOutsideRoot(relOf(path.posix, '/repo', '/repo/AGENTS.md'), path.posix)).toBe(false);
    expect(isOutsideRoot(relOf(path.posix, '/repo', '/repo/docs/notes.md'), path.posix)).toBe(false);
    expect(isOutsideRoot(relOf(path.win32, 'C:\\repo', 'C:\\repo\\docs\\notes.md'), path.win32)).toBe(false);
  });

  it('leaves out a file above the root', () => {
    expect(isOutsideRoot(relOf(path.posix, '/repo', '/elsewhere/AGENTS.md'), path.posix)).toBe(true);
    expect(isOutsideRoot(relOf(path.win32, 'C:\\repo', 'C:\\elsewhere\\AGENTS.md'), path.win32)).toBe(true);
  });

  it('leaves out a file on another Windows drive, whose relative path is a whole path', () => {
    const rel = relOf(path.win32, 'C:\\repo', 'D:\\elsewhere\\AGENTS.md');
    expect(rel).toBe('D:/elsewhere/AGENTS.md');
    expect(isOutsideRoot(rel, path.win32)).toBe(true);
  });

  it('leaves out a file on a Windows network share', () => {
    const rel = relOf(path.win32, 'C:\\repo', '\\\\server\\share\\AGENTS.md');
    expect(rel).toBe('//server/share/AGENTS.md');
    expect(isOutsideRoot(rel, path.win32)).toBe(true);
  });
});
