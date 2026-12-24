import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanAbsolutePaths,
  cleanVolatileDates,
  optimizeContext,
  type OptimizeResult,
} from '../src/context-optimizer.js';
import { scanFiles } from '../src/scanner.js';
import { extractDirectives } from '../src/directives.js';
import { checkDirectivesKept, diffDirectivesForChanges } from '../src/directive-check.js';
import type { InstructionFile } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');

function makeFile(
  content: string,
  fileType: InstructionFile['fileType'] = 'claude',
  filePath = '/repo/CLAUDE.md'
): InstructionFile {
  return {
    path: path.resolve(filePath),
    fileType,
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

describe('cleanAbsolutePaths', () => {
  it('converts absolute repo paths to relative ones using forward slashes', () => {
    const repoRoot = 'C:/git/project';
    const content = 'Refer to C:\\git\\project\\packages\\core or C:/git/project/apps/web.';
    const cleaned = cleanAbsolutePaths(content, repoRoot);
    expect(cleaned).toBe('Refer to ./packages/core or ./apps/web.');
  });
});

describe('cleanVolatileDates', () => {
  it('strips volatile updated/modified date lines', () => {
    const content = [
      '# Rules',
      'Last updated: 2026-06-08',
      '- Do not write global state',
      '* Updated at: 2026-06-05',
      'This is standard prose.',
    ].join('\n');

    const cleaned = cleanVolatileDates(content);
    expect(cleaned).toBe('# Rules\n- Do not write global state\nThis is standard prose.');
  });

  it('strips every form of the date line, and keeps a line that only looks like one', () => {
    const dated = [
      'Last updated: 2026-06-08',
      'last modified on: 2026-06-08',
      '  - Updated at : 2026-06-05',
      '* Generated on:2026-06-05',
      'Generated date: 2026-06-05T10:11:12',
      'Date: January 5th, 2026',
      'Updated  \t on \t : June 5, 2026',
      'updatedat:2026-06-05',
      'Date date: 2026-06-05',
    ];
    const kept = [
      'Updated by: 2026-06-08',
      'Updated on 2026-06-08',
      'Date on at: 2026-06-08',
      'We updated at: noon',
      'Status updated: 2026-06-08',
    ];
    expect(cleanVolatileDates([...dated, ...kept].join('\n'))).toBe(kept.join('\n'));
  });

  // CodeQL (polynomial regular expression): two `\s*` around the optional word tried every way
  // to share a run of white space between them. 40,000 tabs took 0.7 s, and 400 KB about a minute.
  it('reads a long run of white space after the label in linear time', () => {
    for (const line of [
      `date${'\t'.repeat(400_000)}x`,
      `Last updated${' '.repeat(400_000)}x`,
      `- updated at${'\t '.repeat(200_000)}x`,
      `date${'\t'.repeat(400_000)}`,
      `updated${' '.repeat(200_000)}on${' '.repeat(200_000)}x`,
    ]) {
      const started = Date.now();
      expect(cleanVolatileDates(`# Rules\n${line}\nKeep this.`)).toBe(`# Rules\n${line}\nKeep this.`);
      expect(Date.now() - started).toBeLessThan(1_000);
    }
    // The same run before a real date is still a date line.
    expect(cleanVolatileDates(`date${'\t'.repeat(400_000)}: 2026-06-08\nKeep this.`)).toBe('Keep this.');
  });
});

describe('optimizeContext volatile patterns', () => {
  const trigger = async (line: string): Promise<string[]> => {
    const file = makeFile(['# Rules', '', '## Status', '', line, ''].join('\n'), 'agents', '/repo/AGENTS.md');
    return (await optimizeContext([file], { repoRoot: '/repo' })).sections.map((s) => s.trigger);
  };

  it('reads pasted scan output as volatile, with or without emphasis around the number', async () => {
    for (const line of ['Files scanned: 12', 'files scanned:12', 'Files scanned: **12**', '**Files scanned:** 12', 'Files scanned: ** 12', 'Files scanned:\t***\t12']) {
      expect(await trigger(line)).toEqual(['volatile']);
    }
    for (const line of ['Files scanned: none', 'Files scanned: * a few', 'Files scanned 12']) {
      expect(await trigger(line)).toEqual([]);
    }
  });

  // The same shape as the date line: `\s*\**\s*` shared a run of white space two ways.
  it('reads a long run of white space in a section in linear time', async () => {
    for (const line of [
      `Files scanned:${'\t'.repeat(400_000)}x`,
      `Files scanned:${' '.repeat(200_000)}*${' '.repeat(200_000)}x`,
      `Health score:${' '.repeat(400_000)}x`,
      `Current branch${' '.repeat(400_000)}x`,
      `Last updated${' '.repeat(400_000)}x`,
      `# PromptCI health report${' '.repeat(400_000)}x`,
      `generated${' '.repeat(400_000)}x`,
      `January${' '.repeat(400_000)}x`,
    ]) {
      const started = Date.now();
      expect(await trigger(line)).toEqual(['large']);
      expect(Date.now() - started).toBeLessThan(2_000);
    }
  });
});

describe('optimizeContext', () => {
  it('returns no changes if files are small and stable', async () => {
    const file = makeFile('# Guidelines\nAlways use strict typing.', 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });
    expect(result.changes.length).toBe(0);
  });

  it('splits sections that exceed the size threshold', async () => {
    // Section "Heavy Reference" will be ~2100 chars, exceeding characterLimit of 2000
    const heading = '## Heavy Reference';
    const body = 'A'.repeat(2050);
    const content = `# Rules\n\n${heading}\n${body}\n\n## Another Section\nSome short text.`;

    const file = makeFile(content, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo', characterLimit: 2000 });

    // Expect 2 changes: 
    // 1. New file created for the split section: Docs/heavy-reference.md (contains '# Heavy Reference\nAAAA...')
    // 2. Original file updated to replace body with a link
    expect(result.changes.length).toBe(2);

    const newFileChange = result.changes.find(c => c.filePath.endsWith('heavy-reference.md'));
    const origFileChange = result.changes.find(c => c.filePath.endsWith('AGENTS.md'));

    expect(newFileChange).toBeDefined();
    expect(newFileChange?.originalContent).toBe('');
    expect(newFileChange?.newContent).toContain('# Heavy Reference');
    expect(newFileChange?.newContent).toContain('AAAA');

    expect(origFileChange).toBeDefined();
    expect(origFileChange?.newContent).toContain('## Heavy Reference');
    expect(origFileChange?.newContent).toContain(
      'Background for "Heavy Reference": [Docs/heavy-reference.md](Docs/heavy-reference.md). Read it when your task touches this area.',
    );
    expect(origFileChange?.newContent).not.toContain(body);
  });

  it('never rewrites persona files (SOUL.md etc.), but does rewrite GEMINI.md / Cline rules', async () => {
    const content = [
      '# Rules',
      '## Current Tasks',
      'Current Branch: feat/caching',
      'Active Task: implement cache checks',
      '## Stable Section',
      'This section contains no volatile info.',
    ].join('\n');
    const persona = await optimizeContext([makeFile(content, 'persona', '/repo/SOUL.md')], { repoRoot: '/repo' });
    expect(persona.changes).toEqual([]);
    const gemini = await optimizeContext([makeFile(content, 'gemini', '/repo/GEMINI.md')], { repoRoot: '/repo' });
    expect(gemini.changes.length).toBe(2);
  });

  it('splits sections containing volatile information even if under size threshold', async () => {
    const content = [
      '# Rules',
      '## Current Tasks',
      'Current Branch: feat/caching',
      'Active Task: implement cache checks',
      '## Stable Section',
      'This section contains no volatile info.',
    ].join('\n');

    const file = makeFile(content, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });

    expect(result.changes.length).toBe(2);
    const newFileChange = result.changes.find(c => c.filePath.endsWith('current-tasks.md'));
    expect(newFileChange?.newContent).toContain('# Current Tasks');
    expect(newFileChange?.newContent).toContain('Current Branch: feat/caching');
  });

  // BUG-18: the volatile-section patterns matched prose that merely *mentions*
  // PromptCI (`/promptci\s+report/i`, `/scan\s+history/i`), so any repo
  // documenting the tool got those sections torn out into a generated doc.
  it.each([
    ['dashboard prose', '## Hosted dashboard\nA hosted dashboard (scan history, improvement metrics) exists.'],
    ['workflow prose', '## Reporting\nOpen the PromptCI report in your editor after each run.'],
    ['results prose', '## CI\nLatest scan results are posted as a PR comment.'],
  ])('leaves sections that only describe PromptCI alone (%s)', async (_label, section) => {
    const file = makeFile(`# Rules\n${section}\n`, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });
    expect(result.changes).toEqual([]);
  });

  it.each([
    ['health score', '## Status\nHealth Score: 87'],
    ['files scanned', '## Status\nFiles scanned: 12'],
    // #622: the title is a section of its own, so it stands with a line of the report under it. A
    // title with nothing under it has no text to move, and is now left alone.
    ['report title', '## Status\n# PromptCI Health Report\nIt lists each file that was scanned.'],
    ['report footer', '## Status\n*Generated by [PromptCI](https://example.com)*'],
  ])('still splits sections holding pasted scan output (%s)', async (_label, section) => {
    const file = makeFile(`# Rules\n${section}\n`, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });
    expect(result.changes.length).toBeGreaterThan(0);
  });

  it('never touches README.md', async () => {
    const content = '# Project\n## Tasks\nCurrent Branch: feat/caching\n';
    const file = makeFile(content, 'readme', '/repo/README.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });
    expect(result.changes).toEqual([]);
  });

  // The forked parser toggled `inCodeBlock` on any line starting with three
  // fence chars, so a ~~~ fence (or a longer ``` run) desynchronised it and
  // `#` comments inside code blocks were treated as section headings.
  it('does not treat headings inside ~~~ fences as sections', async () => {
    const content = [
      '# Rules',
      '## Setup',
      '~~~bash',
      '# Current Branch: main',
      'echo hi',
      '~~~',
      'Stable prose.',
    ].join('\n');

    const file = makeFile(content, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo' });

    // The volatile line lives inside the fence and belongs to "Setup": there is no phantom section
    // "Current Branch: main", and the fenced block is not torn. #622: the fence holds a command
    // under "Setup", so it stays in the file whole, and the prose around it moves.
    const newFiles = result.changes.filter((c) => c.originalContent === '');
    expect(newFiles.map((c) => path.basename(c.filePath))).toEqual(['setup.md']);
    expect(newFiles[0]!.newContent).toBe('# Setup\n\nStable prose.\n');
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    expect(rewritten).toContain(['## Setup', '', '~~~bash', '# Current Branch: main', 'echo hi', '~~~', ''].join('\n'));
  });

  it('moves a fenced block with a volatile line when it holds no command to run', async () => {
    const content = ['# Rules', '## Notes', '~~~text', 'Current Branch: main', 'two services were live', '~~~', 'Stable prose.'].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    const newFile = result.changes.find((c) => c.originalContent === '')!;
    expect(newFile.newContent).toBe('# Notes\n~~~text\nCurrent Branch: main\ntwo services were live\n~~~\nStable prose.\n');
  });

  it('prevents collisions by appending counter suffix to filenames', async () => {
    const content = [
      '# Rules',
      '## Reference',
      'A'.repeat(2100),
      '## Reference',
      'B'.repeat(2100),
    ].join('\n');

    const file = makeFile(content, 'agents', '/repo/AGENTS.md');
    const result = await optimizeContext([file], { repoRoot: '/repo', characterLimit: 2000 });

    const newFiles = result.changes.filter(c => c.originalContent === '');
    expect(newFiles.length).toBe(2);
    
    const paths = newFiles.map(f => path.basename(f.filePath));
    expect(paths).toContain('reference.md');
    expect(paths).toContain('reference-2.md');
  });
});

// #622: `context optimize` moved a whole section and left "For details, see <file>". In our
// benchmark runs, agents then stopped following the rules that had been in it. The directives of a
// section now stay, and the pointer says what the new file holds and when to read it.
describe('optimizeContext keeps directives in place (#622)', () => {
  async function optimizeFixture(name: string) {
    const repoRoot = path.join(EXAMPLES, name);
    const files = await scanFiles({ repoPath: repoRoot });
    const result = await optimizeContext(files, { repoRoot });
    const agents = path.join(repoRoot, 'AGENTS.md');
    return { repoRoot, agents, original: fs.readFileSync(agents, 'utf-8'), result };
  }

  it('fixture-optimize-directives: the commands and rules stay, the explanation moves', async () => {
    const { repoRoot, agents, original, result } = await optimizeFixture('fixture-optimize-directives');
    const rewritten = result.changes.find((c) => c.filePath === agents)!.newContent;
    const commands = result.changes.find((c) => c.filePath === path.join(repoRoot, 'Docs', 'commands.md'))!.newContent;
    const architecture = result.changes.find((c) => c.filePath === path.join(repoRoot, 'Docs', 'architecture.md'))!.newContent;

    // The whole rewritten file: every directive where it was, each under a pointer that describes
    // the file the rest went to.
    expect(rewritten).toBe(
      [
        '# Parcel service',
        '',
        'A small HTTP service that tracks parcels. This file is loaded in every agent session.',
        '',
        '## Commands',
        '',
        '```bash',
        'pnpm install',
        'pnpm typecheck',
        'pnpm test',
        '```',
        '',
        'Run `pnpm typecheck` before handing off.',
        'Never commit a change while `pnpm test` fails.',
        '',
        'Background, examples and reference tables for "Commands" (How the test run is put together; Flags): [Docs/commands.md](Docs/commands.md). Read it when a command above fails or you need an option that is not shown here.',
        '',
        '## Architecture',
        '',
        'Do not import from the worker package in the API package.',
        '',
        'Background for "Architecture": [Docs/architecture.md](Docs/architecture.md). Read it when you need the reason for a rule above, or an example.',
        '',
      ].join('\n'),
    );

    // What moved is no longer in the instruction file, and the rules are not in the new files.
    expect(commands.startsWith('# Commands\n\n#### How the test run is put together\n')).toBe(true);
    expect(commands).toContain('| `--watch` | Reruns the affected tests when a file changes. |');
    expect(commands).not.toContain('pnpm install');
    expect(commands).not.toContain('before handing off');
    expect(architecture.startsWith('# Architecture\n\nThe service has three packages.')).toBe(true);
    expect(architecture).not.toContain('Do not import');

    // Every directive of the original is still a directive of the rewritten file.
    const after = new Set(extractDirectives('AGENTS.md', rewritten).map((d) => d.normalized));
    const before = extractDirectives('AGENTS.md', original);
    expect(before.length).toBe(6);
    expect(before.filter((d) => !after.has(d.normalized))).toEqual([]);

    // The always-loaded size still drops: the bulk of both sections was explanation.
    expect(result.sizes).toEqual([{ filePath: agents, charactersBefore: original.length, charactersAfter: rewritten.length }]);
    expect(rewritten.length).toBeLessThan(original.length / 4);
  });

  it('fixture-optimize-directives: reports each line of a split section with where it goes', async () => {
    const { repoRoot, result } = await optimizeFixture('fixture-optimize-directives');
    expect(result.sections.map((s) => [s.heading, s.trigger, s.outcome, s.keptDirectives])).toEqual([
      ['Commands', 'large', 'split', 5],
      ['Architecture', 'large', 'split', 1],
    ]);
    const commands = result.sections[0]!;
    expect(commands.targetPath).toBe(path.join(repoRoot, 'Docs', 'commands.md'));
    expect(commands.startLine).toBe(5);
    expect(commands.lines.filter((l) => l.fate === 'stay')).toEqual([
      { line: 7, text: '```bash', fate: 'stay' },
      { line: 8, text: 'pnpm install', fate: 'stay', directive: 'command' },
      { line: 9, text: 'pnpm typecheck', fate: 'stay', directive: 'command' },
      { line: 10, text: 'pnpm test', fate: 'stay', directive: 'command' },
      { line: 11, text: '```', fate: 'stay' },
      { line: 13, text: 'Run `pnpm typecheck` before handing off.', fate: 'stay', directive: 'sequence' },
      { line: 14, text: 'Never commit a change while `pnpm test` fails.', fate: 'stay', directive: 'must_not' },
    ]);
    expect(commands.lines.find((l) => l.line === 16)).toEqual({
      line: 16,
      text: '#### How the test run is put together',
      fate: 'move',
    });
  });

  it('fixture-optimize-no-directives: a section without directives moves whole, as before', async () => {
    const { repoRoot, agents, original, result } = await optimizeFixture('fixture-optimize-no-directives');
    expect(result.sections.map((s) => [s.heading, s.outcome, s.keptDirectives])).toEqual([['Project history', 'moved', 0]]);

    const rewritten = result.changes.find((c) => c.filePath === agents)!.newContent;
    expect(rewritten).toBe(
      [
        '# Parcel service',
        '',
        'A small HTTP service that tracks parcels. This file is loaded in every agent session.',
        '',
        'Run `pnpm test` before handing off.',
        '',
        '## Project history',
        '',
        'Background for "Project history": [Docs/project-history.md](Docs/project-history.md). Read it when your task touches this area.',
        '',
      ].join('\n'),
    );

    // The new file is the section as it stood, under an H1.
    const section = original.slice(original.indexOf('## Project history'));
    const moved = result.changes.find((c) => c.filePath === path.join(repoRoot, 'Docs', 'project-history.md'))!.newContent;
    expect(moved).toBe(section.replace('## Project history', '# Project history'));
  });

  it('fixture-optimize-too-small: a large section of rules is left alone', async () => {
    const { result } = await optimizeFixture('fixture-optimize-too-small');
    expect(result.changes).toEqual([]);
    expect(result.sizes).toEqual([]);
    expect(result.sections.length).toBe(1);
    const section = result.sections[0]!;
    expect(section.outcome).toBe('kept');
    expect(section.targetPath).toBeUndefined();
    expect(section.keptDirectives).toBe(37);
    // Two short paragraphs of prose are all that would move: fewer than the 500 characters needed.
    expect(section.movedCharacters).toBeGreaterThan(0);
    expect(section.movedCharacters).toBeLessThan(section.minMovedCharacters);
    expect(section.minMovedCharacters).toBe(500);
  });

  it('moves that remainder when minMovedCharacters allows it', async () => {
    const repoRoot = path.join(EXAMPLES, 'fixture-optimize-too-small');
    const files = await scanFiles({ repoPath: repoRoot });
    const result = await optimizeContext(files, { repoRoot, minMovedCharacters: 100 });
    expect(result.sections[0]!.outcome).toBe('split');
    const rewritten = result.changes.find((c) => c.filePath === path.join(repoRoot, 'AGENTS.md'))!.newContent;
    expect(rewritten).toContain('- Never commit secrets or `.env` files.');
    expect(rewritten).not.toContain('The list grew out of review comments');
  });

  it('changes nothing on a second run over its own output', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    try {
      fs.copyFileSync(path.join(EXAMPLES, 'fixture-optimize-directives', 'AGENTS.md'), path.join(root, 'AGENTS.md'));
      const first = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(first.changes.length).toBe(3);
      for (const change of first.changes) {
        fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
        fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
      }
      const second = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      expect(second.changes).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Review of #628: the pointer quotes the heading, so under a volatile heading it was a volatile
  // line itself. Each run moved it into a new file (-2.md, -3.md) and wrote that the file held rules.
  it('changes nothing on a second and a third run under a volatile heading', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    try {
      const content = [
        '# Rules',
        '',
        '## Current task: refactor cache',
        '',
        'Never push to main without a review.',
        '',
        'The cache has two layers, and the second one is slow.',
        '',
        '## Other',
        'Stable.',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(root, 'AGENTS.md'), content, 'utf-8');
      const run = async (): Promise<OptimizeResult> => {
        const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
        for (const change of result.changes) {
          fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
          fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
        }
        return result;
      };

      const first = await run();
      expect(first.changes.map((c) => path.relative(root, c.filePath)).sort()).toEqual(['AGENTS.md', path.join('Docs', 'current-task-refactor-cache.md')]);
      const rewritten = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf-8');
      expect(rewritten).toBe(
        [
          '# Rules',
          '',
          '## Current task: refactor cache',
          '',
          'Never push to main without a review.',
          '',
          'Background for "Current task: refactor cache": [Docs/current-task-refactor-cache.md](Docs/current-task-refactor-cache.md). Read it when you need the reason for a rule above, or an example.',
          '',
          '## Other',
          'Stable.',
          '',
        ].join('\n'),
      );

      expect((await run()).changes).toEqual([]);
      expect((await run()).changes).toEqual([]);
      expect(fs.readdirSync(path.join(root, 'Docs'))).toEqual(['current-task-refactor-cache.md']);
      expect(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf-8')).toBe(rewritten);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Review of #628: a nested rule must not stand alone, indented four spaces under nothing. A rule
  // always stays, so the volatile line it is nested under stays as its parent line.
  it('leaves a volatile list item in place when a rule is nested under it', async () => {
    const content = [
      '# Rules',
      '',
      '## Status',
      '',
      '- Current Branch: feat/cache',
      '    - You must never commit to main.',
      '- Always rebase before you open the pull request.',
      '',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['volatile', 'kept', 2, 0]]);
    expect(result.changes).toEqual([]);
  });

  it('moves what else is nested under that volatile item, below a copy of it', async () => {
    const content = [
      '# Rules',
      '',
      '## Status',
      '',
      '- Current Branch: feat/cache',
      '    - You must never commit to main.',
      '    - Half of the cache work is merged.',
      '',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent).toBe(
      [
        '# Rules',
        '',
        '## Status',
        '',
        '- Current Branch: feat/cache',
        '    - You must never commit to main.',
        '',
        'Background for "Status": [Docs/status.md](Docs/status.md). Read it when you need the reason for a rule above, or an example.',
        '',
      ].join('\n'),
    );
    expect(result.changes.find((c) => c.filePath.endsWith('status.md'))!.newContent).toBe(
      '# Status\n\n- Current Branch: feat/cache\n    - Half of the cache work is merged.\n',
    );
    // A second run finds nothing more to move.
    const again = await optimizeContext(
      [makeFile(result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent, 'agents', '/repo/AGENTS.md')],
      { repoRoot: '/repo' },
    );
    expect(again.changes).toEqual([]);
  });

  // Review of #628: a rule in a table cell moved with the table, and the pointer did not say so.
  it('says in the pointer that the file holds a rule when a table row that reads as one moves', async () => {
    const table = (note: string): string =>
      ['# Rules', '', '## Jobs', '', '| Job | Note |', '| --- | --- |', '| a | Runs the unit tests. |', `| b | ${note} |`, ''].join('\n');
    const options = { repoRoot: '/repo', characterLimit: 60, minMovedCharacters: 10 };

    const withRule = await optimizeContext([makeFile(table('You must not run this in CI.'), 'agents', '/repo/AGENTS.md')], options);
    expect(withRule.sections.map((s) => [s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['moved', 0, 1]]);
    expect(withRule.sections[0]!.pointer).toBe(
      'Reference tables for "Jobs": [Docs/jobs.md](Docs/jobs.md). It also holds rules that are not repeated here, so read it before you work on this area.',
    );

    // A cell that says what a job does is no rule, in the imperative mood or not.
    const without = await optimizeContext([makeFile(table('Run the slow tests.'), 'agents', '/repo/AGENTS.md')], options);
    expect(without.sections.map((s) => [s.outcome, s.movedDirectives])).toEqual([['moved', 0]]);
    expect(without.sections[0]!.pointer).toBe('Reference tables for "Jobs": [Docs/jobs.md](Docs/jobs.md). Read it when your task touches this area.');
  });

  // Review of #628: 36,000 list items that end with a colon (493 KB, under the size limit for an
  // instruction file) took 4.3 GB and crashed node.
  it('reads a very long list in bounded time and memory', async () => {
    const items: string[] = [];
    for (let i = 0; i < 36_000; i++) items.push(`- item ${i}:`);
    const content = ['# Rules', '', '## Long', '', ...items, ''].join('\n');
    const started = Date.now();
    const result = await optimizeContext([makeFile(content, 'claude', '/repo/CLAUDE.md')], { repoRoot: '/repo' });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.sections.map((s) => [s.outcome, s.lines.length])).toEqual([['moved', 36_000]]);
  });

  it('keeps a rule that stands in a volatile section and moves the volatile lines', async () => {
    const content = [
      '# Rules',
      '',
      '## Current Tasks',
      '',
      'Current Branch: feat/caching',
      '',
      'Never push to main without a review.',
      '',
      '## Other',
      'Stable.',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['volatile', 'split', 1, 0]]);
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    expect(rewritten).toBe(
      [
        '# Rules',
        '',
        '## Current Tasks',
        '',
        'Never push to main without a review.',
        '',
        'Background for "Current Tasks": [Docs/current-tasks.md](Docs/current-tasks.md). Read it when you need the reason for a rule above, or an example.',
        '',
        '## Other',
        'Stable.',
      ].join('\n'),
    );
    expect(result.changes.find((c) => c.filePath.endsWith('current-tasks.md'))!.newContent).toBe(
      '# Current Tasks\n\nCurrent Branch: feat/caching\n',
    );
  });

  it('keeps a rule that shares a list item with a volatile line: a rule always stays', async () => {
    const content = [
      '# Rules',
      '',
      '## Current Tasks',
      '',
      '- Never push this branch without a review (Current Branch: feat/caching).',
      '- Always rebase before you open the pull request.',
      '- Current Branch: was feat/login until last week',
      '',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['split', 2, 0]]);
    expect(result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent).toBe(
      [
        '# Rules',
        '',
        '## Current Tasks',
        '',
        '- Never push this branch without a review (Current Branch: feat/caching).',
        '- Always rebase before you open the pull request.',
        '',
        'Background for "Current Tasks": [Docs/current-tasks.md](Docs/current-tasks.md). Read it when you need the reason for a rule above, or an example.',
        '',
      ].join('\n'),
    );
    expect(result.changes.find((c) => c.filePath.endsWith('current-tasks.md'))!.newContent).toBe(
      '# Current Tasks\n\n- Current Branch: was feat/login until last week\n',
    );
  });

  it('moves a status paragraph: it is what the move is for, and it holds no rule', async () => {
    // "Active Task: implement cache checks" is in the imperative mood, but the classifier reads a
    // "Label: value" status record as no rule (#623).
    const content = ['# Rules', '## Current Tasks', 'Current Branch: feat/caching', 'Active Task: implement cache checks', ''].join('\n');
    expect(extractDirectives('AGENTS.md', content)).toEqual([]);
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.outcome, s.movedDirectives])).toEqual([['moved', 0]]);
    expect(result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent).not.toContain('Current Branch');
  });

  it('keeps the rules of a section that is volatile only in its heading', async () => {
    const content = ['# Rules', '', '## Status on January 5, 2026', '', 'Never push to main without a review.', '', 'Two services were live.', ''].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.trigger, s.outcome, s.keptDirectives])).toEqual([['volatile', 'split', 1]]);
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    expect(rewritten).toContain('Never push to main without a review.');
    expect(rewritten).not.toContain('Two services were live.');
  });

  it('reports line numbers of the file on disk when a date line above was cleaned out', async () => {
    const content = ['# Rules', 'Last updated: 2026-06-08', '', '## Big', '', 'Never do it.', '', 'x'.repeat(2100)].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    const section = result.sections[0]!;
    expect([section.startLine, section.endLine]).toEqual([4, 8]);
    expect(section.lines[0]).toEqual({ line: 6, text: 'Never do it.', fate: 'stay', directive: 'must_not' });
  });

  it('keeps CRLF line endings in both files', async () => {
    const content = ['# Rules', '', '## Big', '', 'Never do it.', '', 'x'.repeat(2100), ''].join('\r\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    const moved = result.changes.find((c) => c.filePath.endsWith('big.md'))!.newContent;
    expect(rewritten.startsWith('# Rules\r\n\r\n## Big\r\n\r\nNever do it.\r\n\r\nBackground for "Big": ')).toBe(true);
    expect(rewritten.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(moved).toBe(`# Big\r\n\r\n${'x'.repeat(2100)}\r\n`);
  });
});

