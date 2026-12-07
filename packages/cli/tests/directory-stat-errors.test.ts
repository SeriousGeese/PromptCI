import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';

// Pass every fs/promises call through to the real module, but let a test make
// the next stat() reject with a chosen errno so permission/I/O failures can be
// simulated portably (chmod does not deny stat on Windows, and root ignores it).
const { statOverride } = vi.hoisted(() => ({ statOverride: { error: null as Error | null } }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const stat = (async (...args: Parameters<typeof actual.stat>) => {
    if (statOverride.error) {
      const err = statOverride.error;
      statOverride.error = null;
      throw err;
    }
    return actual.stat(...args);
  }) as typeof actual.stat;
  return { ...actual, stat, default: { ...actual, stat } };
});

import { runContextAnalyze } from '../src/commands/context.js';
import { runDoctor } from '../src/commands/doctor.js';
import { runFix } from '../src/commands/fix.js';
import { runScan } from '../src/commands/scan.js';
import { runScore } from '../src/commands/score.js';
import { runBadge } from '../src/commands/badge.js';

const target = path.resolve('promptci-stat-error-target');

type ErrnoError = Error & { code: string };

function errno(code: string, message: string): ErrnoError {
  return Object.assign(new Error(message), { code, errno: -1, syscall: 'stat', path: target });
}

const eacces = () => errno('EACCES', `EACCES: permission denied, stat '${target}'`);

describe('directory validation reports real stat errors', () => {
  let errors: string[];
  let exitCode: number | undefined;

  beforeEach(() => {
    errors = [];
    exitCode = undefined;
    statOverride.error = null;
    vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
      exitCode = typeof code === 'number' ? code : 0;
      throw new Error(`process.exit(${code})`);
    });
    vi.spyOn(console, 'error').mockImplementation((...msg: unknown[]) => {
      errors.push(msg.map(String).join(' '));
    });
  });

  afterEach(() => {
    statOverride.error = null;
    vi.restoreAllMocks();
  });

  const exitCommands: Array<[string, (scanPath: string) => Promise<unknown>]> = [
    ['context analyze', (scanPath) => runContextAnalyze({ scanPath })],
    ['doctor', (scanPath) => runDoctor({ scanPath })],
    ['fix', (scanPath) => runFix({ scanPath })],
    ['scan', (scanPath) => runScan({ scanPath })],
    ['score', (scanPath) => runScore({ scanPath })],
  ];

  for (const [name, run] of exitCommands) {
    it(`${name}: EACCES prints the real error, not "does not exist"`, async () => {
      statOverride.error = eacces();
      await expect(run(target)).rejects.toThrow('process.exit(1)');
      expect(exitCode).toBe(1);
      const output = errors.join('\n');
      expect(output).toContain('EACCES: permission denied');
      expect(output).toContain(target);
      expect(output).not.toContain('does not exist');
    });
  }

  it('ENOTDIR (a path component is a file) is still reported as "does not exist"', async () => {
    statOverride.error = errno('ENOTDIR', `ENOTDIR: not a directory, stat '${target}'`);
    await expect(runScan({ scanPath: target })).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toBe(`Error: path does not exist: "${target}"`);
  });

  it('ENOENT is still reported as "does not exist"', async () => {
    statOverride.error = errno('ENOENT', `ENOENT: no such file or directory, stat '${target}'`);
    await expect(runScan({ scanPath: target })).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toBe(`Error: path does not exist: "${target}"`);
  });

  it('adds the code when the error message does not already carry it', async () => {
    statOverride.error = errno('EIO', 'i/o failure');
    await expect(runScan({ scanPath: target })).rejects.toThrow('process.exit(1)');
    expect(errors.join('\n')).toBe(`Error: cannot access "${target}": EIO: i/o failure`);
  });

  it('badge: EACCES throws the real error, not "does not exist"', async () => {
    statOverride.error = eacces();
    const thrown = await runBadge({ scanPath: target }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('EACCES: permission denied');
    expect((thrown as Error).message).not.toContain('does not exist');
  });
});
