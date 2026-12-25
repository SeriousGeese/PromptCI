/**
 * Where a list marker under a line of text starts a list item (#622). One rule for every reader of
 * Markdown blocks here: the sentence layer (sentences.ts), which the directive classifier and
 * `promptci diff` are built on, and the section splitter of `context optimize` (section-split.ts).
 *
 * The question is asked of a line that starts with a bullet or a number and stands directly under a
 * line of text, with no blank line between them. The answer is the one CommonMark gives:
 *
 * - The line stands in the text above it when that text is a paragraph outside every list, or the
 *   text of a list item and the line is indented at least as far as that text. There, only a
 *   bullet or a number 1 starts an item: a list that starts at another number cannot interrupt a
 *   paragraph. So "2019. It was slow back then." on the wrapped line of a paragraph, or on a
 *   wrapped line that is indented under its list item, is text. Read as an item, it would cut the
 *   sentence that runs onto it.
 * - Left of the item's text, the line is outside that item. Nothing is interrupted there, and any
 *   number starts an item: the next step of the list ("2." under a wrapped step 1), or a new list
 *   ("3." under a bullet list, which Markdown renders as a list that starts at 3).
 *
 * After a blank line, under a heading or at the start of the document no text is directly above,
 * and a list may start at any number: the callers do not ask this rule there.
 *
 * Not covered, here or by the callers: a marker with nothing after it and a marker indented four
 * columns or more past the text above it interrupt no paragraph in CommonMark.
 */

/**
 * The column in which the text of a list item starts: after its marker and the blanks that follow
 * it. `indent` is the marker's own column, `markerLength` counts its "." or ")", and `gap` is the
 * width of the blanks after it. Five blanks or more are text of the item (an indented code block),
 * after one blank; so is the end of the line.
 */
export function textColumn(indent: number, markerLength: number, gap: number): number {
  return indent + markerLength + (gap >= 1 && gap <= 4 ? gap : 1);
}

/**
 * True when a list marker on a line directly under a line of text starts a list item.
 *
 * `indent` is the column of the marker. `column` is the {@link textColumn} of the list item that
 * the text above belongs to, or undefined when that text is in no list item.
 */
export function startsItemUnderText(marker: { bullet: boolean; number: number }, indent: number, column: number | undefined): boolean {
  if (column !== undefined && indent < column) return true;
  return marker.bullet || marker.number === 1;
}
