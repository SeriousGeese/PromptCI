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

  // A rule in a table cell used to move with its table, under a pointer that said so. A rule never
  // moves: the table stays.
  it('keeps a table in place when one of its rows reads as a rule', async () => {
    const table = (note: string): string =>
      ['# Rules', '', '## Jobs', '', '| Job | Note |', '| --- | --- |', '| a | Runs the unit tests. |', `| b | ${note} |`, ''].join('\n');
    const options = { repoRoot: '/repo', characterLimit: 60, minMovedCharacters: 10 };

    const withRule = await optimizeContext([makeFile(table('You must not run this in CI.'), 'agents', '/repo/AGENTS.md')], options);
    expect(withRule.changes).toEqual([]);
    expect(withRule.sections.map((s) => [s.trigger, s.outcome, s.keptDirectives, s.movedDirectives, s.movedCharacters])).toEqual([
      ['large', 'kept', 1, 0, 0],
    ]);
    expect(withRule.sections[0]!.lines.map((l) => [l.fate, l.directive])).toEqual([
      ['stay', undefined],
      ['stay', undefined],
      ['stay', undefined],
      ['stay', 'must_not'],
    ]);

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
    const content = ['# Rules', '', '## Big', '', 'It is slow. Never do it', 'twice. Twice was tried.', '', 'x'.repeat(2100), ''].join('\r\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo', keep: 'sentences' });
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    const moved = result.changes.find((c) => c.filePath.endsWith('big.md'))!.newContent;
    expect(rewritten.startsWith('# Rules\r\n\r\n## Big\r\n\r\nNever do it\r\ntwice.\r\n\r\nBackground for "Big": ')).toBe(true);
    expect(rewritten.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(moved).toBe(`# Big\r\n\r\nIt is slow.\r\nTwice was tried.\r\n\r\n${'x'.repeat(2100)}\r\n`);
  });
});

