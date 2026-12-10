import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PROJECT_TYPES } from '@promptci/core';
import { loadConfig } from '../src/config.js';

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'promptci-test-'));
}

describe('loadConfig', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    await fs.mkdir(path.join(tmpDir, '.promptci'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns empty config when no file exists', async () => {
    const config = await loadConfig(tmpDir);
    expect(config).toEqual({});
  });

  it('parses a valid config file', async () => {
    const data = {
      include: ['CLAUDE.md'],
      exclude: ['node_modules/**'],
      severityThreshold: 'high',
      projectType: 'typescript',
    };
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify(data),
      'utf-8',
    );
    const config = await loadConfig(tmpDir);
    expect(config.include).toEqual(['CLAUDE.md']);
    expect(config.exclude).toEqual(['node_modules/**']);
    expect(config.severityThreshold).toBe('high');
    expect(config.projectType).toBe('typescript');
  });

  it('returns partial config with only known fields', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ severityThreshold: 'warning' }),
      'utf-8',
    );
    const config = await loadConfig(tmpDir);
    expect(config.severityThreshold).toBe('warning');
    expect(config.include).toBeUndefined();
  });

  it('throws on invalid JSON', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      '{ bad json }',
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('invalid JSON');
  });

  it('throws on invalid severityThreshold', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ severityThreshold: 'extreme' }),
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('severityThreshold');
  });

  it('throws on invalid projectType', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ projectType: 'rails' }),
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('projectType');
  });

  // BUG-15: config.ts kept a stale copy of the project-type list, so `promptci
  // init` could write python/go/rust and every later `promptci scan` would then
  // hard-error on the config init had just produced.
  it.each(PROJECT_TYPES)('accepts every core projectType (%s)', async (projectType) => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ projectType }),
      'utf-8',
    );
    const config = await loadConfig(tmpDir);
    expect(config.projectType).toBe(projectType);
  });

  it('throws when include is not a string array', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ include: 'CLAUDE.md' }),
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('include');
  });

  // FEAT-004: vagueGuidanceSeverity override
  it.each(['info', 'warning'] as const)('accepts vagueGuidanceSeverity = %s', async (value) => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ vagueGuidanceSeverity: value }),
      'utf-8',
    );
    const config = await loadConfig(tmpDir);
    expect(config.vagueGuidanceSeverity).toBe(value);
  });

  it('throws on an invalid vagueGuidanceSeverity (e.g. "high")', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ vagueGuidanceSeverity: 'high' }),
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('vagueGuidanceSeverity');
  });

  // #370: the action-pinning check is opt-in
  it.each([true, false])('accepts actionPinning = %s', async (value) => {
    await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ actionPinning: value }), 'utf-8');
    const config = await loadConfig(tmpDir);
    expect(config.actionPinning).toBe(value);
  });

  it('throws on a non-boolean actionPinning (e.g. "yes")', async () => {
    await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ actionPinning: 'yes' }), 'utf-8');
    await expect(loadConfig(tmpDir)).rejects.toThrow('actionPinning');
  });

  // FEAT-012: targetModel preset
  it.each(['claude-opus-5', 'gpt-5', 'gemini-2.5-pro', 'claude'])(
    'accepts a valid targetModel (%s)',
    async (targetModel) => {
      await fs.writeFile(
        path.join(tmpDir, '.promptci', 'config.json'),
        JSON.stringify({ targetModel }),
        'utf-8',
      );
      const config = await loadConfig(tmpDir);
      expect(config.targetModel).toBe(targetModel);
    },
  );

  it('throws on an unknown targetModel, naming the offending key', async () => {
    await fs.writeFile(
      path.join(tmpDir, '.promptci', 'config.json'),
      JSON.stringify({ targetModel: 'gpt-9-ultra' }),
      'utf-8',
    );
    await expect(loadConfig(tmpDir)).rejects.toThrow('targetModel');
  });
});

