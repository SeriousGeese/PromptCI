/**
 * Splits one section of an always-loaded instruction file into the lines that stay there and the
 * lines that move to an on-demand file (#622).
 *
 * `context optimize` used to move a whole section and leave "For details, see <file>". An agent
 * that never opens that file no longer sees the section's rules. So the directives of a section
 * (see directives.ts) stay where they are, and only the text around them moves.
 *
 * The unit is a block, not a line, so both halves still read as Markdown:
 *
 * - A paragraph stays whole when a directive starts in it. Half a wrapped sentence is not a rule.
 * - A list item stays with its nested items. An item under a moved parent keeps that parent's line
 *   as context.
 * - A line that starts with a number is a list item only where Markdown reads it as one (see
 *   list-marker.ts). "2019. It was slow." on the wrapped line of a paragraph, or indented under
 *   its list item, is text. Left of the item's text it is outside the item and starts a list.
 * - A numbered list stays or moves as one: steps 1 and 3 without step 2 would mislead.
 * - A code fence stays whole when one of its lines is a command directive.
 * - A table row that names a command stays on its own, under the table's header.
 * - A table with a row that reads as a rule stays whole. The classifier reads a table cell as a
 *   label, so such a row is no directive to it, but the rule is one the agent has to see. The
 *   other rows stay with it: a table that states one rule in words the split knows often states
 *   more in words it does not.
 * - A line that ends with a colon belongs with the list, fence or table it introduces.
 * - A sub-heading (level 4 to 6) appears on each side that holds text under it.
 * - A block that holds a volatile line moves whole, unless a directive starts in it: a rule always
 *   stays. A volatile list item also stays when a rule is nested under it, as that rule's parent
 *   line. The classifier does not read a status record ("Active task: fix the login bug") as a
 *   rule, so status paragraphs still move.
 * - A pointer that an earlier run wrote stays, whatever it quotes.
 *
 * With `keep: 'sentences'` the unit inside a kept paragraph or list item is the sentence: the
 * sentences that are directives stay, and the other sentences of that paragraph move. A sentence
 * that limits or extends the rule before it stays with that rule ("Unless the branch is yours.",
 * "This also applies to tax rates."): without it the rule would read as a wider one. A sentence
 * is never cut, a list item keeps its marker on each side, and a paragraph whose emphasis, code
 * spans, links or quotes would be torn open by the cut is kept whole. A bold label that opens the
 * paragraph or item ("**Money:**") is context, like a parent item: it is written on each side, so
 * a rule keeps its subject.
 *
 * Every line that stays is the author's own text, unchanged and in its original order. Nothing here
 * rewrites a rule. Rule-based and deterministic: no model, no clock, no randomness.
 *
 * A file of any shape is read in time and memory that grow with its size: what a block gives
 * context to is one range of the blocks after it, never a list of them, and no pattern here is
 * run over a line in a way that can back off more than once per character.
 */

import { scanFencedLines } from './markdown-fences.js';
import { columnAfter, OpenItems, startsItemUnderLine, textOfItem } from './list-marker.js';
import { startsTable } from './sentences.js';
import type { DirectiveKind } from './directives.js';

/** Where one line of a section goes: `both` is context kept on each side (a sub-heading, a table header). */
export type LineFate = 'stay' | 'move' | 'both';

export interface SplitLine {
  /** 1-based line number, counted from `startLine` of the input. */
  line: number;
  /**
   * The line. With `keep: 'sentences'`, a line of a paragraph that was split by sentence is listed
   * once for each part of it, with the text of that part as it is written to its side.
   */
  text: string;
  fate: LineFate;
  /** The kind of the directive that starts on this line, when one does. */
  directive?: DirectiveKind;
}

/** How much of a kept paragraph or list item stays: all of it, or only its directive sentences. */
export type KeepUnit = 'blocks' | 'sentences';

/** Where one sentence starts and ends, for `keep: 'sentences'`. */
export interface SplitSentence {
  /** 0-based column of its first character in its first line. */
  startColumn: number;
  /** 1-based line of its last character, counted as `directiveLines` counts. */
  endLine: number;
  /** The kind of the directive this sentence is, when it is one. */
  directive?: DirectiveKind;
}

export interface SectionSplitInput {
  /** The section's lines, its heading line first. */
  lines: readonly string[];
  /** 1-based line number of `lines[0]` in the file `directiveLines` was read from. */
  startLine: number;
  /** The directive that starts on each 1-based line of that file. */
  directiveLines: ReadonlyMap<number, DirectiveKind>;
  /** True for a volatile line: its block leaves the file, unless a directive starts in the block. */
  mustMove?: (line: string) => boolean;
  /** Default `blocks`. `sentences` needs `sentences`. */
  keep?: KeepUnit;
  /**
   * For `keep: 'sentences'`: the sentences of the file by the 1-based line each starts on, in
   * column order. A paragraph or list item is split only when these cover it.
   */
  sentences?: ReadonlyMap<number, readonly SplitSentence[]>;
  /**
   * The kind of the rule that one cell of a table row states, or null when none does. The
   * classifier reads a cell as a label, so such a row is no directive to it. The row stays, as a
   * directive does, and where Markdown renders a table it keeps the whole table in place.
   */
  ruleInRow?: (line: string) => DirectiveKind | null;
}