// Review of #630: a run with `keep: 'sentences'` over the output of a run with whole blocks wrote
// a second document (git-2.md) and a second pointer under the same heading.
describe('optimizeContext adds to the document a section already points to (#622)', () => {
  const background = (n: number): string =>
    `Background paragraph ${n}: the history is long and full of merges from many old branches of the code base, which is why some of the older tags look odd when you browse them in the web interface today.`;
  const rule = (n: number): string =>
    `Never push branch${n} to main. The history of branch${n} is long and complicated because many people touched it over the years, and nobody ever wrote down why the layout of it ended up the way it is now.`;
  const GIT = ['# Project', '', '## Git', '', ...[0, 1, 2].flatMap((n) => [background(n), '']), ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [rule(n), ''])].join('\n');

  async function inTempRepo(files: Record<string, string>, run: (root: string, apply: (result: OptimizeResult) => void) => Promise<void>): Promise<void> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), content, 'utf-8');
      }
      await run(root, (result) => {
        for (const change of result.changes) {
          fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
          fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
        }
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  const optimize = async (root: string, keep: 'blocks' | 'sentences'): Promise<OptimizeResult> =>
    optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root, keep });

  it('blocks, then sentences: the further text goes into the same document, under the one pointer', async () => {
    await inTempRepo({ 'AGENTS.md': GIT }, async (root, apply) => {
      const first = await optimize(root, 'blocks');
      apply(first);
      const doc = path.join(root, 'Docs', 'git.md');
      const before = fs.readFileSync(doc, 'utf-8');
      expect(before).toBe(`# Git\n\n${[0, 1, 2].map(background).join('\n\n')}\n`);

      const second = await optimize(root, 'sentences');
      expect(second.changes.map((c) => path.relative(root, c.filePath).replace(/\\/g, '/')).sort()).toEqual(['AGENTS.md', 'Docs/git.md']);
      const added = second.changes.find((c) => c.filePath === doc)!;
      // The document is changed, not made: what it held is what the change starts from.
      expect(added.originalContent).toBe(before);
      const reasons = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => rule(n).slice(`Never push branch${n} to main. `.length));
      expect(added.newContent).toBe(`${before}\n${reasons.join('\n\n')}\n`);
      const rewritten = second.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
      expect(rewritten.match(/^Background for "Git": /gm)).toHaveLength(1);
      expect(rewritten).toContain('Never push branch9 to main.\n\nBackground for "Git": [Docs/git.md](Docs/git.md). Read it when');
      expect(second.sections[0]).toMatchObject({ outcome: 'split', targetPath: doc });
      const check = await checkDirectivesKept({ repoPath: root }, second.changes);
      expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);

      apply(second);
      expect(fs.existsSync(path.join(root, 'Docs', 'git-2.md'))).toBe(false);
      expect((await optimize(root, 'sentences')).changes).toEqual([]);
    });
  });

  it('writes a new document when the one the pointer names is not this section\'s', async () => {
    const pointer = (target: string): string => `Background for "Git": [${target}](${target}). Read it when you need the reason for a rule above, or an example.`;
    const cases: Array<{ target: string; files: Record<string, string> }> = [
      // Not written for this heading.
      { target: 'Docs/architecture.md', files: { 'Docs/architecture.md': '# Architecture\n\nHow the service is built.\n' } },
      // Not in the folder this tool writes to.
      { target: 'notes/git.md', files: { 'notes/git.md': '# Git\n\nNotes.\n', 'Docs/readme.md': '# Docs\n' } },
      { target: '../git.md', files: { 'Docs/readme.md': '# Docs\n' } },
      // Not there.
      { target: 'Docs/git.md', files: { 'Docs/readme.md': '# Docs\n' } },
    ];
    for (const { target, files } of cases) {
      const content = `${GIT}\n${pointer(target)}\n`;
      await inTempRepo({ 'AGENTS.md': content, ...files }, async (root) => {
        const result = await optimize(root, 'sentences');
        const paths = result.changes.map((c) => path.relative(root, c.filePath).replace(/\\/g, '/')).sort();
        expect(paths, target).toEqual(['AGENTS.md', 'Docs/git.md']);
        const created = result.changes.find((c) => c.filePath === path.join(root, 'Docs', 'git.md'))!;
        expect(created.originalContent, target).toBe('');
        expect(created.newContent.startsWith('# Git\n\n'), target).toBe(true);
      });
    }
  });

  it('keeps a pointer whole that was joined to a paragraph by hand, and adds to its document', async () => {
    const pointer = 'Background for "Git": [Docs/git.md](Docs/git.md). Read it when you need the reason for a rule above, or an example.';
    const content = `${GIT}\nSome more background that was added by hand,\n${pointer}\n`;
    await inTempRepo({ 'AGENTS.md': content, 'Docs/git.md': '# Git\n\nEarlier text.\n' }, async (root) => {
      const result = await optimize(root, 'sentences');
      const paths = result.changes.map((c) => path.relative(root, c.filePath).replace(/\\/g, '/')).sort();
      expect(paths).toEqual(['AGENTS.md', 'Docs/git.md']);
      const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
      expect(rewritten.endsWith(`Never push branch9 to main.\n\nSome more background that was added by hand,\n${pointer}\n`)).toBe(true);
      expect(result.changes.find((c) => c.filePath.endsWith('git.md'))!.newContent.startsWith('# Git\n\nEarlier text.\n\nBackground paragraph 0')).toBe(true);
    });
  });

  it('adds to the document twice when two sections of one heading point to it', async () => {
    // Not a case to make pretty: only no text may be lost, and no change may be listed twice.
    const twice = `${GIT}\n${GIT.replace('# Project\n\n', '')}`;
    await inTempRepo({ 'AGENTS.md': twice }, async (root, apply) => {
      apply(await optimize(root, 'blocks'));
      const second = await optimize(root, 'sentences');
      const paths = second.changes.map((c) => c.filePath);
      expect(new Set(paths).size).toBe(paths.length);
      apply(second);
      expect((await optimize(root, 'sentences')).changes).toEqual([]);
      const all = fs.readdirSync(path.join(root, 'Docs')).map((f) => fs.readFileSync(path.join(root, 'Docs', f), 'utf-8')).join('\n') + fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf-8');
      for (const n of [0, 9]) expect(all.split(`The history of branch${n} is long`).length - 1).toBe(2);
    });
  });
});

