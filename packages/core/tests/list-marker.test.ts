/**
 * #622: where a line that starts with a list marker starts a list item. Three readers answer that
 * question: the sentence layer, the directive classifier (through the sentence layer) and the
 * section splitter of `context optimize`. This holds all three against one reference reading.
 *
 * The reference is what commonmark.js 0.31 and markdown-it 14 (CommonMark preset) both read, taken
 * once and written down here: no parser is a dependency of this package. A case on which the two
 * disagreed would not be listed; none did.
 */

import { describe, expect, it } from 'vitest';
import { extractDirectives } from '../src/directives.js';
import { columnAfter, OpenItems, startsItemUnderLine, textOfItem } from '../src/list-marker.js';
import { itemStartLines } from '../src/section-split.js';
import { sentenceLayer } from '../src/sentences.js';

/**
 * The lines of a document, and the 1-based lines on which a list item starts. `@` stands for a
 * command in backticks, so the classifier lists exactly the item lines under a "Commands" heading.
 */
type Case = [lines: string[], items: number[]];

const WRAPPED_NUMBER_IS_TEXT: Case[] = [
  // A paragraph: only a list that starts at 1, or a bullet, interrupts it.
  [['@ was written in', '2019. @ was slow.'], []],
  [['@ and', '2. @'], []],
  // A list item, when the line stands in the item's column of text.
  [['- @ was retired in', '  2019. @ was slow.'], [1]],
  [['- @ changed in', '  2019. @ and again in', '  2021. @'], [1]],
  [['1. @', '2. @ was written in', '   2019. @ still runs.', '3. @'], [1, 2, 4]],
  [['12. @ was written in', '    2019. @ still runs.'], [1]],
  [['-   @ was written in', '    2019. @ still runs.'], [1]],
  [['1. @', '   - @ was retired in', '     2019. @ is gone.', '2. @'], [1, 2, 4]],
  [['- @', '', '  @ was retired in', '  2019. @ was slow.'], [1]],
  // A paragraph in a step, behind a code fence.
  [['1. @:', '   ```json', '   {}', '   ```', '   @ ends in', '   2019. @'], [1]],
  // A paragraph that is not in the step: it ended the list, and nothing but 1 interrupts it.
  [['1. @:', '   ```json', '   {}', '   ```', '@ dates from', '2019. @ was slow.'], [1]],
  [['1. @:', '   ```json', '   {}', '   ```', '  @ ends in', '2. @'], [1]],
];

const STAYS_A_LIST: Case[] = [
  // Directly under text: a list that starts at 1, and a bullet.
  [['@:', '1. @', '2. @'], [2, 3]],
  [['@:', '- @', '- @'], [2, 3]],
  [['1. @', '- @'], [1, 2]],
  // No text directly above: any number starts a list.
  [['@:', '', '5. @', '6. @'], [3, 4]],
  [['3. @', '4. @'], [1, 2]],
  [['#### Later steps', '7. @', '8. @'], [2, 3]],
  [['- @', '', '2019. @'], [1, 3]],
  // The next step of a numbered list, also after a step that wraps or holds a nested list.
  [['1. @', '2. @', '3. @'], [1, 2, 3]],
  [['1. @ on', '   every file.', '2. @'], [1, 3]],
  [['1. @ on', 'every file.', '2. @'], [1, 3]],
  [['1. @', '   - @', '   - @', '2. @'], [1, 2, 3, 4]],
  [['- @', '  1. @', '  2. @', '- @'], [1, 2, 3, 4]],
  [['1. @:', '   ```json', '   {}', '   ```', '   @ ends in', '2. @'], [1, 6]],
  // A step that is indented less than the text of the step above it is its sibling.
  [['1. @', '  2. @'], [1, 2]],
  [['1. @', ' 2. @'], [1, 2]],
  [['10. @', '   11. @'], [1, 2]],
  // Left of the open item's text the line is outside that item, and any number starts a list there:
  // under a bullet list, under a bullet whose text wraps, and under a numbered list.
  [['- @', '- @', '3. @'], [1, 2, 3]],
  [['- @ was retired in', '2019. @ was slow.', '- @'], [1, 2, 3]],
  [['- @ and', 'more of @', '2019. @'], [1, 3]],
  [['1. @', '2019. @'], [1, 2]],
  [['- @', '  - @', '  2019. @'], [1, 2, 3]],
  [['12. @ was written in', '   2019. @ still runs.'], [1, 2]],
  [['-   @ was written in', '  2019. @ still runs.'], [1, 2]],
];