/** What the moved half holds, for the pointer that describes it. */
export interface MovedSummary {
  /** Paragraphs or list items move. */
  prose: boolean;
  /** Code fences move. */
  code: boolean;
  /** Table rows move. */
  table: boolean;
  /** Sub-headings and bold lead-ins of the moved text, in order, without duplicates. */
  topics: string[];
}

export interface SectionSplit {
  /** Every non-blank body line (the heading line is not listed), in order. */
  lines: SplitLine[];
  /** The body that stays, without the heading line, and without leading or trailing blank lines. */
  stay: string[];
  /** The body that moves, shaped the same way. */
  move: string[];
  /** Characters that leave the file: the lines whose fate is `move`, one more for each line end. */
  movedCharacters: number;
  /** How many directives start in the lines that stay, a table row that states a rule counted as one. */
  keptDirectives: number;
  /** The kinds of those directives. */
  keptKinds: Set<DirectiveKind>;
  /**
   * How many rules move. Always 0: a directive stays, and so does a table row that states a rule.
   * Counted all the same, so that a fault here shows in the pointer and not only in the file.
   */
  movedDirectives: number;
  moved: MovedSummary;
}

type BlockKind = 'heading' | 'fence' | 'table-head' | 'table-row' | 'item' | 'paragraph';

interface Block {
  kind: BlockKind;
  /** Indexes into the section's lines, both inclusive. */
  start: number;
  end: number;
  /** A blank line stood before this block in the original. */
  blankBefore: boolean;
  /** Heading level (4 to 6) for a `heading`. */
  level: number;
  /** List nesting: the leading whitespace of an `item`. */
  indent: number;
  ordered: boolean;
  /** The block index of the item this item is nested under, or -1. */
  parent: number;
  /** The run of lists or the table this block is part of, or -1. Blocks of one group need no blank line between them. */
  group: number;
  /** Sibling items of one list share this key. */
  siblings: string;
  /** The block this lead-in introduces (it ends with a colon), or -1. */
  introduces: number;
  /**
   * The blocks after this one, up to and including index `under`, are the ones it gives context to:
   * what is nested under an item, the text under a sub-heading, the rows of a table, what a lead-in
   * introduces. Their side decides this block's side when it is not kept itself. This block's own
   * index when there are none. One range, so that no shape of file makes the links grow faster
   * than the file.
   */
  under: number;
  directive: boolean;
  /** For a table row: the kind of the rule one of its cells states. */
  rule?: DirectiveKind;
  forced: boolean;
  keep: boolean;
  /** A pointer that an earlier run wrote. */
  pointer: boolean;
  /** Only the block's own lines of text: no blank line, fence or second paragraph joined to it. */
  plain: boolean;
  /** Set when the block is split by sentence. */
  parts?: SentenceParts;
}

/** A paragraph or list item split by sentence: what goes to each side. */
interface SentenceParts {
  stay: string[];
  move: string[];
  /** Each part of each line, in reading order, as it is written to its side. */
  lines: Array<{ index: number; text: string; fate: 'stay' | 'move'; directive?: DirectiveKind }>;
  /** Characters on the moved side that are a copy of text that stays: the block's label. */
  copied: number;
}

const SUB_HEADING_MARK = /^ {0,3}(#{4,6})[ \t]+/;
/** A list item: its leading white space, then a bullet (group 2) or a number (group 3). */
const LIST_ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])(\s+)\S/;
const TABLE_LINE = /^\s*\|/;
const TABLE_DELIMITER_CELL = /^:?-+:?$/;
const OLD_POINTER = /^For details, see \[[^\]]+\]\([^)]+\)\.$/;
const POINTER_LINK = /^: \[[^\]]+\]\([^)]+\)$/;
/** How each descriptive pointer goes on after its link. See {@link describePointer}. */
const POINTER_TAILS = ['). Read it when ', '). It also holds rules '];

/**
 * A sub-heading (level 4 to 6) and its text without closing hashes, or undefined. Read by hand: a
 * pattern for "text, then optional hashes, then optional spaces" backs off without bound on a long
 * line of spaces.
 */
function subHeading(line: string): { level: number; text: string } | undefined {
  const mark = SUB_HEADING_MARK.exec(line);
  if (!mark) return undefined;
  const rest = line.slice(mark[0].length).trim();
  if (rest === '') return undefined;
  let end = rest.length;
  while (end > 0 && rest[end - 1] === '#') end--;
  return { level: mark[1]!.length, text: rest.slice(0, end).trimEnd() };
}

/** The line under a table's header: cells of dashes, with optional colons for alignment. */
function isTableDelimiter(line: string): boolean {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').every((cell) => TABLE_DELIMITER_CELL.test(cell.trim()));
}

/** A lead-in: the line ends with a colon, whatever emphasis closes it ("**Run:**"). */
function endsWithColon(line: string): boolean {
  let text = line.trimEnd();
  for (const mark of ['**', '__', '*', '_']) {
    if (text.endsWith(mark)) {
      text = text.slice(0, -mark.length).trimEnd();
      break;
    }
  }
  return text.endsWith(':') || text.endsWith('：');
}

/**
 * True for a pointer that `context optimize` wrote: the old bare form and the descriptive one. It
 * stays with its section, so that a second run does not move the pointer itself into another file.
 *
 * A descriptive pointer is found from its end, where its form is fixed: the heading and the topics
 * it quotes are the author's words, and may hold a colon, a bracket or "Read it when".
 */
