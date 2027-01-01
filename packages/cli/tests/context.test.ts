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

  // Codex reads only the first 32 KiB of its AGENTS.md chain. A file that is still over that after
  // the usual moves gets more of its text moved, never a rule, and what still does not fit is named.
  describe("Codex's byte limit", () => {
    const EXAMPLES = path.resolve(__dirname, '../../../examples');
    const LIMIT_HEADER =
      "Codex's byte limit (project_doc_max_bytes, 32768 bytes by default; Codex stops reading its AGENTS.md files there):";

    it('says which sections move for the limit, and that the file then fits', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-codex-limit') });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Chutes" (lines 652-681), for Codex\'s byte limit: 1 line stays (1 directive), 21 lines move to Docs/chutes.md.',
      );
      expect(stdoutOutput).toContain('    stay 654 | Always validate a chutes record before it is queued.  [sequence]');
      expect(stdoutOutput).toContain(
        `${LIMIT_HEADER}\n` +
          '- AGENTS.md: over the limit at 41192 bytes. ' +
          '6 more sections move for it, the ones whose move saves the most bytes first. ' +
          'That leaves 32000 bytes, under the limit.\n',
      );
      expect(stdoutOutput).toContain('Always-loaded size:\n- AGENTS.md: 41192 -> 32000 characters (-22%)');
      expect(stdoutOutput).not.toContain('Codex likely does not read');
      expect(stdoutOutput).toContain('Preview only — no changes were made. Re-run with --write to apply them.');
    });

    it('names each directive that is still past the limit, with its line now and after the changes', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-codex-limit-rules') });

      expect(stdoutOutput).toContain(
        '- AGENTS.md "Notes on tugs" (lines 168-184), for Codex\'s byte limit: no directives found, all 12 lines move to Docs/notes-on-tugs.md.',
      );
      expect(stdoutOutput).toContain(
        `${LIMIT_HEADER}\n` +
          '- AGENTS.md: over the limit at 38067 bytes. ' +
          'The moves this command makes cannot bring it under the limit. ' +
          '5 sections that Codex reads move for it, which brings more of the rules after them under the limit. ' +
          'That leaves 33640 bytes. Codex likely does not read 10 directives past the limit, and the limit cuts through 1 more.\n',
      );
      const warning = stdoutOutput.slice(stdoutOutput.indexOf("With Codex's default limit"));
      expect(warning.split('\n').slice(0, 3)).toEqual([
        "With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md is still 33640 bytes after these changes, so Codex likely does not read these 11 directives in full (the limit cuts through the first):",
        // The limit falls inside this rule: Codex reads "Do not read the hoists tables from t", which is no rule.
        '  - AGENTS.md:547 (must_not, line 483 after these changes, cut off: Codex reads the first 36 of its 84 bytes): Do not read the hoists tables from the reporting service or from a scheduled export.',
        '  - AGENTS.md:548 (must, line 484 after these changes): You must log the depot code and the batch number with every hoists error.',
      ]);
      expect(warning).toContain(
        '  - AGENTS.md:557 (must_not, line 493 after these changes): Never share a hoists sequence counter between two depots, even in a test.\n' +
          'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.\n',
      );
      expect(warning.match(/^ {2}- AGENTS\.md:\d+ \(/gm)!.length).toBe(11);
      // The diffs come first, and the warning is the last thing before the closing line.
      expect(stdoutOutput.indexOf('Proposed caching optimization changes')).toBeLessThan(stdoutOutput.indexOf("With Codex's default limit"));
      expect(warning).toContain('Preview only — no changes were made. Re-run with --write to apply them.');
    });

    it('writes the changes with a warning on stderr, and the lines it names are right in the written file', async () => {
      const source = await fs.readFile(path.join(EXAMPLES, 'fixture-optimize-codex-limit-rules', 'AGENTS.md'), 'utf-8');
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), source, 'utf-8');
      const errors: string[] = [];
      vi.mocked(console.error).mockImplementation((message?: unknown) => {
        errors.push(String(message));
      });

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir, write: true });

      expect(stdoutOutput).toContain('Optimization complete.');
      expect(errors[0]).toBe(
        "Warning: With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md is still 33640 bytes after these changes, so Codex likely does not read these 11 directives in full (the limit cuts through the first):",
      );
      expect(errors[1]).toBe(
        '  - AGENTS.md:547 (must_not, line 483 after these changes, cut off: Codex reads the first 36 of its 84 bytes): Do not read the hoists tables from the reporting service or from a scheduled export.',
      );
      expect(errors[2]).toBe(
        '  - AGENTS.md:548 (must, line 484 after these changes): You must log the depot code and the batch number with every hoists error.',
      );
      const written = (await fs.readFile(path.join(tmpDir, 'AGENTS.md'), 'utf-8')).split('\n');
      expect(Buffer.byteLength(written.join('\n'), 'utf8')).toBe(33640);
      // The first 32,768 bytes of the written file end 36 bytes into the rule on line 483.
      const read = Buffer.from(written.join('\n'), 'utf8').subarray(0, 32768).toString('utf8').split('\n');
      expect(read.length).toBe(483);
      expect(read[482]).toBe('- Do not read the hoists tables from t');
      expect(written[484 - 1]).toBe('- You must log the depot code and the batch number with every hoists error.');
      expect(source.split('\n')[548 - 1]).toBe(written[484 - 1]);
      expect(await fs.readFile(path.join(tmpDir, 'Docs', 'notes-on-tugs.md'), 'utf-8')).toMatch(/^# Notes on tugs\n\n/);

      // A second run has nothing left to move, and says again what Codex does not read.
      stdoutOutput = '';
      errors.length = 0;
      await runContextOptimize({ scanPath: tmpDir, write: true });
      expect(stdoutOutput).toContain(
        '- AGENTS.md: over the limit at 33640 bytes. The moves this command makes cannot bring it under the limit, ' +
          'and nothing that Codex reads is left to move. Codex likely does not read 10 directives past the limit, and the limit cuts through 1 more.\n',
      );
      expect(stdoutOutput).toContain('No cache optimization changes needed.');
      expect(errors[0]).toBe(
        "Warning: With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md is 33640 bytes, so Codex likely does not read these 11 directives in full (the limit cuts through the first):",
      );
      expect(errors[1]).toBe(
        '  - AGENTS.md:483 (must_not, cut off: Codex reads the first 36 of its 84 bytes): Do not read the hoists tables from the reporting service or from a scheduled export.',
      );
      expect(errors[2]).toBe('  - AGENTS.md:484 (must): You must log the depot code and the batch number with every hoists error.');
    });

    it('gives the size after the other moves when a large section moves in the same run', async () => {
      const prose = (count: number, tag: string): string =>
        Array.from({ length: count }, (_, i) => `The ${tag} queue number ${i + 1} was rebuilt after the second quay opened.`).join(' ');
      const small = (i: number): string => `## Depot ${i}\n\nAlways log depot ${i}.\n\n${prose(18, `depot ${i}`)}\n`;
      const content = `# Service\n\n## History\n\n${prose(40, 'history')}\n\n${Array.from({ length: 30 }, (_, i) => small(i + 1)).join('\n')}`;
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), content, 'utf-8');

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir });

      expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(32768);
      // The large section moves as it always did, and is not marked.
      expect(stdoutOutput).toContain('- AGENTS.md "History" (lines 3-6): no directives found, all 1 line');
      expect(stdoutOutput).toContain(
        '- AGENTS.md "Depot 10" (lines 61-66), for Codex\'s byte limit: 1 line stays (1 directive), 1 line moves to Docs/depot-10.md.',
      );
      expect(stdoutOutput).toMatch(
        /\n- AGENTS\.md: over the limit at \d+ bytes after the other moves\. \d+ more sections move for it, the ones whose move saves the most bytes first\. That leaves \d+ bytes, under the limit\.\n/,
      );
    });

    it('says which session a section of the root file moves for, when the root file fits on its own', async () => {
      const prose = (count: number, tag: string): string =>
        Array.from({ length: count }, (_, i) => `The ${tag} queue number ${i + 1} was rebuilt after the second quay opened.`).join(' ');
      const root = `# root\n\n${Array.from({ length: 30 }, (_, i) => `## root ${i + 1}\n\nAlways log root ${i + 1}.\n\n${prose(12, `root ${i + 1}`)}\n`).join('\n')}`;
      const api = `# api\n\n## api rules\n\n${Array.from({ length: 160 }, (_, i) => `- Never close api batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
      expect(Buffer.byteLength(root, 'utf8')).toBeLessThan(32768);
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), root, 'utf-8');
      await fs.mkdir(path.join(tmpDir, 'packages', 'api'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'packages', 'api', 'AGENTS.md'), api, 'utf-8');

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir });

      // Each section of the root file names the session it moves for.
      const moved = stdoutOutput.match(/^- AGENTS\.md "root \d+" \(lines \d+-\d+\), for the byte limit of a Codex session in packages\/api\/: /gm)!;
      expect(moved.length).toBeGreaterThan(0);
      expect(stdoutOutput).not.toMatch(/^- AGENTS\.md "root \d+" \(lines \d+-\d+\), for Codex's byte limit: /m);
      // And the chain's line says that the root file is read by other sessions.
      const line = stdoutOutput.split('\n').find((l) => l.startsWith('- AGENTS.md + packages/api/AGENTS.md (a Codex session in packages/api/): '))!;
      expect(line).toMatch(
        new RegExp(
          `^- AGENTS\\.md \\+ packages/api/AGENTS\\.md \\(a Codex session in packages/api/\\): over the limit at \\d+ bytes\\. ` +
            `${moved.length} more sections move for it, the ones whose move saves the most bytes first\\. ` +
            `${moved.length} of them are in AGENTS\\.md, which Codex sessions in other folders read too, so that file changes for those sessions as well\\. ` +
            `That leaves \\d+ bytes, under the limit\\.$`,
        ),
      );
      // The root session's own chain fits, so it has no line of its own.
      expect(stdoutOutput).not.toMatch(/^- AGENTS\.md: over the limit/m);
    });

    it('formats a chain that reads one file twice, and a limit that cuts through the only directive it names', async () => {
      const { formatOptimizePlan, codexLimitWarningLines } = await import('../src/commands/context.js');
      const agents = path.join(tmpDir, 'AGENTS.md');
      const limits = [
        {
          cwd: 'sub',
          files: [agents, agents],
          limitBytes: 32768,
          bytesOnDisk: 40000,
          bytesBefore: 40000,
          bytesAfter: 40000,
          sectionsMoved: 0,
          directivesPastLimit: [{ filePath: agents, line: 12, lineAfter: 12, kind: 'must' as const, text: 'You must log the depot.', cut: { bytesRead: 7, bytes: 23 } }],
        },
      ];
      expect(formatOptimizePlan([], [], tmpDir, limits)).toEqual([
        '',
        "Codex's byte limit (project_doc_max_bytes, 32768 bytes by default; Codex stops reading its AGENTS.md files there):",
        '- AGENTS.md read twice (a Codex session in sub/): over the limit at 40000 bytes. The moves this command makes cannot bring it under the limit, ' +
          'and nothing that Codex reads is left to move. The limit cuts through 1 directive, and none is past it.',
        '',
      ]);
      expect(codexLimitWarningLines(limits, tmpDir)).toEqual([
        "With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md read twice (a Codex session in sub/) adds up to 40000 bytes, so Codex likely does not read this directive in full (the limit cuts through it):",
        '  - AGENTS.md:12 (must, cut off: Codex reads the first 7 of its 23 bytes): You must log the depot.',
        'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.',
      ]);
    });

    it('does not point at "the first" when the directive the limit cuts through is listed under an earlier chain', async () => {
      const { codexLimitWarningLines } = await import('../src/commands/context.js');
      const agents = path.join(tmpDir, 'AGENTS.md');
      const api = path.join(tmpDir, 'api', 'AGENTS.md');
      const cutRule = { filePath: agents, line: 12, lineAfter: 12, kind: 'must' as const, text: 'You must log the depot.', cut: { bytesRead: 7, bytes: 23 } };
      const pastRule = { filePath: agents, line: 13, lineAfter: 13, kind: 'must_not' as const, text: 'Never close a batch early.' };
      const apiRule = { filePath: api, line: 3, lineAfter: 3, kind: 'must' as const, text: 'Always log the api batch.' };
      const chain = { limitBytes: 32768, bytesOnDisk: 40000, bytesBefore: 40000, bytesAfter: 40000, sectionsMoved: 0 };
      const limits = [
        { ...chain, cwd: '', files: [agents], directivesPastLimit: [cutRule, pastRule] },
        // A longer chain repeats the root file's directives and adds its own.
        { ...chain, cwd: 'api', files: [agents, api], bytesOnDisk: 40100, bytesBefore: 40100, bytesAfter: 40100, directivesPastLimit: [cutRule, pastRule, apiRule] },
        // A link to the root file: every directive it names is listed above.
        { ...chain, cwd: 'sub', files: [agents, agents], bytesOnDisk: 80000, bytesBefore: 80000, bytesAfter: 80000, directivesPastLimit: [cutRule, pastRule] },
        // The same, where the one directive it names is the one the limit cuts through.
        { ...chain, cwd: 'one', files: [agents, agents], bytesOnDisk: 80000, bytesBefore: 80000, bytesAfter: 80000, directivesPastLimit: [cutRule] },
      ];
      const START = "With Codex's default limit of 32768 bytes (project_doc_max_bytes), ";
      expect(codexLimitWarningLines(limits, tmpDir)).toEqual([
        `${START}AGENTS.md is 40000 bytes, so Codex likely does not read these 2 directives in full (the limit cuts through the first):`,
        '  - AGENTS.md:12 (must, cut off: Codex reads the first 7 of its 23 bytes): You must log the depot.',
        '  - AGENTS.md:13 (must_not): Never close a batch early.',
        `${START}AGENTS.md + api/AGENTS.md (a Codex session in api/) add up to 40100 bytes, so Codex likely does not read these 3 directives in full (the limit cuts through one of those listed above):`,
        '  - api/AGENTS.md:3 (must): Always log the api batch.',
        '  - and the 2 listed above',
        `${START}AGENTS.md read twice (a Codex session in sub/) adds up to 80000 bytes, so Codex likely does not read these 2 directives in full (the limit cuts through one of them):`,
        '  - the 2 listed above',
        `${START}AGENTS.md read twice (a Codex session in one/) adds up to 80000 bytes, so Codex likely does not read this directive in full (the limit cuts through it):`,
        '  - the 1 listed above',
        'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.',
      ]);
    });

    it('puts "still" before the verb when several files are over the limit after the changes', async () => {
      const { codexLimitWarningLines } = await import('../src/commands/context.js');
      const agents = path.join(tmpDir, 'AGENTS.md');
      const api = path.join(tmpDir, 'api', 'AGENTS.md');
      const chain = { limitBytes: 32768, bytesOnDisk: 41000, bytesBefore: 41000, bytesAfter: 40000, sectionsMoved: 1 };
      const rule = (filePath: string) => ({ filePath, line: 3, lineAfter: 3, kind: 'must' as const, text: 'Always log the batch.' });
      const header = (files: string[], cwd: string, filePath: string): string =>
        codexLimitWarningLines([{ ...chain, cwd, files, directivesPastLimit: [rule(filePath)] }], tmpDir)[0]!;
      expect(header([agents], '', agents)).toContain('), AGENTS.md is still 40000 bytes after these changes, so Codex');
      expect(header([agents, api], 'api', api)).toContain(
        '), AGENTS.md + api/AGENTS.md (a Codex session in api/) still add up to 40000 bytes after these changes, so Codex',
      );
      expect(header([agents, agents], 'sub', agents)).toContain(
        '), AGENTS.md read twice (a Codex session in sub/) still adds up to 40000 bytes after these changes, so Codex',
      );
    });

    describe("with a subfolder's AGENTS.md that is a link to the root file", () => {
      /** Link sub/AGENTS.md to the root file; false where the system refuses (Windows without the privilege). */
      async function linkSubToRoot(): Promise<boolean> {
        await fs.mkdir(path.join(tmpDir, 'sub'), { recursive: true });
        try {
          await fs.symlink(path.join('..', 'AGENTS.md'), path.join(tmpDir, 'sub', 'AGENTS.md'), 'file');
          return true;
        } catch (err) {
          if (['EPERM', 'EACCES', 'ENOTSUP'].includes((err as { code?: string }).code ?? '')) return false;
          throw err;
        }
      }

      it('does not point at a first line that is not printed, for a root file of rules alone', async (ctx) => {
        const root = `# root\n\n## root rules\n\n${Array.from({ length: 700 }, (_, i) => `- Never close root batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
        await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), root, 'utf-8');
        if (!(await linkSubToRoot())) return ctx.skip();

        const { runContextOptimize } = await import('../src/commands/context.js');
        await runContextOptimize({ scanPath: tmpDir });

        const bytes = Buffer.byteLength(root, 'utf8');
        const lines = stdoutOutput.split('\n');
        const first = lines.findIndex((l) => l.startsWith("With Codex's default limit") && l.includes('AGENTS.md is '));
        const second = lines.findIndex((l) => l.startsWith("With Codex's default limit") && l.includes('read twice'));
        const named = Number(/these (\d+) directives/.exec(lines[first]!)![1]);
        expect(lines[first]).toBe(
          `With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md is ${bytes} bytes, so Codex likely does not read these ${named} directives in full (the limit cuts through the first):`,
        );
        expect(lines[first + 1]).toMatch(/^ {2}- AGENTS\.md:\d+ \(must_not, cut off: Codex reads the first \d+ of its \d+ bytes\): Never close root batch \d+ before/);
        // The second session reads the same file twice, and every directive it names is listed above.
        expect(lines.slice(second, second + 3)).toEqual([
          `With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md read twice (a Codex session in sub/) adds up to ${bytes * 2} bytes, so Codex likely does not read these ${named} directives in full (the limit cuts through one of them):`,
          `  - the ${named} listed above`,
          'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.',
        ]);
        expect(stdoutOutput).not.toContain('add up to');
      });

      it('says that the root file changes for other sessions too, when it moves sections for the link', async (ctx) => {
        const prose = (count: number, tag: string): string =>
          Array.from({ length: count }, (_, i) => `The ${tag} queue number ${i + 1} was rebuilt after the second quay opened.`).join(' ');
        const root = `# root\n\n${Array.from({ length: 30 }, (_, i) => `## root ${i + 1}\n\nAlways log root ${i + 1}.\n\n${prose(12, `root ${i + 1}`)}\n`).join('\n')}`;
        const bytes = Buffer.byteLength(root, 'utf8');
        expect(bytes).toBeLessThan(32768);
        expect(bytes * 2).toBeGreaterThan(32768);
        await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), root, 'utf-8');
        if (!(await linkSubToRoot())) return ctx.skip();

        const { runContextOptimize } = await import('../src/commands/context.js');
        await runContextOptimize({ scanPath: tmpDir });

        const moved = stdoutOutput.match(/^- AGENTS\.md "root \d+" \(lines \d+-\d+\), for the byte limit of a Codex session in sub\/: /gm)!;
        expect(moved.length).toBeGreaterThan(1);
        const line = stdoutOutput.split('\n').find((l) => l.startsWith('- AGENTS.md read twice (a Codex session in sub/): '))!;
        expect(line).toMatch(
          new RegExp(
            `^- AGENTS\\.md read twice \\(a Codex session in sub/\\): over the limit at ${bytes * 2} bytes\\. ` +
              `${moved.length} more sections move for it, the ones whose move saves the most bytes first\\. ` +
              `${moved.length} of them are in AGENTS\\.md, which Codex sessions in other folders read too, so that file changes for those sessions as well\\. ` +
              `That leaves \\d+ bytes, under the limit\\.$`,
          ),
        );
      });
    });

    it('says nothing of the limit for a file under it', async () => {
      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: path.join(EXAMPLES, 'fixture-optimize-codex-limit-under') });

      expect(stdoutOutput).toBe('No cache optimization changes needed.\n');
    });

    it('lists the directives of a longer chain once', async () => {
      const rules = (name: string, count: number): string =>
        `# ${name}\n\n## ${name} rules\n\n${Array.from({ length: count }, (_, i) => `- Never close ${name} batch ${i + 1} before its audit line is written.`).join('\n')}\n`;
      await fs.writeFile(path.join(tmpDir, 'AGENTS.md'), rules('root', 600), 'utf-8');
      await fs.mkdir(path.join(tmpDir, 'packages', 'api'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'packages', 'api', 'AGENTS.md'), rules('api', 2), 'utf-8');

      const { runContextOptimize } = await import('../src/commands/context.js');
      await runContextOptimize({ scanPath: tmpDir });

      expect(stdoutOutput).toContain('- AGENTS.md + packages/api/AGENTS.md (a Codex session in packages/api/): over the limit at ');
      const second = stdoutOutput.slice(stdoutOutput.indexOf('AGENTS.md + packages/api/AGENTS.md (a Codex session in packages/api/) add up to'));
      // The directive the limit cuts through is in the root file, so it is not among the lines printed here.
      expect(second.split('\n')[0]).toMatch(
        /^AGENTS\.md \+ packages\/api\/AGENTS\.md \(a Codex session in packages\/api\/\) add up to \d+ bytes, so Codex likely does not read these \d+ directives in full \(the limit cuts through one of those listed above\):$/,
      );
      expect(second.split('\n').slice(1, 5)).toEqual([
        '  - packages/api/AGENTS.md:5 (must_not): Never close api batch 1 before its audit line is written.',
        '  - packages/api/AGENTS.md:6 (must_not): Never close api batch 2 before its audit line is written.',
        expect.stringMatching(/^ {2}- and the \d+ listed above$/),
        'Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.',
      ]);
      expect(stdoutOutput.match(/Never close root batch 600 before/g)!.length).toBe(1);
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
