import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as path from 'node:path';

// Pass every fs/promises call through to the real module, but let a test make
// the next stat() reject with a chosen errno so permission/I/O failures can be
// simulated portably (chmod does not deny stat on Windows, and root ignores it).
// `pathFailures` does the same for access()/readFile() on one exact path.
const { statOverride, pathFailures } = vi.hoisted(() => ({
  statOverride: { error: null as Error | null },
  pathFailures: new Map<string, Error>(),
}));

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
  const failFor = (fn: string, p: unknown) => pathFailures.get(`${fn}:${String(p)}`);
  const access = (async (...args: Parameters<typeof actual.access>) => {
    const err = failFor('access', args[0]);
    if (err) throw err;
    return actual.access(...args);
  }) as typeof actual.access;
  const readFile = (async (...args: Parameters<typeof actual.readFile>) => {
    const err = failFor('readFile', args[0]);
    if (err) throw err;
    return actual.readFile(...args);
  }) as typeof actual.readFile;
  const mocked = { ...actual, stat, access, readFile };
  return { ...mocked, default: mocked };
});

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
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
    pathFailures.clear();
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

describe('doctor reports unreadable config, .gitignore and .git instead of calling them absent', () => {
  let tmpDir: string;
  let stdout: string;
  let exitCode: number | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-doctor-access-test-'));
    stdout = '';
    exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
      exitCode = typeof code === 'number' ? code : 0;
      throw new Error(`process.exit(${code})`);
    });
    vi.spyOn(console, 'log').mockImplementation((...msg: unknown[]) => {
      stdout += msg.map(String).join(' ') + '\n';
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    pathFailures.clear();
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const denied = (p: string) => Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' });

  it('an unreadable config file fails the config check', async () => {
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.promptci/\n', 'utf-8');
    const configPath = path.join(tmpDir, '.promptci', 'config.json');
    pathFailures.set(`access:${configPath}`, denied(configPath));

    await expect(runDoctor({ scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`[✗]\x1b[0m Config file schema: Cannot read ${configPath}: EACCES: permission denied`);
    expect(stdout).not.toContain('No configuration file found');
  });

  it('an unreadable .gitignore fails the gitignore check', async () => {
    const gitignorePath = path.join(tmpDir, '.gitignore');
    await fs.writeFile(gitignorePath, '.promptci/\n', 'utf-8');
    pathFailures.set(`readFile:${gitignorePath}`, denied(gitignorePath));

    await expect(runDoctor({ scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`[✗]\x1b[0m Gitignore protection: Cannot read ${gitignorePath}: EACCES: permission denied`);
    expect(stdout).not.toContain('No .gitignore file found');
  });

  it('an inaccessible .git is reported, not treated as "not a git repository"', async () => {
    const gitDir = path.join(tmpDir, '.git');
    pathFailures.set(`access:${gitDir}`, denied(gitDir));

    await expect(runDoctor({ scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
    expect(exitCode).toBe(1);
    expect(stdout).toContain(`[✗]\x1b[0m Gitignore protection: Cannot check for ${gitDir}: EACCES: permission denied`);
    expect(stdout).not.toContain('Not a git repository');
  });

  it('a missing config, .gitignore and .git still read as absent', async () => {
    await runDoctor({ scanPath: tmpDir });
    expect(exitCode).toBeUndefined();
    expect(stdout).toContain('No configuration file found (using default rules)');
    expect(stdout).toContain('Not a git repository');
  });
});

describe('badge --report reports an unreadable report file instead of calling it missing', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-badge-report-test-'));
  });

  afterEach(async () => {
    pathFailures.clear();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('EACCES on the report keeps the real error', async () => {
    const reportPath = path.join(tmpDir, 'report.json');
    await fs.writeFile(reportPath, JSON.stringify({ healthScore: 90 }), 'utf-8');
    pathFailures.set(
      `readFile:${reportPath}`,
      Object.assign(new Error(`EACCES: permission denied, open '${reportPath}'`), { code: 'EACCES' }),
    );

    const thrown = await runBadge({ scanPath: tmpDir, report: 'report.json' }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(
      `cannot read report file "${reportPath}": EACCES: permission denied, open '${reportPath}'`,
    );
  });

  it('a missing report is still "report file not found"', async () => {
    await expect(runBadge({ scanPath: tmpDir, report: 'nope.json' })).rejects.toThrow(/report file not found/);
  });
});