export function isPointerLine(text: string): boolean {
  const line = text.trim();
  if (OLD_POINTER.test(line)) return true;
  if (!/^[A-Z]/.test(line)) return false;
  const tail = Math.max(...POINTER_TAILS.map((t) => line.lastIndexOf(t)));
  if (tail < 0) return false;
  const head = line.slice(0, tail + 1);
  const link = head.lastIndexOf(': [');
  return link >= 0 && POINTER_LINK.test(head.slice(link));
}

/**
 * The link target of a pointer that `context optimize` wrote, as written in it, or undefined for
 * any other line. Read from the end, as {@link isPointerLine} reads it.
 */
export function pointerTarget(text: string): string | undefined {
  const line = text.trim();
  if (!isPointerLine(line)) return undefined;
  const tail = OLD_POINTER.test(line) ? line.length - 2 : Math.max(...POINTER_TAILS.map((t) => line.lastIndexOf(t)));
  const open = line.lastIndexOf('](', tail);
  return open < 0 ? undefined : line.slice(open + 2, tail);
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

function newBlock(kind: BlockKind, start: number, blankBefore: boolean): Block {
  return {
    kind,
    start,
    end: start,
    blankBefore,
    level: 0,
    indent: 0,
    ordered: false,
    parent: -1,
    group: -1,
    siblings: '',
    introduces: -1,
    under: -1,
    directive: false,
    forced: false,
    keep: false,
    pointer: false,
    plain: true,
  };
}

/** The blocks of a section's body. `lines[0]` is the heading line and belongs to no block. */
function parseBlocks(lines: readonly string[]): Block[] {
  const fences = scanFencedLines(lines.join('\n'));
  const blocks: Block[] = [];
  /** Open list items, outermost first. Empty outside a list. */
  let open: number[] = [];
  /** The items that are open as Markdown reads them, for the reading of a list marker under text. */
  const marked = new OpenItems();
  let group = 0;
  let blank = false;

  const endList = (): void => {
    if (open.length > 0) group++;
    open = [];
    marked.clear();
  };

  /**
   * True when line `at` carries on the paragraph or list item above it. A line that starts with a
   * list marker does so where Markdown reads no item there (list-marker.ts): "2019. It was slow."
   * on a wrapped line is text. So is a line that starts with a pipe, unless a table starts on it as
   * GFM reads one: the sentence layer reads it the same way (sentences.ts), and a rule that wraps
   * onto such a line stays whole. `code`: the line above is the indented code its item opened with.
   */
  const continuesText = (at: number, code = false): boolean => {
    const line = lines[at]!.replace(/\r$/, '');
    if (isBlank(line)) return false;
    if (fences[at]?.inFence) return false;
    if (subHeading(line) !== undefined) return false;
    if (TABLE_LINE.test(line)) {
      const under = at + 1 < lines.length && !fences[at + 1]?.inFence ? lines[at + 1]!.replace(/\r$/, '') : '';
      return !startsTable(line, under);
    }
    const item = LIST_ITEM.exec(line);
    return !item || !startsItemUnderLine({ bullet: item[2] !== undefined, number: Number(item[3]) }, columnAfter(item[1]!), marked, code);
  };

  /**
   * Places a fence or a run of text that is indented under an open list item: it joins the item
   * when that item is the block just above, and is otherwise a block of its own under the item.
   * Returns false when no open item owns it.
   */
  const placeUnderItem = (kind: BlockKind, start: number, end: number, lead: number): boolean => {
    let owner = open.length - 1;
    while (owner >= 0 && lead < blocks[open[owner]!]!.indent + 2) owner--;
    if (owner < 0) return false;
    const item = open[owner]!;
    open.length = owner + 1;
    if (item === blocks.length - 1) {
      blocks[item]!.end = end;
      blocks[item]!.plain = false;
      return true;
    }
    const block = newBlock(kind, start, blank);
    block.end = end;
    block.parent = item;
    block.group = blocks[item]!.group;
    blocks.push(block);
    return true;
  };

  let i = 1;
  while (i < lines.length) {
    const line = lines[i]!.replace(/\r$/, '');
    if (isBlank(line)) {
      blank = true;
      i++;
      continue;
    }
    const lead = columnAfter(/^\s*/.exec(line)![0]);

    if (fences[i]?.kind === 'open') {
      let end = i;
      while (end + 1 < lines.length && fences[end + 1]?.inFence && fences[end + 1]?.kind !== 'open') end++;
      marked.closeRightOf(lead);
      if (!placeUnderItem('fence', i, end, lead)) {
        endList();
        const block = newBlock('fence', i, blank);
        block.end = end;
        blocks.push(block);
      }
      blank = false;
      i = end + 1;
      continue;
    }

    const heading = subHeading(line);
    if (heading) {
      endList();
      const block = newBlock('heading', i, blank);
      block.level = heading.level;
      blocks.push(block);
      blank = false;
      i++;
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const indent = columnAfter(item[1]!);
      const opened = textOfItem(indent, item[2] === undefined ? item[3]!.length + 1 : 1, item[4]!);
      while (open.length > 0 && blocks[open[open.length - 1]!]!.indent >= indent) open.pop();
      const block = newBlock('item', i, blank);
      block.indent = indent;
      block.ordered = item[2] === undefined;
      block.parent = open.length > 0 ? open[open.length - 1]! : -1;
      block.group = group;
      block.siblings = `${group}:${block.parent}:${block.ordered ? 'ordered' : 'bullet'}`;
      open.push(blocks.length);
      marked.open(indent, opened.column);
      blocks.push(block);
      // The lines that follow without a blank line, up to the next block, are the item's own text.
      let end = i;
      let code = opened.code;
      while (end + 1 < lines.length && continuesText(end + 1, code)) {
        end++;
        // Under the code an item opened with, the line may be more code, or stand outside the item.
        code = code && marked.underCode(columnAfter(/^\s*/.exec(lines[end]!)![0]));
      }
      block.end = end;
      blank = false;
      i = end + 1;
      continue;
    }

    if (TABLE_LINE.test(line)) {
      endList();
      let end = i;
      while (end < lines.length && !fences[end]?.inFence && TABLE_LINE.test(lines[end]!)) end++;
      const hasHead = end - i >= 2 && isTableDelimiter(lines[i + 1]!);
      let at = i;
      let head: Block | undefined;
      if (hasHead) {
        head = newBlock('table-head', i, blank);
        head.end = i + 1;
        head.group = group;
        blocks.push(head);
        at = i + 2;
      }
      for (; at < end; at++) {
        const block = newBlock('table-row', at, at === i ? blank : false);
        block.group = group;
        blocks.push(block);
      }
      if (head) head.under = blocks.length - 1;
      group++;
      blank = false;
      i = end;
      continue;
    }

    // Text. Indented under an open list item, it is still that item's.
    marked.closeRightOf(lead);
    let end = i;
    while (end + 1 < lines.length && continuesText(end + 1)) end++;
    if (!placeUnderItem('paragraph', i, end, lead)) {
      endList();
      const block = newBlock('paragraph', i, blank);
      block.end = end;
      blocks.push(block);
    }
    blank = false;
    i = end + 1;
  }

  link(blocks, lines);
  return blocks;
}

/**
 * The 1-based lines of a section's body on which a list item starts, as the block reader above
 * sees them. For the test that holds the readers of Markdown lists against one reference reading.
 */
export function itemStartLines(body: readonly string[]): number[] {
  return parseBlocks(['## Section', ...body])
    .filter((block) => block.kind === 'item')
    .map((block) => block.start);
}

/**
 * Fills in what each block gives context to: a sub-heading, a parent item, a lead-in. A table's
 * header has its rows from the parser.
 */
function link(blocks: Block[], lines: readonly string[]): void {
  // The last block nested under each item. A nested block comes after its parent, so one pass from
  // the end sees every block before the item it is under.
  const last = blocks.map((_, b) => b);
  for (let b = blocks.length - 1; b >= 0; b--) {
    const parent = blocks[b]!.parent;
    if (parent >= 0 && last[b]! > last[parent]!) last[parent] = last[b]!;
  }

  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    if (block.kind !== 'table-head') block.under = b;
    if (block.kind === 'heading') {
      // Up to the next sub-heading of its level or above. With three levels, a block is passed
      // over three times at most.
      let d = b + 1;
      while (d < blocks.length && !(blocks[d]!.kind === 'heading' && blocks[d]!.level <= block.level)) d++;
      block.under = d - 1;
      continue;
    }
    if (block.kind !== 'paragraph' && block.kind !== 'item') continue;
    block.under = last[b]!;

    const next = blocks[b + 1];
    if (!next || !endsWithColon(lines[block.end]!)) continue;
    if (next.kind === 'heading' || next.kind === 'paragraph') continue;
    // An item's nested items are under it already, and it does not introduce the items that follow
    // it in its own list: what it can introduce is a fence or a table after the list.
    if (block.kind === 'item' && next.group === block.group) continue;
    // A paragraph introduces the list beside it, not one further out that happens to follow.
    if (next.kind === 'item' && next.parent !== block.parent) continue;

    block.introduces = b + 1;
    let end = b + 1;
    if (next.kind === 'item') {
      // The items of that list with what is nested under them. A list ends where its kind changes:
      // a numbered list directly followed by bullets is two lists.
      let d = b + 1;
      while (d < blocks.length && blocks[d]!.kind === 'item' && blocks[d]!.siblings === next.siblings) d = last[d]! + 1;
      end = d - 1;
    } else if (next.kind !== 'fence') {
      // The rows of the table.
      while (end + 1 < blocks.length && blocks[end + 1]!.group === next.group) end++;
    }
    block.under = end;
  }
}