// A tab runs to the next tab stop, and the stops are four columns apart, counted from the start of
// the line: after a marker, and in the indent of a line.
const TABS: Case[] = [
  [['-\t@ was retired in', '\t2019. @ was slow.'], [1]],
  [['1.\t@ was written in', '\t2019. @ still runs.', '2.\t@'], [1, 3]],
  [['- \t@ was retired in', '\t2019. @ was slow.'], [1]],
  [['10.\t@ in', '\t2019. @'], [1]],
  [['100.\t@ in', '\t2019. @'], [1]],
  [['100.\t@ in', '\t\t2019. @'], [1]],
  [['1. @', '\t2. @'], [1]],
  [['@ and', '\t2. @'], []],
  [['@ and', '\t1. @'], []],
  [['- @', '\t- @ was retired in', '\t  2019. @ is gone.'], [1, 2]],
  [['- @', '  \t- @ was retired in', '\t  2019. @ is gone.'], [1, 2]],
  [['- @', ' \t- @ was retired in', '  \t  2019. @ is gone.'], [1, 2]],
  [['1.\t@', '2.\t@'], [1, 2]],
  [['-\t@', '\t1. @', '\t2. @'], [1, 2, 3]],
  // Left of the text of the item above, which the tab puts in column 4.
  [['-\t@', '  2019. @'], [1, 2]],
  [['-\t@', '   2019. @'], [1, 2]],
  [['- \t@', '  2019. @'], [1, 2]],
  // A space and a tab are four columns, left of the text of the step above: its sibling.
  [['- @', '  1. @', '  \t2. @'], [1, 2, 3]],
  [['- @', '  1. @', ' \t2. @'], [1, 2, 3]],
  // Two tabs after the marker are more than four columns: the item opens with indented code.
  [['-\t\t@', '  2019. @'], [1, 2]],
  // A paragraph of the item after a blank line, indented with a tab.
  [['- @', '', '\t@ and', '\t- @'], [1, 4]],
  [['- @', '', '\t@ and', '\t2019. @'], [1]],
];

// A marker that is indented four columns or more past the block it stands in is no marker: under
// text it is more of that text. An item whose first line is indented code (five blanks or more
// after the marker) holds no paragraph, so a list that starts at any number may follow it directly.
const DEEP_INDENT_AND_CODE: Case[] = [
  [['@', '    - @'], []],
  [['@', '    1. @'], []],
  [['- @', '      - @'], [1]],
  [['- @', '      1. @'], [1]],
  [['- @', '     - @'], [1, 2]],
  [['1.   @', '    - @', '     2019. @'], [1]],
  [['1. @', '   - @', '       - @'], [1, 2, 3]],
  [['1. @', '   - @', '         - @'], [1, 2]],
  [['1. @ and', '    2. @'], [1]],
  [['- @', '', '  @ in', '      - @'], [1]],
  [['- @', '', '  @ in', '     - @'], [1, 4]],
  // Left of the text of a nested item, in the text of the item around it.
  [['1. @', '   - @ and', '    2019. @'], [1, 2, 3]],
  [['1. @', '   - @ and', '    - @'], [1, 2, 3]],
  [['1. @', '   - @ and', ' 2. @'], [1, 2, 3]],
  // An item that opens with indented code.
  [['1.     @', '   2019. @'], [1, 2]],
  [['1.     @', '2019. @'], [1, 2]],
  [['-     @', '  2019. @'], [1, 2]],
  [['1.     @', '       2019. @'], [1]],
  [['-     @', '      2019. @', '  2019. @'], [1, 3]],
  [['1.     @', '   more @', '   2019. @'], [1]],
  // Code has no wrapped line: a line left of the item's text is outside the item, and closes it.
  [['1.     @', '  @', '2019. @'], [1]],
  [['  1.     @', '@', '   3) @'], [1]],
  [['1. @', '      -     @', '      @', '      2. @'], [1, 2]],
  [['   -     @', '\t- @', '\t\t- @', '2. @'], [1, 4]],
  // A step left of the text of the step above is its sibling and closes it, so a marker four
  // columns in stands in no item: it is text. The readers nest such a step, by their own rule.
  [['1. @', '  2. @', '   3. @'], [1, 2, 3]],
  [['1. @', '  2. @', '    3. @'], [1, 2]],
  [[' 1. @', '   2. @', ' \t3) @'], [1, 2]],
  [['1.   @', '   1.\t@', '      3) @'], [1, 2]],
  [['- @', ' 2019. @', '\t* @'], [1, 2]],
];