describe('optimizeContext with keep: sentences (#622)', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-sentences');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');

  it('fixture-optimize-sentences: with whole blocks, a paragraph that holds a rule stays whole', async () => {
    const original = fs.readFileSync(AGENTS, 'utf-8');
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
    expect(rewritten).toContain(
      [
        'Handlers live in `src/handlers`, one file for each route. Never query the database from a',
        'handler. The first version mixed queries into the handlers, and one schema change then touched',
        'forty files, which is why every query now goes through a repository in `src/repos`.',
      ].join('\n'),
    );
    expect(result.sizes).toEqual([{ filePath: AGENTS, charactersBefore: 2967, charactersAfter: 1963 }]);
    expect(original.length).toBe(2967);
  });

  it('fixture-optimize-sentences: with sentences, only the rules of those paragraphs stay', async () => {
    const original = fs.readFileSync(AGENTS, 'utf-8');
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep: 'sentences' });
    const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
    const moved = result.changes.find((c) => c.filePath === path.join(FIXTURE, 'Docs', 'conventions.md'))!.newContent;

    // The section as it is left: each rule in the author's words and line breaks, a list item with
    // its marker and its bold label, a paragraph in bold that a cut would tear kept whole, and a
    // lead-in with its list.
    expect(rewritten.slice(rewritten.indexOf('## Conventions'), rewritten.indexOf('## Other'))).toBe(
      [
        '## Conventions',
        '',
        'Never query the database from a',
        'handler.',
        '',
        'Always convert a time to the zone of the',
        'venue in the serializer, at the edge of the service.',
        '',
        '- **Money:** Do not use floating',
        '  point for an amount.',
        '- **Errors:** Throw a typed',
        '  error from `src/errors` and let that table choose the status.',
        '- **Logging:** Never log a card number or an email address.',
        '',
        '**Never retry a call to the payment provider. The provider may already have charged the card.**',
        '',
        'Reviews go faster when the checks have run, because the reviewer then reads the change and not the',
        'build log. Before you open a pull request, do these:',
        '',
        '- Run the linter and fix what it reports.',
        '- Run the tests of the package you changed.',
        '',
        'Background for "Conventions": [Docs/conventions.md](Docs/conventions.md). Read it when you need the reason for a rule above, or an example.',
        '',
        '',
      ].join('\n'),
    );

    // The other sentences of each paragraph, in order, with the markers of their list items.
    expect(moved.startsWith(
      [
        '# Conventions',
        '',
        'Handlers live in `src/handlers`, one file for each route.',
        'The first version mixed queries into the handlers, and one schema change then touched',
        'forty files, which is why every query now goes through a repository in `src/repos`.',
        '',
        'Times are stored in UTC, as the database returns them.',
        'A booking that crossed a daylight-saving',
        'change was shown an hour off for two weeks before anybody wrote this down, and the fix had to',
        'touch every report that had copied the conversion.',
        '',
        '- **Money:** Amounts are whole numbers in the smallest unit of the currency.',
        '  A rounding error of one cent once held up a month-end close for a day.',
        '- **Errors:** The HTTP layer maps each error type to a status code, in one table.',
        '- **Logging:** Logs are structured, one JSON object for each line, and are read by a search',
        '  service that indexes every field.',
        '',
        'The queue holds one message for each booking',
      ].join('\n'),
    )).toBe(true);

    // No sentence is lost or written twice: every word of the section is on exactly one side,
    // but for the three labels, which are context on both.
    const words = (text: string): string[] => text.split(/\s+/).filter((w) => w !== '' && !/^(?:-|#+|\d+\.)$/.test(w)).sort();
    const section = original.slice(original.indexOf('## Conventions') + '## Conventions'.length, original.indexOf('## Other'));
    const pointer = result.sections[0]!.pointer!;
    const left = rewritten.slice(rewritten.indexOf('## Conventions') + '## Conventions'.length, rewritten.indexOf('## Other')).replace(pointer, '');
    expect(words(left + moved.replace('# Conventions', ''))).toEqual(words(`${section} **Money:** **Errors:** **Logging:**`));

    // Every directive of the original is still a directive of the rewritten file.
    // A rule that kept its label is read with it ("money do not use floating point for an amount").
    const before = extractDirectives('AGENTS.md', original);
    // The pointer's own sentence ("Read it when ...") is not a rule of the file.
    const after = extractDirectives('AGENTS.md', rewritten)
      .map((d) => d.normalized)
      .filter((text) => !text.startsWith('read it when '));
    expect(before.length).toBe(9);
    expect(after.length).toBe(9);
    expect(before.filter((d) => !after.some((a) => a === d.normalized || a.endsWith(` ${d.normalized}`)))).toEqual([]);
    expect(after.filter((a) => /^(?:money|errors|logging) /.test(a)).length).toBe(3);
    expect(result.sections.map((s) => [s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['split', 8, 0]]);

    // It saves more than whole blocks do on this file: 1,963 characters are left with blocks.
    expect(result.sizes).toEqual([{ filePath: AGENTS, charactersBefore: 2967, charactersAfter: 1178 }]);
  });

  it('fixture-optimize-sentences: lists each part of a line that is cut', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep: 'sentences' });
    expect(result.sections[0]!.lines.slice(0, 5)).toEqual([
      { line: 10, text: 'Handlers live in `src/handlers`, one file for each route.', fate: 'move' },
      { line: 10, text: 'Never query the database from a', fate: 'stay', directive: 'must_not' },
      { line: 11, text: 'handler.', fate: 'stay' },
      { line: 11, text: 'The first version mixed queries into the handlers, and one schema change then touched', fate: 'move' },
      { line: 12, text: 'forty files, which is why every query now goes through a repository in `src/repos`.', fate: 'move' },
    ]);
  });

  it.each(['blocks', 'sentences'] as const)('loses no directive and changes nothing on a second run (%s)', async (keep) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    try {
      fs.copyFileSync(AGENTS, path.join(root, 'AGENTS.md'));
      const first = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root, keep });
      expect(first.changes.length).toBe(2);
      // The check `context optimize --write` runs on its own output (#623).
      // Nothing is lost, and nothing leaves the always-loaded file: every rule stays in it.
      expect(await checkDirectivesKept({ repoPath: root }, first.changes)).toEqual({ lost: [], moved: [], incomplete: [] });
      // `promptci diff` reads every rule as unchanged, the ones that kept a label included.
      const diff = await diffDirectivesForChanges({ repoPath: root }, first.changes);
      expect(diff.directives.map((d) => d.status)).toEqual(new Array<string>(9).fill('unchanged'));
      for (const change of first.changes) {
        fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
        fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
      }
      const second = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root, keep });
      expect(second.changes).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('moves a volatile sentence and keeps the rule beside it', async () => {
    const content = ['# Rules', '', '## Status', '', 'The work is on a branch (Current Branch: feat/cache). Never push it without a review.', ''].join('\n');
    const file = makeFile(content, 'agents', '/repo/AGENTS.md');
    const sentences = await optimizeContext([file], { repoRoot: '/repo', keep: 'sentences' });
    expect(sentences.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent).toBe(
      [
        '# Rules',
        '',
        '## Status',
        '',
        'Never push it without a review.',
        '',
        'Background for "Status": [Docs/status.md](Docs/status.md). Read it when you need the reason for a rule above, or an example.',
        '',
      ].join('\n'),
    );
    expect(sentences.changes.find((c) => c.filePath.endsWith('status.md'))!.newContent).toBe(
      '# Status\n\nThe work is on a branch (Current Branch: feat/cache).\n',
    );
    // With whole blocks the rule keeps its paragraph, and with it the volatile sentence.
    const blocks = await optimizeContext([file], { repoRoot: '/repo' });
    expect(blocks.changes).toEqual([]);
    expect(blocks.sections.map((s) => [s.trigger, s.outcome])).toEqual([['volatile', 'kept']]);
  });

  it('keeps CRLF line endings in both files', async () => {
    const content = ['# Rules', '', '## Big', '', 'It is slow. Never do it', 'twice. It was tried.', '', 'x'.repeat(2100), ''].join('\r\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo', keep: 'sentences' });
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    const moved = result.changes.find((c) => c.filePath.endsWith('big.md'))!.newContent;
    expect(rewritten.startsWith('# Rules\r\n\r\n## Big\r\n\r\nNever do it\r\ntwice.\r\n\r\nBackground for "Big": ')).toBe(true);
    expect(rewritten.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(moved).toBe(`# Big\r\n\r\nIt is slow.\r\nIt was tried.\r\n\r\n${'x'.repeat(2100)}\r\n`);
  });
});