// Review of #630: a rule kept without the sentence that limits it is a wider rule.
describe('optimizeContext with keep: sentences keeps the scope of a rule (#622)', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-scope');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');

  it('fixture-optimize-scope: each rule stays with the sentence that limits or extends it', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep: 'sentences' });
    const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
    expect(rewritten).toContain(
      [
        '## Git',
        '',
        'Never push to main. The one exception is a hotfix that the release owner approved in the release',
        'channel.',
        '',
        'Prefer rebase over merge. However, for release branches a merge commit is what the audit reads,',
        'and it has to show both parents.',
        '',
        'Do not use force push. Unless the branch is yours and nobody else has pulled it.',
        '',
        '- **Money:** Never use floats for money. This also applies to tax rates.',
        '- **Dates:** Always store a date in UTC. It is converted to the zone of the shop only when it is',
        '  shown.',
        '',
        'Background for "Git": [Docs/git.md](Docs/git.md). Read it when you need the reason for a rule above, or an example.',
      ].join('\n'),
    );
    const moved = result.changes.find((c) => c.filePath.endsWith('git.md'))!.newContent;
    // The background moves, and no exception with it.
    expect(moved).toContain('The branch was protected after a push');
    expect(moved).toContain('- **Money:** Amounts are whole\n');
    expect(moved).not.toMatch(/exception|However|Unless|also applies|It is converted/);
    expect(result.sizes).toEqual([{ filePath: AGENTS, charactersBefore: 2582, charactersAfter: 992 }]);
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
  });

  it('fixture-optimize-scope: with whole blocks those paragraphs stay as they are', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    expect(result.sizes).toEqual([{ filePath: AGENTS, charactersBefore: 2582, charactersAfter: 1851 }]);
    expect(result.changes.find((c) => c.filePath === AGENTS)!.newContent).toContain('comments to one of them. The tool has since been replaced, and the rule was kept.');
  });
});

