import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import {
  applyChangesInteractively,
  NonInteractiveError,
  type ApplyUnit,
} from '../src/lib/interactive-apply.js';

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'promptci-apply-test-'));
}

function unit(filePath: string, originalContent: string, newContent: string): ApplyUnit {
  return { changes: [{ filePath, originalContent, newContent }] };
}

describe('applyChangesInteractively', () => {
  let dir: string;
  const logs: string[] = [];
  const log = (m = '') => { logs.push(m); };
  // The prompt is written straight to process.stdout (not through `log`), so
  // capture it: keeps the vitest output silent (#106) and lets tests assert on it.
  let prompts: string;

  beforeEach(async () => {
    dir = await makeTempDir();
    logs.length = 0;
    prompts = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      prompts += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
      return true;
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('errors instead of hanging when a prompt is needed and stdin ends unanswered', async () => {
    const file = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(file, 'old\n', 'utf-8');
    await expect(
      applyChangesInteractively([unit(file, 'old\n', 'new\n')], {
        repoRoot: dir,
        interactive: true,
        input: Readable.from([]),
        log,
      }),
    ).rejects.toBeInstanceOf(NonInteractiveError);
    expect(prompts).toContain('Apply this change? (y/N):');
    // Nothing written.
    expect(await fs.readFile(file, 'utf-8')).toBe('old\n');
  });

  it('applies a format migration: creates the new file in a new directory and deletes the old one (pcic-k1t3.4)', async () => {
    const from = path.join(dir, '.cursorrules');
    const to = path.join(dir, '.cursor', 'rules', 'project-rules.mdc');
    await fs.writeFile(from, 'Use pnpm.\n', 'utf-8');
    const move: ApplyUnit = {
      changes: [
        { filePath: to, originalContent: '', newContent: '---\nalwaysApply: true\n---\n\nUse pnpm.\n', create: true },
        { filePath: from, originalContent: 'Use pnpm.\n', newContent: '', delete: true },
      ],
    };
    const { appliedCount } = await applyChangesInteractively([move], { repoRoot: dir, interactive: false, log });
    expect(appliedCount).toBe(1);
    expect(await fs.readFile(to, 'utf-8')).toContain('Use pnpm.');
    await expect(fs.access(from)).rejects.toThrow();
    expect(logs.join('\n')).toContain('Deleted .cursorrules');
  });

  it('applies a copy removal: deletes the file, and the dry run previews it as deleted (pcic-k1t3.4)', async () => {
    const copy = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(copy, 'Same.\n', 'utf-8');
    const removal: ApplyUnit = { changes: [{ filePath: copy, originalContent: 'Same.\n', newContent: '', delete: true }] };
    await applyChangesInteractively([removal], { repoRoot: dir, dryRun: true, interactive: false, log });
    expect(logs.join('\n')).toContain('CLAUDE.md (deleted)');
    expect(await fs.readFile(copy, 'utf-8')).toBe('Same.\n');
    const { appliedCount } = await applyChangesInteractively([removal], { repoRoot: dir, interactive: false, log });
    expect(appliedCount).toBe(1);
    await expect(fs.access(copy)).rejects.toThrow();
  });

  it('never overwrites a migration target that appeared after the scan, and keeps the old file', async () => {
    const from = path.join(dir, '.cursorrules');
    const to = path.join(dir, '.cursor', 'rules', 'project-rules.mdc');
    await fs.writeFile(from, 'Use pnpm.\n', 'utf-8');
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, 'someone else\n', 'utf-8');
    const move: ApplyUnit = {
      changes: [
        { filePath: to, originalContent: '', newContent: 'Use pnpm.\n', create: true },
        { filePath: from, originalContent: 'Use pnpm.\n', newContent: '', delete: true },
      ],
    };
    await expect(applyChangesInteractively([move], { repoRoot: dir, interactive: false, log })).rejects.toThrow(/EEXIST/);
    expect(await fs.readFile(to, 'utf-8')).toBe('someone else\n');
    expect(await fs.readFile(from, 'utf-8')).toBe('Use pnpm.\n');
  });

  it('never deletes a file whose text changed since the fix was computed, and says so', async () => {
    const copy = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(copy, 'Same.\n\nClaude-only note.\n', 'utf-8');
    const removal: ApplyUnit = { changes: [{ filePath: copy, originalContent: 'Same.\n', newContent: '', delete: true }] };
    await applyChangesInteractively([removal], { repoRoot: dir, interactive: false, log });
    expect(await fs.readFile(copy, 'utf-8')).toBe('Same.\n\nClaude-only note.\n');
    expect(logs.join('\n')).toContain('Not applied: CLAUDE.md changed since the fix was computed');
  });

  it('never half-applies a move: a source that changed leaves the target uncreated', async () => {
    const from = path.join(dir, '.cursorrules');
    const to = path.join(dir, '.cursor', 'rules', 'project-rules.mdc');
    await fs.writeFile(from, 'Use pnpm.\nEdited while the prompt was open.\n', 'utf-8');
    const move: ApplyUnit = {
      changes: [
        { filePath: to, originalContent: '', newContent: 'Use pnpm.\n', create: true },
        { filePath: from, originalContent: 'Use pnpm.\n', newContent: '', delete: true },
      ],
    };
    const { appliedCount } = await applyChangesInteractively([move], { repoRoot: dir, interactive: false, log });
    expect(appliedCount).toBe(0);
    await expect(fs.access(to)).rejects.toThrow();
    expect(await fs.readFile(from, 'utf-8')).toBe('Use pnpm.\nEdited while the prompt was open.\n');
    expect(logs.join('\n')).toContain('Not applied: .cursorrules changed since the fix was computed');
  });

  describe('links out of the repository (pcic-k1t3.4)', () => {
    let outside: string;
    beforeEach(async () => {
      outside = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-apply-outside-'));
    });
    afterEach(async () => {
      await fs.rm(outside, { recursive: true, force: true });
    });
    const move = (to: string, from: string): ApplyUnit => ({
      changes: [
        { filePath: to, originalContent: '', newContent: 'Use pnpm.\n', create: true },
        { filePath: from, originalContent: 'Use pnpm.\n', newContent: '', delete: true },
      ],
    });

    for (const linked of ['.cursor', '.cursor/rules']) {
      it(`refuses a migration target under a linked ${linked} directory before creating anything`, async (ctx) => {
        const from = path.join(dir, '.cursorrules');
        await fs.writeFile(from, 'Use pnpm.\n', 'utf-8');
        if (linked === '.cursor/rules') await fs.mkdir(path.join(dir, '.cursor'));
        try {
          await fs.symlink(outside, path.join(dir, linked), 'junction');
        } catch {
          ctx.skip(); // no permission to make links here
          return;
        }
        const to = path.join(dir, '.cursor', 'rules', 'project-rules.mdc');
        await expect(applyChangesInteractively([move(to, from)], { repoRoot: dir, interactive: false, log })).rejects.toThrow(/Path traversal/);
        // The realpath check runs before mkdir: nothing appeared outside.
        expect(await fs.readdir(outside)).toEqual([]);
        expect(await fs.readFile(from, 'utf-8')).toBe('Use pnpm.\n');
      });
    }

    it('never deletes a file reached through a linked parent directory', async (ctx) => {
      await fs.writeFile(path.join(outside, 'CLAUDE.md'), 'Same.\n', 'utf-8');
      try {
        await fs.symlink(outside, path.join(dir, 'docs'), 'junction');
      } catch {
        ctx.skip(); // no permission to make links here
        return;
      }
      const copy = path.join(dir, 'docs', 'CLAUDE.md');
      const removal: ApplyUnit = { changes: [{ filePath: copy, originalContent: 'Same.\n', newContent: '', delete: true }] };
      await applyChangesInteractively([removal], { repoRoot: dir, interactive: false, log });
      expect(await fs.readFile(path.join(outside, 'CLAUDE.md'), 'utf-8')).toBe('Same.\n');
      expect(logs.join('\n')).toContain('Not applied');
    });

    it('refuses a migration target that is a dangling link', async (ctx) => {
      const from = path.join(dir, '.cursorrules');
      await fs.writeFile(from, 'Use pnpm.\n', 'utf-8');
      const to = path.join(dir, '.cursor', 'rules', 'project-rules.mdc');
      await fs.mkdir(path.dirname(to), { recursive: true });
      try {
        await fs.symlink(path.join(outside, 'planted.mdc'), to, 'file');
      } catch {
        ctx.skip(); // no permission to make links here
        return;
      }
      await expect(applyChangesInteractively([move(to, from)], { repoRoot: dir, interactive: false, log })).rejects.toThrow(/Path traversal/);
      expect(await fs.readdir(outside)).toEqual([]);
      expect(await fs.readFile(from, 'utf-8')).toBe('Use pnpm.\n');
    });

    it('never deletes a link in place of the file the change was computed from', async (ctx) => {
      const target = path.join(outside, 'AGENTS.md');
      await fs.writeFile(target, 'Same.\n', 'utf-8');
      const copy = path.join(dir, 'CLAUDE.md');
      try {
        await fs.symlink(target, copy, 'file');
      } catch {
        ctx.skip(); // no permission to make links here
        return;
      }
      const removal: ApplyUnit = { changes: [{ filePath: copy, originalContent: 'Same.\n', newContent: '', delete: true }] };
      await applyChangesInteractively([removal], { repoRoot: dir, interactive: false, log });
      expect((await fs.lstat(copy)).isSymbolicLink()).toBe(true);
      expect(logs.join('\n')).toContain('Not applied');
    });
  });

  it('rejects a delete and a rewrite of the same file in one unit', async () => {
    const file = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(file, 'old\n', 'utf-8');
    const conflicting: ApplyUnit = {
      changes: [
        { filePath: file, originalContent: 'old\n', newContent: '' },
        { filePath: file, originalContent: 'old\n', newContent: '', delete: true },
      ],
    };
    await expect(applyChangesInteractively([conflicting], { repoRoot: dir, interactive: false, log })).rejects.toThrow(/Conflicting changes/);
    expect(await fs.readFile(file, 'utf-8')).toBe('old\n');
  });

  it('accepts confirmations piped on stdin', async () => {
    const yes = path.join(dir, 'yes.md');
    const no = path.join(dir, 'no.md');
    await fs.writeFile(yes, 'old\n', 'utf-8');
    await fs.writeFile(no, 'old\n', 'utf-8');
    const { appliedCount } = await applyChangesInteractively(
      [unit(yes, 'old\n', 'new\n'), unit(no, 'old\n', 'new\n')],
      { repoRoot: dir, interactive: true, input: Readable.from('y\nn\n'), log },
    );
    expect(appliedCount).toBe(1);
    expect(await fs.readFile(yes, 'utf-8')).toBe('new\n');
    expect(await fs.readFile(no, 'utf-8')).toBe('old\n');
  });

  it('succeeds without input when no unit produces changes', async () => {
    const noop: ApplyUnit = { changes: async () => [] };
    const { appliedCount } = await applyChangesInteractively([noop], {
      repoRoot: dir,
      interactive: true,
      input: Readable.from([]),
      log,
    });
    expect(appliedCount).toBe(0);
  });

  it('previews without writing in dry-run, even with no usable stdin', async () => {
    const file = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(file, 'old\n', 'utf-8');
    const { appliedCount } = await applyChangesInteractively([unit(file, 'old\n', 'new\n')], {
      repoRoot: dir,
      dryRun: true,
      interactive: true,
      input: Readable.from([]),
      log,
    });
    expect(appliedCount).toBe(0);
    expect(await fs.readFile(file, 'utf-8')).toBe('old\n');
    expect(logs.join('\n')).toContain('No changes written');
  });

  it('skips a unit whose skipIfModified file was written earlier in the run', async () => {
    const file = path.join(dir, 'README.md');
    await fs.writeFile(file, 'a\nb\nc\n', 'utf-8');
    const first: ApplyUnit = {
      changes: [{ filePath: file, originalContent: 'a\nb\nc\n', newContent: 'a\n' }],
    };
    // Second unit's changes were computed from scan-time line numbers; applying
    // them after the first unit shrank the file would edit the wrong lines.
    const second: ApplyUnit = {
      changes: async () => {
        const current = await fs.readFile(file, 'utf-8');
        return [{ filePath: file, originalContent: current, newContent: current + 'STALE\n' }];
      },
      skipIfModified: [file],
    };
    const { appliedCount, staleSkippedCount } = await applyChangesInteractively(
      [first, second],
      { repoRoot: dir, interactive: false, log },
    );
    expect(appliedCount).toBe(1);
    expect(staleSkippedCount).toBe(1);
    expect(await fs.readFile(file, 'utf-8')).toBe('a\n');
    expect(logs.join('\n')).toContain('Re-run the command');
  });

  it('applies a skipIfModified unit normally when its files are untouched', async () => {
    const file = path.join(dir, 'README.md');
    const other = path.join(dir, '.gitignore');
    await fs.writeFile(file, 'a\n', 'utf-8');
    await fs.writeFile(other, 'x\n', 'utf-8');
    const units: ApplyUnit[] = [
      { changes: [{ filePath: other, originalContent: 'x\n', newContent: 'x\ny\n' }] },
      {
        changes: [{ filePath: file, originalContent: 'a\n', newContent: 'a\nb\n' }],
        skipIfModified: [file],
      },
    ];
    const { appliedCount, staleSkippedCount } = await applyChangesInteractively(units, {
      repoRoot: dir,
      interactive: false,
      log,
    });
    expect(appliedCount).toBe(2);
    expect(staleSkippedCount).toBe(0);
    expect(await fs.readFile(file, 'utf-8')).toBe('a\nb\n');
  });

  it('applies without prompting when interactive is false', async () => {
    const file = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(file, 'old\n', 'utf-8');
    const { appliedCount } = await applyChangesInteractively([unit(file, 'old\n', 'new\n')], {
      repoRoot: dir,
      interactive: false,
      log,
    });
    expect(appliedCount).toBe(1);
    expect(await fs.readFile(file, 'utf-8')).toBe('new\n');
  });

  it('writes on a "y" answer and skips on "n"', async () => {
    const yes = path.join(dir, 'yes.md');
    const no = path.join(dir, 'no.md');
    await fs.writeFile(yes, 'old\n', 'utf-8');
    await fs.writeFile(no, 'old\n', 'utf-8');
    const { appliedCount } = await applyChangesInteractively(
      [unit(yes, 'old\n', 'new\n'), unit(no, 'old\n', 'new\n')],
      { repoRoot: dir, interactive: true, answers: ['y', 'n'], log },
    );
    expect(appliedCount).toBe(1);
    expect(await fs.readFile(yes, 'utf-8')).toBe('new\n');
    expect(await fs.readFile(no, 'utf-8')).toBe('old\n');
    expect(logs.join('\n')).toContain('Skipped.');
  });

  it('rejects two conflicting changes to the same file in one unit', async () => {
    const file = path.join(dir, 'CLAUDE.md');
    await fs.writeFile(file, 'old\n', 'utf-8');
    const conflicting: ApplyUnit = {
      changes: [
        { filePath: file, originalContent: 'old\n', newContent: 'A\n' },
        { filePath: file, originalContent: 'old\n', newContent: 'B\n' },
      ],
    };
    await expect(
      applyChangesInteractively([conflicting], { repoRoot: dir, interactive: false, log }),
    ).rejects.toThrow(/Conflicting changes/);
  });

  it('refuses to write outside the repo root', async () => {
    const outside = path.join(dir, '..', 'escape.md');
    await expect(
      applyChangesInteractively([unit(outside, '', 'pwned\n')], {
        repoRoot: dir,
        interactive: false,
        log,
      }),
    ).rejects.toThrow(/Path traversal/);
    const exists = await fs.access(path.resolve(outside)).then(() => true).catch(() => false);
    expect(exists).toBe(false);
  });

  it('computes a unit\'s changes lazily so later units see earlier writes', async () => {
    const file = path.join(dir, '.gitignore');
    await fs.writeFile(file, 'a\n', 'utf-8');
    // Second unit reads the file on disk when its turn comes; it must observe
    // the first unit's appended line rather than the original content.
    const units: ApplyUnit[] = [
      { changes: async () => [{ filePath: file, originalContent: 'a\n', newContent: 'a\nb\n' }] },
      {
        changes: async () => {
          const current = await fs.readFile(file, 'utf-8');
          return [{ filePath: file, originalContent: current, newContent: current + 'c\n' }];
        },
      },
    ];
    const { appliedCount } = await applyChangesInteractively(units, {
      repoRoot: dir,
      interactive: false,
      log,
    });
    expect(appliedCount).toBe(2);
    expect(await fs.readFile(file, 'utf-8')).toBe('a\nb\nc\n');
  });
});
