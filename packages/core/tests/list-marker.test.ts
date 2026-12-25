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
import { startsItemUnderText, textColumn } from '../src/list-marker.js';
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

const fill = (lines: string[]): string[] => lines.map((line, i) => line.replace(/@/g, `\`pnpm run t${i + 1}\``));
const name = (lines: string[]): string => JSON.stringify(lines.join('\n'));

describe.each([
  ['a wrapped line that starts with a number is text', WRAPPED_NUMBER_IS_TEXT],
  ['a list stays a list', STAYS_A_LIST],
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

describe('startsItemUnderText', () => {
  const bullet = { bullet: true, number: 0 };
  const step = (number: number) => ({ bullet: false, number });

  it('lets only a bullet or a number 1 interrupt the text it stands in', () => {
    // A paragraph in no list item.
    expect(startsItemUnderText(step(2019), 0, undefined)).toBe(false);
    expect(startsItemUnderText(step(1), 0, undefined)).toBe(true);
    expect(startsItemUnderText(bullet, 0, undefined)).toBe(true);
    // The text of "- item", which starts in column 2.
    expect(startsItemUnderText(step(2019), 2, 2)).toBe(false);
    expect(startsItemUnderText(step(2019), 5, 2)).toBe(false);
    expect(startsItemUnderText(step(1), 2, 2)).toBe(true);
  });

  it('lets any number start an item left of that text', () => {
    expect(startsItemUnderText(step(2019), 0, 2)).toBe(true);
    expect(startsItemUnderText(step(2), 2, 3)).toBe(true);
  });

  it('gives the column in which the text of an item starts', () => {
    expect(textColumn(0, 1, 1)).toBe(2); // "- text"
    expect(textColumn(0, 2, 1)).toBe(3); // "1. text"
    expect(textColumn(3, 3, 1)).toBe(7); // "   10. text"
    expect(textColumn(0, 1, 3)).toBe(4); // "-   text"
    expect(textColumn(0, 1, 5)).toBe(2); // "-     text": five blanks or more are text of the item, after one
    expect(textColumn(0, 2, 0)).toBe(3); // "1." with nothing after it
  });
});