// Review of #630: "2019. It was slow back then." on a wrapped line was read as a list item, so the
// paragraph was cut in the middle of a sentence, in both modes.
describe('optimizeContext reads a wrapped line that starts with a number as text (#622)', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-wrapped-number');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');
  const docOf = (result: OptimizeResult): string => result.changes.find((c) => c.filePath.endsWith('build.md'))!.newContent;
  const fileOf = (result: OptimizeResult): string => result.changes.find((c) => c.filePath === AGENTS)!.newContent;

  it('fixture-optimize-wrapped-number: with whole blocks, the paragraph stays whole', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const rewritten = fileOf(result);
    expect(rewritten).toContain('Always use the build script. Mr. Jones wrote it in\n2019. It was slow back then.\n');
    expect(rewritten).toContain('- Never edit the lockfile by hand. The last rebuild from nothing was in\n  2023. A day went into it,');
    // The numbered list is one list of three steps, with the wrapped line of step 2.
    expect(rewritten).toContain('2. Tag the commit. The tag has had the same form since\n   2020. The form is the version with a `v` in front.\n3. Push the tag');
    // The item without a rule moves with its wrapped line.
    expect(docOf(result)).toContain('- The build cache was added in\n  2021. Nobody has measured');
    expect(docOf(result)).not.toContain('2019');
    expect(result.sizes).toEqual([{ filePath: AGENTS, charactersBefore: 2492, charactersAfter: 990 }]);
  });

  it('fixture-optimize-wrapped-number: with sentences, no sentence is cut at the number', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep: 'sentences' });
    const rewritten = fileOf(result);
    expect(rewritten).toContain('## Build\n\nAlways use the build script.\n\n- Never edit the lockfile by hand.\n');
    expect(rewritten).not.toMatch(/2019|2023|2021|2020/);
    const moved = docOf(result);
    expect(moved).toContain('# Build\n\nMr. Jones wrote it in\n2019. It was slow back then.\n');
    expect(moved).toContain('- The last rebuild from nothing was in\n  2023. A day went into it,');
    expect(moved).toContain('2. The tag has had the same form since\n   2020. The form is the version with a `v` in front.\n');
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
  });

  it('changes nothing on a second run, in either mode', async () => {
    for (const keep of ['blocks', 'sentences'] as const) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
      try {
        fs.copyFileSync(AGENTS, path.join(root, 'AGENTS.md'));
        const first = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root, keep });
        expect(first.changes.length).toBe(2);
        for (const change of first.changes) {
          fs.mkdirSync(path.dirname(change.filePath), { recursive: true });
          fs.writeFileSync(change.filePath, change.newContent, 'utf-8');
        }
        const second = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root, keep });
        expect(second.changes).toEqual([]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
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

  // Review of #630: the question "does this path exist" went to the file system as it is, so the
  // answer depended on the machine (a name in another case exists on macOS and Windows, not on
  // Linux) and followed a link out of the repository. It goes through the scan's own tree now.
  it('asks the repository tree whether a path exists: exact names, and nothing outside the repository', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-optimize-622-outside-'));
    try {
      const write = (base: string, rel: string, content: string): void => {
        fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
        fs.writeFileSync(path.join(base, rel), content, 'utf-8');
      };
      write(outside, 'notes.md', '# Notes\n');
      write(root, 'AGENTS.md', '# Rules\n\n- Keep changes small.\n');
      write(root, 'docs/testing.md', '# Testing\n');
      try {
        fs.symlinkSync(outside, path.join(root, 'shared'), 'dir');
      } catch {
        return; // No right to create a link here (Windows without developer mode).
      }
      write(
        root,
        'packages/app/AGENTS.md',
        `# App\n\n## Background\n\nSee [shared notes](shared/notes.md), [testing](docs/testing.md) and [Testing](Docs/Testing.md).\n\n${'x'.repeat(2100)}\n`,
      );
      const result = await optimizeContext(await scanFiles({ repoPath: root }), { repoRoot: root });
      const moved = result.changes.find((c) => c.filePath === path.join(root, 'docs', 'ai', 'background.md'))!.newContent;
      // "shared/notes.md" is reached only through a link that leaves the repository: it is not
      // read from the root. "Docs/Testing.md" is no name of this repository: neither is it.
      expect(moved).toContain(
        'See [shared notes](../../packages/app/shared/notes.md), [testing](../testing.md) and [Testing](../../packages/app/Docs/Testing.md).',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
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

// Found by an exploratory benchmark: a table whose delimiter row does not match its header is no
// table to GFM, so its rows were read as one wrapped paragraph. A sentence then ran on from the end
// of one row into the next and was read as a rule. The splitter keeps or moves each row by itself,
// so the rewritten file held the row word for word and no such rule, and the self-check refused the
// change for a rule that was never lost.
describe('optimizeContext and its self-check read a table row by itself', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-loose-table');
  const CLEAN = path.join(EXAMPLES, 'fixture-optimize-loose-table-clean');
  const RULE = 'Never run a tool with a flag that this table does not list.';
  const agentsOf = (result: OptimizeResult, root: string): string =>
    result.changes.find((c) => c.filePath === path.join(root, 'AGENTS.md'))!.newContent;
  const docOf = (result: OptimizeResult): string => result.changes.find((c) => c.filePath.endsWith('tools.md'))!.newContent;

  for (const keep of ['blocks', 'sentences'] as const) {
    it(`fixture-optimize-loose-table: the self-check does not refuse (${keep})`, async () => {
      const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep });
      expect(result.changes.length).toBe(2);
      const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
      expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
      // The rule above the table stays, and the table moves with every row.
      const rewritten = agentsOf(result, FIXTURE);
      expect(rewritten).toContain(`## Tools\n\n${RULE}\n`);
      expect(rewritten).not.toContain('| Packer |');
      const moved = docOf(result);
      for (const tool of ['Packer', 'Linter', 'Signer', 'Courier']) expect(moved).toContain(`| ${tool} `);
    });
  }

  it('fixture-optimize-loose-table: no directive starts on a row, before or after', async () => {
    const before = fs.readFileSync(path.join(FIXTURE, 'AGENTS.md'), 'utf-8');
    expect(extractDirectives('AGENTS.md', before).map((d) => d.text)).toEqual([RULE]);
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    expect(extractDirectives('Docs/tools.md', docOf(result))).toEqual([]);
  });

  it('fixture-optimize-loose-table: a rule that a change does drop is still reported lost', async () => {
    const agents = path.join(FIXTURE, 'AGENTS.md');
    const before = fs.readFileSync(agents, 'utf-8');
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, [
      { filePath: agents, originalContent: before, newContent: before.replace(`${RULE}\n\n`, '') },
    ]);
    expect(check.lost.map((d) => d.before.text)).toEqual([RULE]);
  });

  it('fixture-optimize-loose-table-clean: a table that GFM reads as one gives the same split', async () => {
    const loose = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const clean = await optimizeContext(await scanFiles({ repoPath: CLEAN }), { repoRoot: CLEAN });
    const check = await checkDirectivesKept({ repoPath: CLEAN }, clean.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
    expect(agentsOf(clean, CLEAN)).toContain(`## Tools\n\n${RULE}\n`);
    expect(agentsOf(clean, CLEAN)).toBe(agentsOf(loose, FIXTURE));
    // The two differ in the delimiter row alone.
    expect(docOf(clean)).toBe(docOf(loose).replace('| ---------- | ------ |', '| ---------- |'));
  });
});

// Review of the fix above: where Markdown renders no table, a line that starts with a pipe is text.
// A rule on it stays in the file like any other rule, and a wrapped line that starts with a pipe
// stays with the list item it is part of.
describe('optimizeContext keeps a rule on a line that starts with a pipe, outside a table', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-directive-pipe-rows');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');
  const RULES = [
    'Never push to main.',
    'Always run `pnpm test` before committing.',
    'Never pipe the output of the test run into | tee, since it hides the exit code.',
  ];

  for (const keep of ['blocks', 'sentences'] as const) {
    it(`fixture-directive-pipe-rows: keeps the two lines and the whole list item (${keep})`, async () => {
      const before = fs.readFileSync(AGENTS, 'utf-8');
      expect(extractDirectives('AGENTS.md', before).map((d) => d.text)).toEqual(RULES);

      const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep });
      expect(result.changes.length).toBe(2);
      const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
      const moved = result.changes.find((c) => c.filePath !== AGENTS)!.newContent;
      // Each line is kept or moved by itself: the third holds no rule.
      expect(rewritten).toContain('| Never push to main. |\n| Always run `pnpm test` before committing. |\n\n');
      expect(moved).toContain('| The label check takes most of ten minutes. |\n');
      expect(rewritten).toContain('- Never pipe the output of the test run into\n  | tee, since it hides the exit code.\n');
      // The pointer under them is a directive of the rewritten file too ("Read it when you need ...").
      expect(extractDirectives('AGENTS.md', rewritten).map((d) => d.text).slice(0, -1)).toEqual(RULES);
      // The table that GFM reads stays whole: one of its cells reads as a rule. Before, it moved,
      // under a pointer that said the new file held rules.
      expect(rewritten).toContain(
        '| Check | What it covers |\n| ----- | -------------- |\n| Unit  | Never skipped on a release branch. |\n| Label | The printed label of each box. |\n',
      );
      expect(rewritten).not.toContain('It also holds rules');
      expect(moved).not.toContain('| Unit ');
      expect(moved).not.toContain('Never push to main.');
      expect(moved).not.toContain('| tee');

      const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
      expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
    });
  }

  it('reports the rule lost when a change deletes the line', async () => {
    const before = fs.readFileSync(AGENTS, 'utf-8');
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, [
      { filePath: AGENTS, originalContent: before, newContent: before.replace('| Never push to main. |\n', '') },
    ]);
    expect(check.lost.map((d) => d.before.text)).toEqual(['Never push to main.']);
  });
});