/** A hostile file cannot make the passes below run without end: each is linear, and they stop here. */
const MAX_PASSES = 16;

/** Decides which blocks are kept for what they say. Context is worked out afterwards. */
function decide(blocks: Block[], lines: readonly string[]): void {
  // A directive always stays, in a volatile block too. So does a table row that states a rule.
  for (const block of blocks) block.keep = block.directive || block.rule !== undefined;

  // Such a row keeps its table: every row under the same header. A volatile row still leaves,
  // unless it is one of the rules. Each table is passed over once. Where Markdown renders no table
  // (the delimiter row has more or fewer cells than the header), the lines are text, and each is
  // kept or moved by itself.
  for (let b = 0; b < blocks.length; b++) {
    const head = blocks[b]!;
    if (head.kind !== 'table-head') continue;
    if (!startsTable(lines[head.start]!.replace(/\r$/, ''), lines[head.end]!.replace(/\r$/, ''))) continue;
    let rule = false;
    for (let d = b + 1; d <= head.under && !rule; d++) rule = blocks[d]!.rule !== undefined;
    if (rule) for (let d = b + 1; d <= head.under; d++) blocks[d]!.keep ||= !blocks[d]!.forced;
    b = head.under;
  }

  for (let pass = 0, changed = true; changed && pass < MAX_PASSES; pass++) {
    changed = false;
    const keep = (block: Block): void => {
      if (block.keep || block.forced) return;
      block.keep = true;
      changed = true;
    };

    // A numbered list is a procedure: one kept step, or one kept line under a step, keeps every step.
    const below: boolean[] = new Array<boolean>(blocks.length).fill(false);
    const keptLists = new Set<string>();
    for (let b = blocks.length - 1; b >= 0; b--) {
      const block = blocks[b]!;
      below[b] = block.keep || below[b]!;
      if (below[b] && block.parent >= 0) below[block.parent] = true;
      if (below[b] && block.kind === 'item' && block.ordered) keptLists.add(block.siblings);
    }

    for (const block of blocks) {
      if (block.kind === 'item' && block.ordered && keptLists.has(block.siblings)) keep(block);
      // A kept item keeps what is nested under it: the detail of a rule stays with the rule.
      if (block.parent >= 0 && blocks[block.parent]!.keep) keep(block);
    }
    // A kept lead-in keeps the list, fence or table it introduces. Such ranges do not overlap,
    // except where a list is nested in another, so this walk is linear too.
    for (let b = 0; b < blocks.length; b++) {
      const block = blocks[b]!;
      if (block.introduces >= 0 && block.keep) for (let d = b + 1; d <= block.under; d++) keep(blocks[d]!);
    }
  }
}

