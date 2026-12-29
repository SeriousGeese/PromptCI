import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { diffFails, failingStatuses, formatDiff, runDiff, type DiffJson } from '../src/commands/diff.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const fixture = (name: string): string => path.join(EXAMPLES, `fixture-directive-diff-${name}`);

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
}

describe('promptci diff', () => {
  let tmpDir: string;
  let stdout: string;
  let stderr: string;

  beforeEach(async () => {
    // realpath: macOS /var is a link, and git reports the real path.
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-diff-test-')));
    stdout = '';
    stderr = '';
    vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
      throw new Error(`process.exit(${code})`);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdout += typeof chunk === 'string' ? chunk : chunk.toString();
      return true;
    });
    vi.spyOn(console, 'error').mockImplementation((...m) => {
      stderr += `${m.join(' ')}\n`;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function json(name: string, failOn?: 'lost' | 'weakened' | 'moved' | 'reworded'): Promise<DiffJson> {
    stdout = '';
    process.exitCode = undefined;
    await runDiff({ baseDir: fixture('base'), scanPath: fixture(name), json: true, failOn });
    return JSON.parse(stdout) as DiffJson;
  }

  describe('the status fixtures, compared with --base-dir', () => {
    it.each([
      ['lost', { unchanged: 5, reworded: 0, moved: 0, weakened: 0, lost: 1, added: 0 }],
      ['moved', { unchanged: 3, reworded: 0, moved: 3, weakened: 0, lost: 0, added: 0 }],
      ['weakened', { unchanged: 4, reworded: 0, moved: 0, weakened: 2, lost: 0, added: 0 }],
      ['reworded', { unchanged: 4, reworded: 2, moved: 0, weakened: 0, lost: 0, added: 0 }],
      ['unloaded', { unchanged: 5, reworded: 0, moved: 0, weakened: 0, lost: 1, added: 0 }],
    ])('%s', async (name, summary) => {
      const out = await json(name);
      expect(out.summary).toEqual(summary);
      expect(out.failed).toBe(false);
      expect(process.exitCode).toBeUndefined();
    });

    it('lists every base directive with its place before and after, and its status', async () => {
      const out = await json('moved');
      expect(out.base).toEqual({ dir: fixture('base') });
      expect(out.head).toEqual({ dir: fixture('moved') });
      expect(out.agents).toEqual(['claude-code', 'codex']);
      expect(out.directives).toHaveLength(6);
      for (const d of out.directives) {
        expect(d.before).toMatchObject({ file: 'AGENTS.md', line: expect.any(Number), text: expect.any(String), kind: expect.any(String) });
        expect(d.after).toMatchObject({ file: expect.any(String), line: expect.any(Number) });
        expect(['unchanged', 'reworded', 'moved', 'weakened', 'lost']).toContain(d.status);
        expect(d.match!.explanation).not.toBe('');
      }
      expect(out.directives[0]).toMatchObject({
        status: 'moved',
        before: { file: 'AGENTS.md', line: 11 },
        after: { file: 'docs/layering.md', line: 3, reach: [{ agent: 'claude-code', reach: 'on_demand', via: { file: 'AGENTS.md', line: 19 } }, { agent: 'codex' }] },
      });
    });

    it('--fail-on fails on its status and every more severe one', async () => {
      const cases: Array<[string, 'lost' | 'weakened' | 'moved' | 'reworded', boolean]> = [
        ['lost', 'lost', true],
        ['unloaded', 'lost', true],
        ['weakened', 'lost', false],
        ['weakened', 'weakened', true],
        ['lost', 'weakened', true],
        ['moved', 'weakened', false],
        ['moved', 'moved', true],
        ['lost', 'moved', true],
        ['reworded', 'moved', false],
        ['reworded', 'reworded', true],
        ['moved', 'reworded', true],
        ['base', 'reworded', false],
      ];
      for (const [name, failOn, failed] of cases) {
        const out = await json(name, failOn);
        expect(out.failed, `${name} --fail-on ${failOn}`).toBe(failed);
        expect(out.failOn).toBe(failOn);
        expect(process.exitCode, `${name} --fail-on ${failOn}`).toBe(failed ? 1 : undefined);
      }
    });

    it('prints the changed directives for people, most severe first', async () => {
      await runDiff({ baseDir: fixture('base'), scanPath: fixture('unloaded'), failOn: 'lost' });
      expect(stdout).toContain('Agents: Claude Code, Codex');
      expect(stdout).toContain('Base directives: 6 (5 unchanged, 0 reworded, 0 moved, 0 weakened, 1 lost). New on the head side: 0.');
      expect(stdout).toContain(
        [
          'LOST      AGENTS.md:8  must_not',
          '  Never commit secrets or `.env` files.',
          '  now CLAUDE.md:7  must_not',
          '  Never commit secrets or `.env` files.',
          '  Claude Code: always -> always; Codex: always -> not loaded',
          '  Codex could reach it before. The closest text now, at CLAUDE.md:7 (the same text), is in a file not loaded for Codex.',
        ].join('\n'),
      );
      expect(stdout).toContain('5 unchanged directive(s) are not listed; --json lists every one.');
      expect(stdout).toContain('Failed: a directive is lost (--fail-on lost).');
      expect(process.exitCode).toBe(1);

      stdout = '';
      process.exitCode = undefined;
      await runDiff({ baseDir: fixture('base'), scanPath: fixture('reworded'), failOn: 'weakened' });
      expect(stdout).toContain(
        [
          'REWORDED  AGENTS.md:10  must',
          '  Use `pnpm` for every install.',
          '  now AGENTS.md:10  must',
          '  Always install with `pnpm`.',
          '  Claude Code: always -> always; Codex: always -> always',
          '  The closest text now, at AGENTS.md:10, is worded differently (reworded: 67% of the words are shared and both name `pnpm`). Check that it still asks for the same thing.',
        ].join('\n'),
      );
      expect(stdout).toContain('Passed: no directive is weakened or lost (--fail-on weakened).');
      expect(process.exitCode).toBeUndefined();

      stdout = '';
      await runDiff({ baseDir: fixture('base'), scanPath: fixture('base'), failOn: 'reworded' });
      expect(stdout).toContain('Every base directive is still reachable in the same or stronger words.');
      expect(stdout).toContain('Passed: no directive is reworded or moved or weakened or lost (--fail-on reworded).');
      expect(process.exitCode).toBeUndefined();
    });
  });

  it('reports no change when a rule that wraps onto a line starting with a number is wrapped elsewhere', async () => {
    // "…that was retired in" / "2019. It was slow back then.": the second line is text, not item 2019.
    const wrapped = path.join(EXAMPLES, 'fixture-directive-wrapped-number');
    const rewrapped = path.join(EXAMPLES, 'fixture-directive-wrapped-number-rewrapped');
    for (const [baseDir, scanPath] of [
      [wrapped, rewrapped],
      [rewrapped, wrapped],
    ] as const) {
      stdout = '';
      await runDiff({ baseDir, scanPath, json: true, failOn: 'reworded' });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.summary).toEqual({ unchanged: 12, reworded: 0, moved: 0, weakened: 0, lost: 0, added: 0 });
      expect(out.failed).toBe(false);
      expect(process.exitCode).toBeUndefined();
      const rules = out.directives.map((d) => d.before.text);
      expect(rules).toContain('Never run the Makefile that was retired in 2019.');
      expect(rules.filter((text) => text.includes('pnpm test:legacy'))).toEqual([]);
    }
  });

  describe('against a git revision, with --base', () => {
    const BASE = '# Agents\n\n## Rules\n\n- Never commit secrets.\n- You must run `pnpm test` before you push.\n';

    beforeEach(async () => {
      git(['init', '--initial-branch=main'], tmpDir);
      git(['config', 'user.email', 'test@example.com'], tmpDir);
      git(['config', 'user.name', 'PromptCI Test'], tmpDir);
      git(['config', 'commit.gpgsign', 'false'], tmpDir);
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), BASE);
      await fs.mkdir(path.join(tmpDir, 'services', 'api'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'services', 'api', 'AGENTS.md'), '# API\n\n- Never log request bodies.\n');
      git(['add', '-A'], tmpDir);
      git(['commit', '-m', 'base', '--no-verify'], tmpDir);
    });

    it('compares the working tree, uncommitted edits included, and leaves no worktree behind', async () => {
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Agents\n\n## Rules\n\n- You should run `pnpm test` before you push.\n');
      await runDiff({ base: 'main', scanPath: tmpDir, json: true, failOn: 'lost' });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.base).toEqual({ ref: 'main', commit: git(['rev-parse', 'HEAD'], tmpDir) });
      expect(out.summary).toEqual({ unchanged: 1, reworded: 0, moved: 0, weakened: 1, lost: 1, added: 0 });
      expect(out.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual([
        'lost AGENTS.md:5',
        'weakened AGENTS.md:6',
        'unchanged services/api/AGENTS.md:3',
      ]);
      expect(process.exitCode).toBe(1);
      expect(git(['worktree', 'list'], tmpDir).split('\n')).toHaveLength(1);
      expect(git(['status', '--porcelain'], tmpDir)).toBe('M AGENTS.md');
    });

    it('compares a commit with itself as unchanged', async () => {
      await runDiff({ base: 'HEAD', scanPath: tmpDir, json: true, failOn: 'moved' });
      expect((JSON.parse(stdout) as DiffJson).summary).toEqual({ unchanged: 3, reworded: 0, moved: 0, weakened: 0, lost: 0, added: 0 });
      expect(process.exitCode).toBeUndefined();
    });

    it('with --path, compares that directory of both sides', async () => {
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Agents\n');
      await fs.writeFile(path.join(tmpDir, 'services', 'api', 'AGENTS.md'), '# API\n\n- Avoid logging request bodies.\n');
      await runDiff({ base: 'main', scanPath: path.join(tmpDir, 'services', 'api'), json: true });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual(['weakened AGENTS.md:3']);
    });

    it('reads a directory the base does not have as holding no directive', async () => {
      await fs.mkdir(path.join(tmpDir, 'tools'));
      await fs.writeFile(path.join(tmpDir, 'tools', 'AGENTS.md'), '# Tools\n\n- Never commit secrets.\n');
      await runDiff({ base: 'main', scanPath: path.join(tmpDir, 'tools'), json: true, failOn: 'moved' });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.directives).toEqual([]);
      expect(out.summary.added).toBe(1);
      expect(process.exitCode).toBeUndefined();
    });

    it('reads the base of a head directory that is given through a link', async () => {
      // git names the real directory. A head path that keeps the link is not below it by name, so
      // the base side was read from the wrong place and held no directive.
      const linkParent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-diff-link-')));
      try {
        const link = path.join(linkParent, 'checkout');
        await fs.symlink(tmpDir, link, 'dir');
        await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Agents\n\n## Rules\n\n- You must run `pnpm test` before you push.\n');
        await runDiff({ base: 'main', scanPath: link, json: true, failOn: 'lost' });
        const out = JSON.parse(stdout) as DiffJson;
        expect(out.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual([
          'lost AGENTS.md:5',
          'unchanged AGENTS.md:6',
          'unchanged services/api/AGENTS.md:3',
        ]);
        expect(process.exitCode).toBe(1);

        // A linked subdirectory compares that subdirectory.
        stdout = '';
        process.exitCode = undefined;
        await fs.writeFile(path.join(tmpDir, 'services', 'api', 'AGENTS.md'), '# API\n');
        await runDiff({ base: 'main', scanPath: path.join(link, 'services', 'api'), json: true, failOn: 'lost' });
        expect((JSON.parse(stdout) as DiffJson).directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual(['lost AGENTS.md:3']);
        expect(process.exitCode).toBe(1);
      } finally {
        await fs.rm(linkParent, { recursive: true, force: true });
      }
    });

    it('reads both sides with the configuration of the base, so a change cannot switch the check off', async () => {
      await fs.mkdir(path.join(tmpDir, '.promptci'));
      await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ exclude: ['AGENTS.md'] }));
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Agents\n\n## Rules\n\n- You must run `pnpm test` before you push.\n');
      await runDiff({ base: 'main', scanPath: tmpDir, json: true, failOn: 'lost' });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual([
        'lost AGENTS.md:5',
        'unchanged AGENTS.md:6',
        'unchanged services/api/AGENTS.md:3',
      ]);
      expect(out.failed).toBe(true);
      expect(process.exitCode).toBe(1);
      // The files the head's configuration would leave out are named, with what they hold.
      expect(out.headConfig).toEqual({ differs: true, leavesOut: [{ file: 'AGENTS.md', baseDirectives: 2 }] });

      stdout = '';
      process.exitCode = undefined;
      await runDiff({ base: 'main', scanPath: tmpDir });
      expect(stdout).toContain(
        "Note: the head's .promptci/config.json selects files differently from the base's. Both sides were read with the base's, so a change to it cannot hide a directive from this comparison.",
      );
      expect(stdout).toContain("  The head's configuration would leave out AGENTS.md, which holds 2 base directive(s).");
    });

    it('applies the configuration the base revision has', async () => {
      await fs.mkdir(path.join(tmpDir, '.promptci'));
      await fs.writeFile(path.join(tmpDir, '.promptci', 'config.json'), JSON.stringify({ exclude: ['services/**'] }));
      git(['add', '-A'], tmpDir);
      git(['commit', '-m', 'config', '--no-verify'], tmpDir);
      await fs.rm(path.join(tmpDir, '.promptci'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'services', 'api', 'AGENTS.md'), '# API\n');
      await runDiff({ base: 'main', scanPath: tmpDir, json: true, failOn: 'lost' });
      const out = JSON.parse(stdout) as DiffJson;
      expect(out.directives.map((d) => `${d.status} ${d.before.file}:${d.before.line}`)).toEqual(['unchanged AGENTS.md:5', 'unchanged AGENTS.md:6']);
      expect(out.headConfig).toEqual({ differs: true, leavesOut: [] });
      expect(process.exitCode).toBeUndefined();
    });

    it('refuses a base ref that reads as an option', async () => {
      await expect(runDiff({ base: '--output=/tmp/x', scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
      expect(stderr).toContain('Error: The base ref "--output=/tmp/x" starts with "-", so git would read it as an option.');
    });

    it('fails with a clear message for a ref that does not exist', async () => {
      await expect(runDiff({ base: 'no-such-branch', scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
      expect(stderr).toContain('Could not resolve base ref "no-such-branch"');
      expect(git(['worktree', 'list'], tmpDir).split('\n')).toHaveLength(1);
    });
  });

  it('names --base-dir when the directory is not in a git repository', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-diff-nogit-'));
    try {
      await fs.writeFile(path.join(outside, 'AGENTS.md'), '# Agents\n');
      // A temporary directory can sit inside a repository on a developer's machine: then this case does not apply.
      let inRepo = true;
      try {
        git(['rev-parse', '--show-toplevel'], outside);
      } catch {
        inRepo = false;
      }
      if (inRepo) return;
      await expect(runDiff({ base: 'main', scanPath: outside })).rejects.toThrow('process.exit(1)');
      expect(stderr).toContain('Use --base-dir to compare two directories.');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('asks for exactly one of --base and --base-dir', async () => {
    await expect(runDiff({ scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
    await expect(runDiff({ base: 'main', baseDir: tmpDir, scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
    expect(stderr.match(/exactly one of --base <ref> or --base-dir <dir>/g)).toHaveLength(2);
  });

  it('with --base-dir, reads both sides with the configuration of the base directory', async () => {
    const baseDir = path.join(tmpDir, 'base');
    const headDir = path.join(tmpDir, 'head');
    await fs.mkdir(path.join(headDir, '.promptci'), { recursive: true });
    await fs.mkdir(baseDir);
    await fs.writeFile(path.join(baseDir, 'AGENTS.md'), '# Agents\n\n- Never commit secrets.\n');
    await fs.writeFile(path.join(headDir, 'AGENTS.md'), '# Agents\n');
    await fs.writeFile(path.join(headDir, '.promptci', 'config.json'), JSON.stringify({ exclude: ['AGENTS.md'] }));
    await runDiff({ baseDir, scanPath: headDir, json: true, failOn: 'lost' });
    const out = JSON.parse(stdout) as DiffJson;
    expect(out.summary).toMatchObject({ lost: 1 });
    expect(out.headConfig).toEqual({ differs: true, leavesOut: [{ file: 'AGENTS.md', baseDirectives: 1 }] });
    expect(process.exitCode).toBe(1);
  });

  it('fails for a base directory that does not exist', async () => {
    await expect(runDiff({ baseDir: path.join(tmpDir, 'missing'), scanPath: tmpDir })).rejects.toThrow('process.exit(1)');
  });

  it('an incomplete comparison fails any --fail-on, and none without it', () => {
    const incomplete = { directives: [], incomplete: ['Base: more documents than are read.'] };
    expect(diffFails(incomplete, 'lost')).toBe(true);
    expect(diffFails(incomplete, undefined)).toBe(false);
    expect(diffFails({ directives: [], incomplete: [] }, 'moved')).toBe(false);
    expect(failingStatuses('moved')).toEqual(['moved', 'weakened', 'lost']);
    expect(failingStatuses('reworded')).toEqual(['reworded', 'moved', 'weakened', 'lost']);
    expect(failingStatuses('lost')).toEqual(['lost']);
  });

  it('prints repository text on one line, without control characters', () => {
    const place = { file: 'AGENTS.md', line: 3, heading: null, kind: 'must_not' as const, strength: 'strong' as const, reach: [] };
    const out = formatDiff({
      base: { dir: '/base' },
      head: { dir: '/head' },
      agents: ['codex'],
      summary: { unchanged: 0, reworded: 0, moved: 0, weakened: 0, lost: 1, added: null },
      headConfig: { differs: false, leavesOut: [] },
      directives: [
        {
          status: 'lost',
          changes: ['lost'],
          before: { ...place, text: 'Never commit\u001b[2J secrets.\r\nSecond line' },
          agents: [{ agent: 'codex', before: 'always', after: 'not_loaded', status: 'lost' }],
          reason: 'No directive on the head side reads like it.',
        },
      ],
      added: null,
      incomplete: ['Head: more documents than are read.'],
      failed: false,
    });
    expect(out.includes('\u001b')).toBe(false);
    expect(out.includes('\r')).toBe(false);
    expect(out).toContain('  Never commit [2J secrets. Second line');
    expect(out).toContain('Incomplete: Head: more documents than are read.');
    expect(out).toContain('New on the head side: not counted, the comparison is incomplete.');
  });
});
