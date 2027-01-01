import { describe, it, expect } from 'vitest';
import {
  itemStartLines,
  describePointer,
  isPointerLine,
  pointerTarget,
  splitSection,
  type KeepUnit,
  type SectionSplit,
  type SectionSplitInput,
  type SplitSentence,
} from '../src/section-split.js';
import type { DirectiveKind } from '../src/directives.js';

/**
 * Splits `markdown` (a section, heading line first). A line that ends with ` <<kind` is one where
 * a directive of that kind starts; the mark is taken off before the split.
 */
function split(markdown: string, mustMove?: (line: string) => boolean, ruleInRow?: (line: string) => DirectiveKind | null): SectionSplit {
  const directiveLines = new Map<number, DirectiveKind>();
  const lines = markdown.split('\n').map((line, i) => {
    const mark = / <<(\w+)$/.exec(line);
    if (!mark) return line;
    directiveLines.set(i + 1, mark[1] as DirectiveKind);
    return line.slice(0, mark.index);
  });
  return splitSection({ lines, startLine: 1, directiveLines, mustMove, ruleInRow });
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

  // A line of a paragraph or list item may start with a pipe (CommonMark). The sentence layer reads
  // it as text of that block, and the splitter must not cut the block there: half of a rule moved.
  it('reads a wrapped line that starts with a pipe as text of its list item or paragraph', () => {
    const item = split(
      ['## Rules', '', '- Never pipe output into <<must_not', '  | tee, since it hides exit codes.', '- The suite is slow.', '', 'Background.'].join('\n'),
    );
    expect(item.stay).toEqual(['- Never pipe output into', '  | tee, since it hides exit codes.']);
    expect(item.move).toEqual(['- The suite is slow.', '', 'Background.']);
    expect(item.moved.table).toBe(false);

    const paragraph = split(['## Rules', '', 'Never pipe output into <<must_not', '| tee, since it hides exit codes.', '', 'Background.'].join('\n'));
    expect(paragraph.stay).toEqual(['Never pipe output into', '| tee, since it hides exit codes.']);
    expect(paragraph.move).toEqual(['Background.']);
  });

  it('still starts a table at a header row right under a line of text, and at a pipe after a blank line', () => {
    const under = split(['## Commands', '', 'The commands:', '| Command | Use |', '| --- | --- |', '| `pnpm test` | Before handing off. | <<command', '| `pnpm bench` | Rarely. |'].join('\n'));
    expect(under.stay).toEqual(['The commands:', '| Command | Use |', '| --- | --- |', '| `pnpm test` | Before handing off. |']);
    // The lead-in is context on each side.
    expect(under.move).toEqual(['The commands:', '| Command | Use |', '| --- | --- |', '| `pnpm bench` | Rarely. |']);

    // No table to GFM (there is no delimiter row), and still a row to itself.
    const loose = split(['## Rules', '', 'Background.', '', '| Never push to main. | <<must_not', '| The suite is slow. |'].join('\n'));
    expect(loose.stay).toEqual(['| Never push to main. |']);
    expect(loose.move).toEqual(['Background.', '', '| The suite is slow. |']);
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

  it('keeps a volatile block when a directive starts in it, and moves volatile detail from under a rule', () => {
    const volatile = (line: string): boolean => /Current Branch:/.test(line);
    const result = split(
      [
        '## Status',
        '',
        'Current Branch: feat/x',
        'Never push it without a review. <<must_not',
        '',
        'Current Branch: was feat/w',
        'It was merged last week.',
        '',
        '- Never push without review. <<must_not',
        '  - Current Branch: was feat/y',
        '  - Ask in the channel.',
      ].join('\n'),
      volatile,
    );
    // A rule always stays, with the volatile line it shares a paragraph with. A volatile paragraph
    // without a rule moves, and so does volatile detail under a rule, below a copy of its parent.
    expect(result.stay).toEqual([
      'Current Branch: feat/x',
      'Never push it without a review.',
      '',
      '- Never push without review.',
      '  - Ask in the channel.',
    ]);
    expect(result.move).toEqual([
      'Current Branch: was feat/w',
      'It was merged last week.',
      '',
      '- Never push without review.',
      '  - Current Branch: was feat/y',
    ]);
    expect(result.keptDirectives).toBe(2);
    expect(result.movedDirectives).toBe(0);
    expect(result.lines[1]).toEqual({ line: 4, text: 'Never push it without a review.', fate: 'stay', directive: 'must_not' });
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

  it('reads a wrapped line that starts with a number other than 1 as text, not as a list item', () => {
    // CommonMark: only an ordered marker that starts at 1 can interrupt a paragraph, or the text
    // of a list item that the line is indented under.
    const result = split(
      [
        '## Build',
        '',
        'Always use the build script. Mr. Jones wrote it in <<must',
        '2019. It was slow back then.',
        '',
        '- Never edit the lockfile by hand. It was last rebuilt in <<must_not',
        '  2023. That took a day.',
        '- The cache was added in',
        '  2021) and nobody has measured it since.',
        '',
        'The old pipeline is described elsewhere.',
      ].join('\n'),
    );
    expect(result.stay).toEqual([
      'Always use the build script. Mr. Jones wrote it in',
      '2019. It was slow back then.',
      '',
      '- Never edit the lockfile by hand. It was last rebuilt in',
      '  2023. That took a day.',
    ]);
    expect(result.move).toEqual(['- The cache was added in', '  2021) and nobody has measured it since.', '', 'The old pipeline is described elsewhere.']);
    expect(result.lines.map((l) => l.fate)).toEqual(['stay', 'stay', 'stay', 'stay', 'move', 'move', 'move']);
  });

  it('reads a number left of the text of its list item as a list item, as Markdown does', () => {
    // Not indented under the bullet, "2023." is outside it: Markdown renders a list that starts at
    // 2023. So the rule ends at "rebuilt in", and the year's line is a block of its own.
    const year = split(['## Build', '', '- Never edit the lockfile by hand. It was last rebuilt in <<must_not', '2023. That took a day.', '', 'Closing prose.'].join('\n'));
    expect(year.stay).toEqual(['- Never edit the lockfile by hand. It was last rebuilt in']);
    expect(year.move).toEqual(['2023. That took a day.', '', 'Closing prose.']);
    expect(itemStartLines(['- The cache was added in', '2021) and nobody has measured it since.'])).toEqual([1, 2]);

    // Bullets, then steps that go on at 3: a numbered list, kept for its rule.
    const steps = split(['## Rules', '', 'Background.', '', '- Use pnpm.', '- Lint.', '3. Never push to main. <<must_not'].join('\n'));
    expect(steps.stay).toEqual(['3. Never push to main.']);
    expect(steps.move).toEqual(['Background.', '', '- Use pnpm.', '- Lint.']);

    // A step indented less than the text of the step above it is a step, not text of that step.
    expect(itemStartLines(['1. Lint.', ' 2. Test.'])).toEqual([1, 2]);
    expect(itemStartLines(['1. Lint.', '  2. Test.'])).toEqual([1, 2]);
    expect(itemStartLines(['10. Lint.', '   11. Test.'])).toEqual([1, 2]);
    expect(itemStartLines(['10. Lint was added in', '    2019. Test.'])).toEqual([1]);
  });

  it('still reads the next step of a numbered list, a list that starts at 1, and a list after a blank line', () => {
    const steps = split(
      [
        '## Release',
        '',
        '9. Tag the commit, which was last done in',
        '   2019. Nobody remembers how.',
        '10. Push the tag. <<must',
        '    - Wait for the build, about',
        '      15. minutes.',
        '      2. This line is text of the bullet above it.',
        '11. Announce it.',
      ].join('\n'),
    );
    // One numbered list of three steps, kept whole: the wrapped lines are text of their items.
    expect(steps.move).toEqual([]);
    expect(steps.stay).toHaveLength(7);

    const interrupts = split(['## Notes', '', 'Some background that moves.', '1. Run the linter. <<must', '2. Then the tests.'].join('\n'));
    expect(interrupts.stay).toEqual(['1. Run the linter.', '2. Then the tests.']);
    expect(interrupts.move).toEqual(['Some background that moves.']);

    const afterBlank = split(['## Notes', '', 'Some background that moves.', '', '7. Run the linter. <<must', '8. Then the tests.'].join('\n'));
    expect(afterBlank.stay).toEqual(['7. Run the linter.', '8. Then the tests.']);

    // A bullet can interrupt a paragraph. A number other than 1 cannot, in the text of a bullet or a step.
    const nested = split(['## Notes', '', 'Background.', '- Keep this. <<must', '  3. Not a list: text of the bullet.', '', '1. One', '   3. Text of step one, not a nested list', '2. Two <<must'].join('\n'));
    expect(nested.stay).toEqual(['- Keep this.', '  3. Not a list: text of the bullet.', '', '1. One', '   3. Text of step one, not a nested list', '2. Two']);
    expect(nested.move).toEqual(['Background.']);
  });

  it('stays linear on many wrapped lines that start with a number, in a paragraph and under a deep list', () => {
    const wrapped = Array.from({ length: 40_000 }, (_, n) => `${2000 + (n % 30)}. and so on`);
    const paragraph = timed(4000, () => split(['## Notes', '', 'Keep this. <<must', ...wrapped].join('\n')));
    expect(paragraph.stay).toHaveLength(40_001);
    // 600 nested bullets, then lines left of them all: each is a list item that starts a list.
    const nest = Array.from({ length: 600 }, (_, n) => `${' '.repeat(n * 2)}- level ${n}`);
    const deep = timed(4000, () => split(['## Notes', '', ...nest, ...wrapped.slice(0, 20_000), 'Keep this. <<must'].join('\n')));
    expect(deep.lines).toHaveLength(600 + 20_000 + 1);
    // The same lines indented as far as the text of the innermost bullet: text of that bullet.
    const under = wrapped.slice(0, 4_000).map((line) => `${' '.repeat(1200)}${line}`);
    expect(timed(4000, () => itemStartLines([...nest, ...under]))).toHaveLength(600);
  });

  it('stays linear on paragraphs under a deep list, whatever their indent', () => {
    // Which open item a paragraph is in is looked up among the open items, by halving. Here: 3,000
    // nested steps with the widest marker, a blank line between them (a step four columns in,
    // directly under text, would be more of that text), then paragraphs with a wrapped number at
    // an indent that every step but the last few stays open under; and a nest that is built again
    // before each paragraph that closes it.
    const wide = (depth: number): string[] => Array.from({ length: depth }, (_, n) => [`${' '.repeat(n)}123456789.    step`, '']).flat();
    const inside = Array.from({ length: 2_000 }, (_, n) => [`${' '.repeat(2990)}Text ${n} from`, `${' '.repeat(2990)}2019. More.`, '']).flat();
    expect(timed(6000, () => itemStartLines([...wide(3000), ...inside]))).toHaveLength(3000);
    const rebuilt = Array.from({ length: 300 }, (_, n) => [...wide(300), `Text ${n} from`, '2019. More.', '']).flat();
    expect(timed(6000, () => itemStartLines(rebuilt))).toHaveLength(300 * 300);
  });

  it('stays linear on lines that look like a list item far left of a deep list', () => {
    // A bullet four columns in, under the text of a deeper item, is more of that text. The block
    // it stands in is looked up among the open items, and none of them is closed by it.
    const nest = ['1.   step', ...Array.from({ length: 3_000 }, (_, n) => `${' '.repeat(5 + 2 * n)}- item`)];
    const lazy = Array.from({ length: 40_000 }, () => '    - more text');
    expect(timed(6000, () => itemStartLines([...nest, ...lazy]))).toHaveLength(3_001);
    // The same under a paragraph in the innermost item.
    const under = [`${' '.repeat(6_010)}Text`, ...lazy];
    expect(timed(6000, () => itemStartLines([...nest, '', ...under]))).toHaveLength(3_001);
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
  it('reads the target of a pointer, and of nothing else', () => {
    expect(pointerTarget('For details, see [Docs/setup.md](../Docs/setup.md).')).toBe('../Docs/setup.md');
    expect(pointerTarget('Background for "Setup": [Docs/setup.md](Docs/setup.md). Read it when a command above fails or you need an option that is not shown here.')).toBe('Docs/setup.md');
    expect(
      pointerTarget('  Background and examples for "See [x](y.md). Read it when ": [docs/ai/a-2.md](../../docs/ai/a-2.md). It also holds rules that are not repeated here, so read it before you work on this area.'),
    ).toBe('../../docs/ai/a-2.md');
    expect(pointerTarget('See [the guide](docs/guide.md). Read it when you can.')).toBeUndefined();
    expect(pointerTarget('Read the tests first.')).toBeUndefined();
  });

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

  // Review of #628: a nested rule must not stand alone, indented four spaces under nothing, which
  // Markdown renders as code. A rule always stays, so its volatile parent line stays above it.
  it('keeps a volatile list item as the parent line of a rule nested under it', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const result = split(
      [
        '## Status',
        '',
        '- Current task: wire up the cache',
        '    - You must never commit to main. <<must_not',
        '        - Not even a typo fix.',
        '    - Half of it is done.',
        '- Current task: was the login page',
        '- Always rebase first. <<must',
      ].join('\n'),
      volatile,
    );
    expect(result.stay).toEqual([
      '- Current task: wire up the cache',
      '    - You must never commit to main.',
      '        - Not even a typo fix.',
      '- Always rebase first.',
    ]);
    // The parent is on both sides: it is the context of what moves from under it too.
    expect(result.move).toEqual(['- Current task: wire up the cache', '    - Half of it is done.', '- Current task: was the login page']);
    expect(result.keptDirectives).toBe(2);
    expect(result.movedDirectives).toBe(0);
  });

  it('moves a volatile sub-heading and lead-in, which no rule needs in place', () => {
    const volatile = (line: string): boolean => /Current task:/.test(line);
    const result = split(
      ['## Status', '', '#### Current task: the cache', '', 'Never push to main. <<must_not', '', 'Current task: do these:', '- Always rebase first. <<must'].join('\n'),
      volatile,
    );
    expect(result.stay).toEqual(['Never push to main.', '', '- Always rebase first.']);
    expect(result.move).toEqual(['#### Current task: the cache', '', 'Current task: do these:']);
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

  // The classifier reads a table cell as a label, so a rule in one is no directive to it. Such a
  // row used to move with its table, under a pointer that said the new file holds rules. A rule
  // never moves: the row stays, and it keeps its table.
  describe('a table row that reads as a rule', () => {
    const rule = (line: string): DirectiveKind | null => (/must not|never/i.test(line) ? 'must_not' : null);

    it('keeps its table whole, and the text around the table still moves', () => {
      const result = split(
        [
          '## Jobs',
          '',
          'The jobs run on the build host.',
          '',
          '| Job | Note |',
          '| --- | --- |',
          '| a | Fast. |',
          '| b | You must not run this in CI. |',
          '',
          'The host is restarted each night.',
        ].join('\n'),
        undefined,
        rule,
      );
      expect(result.stay).toEqual(['| Job | Note |', '| --- | --- |', '| a | Fast. |', '| b | You must not run this in CI. |']);
      expect(result.move).toEqual(['The jobs run on the build host.', '', 'The host is restarted each night.']);
      expect(result.movedDirectives).toBe(0);
      expect(result.keptDirectives).toBe(1);
      expect([...result.keptKinds]).toEqual(['must_not']);
      expect(result.moved).toEqual({ prose: true, code: false, table: false, topics: [] });
      expect(result.lines.filter((l) => l.text.startsWith('|')).map((l) => [l.fate, l.directive])).toEqual([
        ['stay', undefined],
        ['stay', undefined],
        ['stay', undefined],
        ['stay', 'must_not'],
      ]);
    });

    it('leaves nothing to move when the section is such a table', () => {
      const rows = Array.from({ length: 700 }, (_, n) => `| Never close batch ${n + 1} before its audit line is written. |`);
      const result = timed(2000, () => split(['## B', '', '| Rule |', '| --- |', ...rows].join('\n'), undefined, rule));
      expect(result.move).toEqual([]);
      expect(result.stay).toEqual(['| Rule |', '| --- |', ...rows]);
      expect(result.movedCharacters).toBe(0);
      expect([result.keptDirectives, result.movedDirectives]).toEqual([700, 0]);
    });

    it('keeps the line that introduces the table with it', () => {
      const result = split(
        ['## Jobs', '', 'Some background.', '', 'The jobs:', '', '| Job | Note |', '| --- | --- |', '| b | Never run this in CI. |'].join('\n'),
        undefined,
        rule,
      );
      expect(result.stay).toEqual(['The jobs:', '', '| Job | Note |', '| --- | --- |', '| b | Never run this in CI. |']);
      expect(result.move).toEqual(['Some background.']);
    });

    it('counts a row once, whether a command or a rule is read on it', () => {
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
      expect(result.move).toEqual([]);
      expect(result.stay.length).toBe(5);
      expect([result.keptDirectives, result.movedDirectives]).toEqual([2, 0]);
      expect([...result.keptKinds].sort()).toEqual(['command', 'must_not']);
    });

    it('keeps the table of that row only: another table of the section still moves', () => {
      const result = split(
        [
          '## Jobs',
          '',
          '| Job | Note |',
          '| --- | --- |',
          '| b | Never run this in CI. |',
          '',
          'The hosts:',
          '',
          '| Host | Note |',
          '| --- | --- |',
          '| north | Has the fast disks. |',
        ].join('\n'),
        undefined,
        rule,
      );
      expect(result.stay).toEqual(['| Job | Note |', '| --- | --- |', '| b | Never run this in CI. |']);
      expect(result.move).toEqual(['The hosts:', '', '| Host | Note |', '| --- | --- |', '| north | Has the fast disks. |']);
      expect(result.moved.table).toBe(true);
    });

    it('moves a table whose rows only describe, as before', () => {
      const result = split(['## Jobs', '', '| Job | Note |', '| --- | --- |', '| a | Fast. |', '| b | Runs the slow tests. |'].join('\n'), undefined, rule);
      expect(result.stay).toEqual([]);
      expect(result.move.length).toBe(4);
      expect(result.moved.table).toBe(true);
      expect([result.keptDirectives, result.movedDirectives]).toEqual([0, 0]);
    });

    it('still keeps a command row on its own when no row of the table reads as a rule', () => {
      const result = split(
        ['## Jobs', '', '| Job | Note |', '| --- | --- |', '| a | Fast. |', '| `pnpm c` | Runs the checks. | <<command'].join('\n'),
        undefined,
        rule,
      );
      expect(result.stay).toEqual(['| Job | Note |', '| --- | --- |', '| `pnpm c` | Runs the checks. |']);
      expect(result.move).toEqual(['| Job | Note |', '| --- | --- |', '| a | Fast. |']);
    });

    it('lets a volatile row leave the table, unless that row is the rule', () => {
      const volatile = (line: string): boolean => /Current branch/.test(line);
      const result = split(
        [
          '## Jobs',
          '',
          '| Job | Note |',
          '| --- | --- |',
          '| a | Current branch: feat/cache |',
          '| b | Never run this in CI. |',
          '| c | Never run this while Current branch: feat/cache is open. |',
        ].join('\n'),
        volatile,
        rule,
      );
      expect(result.stay).toEqual([
        '| Job | Note |',
        '| --- | --- |',
        '| b | Never run this in CI. |',
        '| c | Never run this while Current branch: feat/cache is open. |',
      ]);
      expect(result.move).toEqual(['| Job | Note |', '| --- | --- |', '| a | Current branch: feat/cache |']);
      expect([result.keptDirectives, result.movedDirectives]).toEqual([2, 0]);
    });

    it('keeps the table whole in a file with Windows line endings', () => {
      const lines = ['## Jobs', '', '| Job | Note |', '| --- | --- |', '| a | Fast. |', '| b | Never run this in CI. |'].map((l) => `${l}\r`);
      const result = splitSection({ lines, startLine: 1, directiveLines: new Map(), ruleInRow: rule });
      expect(result.move).toEqual([]);
      expect(result.stay.length).toBe(4);
      expect(result.lines.map((l) => l.text)).toEqual(['| Job | Note |', '| --- | --- |', '| a | Fast. |', '| b | Never run this in CI. |']);
    });

    it('keeps each line by itself where the delimiter row does not match the header', () => {
      // Four cells under a header of two: no table to Markdown, so the lines are text.
      const result = split(
        ['## Jobs', '', '| Job | Note |', '| --- | --- | --- | --- |', '| a | Fast. |', '| b | Never run this in CI. |'].join('\n'),
        undefined,
        rule,
      );
      expect(result.stay).toEqual(['| Job | Note |', '| --- | --- | --- | --- |', '| b | Never run this in CI. |']);
      expect(result.move).toEqual(['| Job | Note |', '| --- | --- | --- | --- |', '| a | Fast. |']);
    });

    it('keeps such a line by itself where Markdown renders no table', () => {
      // No delimiter row: three lines of text that start with a pipe.
      const result = split(['## Jobs', '', '| a | Fast. |', '| b | Never run this in CI. |', '| c | Slow. |'].join('\n'), undefined, rule);
      expect(result.stay).toEqual(['| b | Never run this in CI. |']);
      expect(result.move).toEqual(['| a | Fast. |', '| c | Slow. |']);
      expect([result.keptDirectives, result.movedDirectives]).toEqual([1, 0]);
    });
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

/**
 * Splits `markdown` with its sentences marked: `⟨kind⟩` stands before a sentence that is a directive
 * of that kind and `⟨⟩` before any other sentence. The marks are taken off before the split. A
 * sentence ends where the next one starts, or with its paragraph or list item.
 */
function splitMarked(markdown: string, keep: KeepUnit = 'sentences', mustMove?: (line: string) => boolean): SectionSplit {
  return splitSection(markedInput(markdown, keep, mustMove));
}

function markedInput(markdown: string, keep: KeepUnit = 'sentences', mustMove?: (line: string) => boolean): SectionSplitInput {
  const directiveLines = new Map<number, DirectiveKind>();
  const starts: Array<{ line: number; column: number; lineStart: boolean; kind?: DirectiveKind }> = [];
  const lines = markdown.split('\n').map((raw, i) => {
    let line = '';
    let at = 0;
    // Whether text stands before the mark on its line. Kept as a flag: a line of 40,000 marks is
    // not trimmed again for each of them.
    let text = false;
    for (const mark of raw.matchAll(/⟨(\w*)⟩/g)) {
      const piece = raw.slice(at, mark.index);
      line += piece;
      text ||= piece.trim() !== '';
      at = mark.index + mark[0].length;
      const kind = mark[1] === '' ? undefined : (mark[1] as DirectiveKind);
      starts.push({ line: i + 1, column: line.length, lineStart: !text, kind });
      if (kind && !directiveLines.has(i + 1)) directiveLines.set(i + 1, kind);
    }
    return line + raw.slice(at);
  });
  // For each line, the last line of its paragraph or list item: up to a blank line or the next
  // list marker. Worked out from the end, so that a long paragraph is read once. A number of four
  // digits is a year on a wrapped line here, not a step.
  const lastOf: number[] = new Array<number>(lines.length + 2).fill(0);
  for (let n = lines.length; n >= 1; n--) {
    const below = lines[n];
    const ends = below === undefined || below.trim() === '' || /^\s*(?:[-*+]|\d{1,3}[.)])\s/.test(below);
    lastOf[n] = ends ? n : lastOf[n + 1]!;
  }
  const sentences = new Map<number, SplitSentence[]>();
  starts.forEach((start, k) => {
    const last = lastOf[start.line]!;
    const next = starts[k + 1];
    const endLine = next && next.line <= last ? (next.lineStart ? next.line - 1 : next.line) : last;
    const list = sentences.get(start.line) ?? [];
    list.push({ startColumn: start.column, endLine, ...(start.kind ? { directive: start.kind } : {}) });
    sentences.set(start.line, list);
  });
  return { lines, startLine: 1, directiveLines, mustMove, keep, sentences };
}

describe('splitSection with keep: sentences (#622)', () => {
  it('keeps the directive sentences of a paragraph and moves its other sentences, never cutting one', () => {
    const result = splitMarked(
      [
        '## Testing',
        '',
        '⟨⟩The suite takes about a minute. ⟨sequence⟩Run the tests before handing off,',
        'and say what passed. ⟨⟩Coverage is written to coverage/, and',
        'the report is kept for a week.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['Run the tests before handing off,', 'and say what passed.']);
    expect(result.move).toEqual(['The suite takes about a minute.', 'Coverage is written to coverage/, and', 'the report is kept for a week.']);
    // A line that is cut is listed once for each part, with the text written to that side.
    expect(result.lines).toEqual([
      { line: 3, text: 'The suite takes about a minute.', fate: 'move' },
      { line: 3, text: 'Run the tests before handing off,', fate: 'stay', directive: 'sequence' },
      { line: 4, text: 'and say what passed.', fate: 'stay' },
      { line: 4, text: 'Coverage is written to coverage/, and', fate: 'move' },
      { line: 5, text: 'the report is kept for a week.', fate: 'move' },
    ]);
    expect(result.keptDirectives).toBe(1);
    expect(result.movedDirectives).toBe(0);
    expect(result.movedCharacters).toBe(
      'The suite takes about a minute.'.length + 'Coverage is written to coverage/, and'.length + 'the report is kept for a week.'.length + 3,
    );
    expect(result.moved.prose).toBe(true);
  });

  it('keeps the paragraph whole with keep: blocks, whatever sentences it is given', () => {
    const result = splitMarked(['## Testing', '', '⟨⟩It takes a minute. ⟨must⟩Run the tests.'].join('\n'), 'blocks');
    expect(result.stay).toEqual(['It takes a minute. Run the tests.']);
    expect(result.move).toEqual([]);
  });

  it('keeps directive sentences that follow each other as one piece of the text', () => {
    const result = splitMarked(
      ['## Rules', '', '⟨⟩Some background. ⟨must⟩Run the linter. ⟨must_not⟩Never skip it.', '⟨⟩Linting is fast. ⟨must⟩Run the tests too.'].join('\n'),
    );
    expect(result.stay).toEqual(['Run the linter. Never skip it.', 'Run the tests too.']);
    expect(result.move).toEqual(['Some background.', 'Linting is fast.']);
    // One directive for each line one starts on, as for a block that stays whole.
    expect(result.keptDirectives).toBe(2);
  });

  it('gives each side of a list item its marker, and later lines the indentation of the item', () => {
    const result = splitMarked(
      [
        '## Conventions',
        '',
        '- ⟨⟩**Money:** Amounts are whole numbers. ⟨must_not⟩Do not use floating',
        '  point for an amount. ⟨⟩A rounding error once held up',
        '  a close.',
        '1. ⟨⟩Steps are numbered. ⟨must⟩Run step one.',
        '- [ ] ⟨must⟩Tick this off. ⟨⟩A task is ticked.',
        '  - ⟨⟩Nested background. ⟨must_not⟩Never nest deeper.',
      ].join('\n'),
    );
    expect(result.stay).toEqual([
      '- **Money:** Do not use floating',
      '  point for an amount.',
      '1. Run step one.',
      '- [ ] Tick this off.',
      '  - Never nest deeper.',
    ]);
    expect(result.move).toEqual([
      '- **Money:** Amounts are whole numbers.',
      '  A rounding error once held up',
      '  a close.',
      '1. Steps are numbered.',
      '- [ ] A task is ticked.',
      '  - Nested background.',
    ]);
  });

  it('keeps a bold label on each side, so a rule keeps its subject', () => {
    const result = splitMarked(
      [
        '## Conventions',
        '',
        '- **Money:** ⟨⟩Amounts are whole numbers. ⟨must_not⟩Do not use floating',
        '  point for an amount. ⟨⟩A rounding error once held up',
        '  a close.',
        '- **Errors**: ⟨must⟩Throw a typed error. ⟨⟩The HTTP layer maps it.',
        '1. __Logging:__ ⟨⟩Logs are structured, and',
        '   indexed. ⟨must_not⟩Never log a card number.',
        '',
        '**Time：** ⟨⟩Times are stored in UTC. **⟨must⟩Always convert at the edge.**',
      ].join('\n'),
    );
    expect(result.stay).toEqual([
      '- **Money:** Do not use floating',
      '  point for an amount.',
      '- **Errors**: Throw a typed error.',
      '1. __Logging:__ Never log a card number.',
      '',
      '**Time：** **Always convert at the edge.**',
    ]);
    expect(result.move).toEqual([
      '- **Money:** Amounts are whole numbers.',
      '  A rounding error once held up',
      '  a close.',
      '- **Errors**: The HTTP layer maps it.',
      '1. __Logging:__ Logs are structured, and',
      '   indexed.',
      '',
      '**Time：** Times are stored in UTC.',
    ]);
    expect(result.lines.slice(0, 3)).toEqual([
      { line: 3, text: '- **Money:** Amounts are whole numbers.', fate: 'move' },
      { line: 3, text: '- **Money:** Do not use floating', fate: 'stay', directive: 'must_not' },
      { line: 4, text: '  point for an amount.', fate: 'stay' },
    ]);
    // The copy of a label on the moved side does not count as text that leaves the file.
    const moved = result.move.filter((line) => line !== '').join('\n').length + 1;
    const labels = '**Money:** '.length + '**Errors**: '.length + '__Logging:__ '.length + '**Time：** '.length;
    expect(result.movedCharacters).toBe(moved - labels);
  });

  it('reads a label the sentences mark as a sentence of its own, and one a sentence starts inside', () => {
    // The label is marked as a sentence: it is still a label, and the sentence after it the first.
    const own = splitMarked(['## Rules', '', '- ⟨⟩**Money:** ⟨must_not⟩Do not use floats. ⟨⟩Floats were tried.'].join('\n'));
    expect(own.stay).toEqual(['- **Money:** Do not use floats.']);
    expect(own.move).toEqual(['- **Money:** Floats were tried.']);
    // The first sentence is marked from the start of the label.
    const inside = splitMarked(['## Rules', '', '⟨⟩**Money:** Amounts are whole. ⟨must_not⟩Do not use floats.'].join('\n'));
    expect(inside.stay).toEqual(['**Money:** Do not use floats.']);
    expect(inside.move).toEqual(['**Money:** Amounts are whole.']);
    // A label that is a directive sentence keeps the block's rule on the kept side.
    const rule = splitMarked(['## Rules', '', '- ⟨must_not⟩**Never:** push to main. ⟨⟩A push was tried.'].join('\n'));
    expect(rule.stay).toEqual(['- **Never:** push to main.']);
    expect(rule.move).toEqual(['- **Never:** A push was tried.']);
  });

  it('takes only a bold label with a colon, at the start, with text after it on its line', () => {
    const cases: Array<[string, string]> = [
      // Bold in the middle of the first sentence is emphasis.
      ['- ⟨⟩Use **care:** here. ⟨must⟩Run the tests.', '- Run the tests.'],
      // Bold without a colon is emphasis.
      ['- ⟨⟩**Money** matters. ⟨must⟩Run the tests.', '- Run the tests.'],
      // Not bold.
      ['- ⟨⟩Money: it matters. ⟨must⟩Run the tests.', '- Run the tests.'],
      // Italic.
      ['- ⟨⟩*Money:* it matters. ⟨must⟩Run the tests.', '- Run the tests.'],
    ];
    for (const [line, stays] of cases) {
      expect(splitMarked(['## Rules', '', line].join('\n')).stay).toEqual([stays]);
    }
    // A label alone on its line goes with the first sentence, as before.
    const alone = splitMarked(['## Rules', '', '⟨⟩**Money:**', 'Amounts are whole. ⟨must_not⟩Do not use floats.'].join('\n'));
    expect(alone.stay).toEqual(['Do not use floats.']);
    expect(alone.move).toEqual(['**Money:**', 'Amounts are whole.']);
  });

  it('reads a long line that only starts like a label in linear time', () => {
    for (const first of [`**${'a'.repeat(200_000)}`, `**${'a:'.repeat(100_000)}`, `**ab**${' '.repeat(200_000)}`, `**ab:**${'\t'.repeat(200_000)}`, `${'**ab:** '.repeat(50_000)}`]) {
      const input = markedInput(['## Rules', '', `⟨⟩${first} x. ⟨must⟩Run the tests.`].join('\n'));
      const result = timed(2_000, () => splitSection(input));
      expect(result.stay.length).toBeGreaterThan(0);
    }
  });

  it('does not cut a sentence at a wrapped line that starts with a number', () => {
    const result = splitMarked(
      [
        '## Build',
        '',
        '⟨must⟩Always use the build script. ⟨⟩Mr. Jones wrote it in',
        '2019. ⟨⟩It was slow back then.',
        '',
        '- ⟨⟩The cache is from',
        '  2021. ⟨must_not⟩Never clear it by hand.',
      ].join('\n'),
    );
    expect(result.stay).toEqual(['Always use the build script.', '', '- Never clear it by hand.']);
    expect(result.move).toEqual(['Mr. Jones wrote it in', '2019. It was slow back then.', '', '- The cache is from', '  2021.']);
  });

  it('keeps a paragraph whole when a cut would put a block marker at the start of a line', () => {
    // Each of these sentences would open a line of its side with a mark that Markdown reads as a
    // heading, a quotation, a list item or a table.
    for (const second of ['# is the count.', '> 5 means large.', '- is the flag for it.', '+ is allowed.', '2. is the next step.', '3) is the last.', '| is the pipe.']) {
      const line = `⟨must⟩Count the items first. ⟨⟩${second} ⟨must⟩Report the count.`;
      const result = splitMarked(['## Rules', '', line].join('\n'));
      expect(result.stay).toEqual([line.replace(/⟨\w*⟩/g, '')]);
      expect(result.move).toEqual([]);
    }
    // A mark with no space after it is text.
    const text = splitMarked(['## Rules', '', '⟨must⟩Count the items first. ⟨⟩#1 is the largest. ⟨⟩-1 means none.'].join('\n'));
    expect(text.stay).toEqual(['Count the items first.']);
    expect(text.move).toEqual(['#1 is the largest. -1 means none.']);
  });

  // Review of #630: a rule without the sentence that limits it reads as a wider rule.
  it('keeps the sentences after a kept rule that limit or extend it', () => {
    const result = splitMarked(
      [
        '## Git',
        '',
        '⟨must_not⟩Never push to main. ⟨⟩The one exception is a hotfix that the release owner approved. ⟨⟩Hotfixes are rare.',
        '',
        '⟨should⟩Prefer rebase over merge. ⟨⟩However, for release branches a merge commit is what the audit reads. ⟨⟩The audit is yearly.',
        '',
        '- ⟨must_not⟩Do not use force push. ⟨⟩Unless the branch is yours',
        '  and nobody else has pulled it. ⟨⟩It also has to be unprotected. ⟨⟩Force pushes were common once.',
        '- **Money:** ⟨must_not⟩Never use floats for money. ⟨⟩This also applies to tax rates. ⟨⟩Rates come from a table.',
      ].join('\n'),
    );
    expect(result.stay).toEqual([
      'Never push to main. The one exception is a hotfix that the release owner approved.',
      '',
      'Prefer rebase over merge. However, for release branches a merge commit is what the audit reads.',
      '',
      '- Do not use force push. Unless the branch is yours',
      '  and nobody else has pulled it. It also has to be unprotected.',
      '- **Money:** Never use floats for money. This also applies to tax rates.',
    ]);
    expect(result.move).toEqual(['Hotfixes are rare.', '', 'The audit is yearly.', '', '- Force pushes were common once.', '- **Money:** Rates come from a table.']);
    // Only the rules are counted as directives.
    expect(result.keptDirectives).toBe(4);
    expect(result.lines.filter((l) => l.line === 3)).toEqual([
      { line: 3, text: 'Never push to main. The one exception is a hotfix that the release owner approved.', fate: 'stay', directive: 'must_not' },
      { line: 3, text: 'Hotfixes are rare.', fate: 'move' },
    ]);
  });

  it('knows such a sentence by its first word, in any case, after emphasis or a label, or by what it says', () => {
    const openers = ['This', 'That', 'These', 'It', 'However,', 'But', 'Unless', 'Except', 'Otherwise', 'Also', 'Instead', 'Only'];
    for (const opener of openers) {
      for (const written of [opener, opener.toLowerCase(), opener.toUpperCase(), `*${opener}*`, `**${opener}**`, `"${opener}"`, `**Note:** ${opener}`]) {
        const scope = `${written} holds for the generated files.`;
        const result = splitMarked(['## Rules', '', `⟨must⟩Run the linter. ⟨⟩${scope} ⟨⟩Linting takes a minute.`].join('\n'));
        expect(result.stay, written).toEqual([`Run the linter. ${scope}`]);
        expect(result.move, written).toEqual(['Linting takes a minute.']);
      }
    }
    for (const scope of ['A hotfix is the only exception.', 'A hotfix is THE ONE\nexception, and it is rare.', 'And this also applies to the tax tables.', "It's fine on a branch of your own."]) {
      const result = splitMarked(['## Rules', '', `⟨must_not⟩Never push to main. ⟨⟩${scope} ⟨⟩The branch is protected.`].join('\n'));
      expect(result.move, scope).toEqual(['The branch is protected.']);
    }
  });

  it('moves a sentence that only looks like one, or does not follow a kept sentence', () => {
    for (const other of ['Items are counted nightly.', 'Its history is long.', 'Thatcher wrote it.', 'Onlyoffice opens the report.', 'Alsop reviewed it.', 'There is one exception handler.', 'Butter is not involved.']) {
      const result = splitMarked(['## Rules', '', `⟨must⟩Run the linter. ⟨⟩${other} ⟨must⟩Run the tests.`].join('\n'));
      expect(result.move, other).toEqual([other]);
    }
    // After a sentence that moves, "However" answers that sentence, not the rule.
    const after = splitMarked(['## Rules', '', '⟨⟩It is slow. ⟨must⟩Run the linter. ⟨⟩Linting took a minute. ⟨⟩However, that was before the cache.'].join('\n'));
    expect(after.stay).toEqual(['Run the linter.']);
    expect(after.move).toEqual(['It is slow.', 'Linting took a minute. However, that was before the cache.']);
    // When every sentence stays, the paragraph is not split.
    const whole = splitMarked(['## Rules', '', '⟨must⟩Run the linter. ⟨⟩It also formats.', '', '⟨⟩Background.'].join('\n'));
    expect(whole.stay).toEqual(['Run the linter. It also formats.']);
    expect(whole.lines[0]).toEqual({ line: 3, text: 'Run the linter. It also formats.', fate: 'stay', directive: 'must' });
  });

  it('reads the words of 40,000 sentences that each follow a rule in linear time', () => {
    const body = '⟨must⟩Run it. ⟨⟩However, not here. '.repeat(20_000) + '⟨⟩Background.';
    const input = markedInput(['## Rules', '', body].join('\n'));
    const result = timed(4000, () => splitSection(input));
    expect(result.move).toEqual(['Background.']);
    // One long sentence that starts like a label and never ends.
    const long = markedInput(['## Rules', '', `⟨must⟩Run it. ⟨⟩**${'a '.repeat(200_000)} ⟨⟩Background.`].join('\n'));
    timed(4000, () => splitSection(long));
  });

  it('keeps what is nested under a list item with the sentences of it that stay', () => {
    const result = splitMarked(
      ['## Rules', '', '- ⟨⟩This matters. ⟨must_not⟩Never push to main.', '  - Not even a typo fix.', '- ⟨⟩Another note.'].join('\n'),
    );
    expect(result.stay).toEqual(['- Never push to main.', '  - Not even a typo fix.']);
    expect(result.move).toEqual(['- This matters.', '- Another note.']);
  });

  it('cuts before the marks that open a sentence, and keeps a paragraph whole when a cut would tear them', () => {
    const whole = '**Never retry a payment. The provider may have charged the card.**';
    const torn = splitMarked(['## Rules', '', `**⟨must_not⟩Never retry a payment. ⟨⟩The provider may have charged the card.**`].join('\n'));
    expect(torn.stay).toEqual([whole]);
    expect(torn.move).toEqual([]);

    const clean = splitMarked(['## Rules', '', '⟨⟩It is slow. **⟨must_not⟩Never retry a payment.** ⟨⟩See [the notes](notes.md) (they are short).'].join('\n'));
    expect(clean.stay).toEqual(['**Never retry a payment.**']);
    expect(clean.move).toEqual(['It is slow.', 'See [the notes](notes.md) (they are short).']);

    for (const paragraph of [
      '⟨⟩He said "wait. ⟨must⟩Run it." ⟨⟩Then he left.',
      '⟨⟩See `the. ⟨must⟩Run it` now. ⟨⟩Then stop.',
      '⟨⟩See [the. ⟨must⟩Run it](x.md) now. ⟨⟩Then stop.',
      '⟨⟩A <b>note. ⟨must⟩Run it.</b> ⟨⟩Then stop.',
      '⟨⟩A _note. ⟨must⟩Run it._ ⟨⟩Then stop.',
    ]) {
      const result = splitMarked(['## Rules', '', paragraph].join('\n'));
      expect(result.move).toEqual([]);
    }
    // An underscore inside a name is no emphasis.
    const named = splitMarked(['## Rules', '', '⟨⟩The flag is max_old. ⟨must⟩Set max_new too.'].join('\n'));
    expect(named.stay).toEqual(['Set max_new too.']);
  });

  it('keeps a lead-in with the list it introduces', () => {
    const kept = splitMarked(
      ['## Before you finish', '', '⟨⟩CI runs the same set. ⟨must⟩Always do these before you hand off:', '- lint', '- typecheck'].join('\n'),
    );
    expect(kept.stay).toEqual(['Always do these before you hand off:', '- lint', '- typecheck']);
    expect(kept.move).toEqual(['CI runs the same set.']);

    // The sentence that introduces the list would move away from it: the paragraph stays whole.
    const whole = splitMarked(['## Notes', '', '⟨must_not⟩Never break v1. ⟨⟩These are the versions:', '- v1', '- v2'].join('\n'));
    expect(whole.stay).toEqual(['Never break v1. These are the versions:', '- v1', '- v2']);
    expect(whole.move).toEqual([]);
  });

  it('keeps a paragraph whole when it cannot be split safely', () => {
    const cases: string[][] = [
      // One sentence, or only directives.
      ['⟨must⟩Run the tests.'],
      ['⟨must⟩Run the tests. ⟨must_not⟩Never skip them.'],
      // Quoted text: each line carries its own mark.
      ['> ⟨⟩It is slow. ⟨must⟩Run the tests.'],
      // A line that lists a command is not a sentence.
      ['- `pnpm test`: ⟨⟩it is slow. ⟨must⟩Run it. <<command'],
      // The first sentence starts after the first line.
      ['A line no sentence starts on,', '⟨⟩and then one. ⟨must⟩Run the tests.'],
    ];
    for (const body of cases) {
      const command = body.some((line) => line.endsWith(' <<command'));
      const text = body.map((line) => line.replace(' <<command', ''));
      const result = splitMarked(['## Rules', '', ...text].join('\n'));
      // The mark for a command stands in for the classifier's own entry on that line.
      if (command) continue;
      expect(result.move).toEqual([]);
    }
  });

  it('keeps a paragraph whole when a sentence runs past it, when it lists a command, and when it is a pointer', () => {
    const lines = ['## Rules', '', 'It is slow. Run the tests', 'now.', '', 'Another paragraph.'];
    const past = splitSection({
      lines,
      startLine: 1,
      directiveLines: new Map([[3, 'must']]),
      keep: 'sentences',
      // The second sentence is said to end in the next paragraph.
      sentences: new Map([[3, [{ startColumn: 0, endLine: 3 }, { startColumn: 12, endLine: 6, directive: 'must' }]]]),
    });
    expect(past.stay).toEqual(['It is slow. Run the tests', 'now.']);

    const command = splitSection({
      lines: ['## Commands', '', '- `pnpm test` is slow. Run it anyway.'],
      startLine: 1,
      directiveLines: new Map([[3, 'command']]),
      keep: 'sentences',
      sentences: new Map([[3, [{ startColumn: 2, endLine: 3 }, { startColumn: 24, endLine: 3, directive: 'must' }]]]),
    });
    expect(command.stay).toEqual(['- `pnpm test` is slow. Run it anyway.']);

    const pointer = 'Background for "Rules": [Docs/rules.md](Docs/rules.md). Read it when your task touches this area.';
    const kept = splitSection({
      lines: ['## Rules', '', pointer],
      startLine: 1,
      directiveLines: new Map(),
      keep: 'sentences',
      sentences: new Map([[3, [{ startColumn: 0, endLine: 3 }, { startColumn: 57, endLine: 3, directive: 'must' }]]]),
    });
    expect(kept.stay).toEqual([pointer]);
    expect(kept.move).toEqual([]);
  });

  it('keeps a paragraph whole when one of its directives is no sentence of its own', () => {
    // Line 4 holds a directive, and no sentence that starts there is marked as one.
    const input = markedInput(['## Rules', '', '⟨⟩It is slow. ⟨must⟩Run the tests', 'first. ⟨⟩Never skip them, they said.'].join('\n'));
    const directiveLines = new Map(input.directiveLines);
    directiveLines.set(4, 'must_not');
    const result = splitSection({ ...input, directiveLines });
    expect(result.stay).toEqual(['It is slow. Run the tests', 'first. Never skip them, they said.']);
    expect(result.move).toEqual([]);
    expect(result.keptDirectives).toBe(2);
  });

  it('moves a volatile sentence that stands beside a rule', () => {
    const volatile = (line: string): boolean => /Current Branch:/.test(line);
    const marked = ['## Status', '', '⟨⟩Current Branch: feat/x is where this lives. ⟨must_not⟩Never push it without a review.'].join('\n');
    const sentences = splitMarked(marked, 'sentences', volatile);
    expect(sentences.stay).toEqual(['Never push it without a review.']);
    expect(sentences.move).toEqual(['Current Branch: feat/x is where this lives.']);
    // With whole blocks, the rule keeps the volatile sentence in the file.
    const blocks = splitMarked(marked, 'blocks', volatile);
    expect(blocks.stay).toEqual(['Current Branch: feat/x is where this lives. Never push it without a review.']);
  });

  it('stays linear on a paragraph of 40,000 sentences', () => {
    const lines: string[] = [];
    for (let i = 0; i < 20_000; i++) lines.push(`⟨⟩Note ${i} is here. ⟨must⟩Do thing ${i}.`);
    const input = markedInput(['## Long', '', ...lines].join('\n'));
    const result = timed(5_000, () => splitSection(input));
    expect(result.stay.length).toBe(20_000);
    expect(result.move.length).toBe(20_000);
    expect(result.keptDirectives).toBe(20_000);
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
