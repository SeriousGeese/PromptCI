import { describe, it, expect } from 'vitest';
import { describePointer, isPointerLine, splitSection, type SectionSplit } from '../src/section-split.js';
import type { DirectiveKind } from '../src/directives.js';

/**
 * Splits `markdown` (a section, heading line first). A line that ends with ` <<kind` is one where
 * a directive of that kind starts; the mark is taken off before the split.
 */
function split(markdown: string, mustMove?: (line: string) => boolean, readsAsRule?: (line: string) => boolean): SectionSplit {
  const directiveLines = new Map<number, DirectiveKind>();
  const lines = markdown.split('\n').map((line, i) => {
    const mark = / <<(\w+)$/.exec(line);
    if (!mark) return line;
    directiveLines.set(i + 1, mark[1] as DirectiveKind);
    return line.slice(0, mark.index);
  });
  return splitSection({ lines, startLine: 1, directiveLines, mustMove, readsAsRule });
}

/** Runs `run` and fails when it takes longer than `limitMs`: a quadratic pass over these sizes takes minutes. */
function timed<T>(limitMs: number, run: () => T): T {
  const started = Date.now();
  const result = run();
  expect(Date.now() - started).toBeLessThan(limitMs);
  return result;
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
    // its volatile detail does not stay with it: that detail moves under a copy of its parent line.
    expect(result.stay).toEqual(['- Never push without review.', '  - Ask in the channel.']);
    expect(result.move).toEqual([
      'Current Branch: feat/x',
      'Active Task: implement the cache checks',
      '',
      '- Never push without review.',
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
    const result = timed(5_000, () => split(['## Long', '', ...items, '1. Run it. <<must'].join('\n')));
    expect(result.stay.length).toBeGreaterThan(0);
  });

  // Review of #628: each `- item:` "introduced" every later item of its list, so 36,000 of them
  // (a 493 KB file) held about 650 million entries and ran node out of memory.
  it('stays linear in time and memory on 36,000 list items that each end with a colon', () => {
    const items: string[] = [];
    for (let i = 0; i < 36_000; i++) items.push(`- item ${i}:`);
    const result = timed(5_000, () => split(['## Long', '', ...items, '- Never skip one. <<must_not'].join('\n')));
    expect(result.stay).toEqual(['- Never skip one.']);
    expect(result.move.length).toBe(36_000);
  });

  it('stays linear on lead-ins inside a list, on nested sub-headings and on deep nesting', () => {
    // "note:" is a paragraph of the item above it, and the item that follows is not nested beside it.
    const notes: string[] = [];
    for (let i = 0; i < 9_000; i++) notes.push(`- item ${i}`, '  - detail', '', '  note:');
    const inList = timed(5_000, () => split(['## Long', '', ...notes, '- Never skip one. <<must_not'].join('\n')));
    expect(inList.stay).toEqual(['- Never skip one.']);

    const headings: string[] = [];
    for (let i = 0; i < 12_000; i++) headings.push(`${'#'.repeat(4 + (i % 3))} Part ${i}`, 'Text.');
    const nested = timed(5_000, () => split(['## Long', '', ...headings, 'Never skip one. <<must_not'].join('\n')));
    expect(nested.keptDirectives).toBe(1);

    const deep: string[] = [];
    for (let i = 0; i < 600; i++) deep.push(`${' '.repeat(i * 2)}- level ${i}:`);
    const deepest = timed(5_000, () => split(['## Deep', '', ...deep, `${' '.repeat(1200)}- Never skip one. <<must_not`].join('\n')));
    // Every ancestor of the kept item stays as its context.
    expect(deepest.stay.length).toBe(601);
  });

  it('stays linear on one very long line, whatever it looks like', () => {
    // The sub-heading pattern was cubic: a 16 KB line of this shape took a minute and a half.
    const pad = ' '.repeat(200_000);
    const shapes: string[][] = [
      [`#### a${pad}x${pad}.`],
      [`#### a ${'#'.repeat(200_000)} b`],
      [`#### ${'['.repeat(200_000)}`],
      ['| a |', `|-${pad}x`],
      [`text:${pad}x`],
      [`A${': ['.repeat(100_000)}x`],
      [`- ${'**a**: '.repeat(50_000)}`],
    ];
    for (const shape of shapes) {
      const result = timed(5_000, () => split(['## Long', '', 'Never skip one. <<must_not', '', ...shape].join('\n')));
      expect(result.stay).toEqual(['Never skip one.']);
    }
    // As the section's own heading and as a sub-heading that names a topic of the pointer.
    const pointer = timed(5_000, () =>
      describePointer({
        heading: '['.repeat(200_000),
        link: '[Docs/a.md](Docs/a.md)',
        keptKinds: new Set(),
        moved: { prose: true, code: false, table: false, topics: [] },
      }),
    );
    expect(pointer.length).toBeLessThan(400);
  });

  it('reads a sub-heading with closing hashes', () => {
    const result = split(['## Rules', '', 'Never skip one. <<must_not', '', '#### Layers ##  ', '', 'The core is pure.'].join('\n'));
    expect(result.moved.topics).toEqual(['Layers']);
    expect(result.move).toEqual(['#### Layers ##  ', '', 'The core is pure.']);
  });

  // Review of #628: the pointer quotes the heading, so under "## Current task: refactor cache" the
  // pointer was itself a volatile line and moved on the next run.
  it('keeps a pointer that a volatile pattern matches', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const pointer =
      'Background for "Current task: refactor cache": [Docs/current-task.md](Docs/current-task.md). Read it when you need the reason for a rule above, or an example.';
    const result = split(['## Current task: refactor cache', '', 'Never push to main. <<must_not', '', pointer].join('\n'), volatile);
    expect(result.stay).toEqual(['Never push to main.', '', pointer]);
    expect(result.move).toEqual([]);
    expect(result.movedDirectives).toBe(0);
  });

  it('knows a pointer whose heading or topic holds the words of a pointer', () => {
    const pointer =
      'Background for "Tips. Read it when stuck" (Note: [draft]): [Docs/tips.md](Docs/tips.md). Read it when your task touches this area.';
    expect(isPointerLine(pointer)).toBe(true);
    expect(isPointerLine(`  ${pointer}\r`)).toBe(true);
    expect(isPointerLine('For details, see [Docs/tips.md](Docs/tips.md).')).toBe(true);
    expect(isPointerLine('Background: read [the guide](Docs/guide.md) first. Read it when stuck.')).toBe(false);
    expect(isPointerLine('See [Docs/tips.md](Docs/tips.md). Read it when your task touches this area.')).toBe(false);
  });

  it('does not name a volatile sub-heading or lead-in as a topic of the pointer', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const result = split(
      ['## Status', '', '#### Current task: refactor cache', '', 'Half done.', '', '#### Layout', '', 'Three packages.', '', 'Never push to main. <<must_not'].join('\n'),
      volatile,
    );
    expect(result.moved.topics).toEqual(['Layout']);
  });

  // Review of #628: the nested rule stayed alone, and with four spaces of indentation and no parent
  // above it, Markdown renders it as a code block.
  it('moves what is nested under a volatile item with it, a rule included', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const result = split(
      [
        '## Status',
        '',
        '- Current task: wire up the cache',
        '    - You must never commit to main. <<must_not',
        '        - Not even a typo fix.',
        '- Always rebase first. <<must',
      ].join('\n'),
      volatile,
    );
    expect(result.stay).toEqual(['- Always rebase first.']);
    expect(result.move).toEqual(['- Current task: wire up the cache', '    - You must never commit to main.', '        - Not even a typo fix.']);
    expect(result.keptDirectives).toBe(1);
    expect(result.movedDirectives).toBe(1);
  });

  it('keeps the parent of a volatile nested item on both sides, so the moved item is not read as code', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const result = split(
      ['## Status', '', '- Never push without review. <<must_not', '    - Current task: wire up the cache', '    - Ask in the channel.'].join('\n'),
      volatile,
    );
    expect(result.stay).toEqual(['- Never push without review.', '    - Ask in the channel.']);
    expect(result.move).toEqual(['- Never push without review.', '    - Current task: wire up the cache']);
    expect(result.lines[0]).toEqual({ line: 3, text: '- Never push without review.', fate: 'both', directive: 'must_not' });
    expect(result.keptDirectives).toBe(1);
    expect(result.movedDirectives).toBe(0);
  });

  // Review of #628: the classifier reads a table cell as a label, so a rule in one moved with the
  // table and the pointer did not say so.
  it('counts a moved table row that reads as a rule, and not one that stays', () => {
    const rule = (line: string): boolean => /must not/.test(line);
    const result = split(
      [
        '## Jobs',
        '',
        '| Job | Note |',
        '| --- | --- |',
        '| a | Fast. |',
        '| b | You must not run this in CI. |',
        '| `pnpm c` | You must not run this twice. | <<command',
      ].join('\n'),
      undefined,
      rule,
    );
    expect(result.stay).toEqual(['| Job | Note |', '| --- | --- |', '| `pnpm c` | You must not run this twice. |']);
    expect(result.movedDirectives).toBe(1);
    expect(result.keptDirectives).toBe(1);
  });

  // Review of #628: a numbered list directly followed by a bullet list is one run of lists, and the
  // lead-in of the first stayed for an item of the second.
  it('ends what a lead-in introduces where the kind of list changes', () => {
    const result = split(
      ['## Release', '', 'To release:', '1. Bump the version.', '2. Tag it.', '- Never tag without approval. <<must_not'].join('\n'),
    );
    expect(result.stay).toEqual(['- Never tag without approval.']);
    expect(result.move).toEqual(['To release:', '1. Bump the version.', '2. Tag it.']);
    expect(result.lines[0]).toEqual({ line: 3, text: 'To release:', fate: 'move' });
  });

  it('does not let a list item introduce the items after it', () => {
    const result = split(['## Notes', '', '- Remember this: <<must', '- The API is versioned.', '- The CLI is not.'].join('\n'));
    expect(result.stay).toEqual(['- Remember this:']);
    expect(result.move).toEqual(['- The API is versioned.', '- The CLI is not.']);
  });

  it('lets a lead-in under a list item introduce the items nested beside it, and no later ones', () => {
    const result = split(
      [
        '## Steps',
        '',
        '- Set up the cache.',
        '  - Warm it.',
        '',
        '  Always check these first: <<must',
        '  - the key',
        '  - the region',
        '- Tear it down.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['- Set up the cache.', '', '  Always check these first:', '  - the key', '  - the region']);
    expect(result.move).toEqual(['- Set up the cache.', '  - Warm it.', '- Tear it down.']);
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