// Found by an exploratory benchmark. With `keep: 'sentences'` the label of a paragraph is written
// in front of the rule that stays. Behind a label of two code spans ("`out/` vs `reports/`:") a
// rule that opens with "When" was read as no rule, so the self-check reported it lost.
describe('optimizeContext with keep: sentences keeps a rule behind a label that is more than a name', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-directive-labelled-rule');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');

  it('fixture-directive-labelled-rule: each rule stays behind its label and none is reported lost', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep: 'sentences' });
    const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
    expect(rewritten).toContain(
      [
        '## Folders',
        '',
        '**`out/` vs `reports/`:** When adding a new write-up, put it under `reports/` and commit it.',
        '',
        '**The `cache/` folder:** If a reading in it',
        'looks wrong, delete the file of that gauge.',
        '',
        '**Forecasts that a harbour master has signed, and that a quay has acted on:** For a correction, write a new',
        'file that names the one it corrects.',
        '',
        '- **`gauges.toml` and `quays.toml`:** In both files, keep the entries in the order of the quay numbers.',
        '',
        'Background for "Folders": [Docs/folders.md](Docs/folders.md). Read it when you need the reason for a rule above, or an example.',
      ].join('\n'),
    );
    const before = extractDirectives('AGENTS.md', fs.readFileSync(AGENTS, 'utf-8'));
    const after = extractDirectives('AGENTS.md', rewritten);
    // Every rule of the file is read in the rewritten file too; the pointer adds one sentence.
    expect(after.slice(0, 4).map((d) => d.kind)).toEqual(before.slice(0, 4).map((d) => d.kind));
    expect(after.length).toBe(before.length + 1);
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
  });

  it('fixture-directive-labelled-rule: with whole blocks the four paragraphs stay as they are', async () => {
    const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE });
    const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
    expect(rewritten).toContain('lasting record. When adding a new write-up, put it under `reports/` and commit it.');
    expect(rewritten).toContain('job reads them once, when it starts.');
    const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
  });

  it.each(['sentences', 'blocks'] as const)('fixture-directive-labelled-rule-clean: with %s, the section moves whole and no rule appears', async (keep) => {
    const clean = path.join(EXAMPLES, 'fixture-directive-labelled-rule-clean');
    const result = await optimizeContext(await scanFiles({ repoPath: clean }), { repoRoot: clean, keep });
    const rewritten = result.changes.find((c) => c.filePath === path.join(clean, 'AGENTS.md'))!.newContent;
    expect(rewritten).not.toContain('**`out/` vs `reports/`:**');
    expect(result.changes.find((c) => c.filePath.endsWith('folders.md'))!.newContent).toContain(
      '**`out/` vs `reports/`:** When a run ends, the forecast job writes its log to `out/`.',
    );
    const diff = await diffDirectivesForChanges({ repoPath: clean }, result.changes);
    expect(diff.directives.filter((d) => d.status === 'lost')).toEqual([]);
    expect((diff.added ?? []).map((a) => a.text)).toEqual([]);
    const check = await checkDirectivesKept({ repoPath: clean }, result.changes);
    expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
  });
});

