/**
 * Where a list marker under a line of text starts a list item (#622). One rule for every reader of
 * Markdown blocks here: the sentence layer (sentences.ts), which the directive classifier and
 * `promptci diff` are built on, and the section splitter of `context optimize` (section-split.ts).
 *
 * A line that stands directly under a line of text, with no blank line between them, starts a list
 * item only where Markdown reads it as one:
 *
 * - a bullet does;
 * - a number 1 does: a numbered list that starts at 1 can interrupt a paragraph (CommonMark);
 * - any other number does only as the next item of a numbered list that is open where the line
 *   stands, as "2." under a wrapped step 1 is.
 *
 * So "2019. It was slow back then." on the wrapped line of a paragraph or of a list item is text of
 * that paragraph or item. Read as an item, it would cut the sentence that runs onto it.
 *
 * After a blank line, under a heading or at the start of the document no text is directly above,
 * and a list may start at any number: the callers do not ask this rule there.
 */

/** An open list item: the indent of its marker, and whether that marker is a number. */
export interface OpenListItem {
  indent: number;
  ordered: boolean;
}

/**
 * True when a list marker on a line directly under a line of text starts a list item.
 *
 * `open` is the number of open list items and `itemAt(k)` the k-th of them, outermost first: each
 * is indented further than the one before. `closes` is the smallest indent of an open item that an
 * item on this line would close, which is how the caller nests items. The outermost item it would
 * close is the one whose list this line would go on.
 *
 * That item is found by halving, so a list of any depth is read in time that grows with its size.
 */
export function startsItemUnderText(
  marker: { bullet: boolean; number: number },
  open: number,
  itemAt: (k: number) => OpenListItem,
  closes: number,
): boolean {
  if (marker.bullet || marker.number === 1) return true;
  let low = 0;
  let high = open;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (itemAt(middle).indent >= closes) high = middle;
    else low = middle + 1;
  }
  return low < open && itemAt(low).ordered;
}