const ITEM_PREFIX = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/;
/**
 * A bold label that opens a paragraph or list item, with text after it on the same line:
 * "**Money:** ", "__Errors__: ". It names what the sentences after it are about.
 */
const LABEL = /^(?:\*\*|__)[^*_\n]{2,80}?(?:(?:\*\*|__)[ \t]*[:：]|[:：](?:\*\*|__))[ \t]+(?=\S)/;

/**
 * What Markdown reads as the start of a block when a line opens with it: a heading, a quotation, a
 * list item, a table row or a code fence. A sentence that opens with one cannot start a line.
 */
const BLOCK_MARK = /^(?:#{1,6}(?:[ \t]|$)|>|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|\||```|~~~)/;

/** Marks that open emphasis, a link, a quote or a code span just before a sentence's first word. */
const OPENING_MARKS = new Set(['*', '_', '[', '(', '"', "'", '`', '~', '“', '‘', '<']);

/**
 * True when cutting `text` out of its paragraph leaves it whole as Markdown: no emphasis, code
 * span, link, bracket or quote is open at its end. Counted, not parsed: a text this refuses is
 * kept with its paragraph.
 */
function isBalanced(text: string): boolean {
  // Runs of each mark, not characters: "**" opens once.
  let ticks = 0;
  let stars = 0;
  let marks = 0;
  let quotes = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '`') {
      while (text[i + 1] === '`') i++;
      ticks++;
      continue;
    }
    // Inside a code span nothing else is a mark.
    if (ticks % 2 === 1) continue;
    if (ch === '\\') {
      i++;
    } else if (ch === '*' || ch === '~') {
      while (text[i + 1] === ch) i++;
      if (ch === '*') stars++;
      else marks++;
    } else if (ch === '_') {
      // An underscore inside a word is part of a name, not emphasis.
      const before = text[i - 1] ?? ' ';
      while (text[i + 1] === '_') i++;
      if (!(/\w/.test(before) && /\w/.test(text[i + 1] ?? ' '))) marks++;
    } else if (ch === '"') quotes++;
    else if (ch === '(') round++;
    else if (ch === ')') round--;
    else if (ch === '[') square++;
    else if (ch === ']') square--;
    else if (ch === '“') curly++;
    else if (ch === '”') curly--;
    else if (ch === '<' && /[a-zA-Z/!]/.test(text[i + 1] ?? '')) return false;
    if (round < 0 || square < 0 || curly < 0) return false;
  }
  return ticks % 2 === 0 && stars % 2 === 0 && marks % 2 === 0 && quotes % 2 === 0 && round === 0 && square === 0 && curly === 0;
}

/** How a sentence opens when it limits, extends or explains the sentence before it. */
const SCOPE_OPENER = /^(?:this|that|these|it|however|but|unless|except|otherwise|also|instead|only)(?![\p{L}\p{N}_])/iu;
/** What such a sentence says, wherever it stands in it. Matched on text with single spaces. */
const SCOPE_PHRASES = ['the one exception', 'the only exception', 'this also applies'];
/** The most of a sentence that is read for the above. */
const MAX_SCOPE_SOURCE = 2000;

/**
 * True for a sentence that belongs to the rule before it: it opens with "However", "Unless", "This"
 * and the like, after an optional bold label and emphasis, or it names an exception. Such a
 * sentence is no directive, and a rule without it is a wider rule than the author wrote.
 */
function isScopeSentence(sentence: string): boolean {
  const text = sentence.slice(0, MAX_SCOPE_SOURCE).replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  if (SCOPE_PHRASES.some((phrase) => lower.includes(phrase))) return true;
  let at = LABEL.exec(text)?.[0].length ?? 0;
  while (at < text.length && (OPENING_MARKS.has(text[at]!) || text[at] === ' ')) at++;
  return SCOPE_OPENER.test(text.slice(at, at + 16));
}