describe('optimizeContext rewrites relative links in moved text (#622)', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-links');

  it('fixture-optimize-links: a link of the root file names the same file from docs/ai', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const moved = result.changes.find((c) => c.filePath === path.join(FIXTURE, 'docs', 'ai', 'how-we-work.md'))!.newContent;
    for (const line of [
      'The full process is in [CONTRIBUTING.md](../../CONTRIBUTING.md), and the naming rules are in',
      '[the style guide](../style.md "Style guide"). Both were written when the team grew from three',
      'commands every change has to pass are under [Commands](../../AGENTS.md#commands) in this file.',
      '![The three layers of the service](../../assets/layers.svg)',
      '<img src="../../assets/layers.svg" alt="The same picture, smaller" width="240">',
      '[the style guide](../style.md#reviews), and the two readings are described again under',
      // A heading that moved with the text is still in the same file.
      '[Review steps](#review-steps) for people who arrive here from a link.',
      '[api]: ../api.md',
      // Not links to rewrite: a scheme, a code span, a code fence.
      'A link with a scheme stays as it is: [the map provider\'s limits](https://example.com/limits). A',
      'path in a code span is text and not a link, so `docs/style.md` stays as it is too, and so does the',
      'See [the style guide](docs/style.md).',
    ]) {
      expect(moved.split('\n')).toContain(line);
    }
    // Every relative link of the new file names a file that exists.
    const targets = [...moved.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s#]+)|src="([^"]+)"|^\[api\]: (\S+)/gm)].map((m) => m[1] ?? m[2] ?? m[3]!);
    const relative = targets.filter((t) => !t.startsWith('http'));
    expect(relative.length).toBe(7);
    for (const target of relative) expect(fs.existsSync(path.resolve(FIXTURE, 'docs', 'ai', target))).toBe(true);
  });

  it('fixture-optimize-links: so does a link of a file in a subfolder', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const nested = path.join(FIXTURE, 'packages', 'app', 'AGENTS.md');
    const moved = result.changes.find((c) => c.filePath === path.join(FIXTURE, 'docs', 'ai', 'layout.md'))!.newContent;
    expect(moved).toContain('Its own notes are in [notes.md](../../packages/app/notes.md), the types it');
    expect(moved).toContain('shares with the dispatcher are described in [the shared layout](../../packages/shared/layout.md), and the');
    expect(moved).toContain('process for a change is in [the contributing guide](../../CONTRIBUTING.md) at the root of the');
    expect(moved).toContain('![How the packages depend on each other](../../packages/shared/diagram.svg)');
    // The pointer is written against the instruction file's own folder, as before.
    expect(result.changes.find((c) => c.filePath === nested)!.newContent).toContain(
      'Background for "Layout": [docs/ai/layout.md](../../docs/ai/layout.md). Read it when you need the reason for a rule above, or an example.',
    );
  });

  it('reads a link of a subfolder file from the repository root when the file is only there', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    try {
      const write = (rel: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content, 'utf-8');
      };
      write('AGENTS.md', '# Rules\n\n- Keep changes small.\n');
      write('docs/testing.md', '# Testing\n\n- You must run the tests before you push.\n');
      write('packages/app/notes.md', '# Notes\n\n- Never edit the generated client.\n');
      write(
        'packages/app/AGENTS.md',
        `# App\n\n## Background\n\nSee [testing](docs/testing.md) and [the notes](notes.md).\n\n${'x'.repeat(2100)}\n`,
      );
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      const moved = result.changes.find((c) => c.filePath === path.join(root, 'docs', 'ai', 'background.md'))!.newContent;
      // "docs/testing.md" names nothing under packages/app, and a file at the root.
      expect(moved).toContain('See [testing](../testing.md) and [the notes](../../packages/app/notes.md).');
      // Both documents can still be reached, so the check `--write` runs finds no rule lost.
      const check = await checkDirectivesKept({ repoPath: root }, result.changes);
      expect([check.lost, check.incomplete]).toEqual([[], []]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rewrites the links of a section that moves whole, and leaves the lines that stay as they are', async () => {
    const content = [
      '# Rules',
      '',
      '## History',
      '',
      'See [the changelog](CHANGELOG.md) and ![a chart](img/chart.png).',
      '',
      'x'.repeat(2100),
      '',
      '## Rules that stay',
      '',
      `Never edit [the lock file](pnpm-lock.yaml) by hand. ${'y'.repeat(2100)}`,
      '',
      'See [the guide](docs/guide.md) for why.',
      '',
      'z'.repeat(600),
      '',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/pkg/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.changes.find((c) => c.filePath.endsWith('history.md'))!.newContent).toBe(
      `# History\n\nSee [the changelog](../pkg/CHANGELOG.md) and ![a chart](../pkg/img/chart.png).\n\n${'x'.repeat(2100)}\n`,
    );
    expect(result.changes.find((c) => c.filePath.endsWith('rules-that-stay.md'))!.newContent).toBe(
      `# Rules that stay\n\nSee [the guide](../pkg/docs/guide.md) for why.\n\n${'z'.repeat(600)}\n`,
    );
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    expect(rewritten).toContain('Never edit [the lock file](pnpm-lock.yaml) by hand.');
    expect(rewritten).toContain('[Docs/history.md](../Docs/history.md)');
  });
});
