import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

async function makeTempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'promptci-context-cli-test-'));
}

describe('runContextAnalyze', () => {
  let tmpDir: string;
  let stdoutOutput: string;
  let exitCode: number | undefined;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    stdoutOutput = '';
    exitCode = undefined;

    vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      exitCode = typeof code === 'number' ? code : 0;
      throw new Error(`process.exit(${code})`);
    });

    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutOutput += typeof chunk === 'string' ? chunk : chunk.toString();
      return true;
    });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('prints deterministic context analysis without writing scan reports', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\nRun pnpm test.', 'utf-8');
    await fs.writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ packageManager: 'pnpm@9.15.9', scripts: { test: 'vitest run' } }),
      'utf-8',
    );

    const { runContextAnalyze } = await import('../src/commands/context.js');
    await runContextAnalyze({ scanPath: tmpDir });

    const reportExists = await fs.access(path.join(tmpDir, '.promptci', 'report.json')).then(() => true).catch(() => false);
    expect(stdoutOutput).toContain('Context analysis complete');
    expect(stdoutOutput).toContain('Package manager: pnpm');
    expect(reportExists).toBe(false);
  });

  it('prints JSON analysis when requested', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\nRun pnpm test.', 'utf-8');

    const { runContextAnalyze } = await import('../src/commands/context.js');
    await runContextAnalyze({ scanPath: tmpDir, json: true });

    const parsed = JSON.parse(stdoutOutput) as { metrics: { instructionFileCount: number } };
    expect(parsed.metrics.instructionFileCount).toBe(1);
  });

  it('exits non-zero when path does not exist', async () => {
    const { runContextAnalyze } = await import('../src/commands/context.js');
    let threw = false;
    try {
      await runContextAnalyze({ scanPath: path.join(tmpDir, 'missing') });
    } catch {
      threw = true;
    }

    expect(threw).toBe(true);
    expect(exitCode).toBe(1);
  });
});