/**
 * Splits a kept paragraph or list item by sentence: its directive sentences stay, with the
 * sentences that limit or extend them, and its other sentences move. Undefined when the block has to stay whole: it holds one sentence or only
 * directives, a sentence runs out of it, it lists a command, it is quoted, the line that
 * introduces a list would move away from it, a cut would tear emphasis, a link or a quote, or a
 * part would open a line with a block mark ("# is the count." would become a heading).
 */
function splitBySentence(
  block: Block,
  lines: readonly string[],
  startLine: number,
  input: SectionSplitInput,
): SentenceParts | undefined {
  if (!input.sentences || block.pointer || !block.plain) return undefined;
  if (block.kind !== 'paragraph' && block.kind !== 'item') return undefined;
  const text: string[] = [];
  for (let i = block.start; i <= block.end; i++) {
    const line = lines[i]!.replace(/\r$/, '');
    if (/^\s*>/.test(line)) return undefined;
    // A listed command is a line, not a sentence.
    if (input.directiveLines.get(startLine + i) === 'command') return undefined;
    // A pointer of an earlier run that was joined to other lines: its link and its "Read it when"
    // are one line, and stay one.
    if (block.start !== block.end && isPointerLine(line)) return undefined;
    text[i - block.start] = line;
  }
  const first = text[0]!;
  const prefix = block.kind === 'item' ? (ITEM_PREFIX.exec(first)?.[0] ?? '') : /^\s*/.exec(first)![0];
  const continued = block.kind === 'item' ? ' '.repeat(columnAfter(prefix)) : prefix;
  // A label is context for every sentence of the block: no sentence starts in it, and each side
  // gets a copy of it.
  const label = LABEL.exec(first.slice(prefix.length))?.[0] ?? '';
  const labelEnd = prefix.length + label.length;
  const labelled = prefix + label.trimEnd() + (label === '' ? '' : ' ');

  // The sentences, and where each one's part of the text starts: at its first word, or at the
  // marks that open just before it ("**Never" starts at the stars).
  const cuts: Array<{ index: number; column: number; directive?: DirectiveKind; stays?: boolean }> = [];
  for (let i = block.start; i <= block.end; i++) {
    for (const sentence of input.sentences.get(startLine + i) ?? []) {
      if (sentence.endLine > startLine + block.end) return undefined;
      const line = text[i - block.start]!;
      let column = Math.min(sentence.startColumn, line.length);
      if (i === block.start && column < prefix.length) return undefined;
      const floor = i === block.start ? labelEnd : 0;
      if (column < floor) column = floor;
      while (column > floor && OPENING_MARKS.has(line[column - 1]!)) column--;
      const last = cuts[cuts.length - 1];
      if (last && last.index === i && last.column === column && column === labelEnd && i === block.start) {
        // The label was read as a sentence of its own: it and the sentence after it are one part.
        if (sentence.directive && !last.directive) last.directive = sentence.directive;
        continue;
      }
      if (last && last.index === i && last.column >= column) return undefined;
      cuts.push({ index: i, column, ...(sentence.directive ? { directive: sentence.directive } : {}) });
    }
  }
  if (cuts.length < 2 || cuts[0]!.index !== block.start) return undefined;
  if (!cuts.some((c) => c.directive)) return undefined;
  // What stays: each directive, and after a sentence that stays, the sentences that limit or
  // extend it. Each sentence's words are read once.
  for (let c = 0; c < cuts.length; c++) {
    const cut = cuts[c]!;
    cut.stays = cut.directive !== undefined;
    if (cut.stays || c === 0 || !cuts[c - 1]!.stays) continue;
    const next = cuts[c + 1];
    const words: string[] = [];
    let length = 0;
    for (let i = cut.index; i <= (next ? next.index : block.end) && length < MAX_SCOPE_SOURCE; i++) {
      const line = text[i - block.start]!;
      const from = i === cut.index ? cut.column : 0;
      const piece = line.slice(from, next && i === next.index ? next.column : Math.min(line.length, from + MAX_SCOPE_SOURCE));
      words.push(piece);
      length += piece.length;
    }
    cut.stays = isScopeSentence(words.join(' '));
  }
  if (cuts.every((c) => c.stays)) return undefined;
  // Every line a directive starts on has a sentence that is one. Otherwise a rule the sentences
  // do not show would move with the text around it.
  const shown = new Set<number>();
  for (const cut of cuts) if (cut.directive) shown.add(cut.index);
  for (let i = block.start; i <= block.end; i++) {
    if (input.directiveLines.has(startLine + i) && !shown.has(i)) return undefined;
  }
  // The line that introduces a list, fence or table stays with what it introduces.
  if (block.introduces >= 0 && !cuts[cuts.length - 1]!.stays) return undefined;
  // What stands between the marker or label and the first sentence (a mark) goes with it.
  cuts[0]!.column = labelEnd;

  const parts: SentenceParts = { stay: [], move: [], lines: [], copied: label.trimEnd().length + (label === '' ? 0 : 1) };
  const endIndex = block.end;
  const endColumn = text[text.length - 1]!.length;
  for (let c = 0; c < cuts.length; ) {
    // A run: the sentences in a row that go to the same side, as one piece of the author's text.
    const fate = cuts[c]!.stays ? 'stay' : 'move';
    let next = c + 1;
    while (next < cuts.length && cuts[next]!.stays === cuts[c]!.stays) next++;
    const from = cuts[c]!;
    const to = next < cuts.length ? cuts[next]! : { index: endIndex, column: endColumn };
    const side = fate === 'stay' ? parts.stay : parts.move;
    const piece: string[] = [];
    let seen = c;
    for (let i = from.index; i <= to.index; i++) {
      const line = text[i - block.start]!;
      const a = i === from.index ? from.column : 0;
      const b = i === to.index ? to.column : line.length;
      if (b <= a) continue;
      const cutLeft = a > (i === block.start ? labelEnd : 0);
      const fragment = line.slice(a, b);
      if (fragment.trim() === '') continue;
      // A line that the cut makes the first of its side, or starts in the middle of the author's
      // line, must not open with a mark that Markdown reads as a new block.
      const authorStart = i === block.start && !cutLeft;
      if ((side.length === 0 || cutLeft) && !authorStart && BLOCK_MARK.test(fragment.trim())) return undefined;
      let written: string;
      if (side.length === 0) written = labelled + fragment.trim();
      else if (cutLeft) written = continued + fragment.trim();
      else written = (i === block.start ? continued + fragment.trimStart() : fragment).trimEnd();
      piece.push(fragment);
      side.push(written);
      // The first directive of this run that starts on this line. `seen` only moves forward.
      while (seen < next && cuts[seen]!.index < i) seen++;
      let directive: DirectiveKind | undefined;
      for (let k = seen; k < next && cuts[k]!.index === i && !directive; k++) directive = cuts[k]!.directive;
      parts.lines.push({ index: i, text: written, fate, ...(directive ? { directive } : {}) });
    }
    if (!isBalanced(piece.join('\n'))) return undefined;
    c = next;
  }
  return parts.stay.length > 0 && parts.move.length > 0 ? parts : undefined;
}