const fill = (lines: string[]): string[] => lines.map((line, i) => line.replace(/@/g, `\`pnpm run t${i + 1}\``));
const name = (lines: string[]): string => JSON.stringify(lines.join('\n'));

describe.each([
  ['a wrapped line that starts with a number is text', WRAPPED_NUMBER_IS_TEXT],
  ['a list stays a list', STAYS_A_LIST],
  ['tabs', TABS],
  ['deep indents and items that open with code', DEEP_INDENT_AND_CODE],
])('the readers of Markdown lists agree with the reference parsers: %s', (_title, cases) => {
  const named = cases.map(([lines, items]) => [name(lines), fill(lines), items] as const);

  it.each(named)('the sentence layer: %s', (_name, lines, items) => {
    const layer = sentenceLayer(`${lines.join('\n')}\n`);
    expect(layer.blocks.filter((b) => b.kind === 'list-item').map((b) => b.startLine)).toEqual(items);
  });

  it.each(named)('the section splitter: %s', (_name, lines, items) => {
    expect(itemStartLines(lines)).toEqual(items);
  });

  it.each(named)('the commands the classifier lists: %s', (_name, lines, items) => {
    // Two lines of heading and blank go before the document.
    const listed = extractDirectives('AGENTS.md', `## Commands\n\n${lines.join('\n')}\n`);
    expect(listed.map((d) => d.kind)).toEqual(items.map(() => 'command'));
    expect(listed.map((d) => d.line - 2)).toEqual(items);
  });
});

/** The open items of a document in which each item stands in the text of the one before. */
const openItems = (...items: Array<[indent: number, column: number]>): OpenItems => {
  const open = new OpenItems();
  for (const [indent, column] of items) open.open(indent, column);
  return open;
};

describe('startsItemUnderLine', () => {
  const bullet = { bullet: true, number: 0 };
  const step = (number: number) => ({ bullet: false, number });
  const none = openItems();
  /** "- item": its text starts in column 2. */
  const inBullet = openItems([0, 2]);

  it('lets only a bullet or a number 1 interrupt the text it stands in', () => {
    // A paragraph in no list item.
    expect(startsItemUnderLine(step(2019), 0, none)).toBe(false);
    expect(startsItemUnderLine(step(1), 0, none)).toBe(true);
    expect(startsItemUnderLine(bullet, 0, none)).toBe(true);
    expect(startsItemUnderLine(step(2019), 2, inBullet)).toBe(false);
    expect(startsItemUnderLine(step(2019), 5, inBullet)).toBe(false);
    expect(startsItemUnderLine(step(1), 2, inBullet)).toBe(true);
  });

  it('lets any number start an item left of that text', () => {
    expect(startsItemUnderLine(step(2019), 0, inBullet)).toBe(true);
    expect(startsItemUnderLine(step(2), 2, openItems([0, 3]))).toBe(true);
    // Left of a nested item's text, in the text of the item around it.
    expect(startsItemUnderLine(step(2019), 4, openItems([0, 3], [3, 5]))).toBe(true);
  });

  it('reads no marker four columns or more past the block the line stands in', () => {
    expect(startsItemUnderLine(bullet, 4, none)).toBe(false);
    expect(startsItemUnderLine(bullet, 3, none)).toBe(true);
    expect(startsItemUnderLine(step(1), 6, inBullet)).toBe(false);
    expect(startsItemUnderLine(bullet, 5, inBullet)).toBe(true);
    // Left of the text of the item above: measured from the block around that item.
    expect(startsItemUnderLine(bullet, 4, openItems([0, 5]))).toBe(false);
    expect(startsItemUnderLine(bullet, 6, openItems([0, 2], [3, 7]))).toBe(false);
    expect(startsItemUnderLine(bullet, 5, openItems([0, 2], [3, 7]))).toBe(true);
  });

  it('lets any number start an item under the indented code an item opened with', () => {
    expect(startsItemUnderLine(step(2019), 3, openItems([0, 3]), true)).toBe(true);
    // Four columns or more past the item's text, the line is more of that code.
    expect(startsItemUnderLine(step(2019), 7, openItems([0, 3]), true)).toBe(false);
  });
});

