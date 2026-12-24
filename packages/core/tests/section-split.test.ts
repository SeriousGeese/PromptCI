import { describe, it, expect } from 'vitest';
import { describePointer, splitSection, type SectionSplit } from '../src/section-split.js';
import type { DirectiveKind } from '../src/directives.js';

/**
 * Splits `markdown` (a section, heading line first). A line that ends with ` <<kind` is one where
 * a directive of that kind starts; the mark is taken off before the split.
 */
function split(markdown: string, mustMove?: (line: string) => boolean): SectionSplit {
  const directiveLines = new Map<number, DirectiveKind>();
  const lines = markdown.split('\n').map((line, i) => {
    const mark = / <<(\w+)$/.exec(line);
    if (!mark) return line;
    directiveLines.set(i + 1, mark[1] as DirectiveKind);
    return line.slice(0, mark.index);
  });
  return splitSection({ lines, startLine: 1, directiveLines, mustMove });
}

describe('splitSection (#622)', () => {
  it('keeps the paragraph a directive starts in and moves the others', () => {
    const result = split(
      [
        '## Testing',
        '',
        'The suite takes about a minute.',
        'It runs in three workers.',
        '',
        'Run the tests before handing off, <<sequence',
        'and say what passed.',
        '',
        'Coverage is written to coverage/.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['Run the tests before handing off,', 'and say what passed.']);
    expect(result.move).toEqual([
      'The suite takes about a minute.',
      'It runs in three workers.',
      '',
      'Coverage is written to coverage/.',
    ]);
    expect(result.keptDirectives).toBe(1);
    expect([...result.keptKinds]).toEqual(['sequence']);
    expect(result.moved).toEqual({ prose: true, code: false, table: false, topics: [] });
  });

  it('lists every non-blank body line with its fate and the directive that starts on it', () => {
    const result = split(['## Rules', '', 'Background.', '', 'Never push to main. <<must_not'].join('\n'));
    expect(result.lines).toEqual([
      { line: 3, text: 'Background.', fate: 'move' },
      { line: 5, text: 'Never push to main.', fate: 'stay', directive: 'must_not' },
    ]);
    // The moved line and its line end.
    expect(result.movedCharacters).toBe('Background.'.length + 1);
  });

  it('moves everything when the section has no directive', () => {
    const result = split(['## History', '', 'It began as a script.', '', 'Then it grew.'].join('\n'));
    expect(result.stay).toEqual([]);
    expect(result.move).toEqual(['It began as a script.', '', 'Then it grew.']);
    expect(result.keptDirectives).toBe(0);
  });

  it('keeps a list item with its wrapped lines and nested items, and moves its siblings', () => {
    const result = split(
      [
        '## Conventions',
        '',
        '- Handlers live in src/handlers.',
        '- Never return a database row <<must_not',
        '  from a handler.',
        '  - Map it with toDto first.',
        '- Tests live next to the code.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['- Never return a database row', '  from a handler.', '  - Map it with toDto first.']);
    expect(result.move).toEqual(['- Handlers live in src/handlers.', '- Tests live next to the code.']);
  });

  it('keeps the parent line of a kept nested item on both sides when a sibling moves', () => {
    const result = split(
      [
        '## Conventions',
        '',
        '- Database:',
        '  - Postgres 16 in production.',
        '  - Never edit a merged migration. <<must_not',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['- Database:', '  - Never edit a merged migration.']);
    expect(result.move).toEqual(['- Database:', '  - Postgres 16 in production.']);
    expect(result.lines.find((l) => l.text === '- Database:')?.fate).toBe('both');
    // Context is not counted as moved: it is still in the file.
    expect(result.movedCharacters).toBe('  - Postgres 16 in production.'.length + 1);
  });

  it('keeps a numbered list whole when one step is a directive', () => {
    const result = split(
      [
        '## Release',
        '',
        '1. Bump the version.',
        '2. Run the full suite before you tag. <<sequence',
        '3. Push the tag.',
        '',
        '- An unrelated note.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['1. Bump the version.', '2. Run the full suite before you tag.', '3. Push the tag.']);
    expect(result.move).toEqual(['- An unrelated note.']);
  });

  it('keeps a code fence whole when one of its lines is a command', () => {
    const result = split(
      [
        '## Commands',
        '',
        '```bash',
        '# install first',
        'pnpm install <<command',
        'pnpm test <<command',
        '```',
        '',
        'Sample output:',
        '',
        '```text',
        'ok 12 tests',
        '```',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['```bash', '# install first', 'pnpm install', 'pnpm test', '```']);
    expect(result.move).toEqual(['Sample output:', '', '```text', 'ok 12 tests', '```']);
    expect(result.moved.code).toBe(true);
    expect(result.keptDirectives).toBe(2);
  });

  it('keeps a table row under its header and moves the other rows under theirs', () => {
    const result = split(
      [
        '## Commands',
        '',
        '| Command | Use |',
        '| --- | --- |',
        '| `pnpm test` | Before handing off. | <<command',
        '| `pnpm bench` | Rarely. |',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['| Command | Use |', '| --- | --- |', '| `pnpm test` | Before handing off. |']);
    expect(result.move).toEqual(['| Command | Use |', '| --- | --- |', '| `pnpm bench` | Rarely. |']);
    expect(result.moved.table).toBe(true);
  });

  it('keeps the list a kept lead-in introduces', () => {
    const result = split(
      [
        '## Before you finish',
        '',
        'Always do these before you hand off: <<must',
        '- lint',
        '- typecheck',
        '',
        'Why: CI runs the same set.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['Always do these before you hand off:', '- lint', '- typecheck']);
    expect(result.move).toEqual(['Why: CI runs the same set.']);
  });

  it('keeps the fence a kept lead-in introduces', () => {
    const result = split(
      ['## Workflow', '', 'Before you push, run: <<sequence', '', '```bash', 'make check', '```', '', 'It takes a minute.'].join('\n'),
    );
    expect(result.stay).toEqual(['Before you push, run:', '', '```bash', 'make check', '```']);
    expect(result.move).toEqual(['It takes a minute.']);
  });

  it('keeps the lead-in of a kept fence, and of a kept item on both sides', () => {
    const fence = split(['## Commands', '', 'The usual loop:', '', '```bash', 'pnpm test <<command', '```'].join('\n'));
    expect(fence.stay).toEqual(['The usual loop:', '', '```bash', 'pnpm test', '```']);
    expect(fence.move).toEqual([]);

    const list = split(['## Notes', '', 'Things to know:', '- The API is versioned.', '- Never break v1. <<must_not'].join('\n'));
    expect(list.stay).toEqual(['Things to know:', '- Never break v1.']);
    expect(list.move).toEqual(['Things to know:', '- The API is versioned.']);
  });

  it('puts a sub-heading on each side that holds text under it', () => {
    const result = split(
      [
        '## Testing',
        '',
        '#### Unit tests',
        '',
        'Run them before every commit. <<sequence',
        '',
        'They use an in-memory database.',
        '',
        '#### Load tests',
        '',
        'They run nightly.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['#### Unit tests', '', 'Run them before every commit.']);
    expect(result.move).toEqual([
      '#### Unit tests',
      '',
      'They use an in-memory database.',
      '',
      '#### Load tests',
      '',
      'They run nightly.',
    ]);
    expect(result.moved.topics).toEqual(['Unit tests', 'Load tests']);
  });

  it('names bold lead-ins of moved paragraphs as topics', () => {
    const result = split(
      ['## Testing', '', 'Run the suite. <<must', '', '**Test tiers:** gate and periodic.', '', '**Hermetic runs**: no network.'].join('\n'),
    );
    expect(result.moved.topics).toEqual(['Test tiers', 'Hermetic runs']);
  });

  it('moves a volatile block whole, with a rule that shares it', () => {
    const volatile = (line: string): boolean => /Current Branch:/.test(line);
    const result = split(
      [
        '## Status',
        '',
        'Current Branch: feat/x',
        'Active Task: implement the cache checks <<must',
        '',
        '- Never push without review. <<must_not',
        '  - Current Branch: was feat/y',
        '  - Ask in the channel.',
      ].join('\n'),
      volatile,
    );
    // The status paragraph moves with the line that reads as a rule. The rule below it stays, and
    // its volatile detail does not stay with it.
    expect(result.stay).toEqual(['- Never push without review.', '  - Ask in the channel.']);
    expect(result.move).toEqual([
      'Current Branch: feat/x',
      'Active Task: implement the cache checks',
      '',
      '  - Current Branch: was feat/y',
    ]);
    expect(result.keptDirectives).toBe(1);
    expect(result.movedDirectives).toBe(1);
    expect(result.lines[1]).toEqual({ line: 4, text: 'Active Task: implement the cache checks', fate: 'move', directive: 'must' });
  });

  it('keeps a pointer an earlier run wrote, in the old form and the new', () => {
    const result = split(
      [
        '## Commands',
        '',
        'Some background.',
        '',
        'For details, see [Docs/commands.md](Docs/commands.md).',
        '',
        'Background for "Commands": [Docs/commands-2.md](Docs/commands-2.md). Read it when your task touches this area.',
        '',
        'Background for "Commands": [Docs/commands-3.md](Docs/commands-3.md). It also holds rules that are not repeated here, so read it before you work on this area.',
      ].join('\n'),
    );
    expect(result.stay).toEqual([
      'For details, see [Docs/commands.md](Docs/commands.md).',
      '',
      'Background for "Commands": [Docs/commands-2.md](Docs/commands-2.md). Read it when your task touches this area.',
      '',
      'Background for "Commands": [Docs/commands-3.md](Docs/commands-3.md). It also holds rules that are not repeated here, so read it before you work on this area.',
    ]);
    expect(result.move).toEqual(['Some background.']);
  });

  it('keeps text and a fence that are indented under a kept list item', () => {
    const result = split(
      [
        '## Steps',
        '',
        '- Never skip the check: <<must_not',
        '',
        '  ```bash',
        '  make check',
        '  ```',
        '',
        '  It is fast.',
        '- Another note.',
        '',
        'Closing prose.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['- Never skip the check:', '', '  ```bash', '  make check', '  ```', '', '  It is fast.']);
    expect(result.move).toEqual(['- Another note.', '', 'Closing prose.']);
  });

  it('does not read a line inside a fence as a list item or a sub-heading', () => {
    const result = split(
      ['## Setup', '', 'Run this. <<must', '', '```md', '#### Not a heading', '- not an item', '```'].join('\n'),
    );
    expect(result.move).toEqual(['```md', '#### Not a heading', '- not an item', '```']);
    expect(result.moved.topics).toEqual([]);
  });

  it('stays linear on a very long list', () => {
    const items: string[] = [];
    for (let i = 0; i < 20_000; i++) items.push(i % 2 === 0 ? `${i + 1}. step` : `- note ${i}`);
    const started = Date.now();
    const result = split(['## Long', '', ...items, '1. Run it. <<must'].join('\n'));
    expect(result.stay.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('describePointer (#622)', () => {
  const link = '[Docs/commands.md](Docs/commands.md)';
  const none = { prose: false, code: false, table: false, topics: [] };

  it('says what the file holds and when to read it, for a section whose commands stayed', () => {
    expect(
      describePointer({
        heading: 'Commands',
        link,
        keptKinds: new Set<DirectiveKind>(['command', 'must_not']),
        moved: { prose: true, code: true, table: true, topics: ['How the test run is put together', 'Flags'] },
      }),
    ).toBe(
      'Background, examples and reference tables for "Commands" (How the test run is put together; Flags): ' +
        '[Docs/commands.md](Docs/commands.md). Read it when a command above fails or you need an option that is not shown here.',
    );
  });

  it('points at the reasons when only rules stayed', () => {
    expect(
      describePointer({ heading: 'Architecture', link, keptKinds: new Set<DirectiveKind>(['must_not']), moved: { ...none, prose: true } }),
    ).toBe(
      'Background for "Architecture": [Docs/commands.md](Docs/commands.md). Read it when you need the reason for a rule above, or an example.',
    );
  });

  it('says that the file holds rules when one moved with volatile text', () => {
    expect(
      describePointer({
        heading: 'Status',
        link,
        keptKinds: new Set<DirectiveKind>(['must_not']),
        movedDirectives: 1,
        moved: { ...none, prose: true },
      }),
    ).toBe(
      'Background for "Status": [Docs/commands.md](Docs/commands.md). It also holds rules that are not repeated here, so read it before you work on this area.',
    );
  });

  it('says when to read a section that moved whole', () => {
    expect(describePointer({ heading: 'Project history', link, keptKinds: new Set(), moved: { ...none, prose: true, code: true } })).toBe(
      'Background and examples for "Project history": [Docs/commands.md](Docs/commands.md). Read it when your task touches this area.',
    );
  });

  it('names three topics and counts the rest, and takes Markdown marks off the heading', () => {
    const text = describePointer({
      heading: '**Testing** with [vitest](https://vitest.dev):',
      link,
      keptKinds: new Set(),
      moved: { ...none, code: true, topics: ['One', 'Two', 'Three', 'Four', 'Five'] },
    });
    expect(text).toBe(
      'Examples for "Testing with vitest" (One; Two; Three; and 2 more): [Docs/commands.md](Docs/commands.md). Read it when your task touches this area.',
    );
  });
});