/** The most of a heading or lead-in that is read for a topic. A topic is cut to 60 characters. */
const MAX_TOPIC_SOURCE = 400;

function topicOf(text: string): string {
  const plain = text
    .slice(0, MAX_TOPIC_SOURCE)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)/g, '')
    .replace(/[:：]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 60 ? `${plain.slice(0, 59).trimEnd()}…` : plain;
}

const BOLD_LEAD_IN = /^\s*(?:[-*+]\s+)?(?:\*\*|__)([^*_\n]{2,80}?)(?:\*\*|__)\s*[:：]|^\s*(?:[-*+]\s+)?(?:\*\*|__)([^*_\n]{2,80}?)[:：](?:\*\*|__)/;

/** Splits a section into the lines that stay and the lines that move. */
export function splitSection(input: SectionSplitInput): SectionSplit {
  const { lines, startLine, directiveLines } = input;
  const blocks = parseBlocks(lines);

  for (const block of blocks) {
    for (let i = block.start; i <= block.end; i++) {
      const text = lines[i]!.replace(/\r$/, '');
      if (directiveLines.has(startLine + i)) block.directive = true;
      if (input.mustMove?.(text)) block.forced = true;
      if (block.kind === 'table-row') block.rule = input.ruleInRow?.(text) ?? undefined;
    }
    // A pointer from an earlier run stays, as a directive would, and whatever it quotes: under a
    // heading such as "Current task: refactor the cache" the pointer is itself a volatile line.
    if (block.kind === 'paragraph' && block.start === block.end && isPointerLine(lines[block.start]!)) {
      block.directive = true;
      block.forced = false;
      block.pointer = true;
    }
  }

  decide(blocks, lines);

  if (input.keep === 'sentences') {
    for (const block of blocks) {
      if (block.directive && block.keep) block.parts = splitBySentence(block, lines, startLine, input);
    }
  }

  // Sides, last block first: a block that is not kept itself goes where the blocks under it go,
  // and a kept block is also the context of what moves from under it. `stayFrom[b]` and
  // `moveFrom[b]` count the blocks from `b` on that go to each side, so a range is one subtraction.
  const stays: boolean[] = new Array<boolean>(blocks.length).fill(false);
  const moves: boolean[] = new Array<boolean>(blocks.length).fill(false);
  const stayFrom: number[] = new Array<number>(blocks.length + 1).fill(0);
  const moveFrom: number[] = new Array<number>(blocks.length + 1).fill(0);
  for (let b = blocks.length - 1; b >= 0; b--) {
    const block = blocks[b]!;
    const stayUnder = stayFrom[b + 1]! - stayFrom[block.under + 1]! > 0;
    const moveUnder = moveFrom[b + 1]! - moveFrom[block.under + 1]! > 0;
    if (block.keep) {
      stays[b] = true;
      moves[b] = moveUnder || block.parts !== undefined;
    } else if (block.forced && block.kind !== 'item' && block.kind !== 'table-head') {
      // A volatile line leaves. A volatile list item or table header is treated as any other: a
      // rule under it needs it in place, and then it stays.
      moves[b] = true;
    } else {
      stays[b] = stayUnder;
      moves[b] = !stayUnder || moveUnder;
    }
    stayFrom[b] = stayFrom[b + 1]! + (stays[b] ? 1 : 0);
    moveFrom[b] = moveFrom[b + 1]! + (moves[b] ? 1 : 0);
  }

  const out: SplitLine[] = [];
  const stay: string[] = [];
  const move: string[] = [];
  const keptKinds = new Set<DirectiveKind>();
  const moved: MovedSummary = { prose: false, code: false, table: false, topics: [] };
  let movedCharacters = 0;
  let keptDirectives = 0;
  let movedDirectives = 0;
  let lastStay = -1;
  let lastMove = -1;

  const emit = (side: string[], b: number, previous: number, text?: readonly string[]): void => {
    const block = blocks[b]!;
    if (side.length > 0) {
      const prev = blocks[previous]!;
      // Items of one list, rows of one table, and a lead-in with the list it stood directly on
      // need no blank line between them, whatever was taken out in between.
      const first = prev.introduces >= 0 ? blocks[prev.introduces]! : undefined;
      const sameRun =
        block.group >= 0 && (prev.group === block.group || (first !== undefined && first.group === block.group && !first.blankBefore));
      if (block.blankBefore || (previous !== b - 1 && !sameRun)) side.push('');
    }
    if (text) side.push(...text);
    else for (let i = block.start; i <= block.end; i++) side.push(lines[i]!);
  };

  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    const fate: LineFate = stays[b] && moves[b] ? 'both' : stays[b] ? 'stay' : 'move';
    if (stays[b]) {
      emit(stay, b, lastStay, block.parts?.stay);
      lastStay = b;
    }
    if (moves[b]) {
      emit(move, b, lastMove, block.parts?.move);
      lastMove = b;
      const first = lines[block.start]!.replace(/\r$/, '');
      // A volatile sub-heading or lead-in is not named in the pointer: that would put the text the
      // move is for back into the file.
      if (block.kind === 'heading') {
        if (!block.forced) moved.topics.push(topicOf(subHeading(first)!.text));
      } else if (block.parts) {
        moved.prose = true;
      } else if (fate === 'move') {
        if (block.kind === 'fence') moved.code = true;
        else if (block.kind === 'table-row') moved.table = true;
        else if (block.kind !== 'table-head') {
          moved.prose = true;
          const lead = block.forced ? null : BOLD_LEAD_IN.exec(first);
          if (lead) moved.topics.push(topicOf(lead[1] ?? lead[2]!));
        }
      }
    }
    if (block.parts) {
      // Split by sentence: each part of each line goes to one side. A directive is counted once
      // for the line it starts on, as it is for a block that stays whole.
      const counted = new Set<number>();
      // The label on the moved side is a copy: it does not leave the file.
      movedCharacters -= block.parts.copied;
      for (const part of block.parts.lines) {
        if (part.fate === 'move') movedCharacters += part.text.length + 1;
        if (part.directive && !counted.has(part.index)) {
          counted.add(part.index);
          keptDirectives++;
          keptKinds.add(part.directive);
        }
        out.push({ line: startLine + part.index, text: part.text, fate: part.fate, ...(part.directive ? { directive: part.directive } : {}) });
      }
      continue;
    }
    for (let i = block.start; i <= block.end; i++) {
      const text = lines[i]!;
      if (fate === 'move') movedCharacters += text.length + 1;
      if (isBlank(text)) continue;
      // A row on which a command is read and a rule too is counted once, as the command.
      const kind = directiveLines.get(startLine + i) ?? block.rule;
      if (kind && stays[b]) {
        keptDirectives++;
        keptKinds.add(kind);
      } else if (kind) {
        movedDirectives++;
      }
      out.push({ line: startLine + i, text: text.replace(/\r$/, ''), fate, ...(kind ? { directive: kind } : {}) });
    }
  }

  moved.topics = [...new Set(moved.topics.filter((t) => t !== ''))];
  return { lines: out, stay, move, movedCharacters, keptDirectives, keptKinds, movedDirectives, moved };
}