describe('OpenItems', () => {
  it('gives the text column of the innermost item a line is in', () => {
    const open = openItems([0, 3], [3, 5], [5, 7]);
    expect(open.innermost).toBe(7);
    expect([0, 2, 3, 4, 5, 6, 7, 100].map((indent) => open.columnAround(indent))).toEqual([0, 0, 3, 3, 5, 5, 7, 7]);
    expect(openItems().innermost).toBeUndefined();
    expect(openItems().columnAround(4)).toBe(0);
  });

  it('closes the items whose text starts right of a new item or block', () => {
    // "1. a" then "  2. b": the second step is left of the text of the first, so it closes it.
    const steps = openItems([0, 3], [2, 5]);
    expect(steps.innermost).toBe(5);
    expect(steps.columnAround(3)).toBe(0);
    // A nested item stays in the item around it; its sibling closes it.
    const nested = openItems([0, 2], [2, 4], [2, 4]);
    expect(nested.columnAround(3)).toBe(2);
    expect(nested.columnAround(4)).toBe(4);
    nested.closeRightOf(2);
    expect(nested.innermost).toBe(2);
    nested.closeRightOf(1);
    expect(nested.innermost).toBeUndefined();
    steps.clear();
    expect(steps.innermost).toBeUndefined();
  });
});

describe('OpenItems.underCode', () => {
  it('says whether a line under indented code is more code', () => {
    // "1.     code": the text column is 3, and the code stands four columns past it.
    expect(openItems([0, 3]).underCode(7)).toBe(true);
    expect(openItems([0, 3]).underCode(3)).toBe(false);
  });

  it('closes the item when the line is left of its text', () => {
    const open = openItems([0, 3]);
    expect(open.underCode(2)).toBe(false);
    expect(open.innermost).toBeUndefined();
    // Four columns in and in no item, the line is code of the document.
    const outside = openItems([2, 5]);
    expect(outside.underCode(4)).toBe(true);
    expect(outside.innermost).toBeUndefined();
  });
});

describe('columnAfter and textOfItem', () => {
  it('counts a tab up to the next tab stop', () => {
    expect(columnAfter('')).toBe(0);
    expect(columnAfter('   ')).toBe(3);
    expect(columnAfter('\t')).toBe(4);
    expect(columnAfter(' \t')).toBe(4);
    expect(columnAfter('   \t')).toBe(4);
    expect(columnAfter('\t ')).toBe(5);
    expect(columnAfter('\t\t')).toBe(8);
    expect(columnAfter('\t', 1)).toBe(4);
    expect(columnAfter('\t', 4)).toBe(8);
  });

  it('gives the column in which the text of an item starts', () => {
    expect(textOfItem(0, 1, ' ')).toEqual({ column: 2, code: false }); // "- text"
    expect(textOfItem(0, 2, ' ')).toEqual({ column: 3, code: false }); // "1. text"
    expect(textOfItem(3, 3, ' ')).toEqual({ column: 7, code: false }); // "   10. text"
    expect(textOfItem(0, 1, '   ')).toEqual({ column: 4, code: false }); // "-   text"
    expect(textOfItem(0, 2, '')).toEqual({ column: 3, code: false }); // "1." with nothing after it
  });

  it('reads five blanks or more as one blank and indented code', () => {
    expect(textOfItem(0, 1, '     ')).toEqual({ column: 2, code: true }); // "-     code"
    expect(textOfItem(0, 1, '\t\t')).toEqual({ column: 2, code: true });
  });

  it('counts a tab after the marker up to the next tab stop', () => {
    expect(textOfItem(0, 1, '\t')).toEqual({ column: 4, code: false }); // "-\ttext"
    expect(textOfItem(0, 2, '\t')).toEqual({ column: 4, code: false }); // "1.\ttext"
    expect(textOfItem(0, 4, '\t')).toEqual({ column: 8, code: false }); // "100.\ttext"
    expect(textOfItem(4, 1, '\t')).toEqual({ column: 8, code: false }); // "\t-\ttext"
    expect(textOfItem(0, 1, ' \t')).toEqual({ column: 4, code: false }); // "- \ttext"
  });
});
