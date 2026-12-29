/**
 * Where a list marker under another line starts a list item (#622). One rule for every reader of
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
 * - A marker that is indented four columns or more past the block its line stands in is no marker.
 *   That block is the innermost open list item whose text starts at or left of the line's indent,
 *   or the document. Under text, such a line is more of that text.
 * - Which items are open is also Markdown's reading: an item is closed by a line that starts a
 *   block left of its text. {@link OpenItems} keeps them. The readers nest items by their own,
 *   looser rule (a marker indented further than the one above nests, at once or from two columns
 *   on), so they cannot ask their own nesting: "1. a" over "  2. b" is two sibling steps to
 *   Markdown, and step 1 is closed.
 * - An item whose marker is followed by five blanks or more opens with indented code, not with a
 *   paragraph. Nothing is interrupted under that code either, so any number starts an item there.
 *   And code has no wrapped lines as a paragraph has: a line left of the item's text closes it.
 *
 * Columns are counted as Markdown counts them: a tab runs to the next tab stop, and the stops are
 * four columns apart, counted from the start of the line.
 *
 * After a blank line, under a heading or at the start of the document no text is directly above,
 * and a list may start at any number: the callers do not ask this rule there.
 *
 * Not covered, here or by the callers: a marker with nothing after it interrupts no paragraph in
 * CommonMark. And after a blank line the callers start an item at any indent, where CommonMark
 * reads indented code four columns or more past the block the line stands in.
 */

/**
 * The column reached after `blanks`, which start in column `from`. A tab runs to the next tab stop;
 * the stops are four columns apart.
 */
export function columnAfter(blanks: string, from = 0): number {
  let column = from;
  for (let i = 0; i < blanks.length; i++) column = blanks[i] === '\t' ? column + 4 - (column % 4) : column + 1;
  return column;
}

/**
 * Where the text of a list item starts: in `column`, after its marker and the blanks that follow
 * it. `indent` is the marker's own column, `markerLength` counts its "." or ")", and `blanks` is
 * what stands between the marker and the text, empty when the line ends at the marker.
 *
 * Five columns of blanks or more are one blank and then indented code: `code` says so. The text
 * column is then one past the marker, as it is when the line ends there.
 */
export function textOfItem(indent: number, markerLength: number, blanks: string): { column: number; code: boolean } {
  const marker = indent + markerLength;
  const gap = columnAfter(blanks, marker) - marker;
  return { column: marker + (gap >= 1 && gap <= 4 ? gap : 1), code: gap >= 5 };
}

/**
 * The list items that are open as Markdown reads them: the item the last line belongs to and the
 * items around it. Kept as the columns in which their text starts, outermost first. Each item
 * stands in the text of the one before, so the columns rise, and a lookup halves.
 */
export class OpenItems {
  private readonly columns: number[] = [];

  /** How many open items have their text at or left of `indent`: those a line indented so is in. */
  private around(indent: number): number {
    let low = 0;
    let high = this.columns.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.columns[middle]! <= indent) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** The text column of the innermost open item, undefined when none is open. */
  get innermost(): number | undefined {
    return this.columns[this.columns.length - 1];
  }

  /** The text column of the innermost open item that a line indented by `indent` is in; 0 in none. */
  columnAround(indent: number): number {
    const count = this.around(indent);
    return count === 0 ? 0 : this.columns[count - 1]!;
  }

  /** A block that starts at `indent` closes the items whose text starts right of it. */
  closeRightOf(indent: number): void {
    this.columns.length = this.around(indent);
  }

  /** A list item starts: its marker is at `indent` and its text in `column`. */
  open(indent: number, column: number): void {
    this.closeRightOf(indent);
    this.columns.push(column);
  }

  /**
   * A line that starts no list item stands directly under indented code, and starts at `indent`.
   * Code has no lazy line as a paragraph has: left of the item's text, the line is outside the
   * item, and closes it. Returns true when the line is more code: four columns or more past the
   * block it stands in.
   */
  underCode(indent: number): boolean {
    this.closeRightOf(indent);
    return indent - (this.innermost ?? 0) >= 4;
  }

  /** A heading, a table or the like ends every list. */
  clear(): void {
    this.columns.length = 0;
  }
}

/**
 * True when a list marker on a line directly under another line starts a list item.
 *
 * `indent` is the column of the marker. `open` holds the open items, the innermost being the one
 * the line above belongs to; none is open when that line is a paragraph outside every list. `code`
 * is true when the line above is not text but indented code: what a list item opened with, and the
 * lines that {@link OpenItems.underCode} says are more of it.
 */
export function startsItemUnderLine(marker: { bullet: boolean; number: number }, indent: number, open: OpenItems, code = false): boolean {
  const around = open.columnAround(indent);
  if (indent - around >= 4) return false;
  // Left of the text above, the line is outside it. Under code, there is no text.
  if (around !== (open.innermost ?? 0) || code) return true;
  return marker.bullet || marker.number === 1;
}