export interface PointerInput {
  /** The moved section's heading text. */
  heading: string;
  /** The Markdown link to the on-demand file. */
  link: string;
  /** The kinds of the directives that stayed in the section. Empty when the whole section moved. */
  keptKinds: ReadonlySet<DirectiveKind>;
  /** How many rules moved. The pointer then says the file holds rules. See {@link SectionSplit.movedDirectives}. */
  movedDirectives?: number;
  moved: MovedSummary;
}

const MAX_TOPICS = 3;

/**
 * The line left under a section's heading: what the on-demand file holds, and when to read it.
 *
 * Built from the heading, from what moved (background, examples, tables, and the sub-headings they
 * stood under), and from the section's directives: with commands kept, the file is where to look
 * when one fails; with rules kept, it holds their reasons; with nothing kept, it is the section.
 * Should a rule ever move, the pointer says so first: a reader who is not told that a file holds a
 * required step does not open it. No split moves one; a pointer of an earlier version can say it.
 */
export function describePointer(input: PointerInput): string {
  const parts: string[] = [];
  if (input.moved.prose) parts.push('background');
  if (input.moved.code) parts.push('examples');
  if (input.moved.table) parts.push('reference tables');
  if (parts.length === 0) parts.push('details');
  const holds = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;

  const heading = topicOf(input.heading);
  const shown = input.moved.topics.slice(0, MAX_TOPICS);
  const more = input.moved.topics.length - shown.length;
  const topics = shown.length === 0 ? '' : ` (${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''})`;

  let when: string;
  if ((input.movedDirectives ?? 0) > 0) when = 'It also holds rules that are not repeated here, so read it before you work on this area.';
  else if (input.keptKinds.has('command')) when = 'Read it when a command above fails or you need an option that is not shown here.';
  else if (input.keptKinds.size > 0) when = 'Read it when you need the reason for a rule above, or an example.';
  else when = 'Read it when your task touches this area.';

  return `${holds[0]!.toUpperCase()}${holds.slice(1)} for "${heading}"${topics}: ${input.link}. ${when}`;
}