// pcic-2b6.14: .promptci/config.json is opened by name, so a committed link that
// resolves outside the scan path must not be read. A linked DIRECTORY (a junction
// on Windows, which needs no privilege) exercises the same real-path check as a
// linked file does, so these run on every platform.
describe('loadConfig symlink containment', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  });

  async function repoWithPromptciLink(target: 'outside' | 'inside'): Promise<string> {
    const repo = await makeTempDir();
    const other = await makeTempDir();
    dirs.push(repo, other);
    // `projectType: 'bogus'` makes loadConfig throw if (and only if) the file is read.
    const linked = target === 'outside' ? other : path.join(repo, 'shared-promptci');
    await fs.mkdir(linked, { recursive: true });
    await fs.writeFile(
      path.join(linked, 'config.json'),
      JSON.stringify(target === 'outside' ? { projectType: 'bogus' } : { severityThreshold: 'high' }),
      'utf-8',
    );
    await fs.symlink(linked, path.join(repo, '.promptci'), 'junction');
    return repo;
  }

  it('ignores a config that resolves outside the scan path, and says so on stderr', async () => {
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      expect(await loadConfig(await repoWithPromptciLink('outside'))).toEqual({});
    } finally {
      spy.mockRestore();
    }
    expect(writes.join('')).toMatch(/Warning: ignoring .*config\.json.*outside the scan path/);
  });

  it('does not warn when there is simply no config', async () => {
    const writes: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      expect(await loadConfig(await makeTempDir())).toEqual({});
    } finally {
      spy.mockRestore();
    }
    expect(writes).toEqual([]);
  });

  it('still reads a config reached through an in-repo link', async () => {
    expect(await loadConfig(await repoWithPromptciLink('inside'))).toEqual({ severityThreshold: 'high' });
  });
});

describe('loadConfig: pricing (#349)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    await fs.mkdir(path.join(tmpDir, '.promptci'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function load(pricing: unknown) {
    await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ pricing }), 'utf-8');
    return loadConfig(tmpDir);
  }

  it('accepts a full pricing block', async () => {
    const pricing = {
      currency: 'USD',
      defaultModel: 'claude-sonnet-5-5',
      models: { 'claude-sonnet-5-5': { inputPerMTok: 3, cacheReadPerMTok: 0.3, cacheWritePerMTok: 3.75 } },
      sessionsPerMonth: 2000,
    };
    expect((await load(pricing)).pricing).toEqual(pricing);
  });

  it('accepts a defaultModel that only pricing.models defines', async () => {
    const pricing = { defaultModel: 'in-house-model', models: { 'in-house-model': { inputPerMTok: 1, cacheReadPerMTok: 0.1 } } };
    expect((await load(pricing)).pricing).toEqual(pricing);
  });

  it.each([
    ['a non-object', 'cheap', /config\.json: pricing must be an object/],
    ['an unknown key', { sessionPerMonth: 10 }, /unknown key "sessionPerMonth"/],
    ['a currency other than USD', { currency: 'EUR' }, /currency must be "USD"/],
    ['a defaultModel nothing prices', { defaultModel: 'gemini-2.5-pro' }, /defaultModel must be a model in pricing\.models or one of: .*claude-sonnet-5-5/],
    ['a negative rate', { models: { m: { inputPerMTok: -1, cacheReadPerMTok: 0 } } }, /needs inputPerMTok and cacheReadPerMTok/],
    ['a missing cache-read rate', { models: { m: { inputPerMTok: 1 } } }, /needs inputPerMTok and cacheReadPerMTok/],
    ['a bad cache-write rate', { models: { m: { inputPerMTok: 1, cacheReadPerMTok: 0.1, cacheWritePerMTok: 'x' } } }, /cacheWritePerMTok must be a non-negative number/],
    ['an unknown rate key', { models: { m: { inputPerMTok: 1, cacheReadPerMTok: 0.1, outputPerMTok: 5 } } }, /unknown key "outputPerMTok"/],
    ['a fractional sessionsPerMonth', { sessionsPerMonth: 2.5 }, /sessionsPerMonth must be a positive whole number/],
    ['a zero sessionsPerMonth', { sessionsPerMonth: 0 }, /sessionsPerMonth must be a positive whole number/],
  ])('rejects %s', async (_label, pricing, message) => {
    await expect(load(pricing)).rejects.toThrow(message);
  });

  it('names the config file in pricing errors', async () => {
    await expect(load({ currency: 'EUR' })).rejects.toThrow(/^\.promptci\/config\.json: pricing\.currency/);
    await expect(load({ models: { m: { inputPerMTok: -1, cacheReadPerMTok: 0 } } })).rejects.toThrow(
      /^\.promptci\/config\.json: pricing\.models\["m"\]/,
    );
  });
});