// A section that was a table of rules moved whole, all of its rows with it: the classifier reads a
// table cell as a label, so the rows were no directives to the split. The pointer said that the new
// file held rules, and the check `--write` runs on its own output saw nothing lost.
describe('optimizeContext keeps a table in place when a row of it reads as a rule', () => {
  const FIXTURE = path.join(EXAMPLES, 'fixture-optimize-table-rules');
  const CLEAN = path.join(EXAMPLES, 'fixture-optimize-table-rules-clean');
  const AGENTS = path.join(FIXTURE, 'AGENTS.md');
  const tableOf = (text: string, heading: string): string[] => {
    const section = text.slice(text.indexOf(`## ${heading}\n`)).split('\n## ')[0]!;
    return section.split('\n').filter((line) => line.startsWith('|'));
  };

  for (const keep of ['blocks', 'sentences'] as const) {
    it(`fixture-optimize-table-rules: both tables stay, row for row (${keep})`, async () => {
      const before = fs.readFileSync(AGENTS, 'utf-8');
      const result = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep });
      expect(result.sections.map((s) => [s.heading, s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([
        ['Closing a batch', 'large', 'split', 6, 0],
        ['Depots', 'large', 'kept', 24, 0],
      ]);
      // The background of the first section moves, and nothing else does.
      expect(result.changes.map((c) => path.relative(FIXTURE, c.filePath))).toEqual([path.join('Docs', 'closing-a-batch.md'), 'AGENTS.md']);
      const rewritten = result.changes.find((c) => c.filePath === AGENTS)!.newContent;
      const moved = result.changes.find((c) => c.filePath !== AGENTS)!.newContent;
      for (const heading of ['Closing a batch', 'Depots']) {
        expect(tableOf(rewritten, heading)).toEqual(tableOf(before, heading));
      }
      expect(tableOf(before, 'Closing a batch').length).toBe(8);
      expect(tableOf(before, 'Depots').length).toBe(26);
      expect(moved).toContain('A batch is the list of one depot\'s deliveries for one day.');
      expect(moved).not.toContain('|');
      expect(rewritten).toContain(
        'Background for "Closing a batch": [Docs/closing-a-batch.md](Docs/closing-a-batch.md). Read it when you need the reason for a rule above, or an example.',
      );
      expect(rewritten).not.toContain('It also holds rules');
      const check = await checkDirectivesKept({ repoPath: FIXTURE }, result.changes);
      expect([check.lost, check.moved, check.incomplete]).toEqual([[], [], []]);
    });

    it(`fixture-optimize-table-rules: a second run changes nothing (${keep})`, async () => {
      const first = await optimizeContext(await scanFiles({ repoPath: FIXTURE }), { repoRoot: FIXTURE, keep });
      const rewritten = first.changes.find((c) => c.filePath === AGENTS)!.newContent;
      const again = await optimizeContext([makeFile(rewritten, 'agents', AGENTS)], { repoRoot: FIXTURE, keep });
      expect(again.changes).toEqual([]);
    });

    it(`fixture-optimize-table-rules-clean: tables whose rows describe move as before (${keep})`, async () => {
      const result = await optimizeContext(await scanFiles({ repoPath: CLEAN }), { repoRoot: CLEAN, keep });
      expect(result.sections.map((s) => [s.heading, s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([
        ['Closing a batch', 'large', 'moved', 0, 0],
        ['Depots', 'large', 'moved', 0, 0],
      ]);
      const rewritten = result.changes.find((c) => c.filePath === path.join(CLEAN, 'AGENTS.md'))!.newContent;
      expect(rewritten).not.toContain('|');
      expect(rewritten).toContain('Reference tables for "Depots": [Docs/depots.md](Docs/depots.md). Read it when your task touches this area.');
      expect(result.changes.find((c) => c.filePath.endsWith('depots.md'))!.newContent.split('\n').filter((l) => l.startsWith('|')).length).toBe(26);
    });
  }

  it('leaves a section of 700 rule rows where it is', async () => {
    const rows = Array.from({ length: 700 }, (_, n) => `| Never close batch ${n + 1} before its audit line is written. |`);
    const content = ['# Ledger', '', '## A', '', 'Run the tests before you commit.', '', '## B', '', '| Rule |', '| --- |', ...rows, ''].join('\n');
    for (const keep of ['blocks', 'sentences'] as const) {
      const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo', keep });
      expect(result.changes).toEqual([]);
      expect(result.sections.map((s) => [s.heading, s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([
        ['B', 'large', 'kept', 700, 0],
      ]);
    }
  });

  it('moves a volatile row out of such a table, and keeps the rule rows under the header', async () => {
    const content = [
      '# Rules',
      '',
      '## Jobs',
      '',
      '| Job | Note |',
      '| --- | --- |',
      '| a | Current branch: feat/cache |',
      '| b | You must not run this in CI. |',
      '',
    ].join('\n');
    const result = await optimizeContext([makeFile(content, 'agents', '/repo/AGENTS.md')], { repoRoot: '/repo' });
    expect(result.sections.map((s) => [s.trigger, s.outcome, s.keptDirectives, s.movedDirectives])).toEqual([['volatile', 'split', 1, 0]]);
    const rewritten = result.changes.find((c) => c.filePath.endsWith('AGENTS.md'))!.newContent;
    expect(rewritten).toContain('| Job | Note |\n| --- | --- |\n| b | You must not run this in CI. |\n');
    expect(rewritten).not.toContain('feat/cache');
  });
});