describe('runContextOptimize', () => {
  let tmpDir: string;
  let stdoutOutput: string;

  beforeEach(async () => {
    tmpDir = await makeTempDir();
    stdoutOutput = '';

    vi.spyOn(process, 'exit').mockImplementation((code?: number | string) => {
      throw new Error(`process.exit(${code})`);
    });

    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutOutput += typeof chunk === 'string' ? chunk : chunk.toString();
      return true;
    });

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('prints message when no cache optimization changes needed', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), '# Rules\nAlways use strict typing.', 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir });

    expect(stdoutOutput).toContain('No cache optimization changes needed.');
  });

  const VOLATILE_AGENTS_MD = '# Rules\n\n## Tasks\nCurrent Branch: main\nActive Task: caching';

  it('outputs a diff of proposed changes in dry-run mode without modifying files', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir, dryRun: true });

    expect(stdoutOutput).toContain('Proposed caching optimization changes');
    expect(stdoutOutput).toContain('No changes written');
    expect(stdoutOutput).not.toContain('Applied change to');

    // original file should not have been updated on disk
    const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(content).toContain('Current Branch: main');

    // no new Docs directory or files should be created
    const docsFileExists = await fs.access(path.join(tmpDir, 'Docs', 'tasks.md')).then(() => true).catch(() => false);
    expect(docsFileExists).toBe(false);
  });

  // BUG-18: this was the ONLY writing command with no confirmation — the sole
  // gate was --dry-run, so the destructive path was the default.
  it('previews without writing when neither --write nor --dry-run is given', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir });

    expect(stdoutOutput).toContain('Proposed caching optimization changes');
    expect(stdoutOutput).toContain('Re-run with --write to apply them.');
    expect(stdoutOutput).not.toContain('Applied change to');

    const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(content).toBe(VOLATILE_AGENTS_MD);

    const docsFileExists = await fs
      .access(path.join(tmpDir, 'Docs', 'tasks.md'))
      .then(() => true)
      .catch(() => false);
    expect(docsFileExists).toBe(false);
  });

  it('rejects --write combined with --dry-run', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await expect(
      runContextOptimize({ scanPath: tmpDir, dryRun: true, write: true }),
    ).rejects.toThrow('process.exit(1)');

    const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(content).toBe(VOLATILE_AGENTS_MD);
  });

  // README.md is a human-facing document; `context optimize` must not
  // restructure it even though the scanner reads it for context cost.
  it('never rewrites README.md', async () => {
    await fs.writeFile(
      path.join(tmpDir, 'README.md'),
      '# Project\n\n## Status\nCurrent Branch: main\nActive Task: caching',
      'utf-8'
    );

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(stdoutOutput).toContain('No cache optimization changes needed.');
    const content = await fs.readFile(path.join(tmpDir, 'README.md'), 'utf-8');
    expect(content).toContain('Current Branch: main');
  });

  it('applies optimization changes to files on disk when --write is given', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir, write: true });

    expect(stdoutOutput).toContain('Applying caching optimization changes');
    expect(stdoutOutput).toContain('Applied change to');

    // original file should have been modified
    const origContent = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(origContent).not.toContain('Current Branch: main');
    expect(origContent).toContain(
      'Background for "Tasks": [Docs/tasks.md](Docs/tasks.md). Read it when your task touches this area.',
    );

    // new file should be created
    const newContent = await fs.readFile(path.join(tmpDir, 'Docs', 'tasks.md'), 'utf-8');
    expect(newContent).toContain('# Tasks');
    expect(newContent).toContain('Current Branch: main');
  });

  // #622: the preview says, line by line, what stays in the always-loaded file and what moves.
  describe('the plan of kept and moved lines (#622)', () => {
    const EXAMPLES = path.resolve(__dirname, '../../../examples');

    it('lists the lines of a split section, kept directives marked, then the size before and after', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-directives'), dryRun: true });

      expect(stdoutOutput).toContain('Sections considered:');
      expect(stdoutOutput).toContain(
        '- AGENTS.md "Commands" (lines 5-56): 7 lines stay (5 directives), 31 lines move to Docs/commands.md.',
      );
      expect(stdoutOutput).toContain('    stay  9 | pnpm typecheck  [command]');
      expect(stdoutOutput).toContain('    stay 13 | Run `pnpm typecheck` before handing off.  [sequence]');
      expect(stdoutOutput).toContain('    stay 14 | Never commit a change while `pnpm test` fails.  [must_not]');
      expect(stdoutOutput).toContain('    move 16 | #### How the test run is put together');
      expect(stdoutOutput).toContain(
        '- AGENTS.md "Architecture" (lines 57-90): 1 line stays (1 directive), 24 lines move to Docs/architecture.md.',
      );
      expect(stdoutOutput).toContain('    stay 63 | Do not import from the worker package in the API package.  [must_not]');
      expect(stdoutOutput).toMatch(/Always-loaded size:\n- AGENTS\.md: 4451 -> 697 characters \(-84%\)/);
      // The plan comes before the diffs, and a preview writes nothing into the fixture.
      expect(stdoutOutput.indexOf('Sections considered:')).toBeLessThan(stdoutOutput.indexOf('Proposed caching optimization changes'));
      expect(stdoutOutput).toContain('Preview only');
    });

    it('says in one line that a section without directives moves whole', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-no-directives') });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Project history" (lines 7-39): no directives found, all 24 lines move to Docs/project-history.md.',
      );
      expect(stdoutOutput).not.toMatch(/^ {4}(?:stay|move|both) +\d+ \|/m);
    });

    it('says why a section of rules is left in place, and reports no change', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-too-small') });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Rules for changes" (lines 5-48): left in place. With its 37 directives kept, 205 characters would move, and a section moves only for 500 or more.',
      );
      expect(stdoutOutput).toContain('No cache optimization changes needed.');
      expect(stdoutOutput).not.toContain('Always-loaded size:');
    });

    it('says when a table row that reads as a rule moves', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'AGENTS.md'),
        `# Rules\n\n## Jobs\n\nAlways rebase first.\n\n| Job | Note |\n| --- | --- |\n| a | You must not run this in CI. |\n| b | ${'x'.repeat(2100)} |\n`,
        'utf-8',
      );
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Jobs" (lines 3-10): 1 line stays (1 directive), 4 lines move to Docs/jobs.md. 1 table row that reads as a rule moves too; the pointer says so.',
      );
      expect(stdoutOutput).toContain('    stay  5 | Always rebase first.  [must]');
      expect(stdoutOutput).toContain('    move  9 | | a | You must not run this in CI. |');
    });

    it('says why a volatile section is left in place when a rule holds its volatile text', async () => {
      await fs.writeFile(
        path.join(tmpDir, 'AGENTS.md'),
        '# Rules\n\n## Tasks\n\n- Never push this branch without a review (Current Branch: main).\n- Always rebase first.\n',
        'utf-8',
      );
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Tasks" (lines 3-6): left in place. Its volatile text is part of a rule, or the line a rule is nested under.',
      );
      expect(stdoutOutput).toContain('No cache optimization changes needed.');
    });

    it('with --keep sentences, lists each part of a line that is cut and keeps only the rule', async () => {
      const content = `# Rules\n\n## Big\n\nIt is slow. Never do it twice.\n\n${'x'.repeat(2100)}\n`;
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), content, 'utf-8');
      const { runContextOptimize } = await import('../src/commands/context.js');

      await runContextOptimize({ scanPath: tmpDir, keep: 'sentences' });
      expect(stdoutOutput).toContain('- AGENTS.md "Big" (lines 3-7): 1 line stays (1 directive), 2 lines move to Docs/big.md.');
      expect(stdoutOutput).toContain('    move 5 | It is slow.');
      expect(stdoutOutput).toContain('    stay 5 | Never do it twice.  [must_not]');

      // The default keeps the paragraph whole.
      stdoutOutput = '';
      await runContextOptimize({ scanPath: tmpDir });
      expect(stdoutOutput).toContain('    stay 5 | It is slow. Never do it twice.  [must_not]');

      stdoutOutput = '';
      await runContextOptimize({ scanPath: tmpDir, keep: 'sentences', write: true });
      const rewritten = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
      expect(rewritten).toContain('## Big\n\nNever do it twice.\n\nBackground for "Big": ');
      expect(await fs.readFile(path.join(tmpDir, 'Docs', 'big.md'), 'utf-8')).toBe(`# Big\n\nIt is slow.\n\n${'x'.repeat(2100)}\n`);
    });

    // Review of #630: this wrote Docs/git-2.md and a second pointer under the heading.
    it('with --keep sentences after a run with whole blocks, adds to the document the section points to', async () => {
      const background = [0, 1, 2].map((n) => `Background paragraph ${n}: ${'the history is long and full of merges. '.repeat(5).trim()}`);
      const rules = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(
        (n) => `Never push branch${n} to main. The history of branch${n} is long and complicated because many people touched it over the years, and nobody ever wrote down why the layout of it ended up the way it is now.`,
      );
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), ['# Project', '', '## Git', '', ...[...background, ...rules].flatMap((p) => [p, ''])].join('\n'), 'utf-8');
      const { runContextOptimize } = await import('../src/commands/context.js');

      await runContextOptimize({ scanPath: tmpDir, write: true });
      expect(await fs.readdir(path.join(tmpDir, 'Docs'))).toEqual(['git.md']);

      stdoutOutput = '';
      await runContextOptimize({ scanPath: tmpDir, keep: 'sentences', write: true });
      expect(stdoutOutput).toContain('10 lines move to Docs/git.md.');
      expect(stdoutOutput).toContain('Optimization complete.');
      expect(await fs.readdir(path.join(tmpDir, 'Docs'))).toEqual(['git.md']);
      const rewritten = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
      expect(rewritten.match(/^Background for "Git": /gm)).toHaveLength(1);
      expect(rewritten).toContain('Never push branch0 to main.\n\nNever push branch1 to main.\n');
      const doc = await fs.readFile(path.join(tmpDir, 'Docs', 'git.md'), 'utf-8');
      expect(doc.startsWith('# Git\n\nBackground paragraph 0: ')).toBe(true);
      expect(doc.endsWith('The history of branch9 is long and complicated because many people touched it over the years, and nobody ever wrote down why the layout of it ended up the way it is now.\n')).toBe(true);

      stdoutOutput = '';
      await runContextOptimize({ scanPath: tmpDir, keep: 'sentences', write: true });
      expect(stdoutOutput).toContain('No cache optimization changes needed.');
    });
  });

  it('leaves files untouched when the confirmation is declined', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { runContextOptimize } = await import('../src/commands/context.js');
    await runContextOptimize({ scanPath: tmpDir, write: true, interactive: true, answers: ['n'] });

    expect(stdoutOutput).toContain('Skipped.');
    expect(stdoutOutput).not.toContain('Applied change to');
    expect(stdoutOutput).toContain('No changes applied.');

    const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(content).toBe(VOLATILE_AGENTS_MD);

    const docsFileExists = await fs
      .access(path.join(tmpDir, 'Docs', 'tasks.md'))
      .then(() => true)
      .catch(() => false);
    expect(docsFileExists).toBe(false);
  });

  describe('with an instruction file that is a symlink', () => {
    const section = (heading: string, rule: string): string =>
      [
        `## ${heading}`,
        '',
        rule,
        '',
        ...Array.from({ length: 14 }, (_, i) =>
          `Step ${i + 1} of the ${heading.toLowerCase()} copies one batch of records to the archive and then waits for the nightly check to confirm the count before the next batch starts.\n`),
      ].join('\n');

    /** Link `name` to `target` in the temp directory; false where the system refuses (Windows without the privilege). */
    async function link(target: string, name: string): Promise<boolean> {
      try {
        await fs.symlink(target, path.join(tmpDir, name), 'file');
        return true;
      } catch (err) {
        if (['EPERM', 'EACCES', 'ENOTSUP'].includes((err as { code?: string }).code ?? '')) return false;
        throw err;
      }
    }

    it('rewrites the file AGENTS.md links to, and leaves the link a link', async (ctx) => {
      const original = `# Guide\n\n${section('Archive run', 'Always stop the importer before an archive run.')}`;
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), original, 'utf-8');
      if (!(await link('CLAUDE.md', 'AGENTS.md'))) return ctx.skip();

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir, write: true });

      expect(stdoutOutput).toContain('- CLAUDE.md "Archive run"');
      expect(stdoutOutput).not.toContain('AGENTS.md "Archive run"');
      expect((await fs.lstat(path.join(tmpDir, 'AGENTS.md'))).isSymbolicLink()).toBe(true);
      const rewritten = await fs.readFile(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
      expect(rewritten).toContain('Always stop the importer before an archive run.');
      expect(rewritten.length).toBeLessThan(original.length / 2);
      // Codex reads the rewritten text by the link.
      expect(await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8')).toBe(rewritten);
    });

    it('does not rewrite an AGENTS.md that a linked AGENTS.override.md stands in for', async (ctx) => {
      await fs.writeFile(path.join(tmpDir, 'CLAUDE.md'), `# Guide\n\n${section('Archive run', 'Always stop the importer before an archive run.')}`, 'utf-8');
      const agents = `# Old guide\n\n${section('Restore run', 'Never restore into the live database.')}`;
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), agents, 'utf-8');
      if (!(await link('CLAUDE.md', 'AGENTS.override.md'))) return ctx.skip();

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir, write: true });

      // Codex reads AGENTS.override.md in place of AGENTS.md, and Claude Code reads CLAUDE.md.
      expect(stdoutOutput).toContain('- CLAUDE.md "Archive run"');
      expect(stdoutOutput).not.toContain('Restore run');
      expect(await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8')).toBe(agents);
    });
  });

  // When a confirmation prompt is needed and stdin ends with no answer, the
  // shared helper errors clearly instead of hanging on the prompt.
  it('errors instead of hanging when interactive and stdin ends unanswered', async () => {
    await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), VOLATILE_AGENTS_MD, 'utf-8');

    const { Readable } = await import('node:stream');
    const { runContextOptimize } = await import('../src/commands/context.js');
    await expect(
      runContextOptimize({ scanPath: tmpDir, write: true, interactive: true, input: Readable.from([]) }),
    ).rejects.toThrow('process.exit(1)');

    const content = await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    expect(content).toBe(VOLATILE_AGENTS_MD);
  });
});
