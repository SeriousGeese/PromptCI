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
 * - A numbered list stays or moves as one: steps 1 and 3 without step 2 would mislead.
 * - A code fence stays whole when one of its lines is a command directive.
 * - A table row stays on its own, under the table's header.
 * - A line that ends with a colon belongs with the list, fence or table it introduces.
 * - A sub-heading (level 4 to 6) appears on each side that holds text under it.
 * - A block that holds a volatile line moves whole, a rule in it included: a status paragraph often
 *   reads as a rule ("Active task: implement the cache checks"), and it is what the move is for.
 *   What is nested under a volatile list item moves with it. The pointer then says that the file
 *   holds rules.
 * - A pointer that an earlier run wrote stays, whatever it quotes.
 *
 * Every line that stays is the author's own text, unchanged and in its original order. Nothing here
 * rewrites a rule. Rule-based and deterministic: no model, no clock, no randomness.
 *
 * A file of any shape is read in time and memory that grow with its size: what a block gives
 * context to is one range of the blocks after it, never a list of them, and no pattern here is
 * run over a line in a way that can back off more than once per character.
 */

import { scanFencedLines } from './markdown-fences.js';
import type { DirectiveKind } from './directives.js';

/** Where one line of a section goes: `both` is context kept on each side (a sub-heading, a table header). */
export type LineFate = 'stay' | 'move' | 'both';

export interface SplitLine {
  /** 1-based line number, counted from `startLine` of the input. */
  line: number;
  text: string;
  fate: LineFate;
  /** The kind of the directive that starts on this line, when one does. */
  directive?: DirectiveKind;
}

export interface SectionSplitInput {
  /** The section's lines, its heading line first. */
  lines: readonly string[];
  /** 1-based line number of `lines[0]` in the file `directiveLines` was read from. */
  startLine: number;
  /** The directive that starts on each 1-based line of that file. */
  directiveLines: ReadonlyMap<number, DirectiveKind>;
  /** True for a volatile line: its block leaves the file whatever else the block says. */
  mustMove?: (line: string) => boolean;
  /**
   * True for a table row that reads as a rule in one of its cells. The classifier reads a cell as a
   * label, so such a row is no directive and moves with its table; it is counted in
   * `movedDirectives`, so that the pointer says the file holds rules.
   */
  readsAsRule?: (line: string) => boolean;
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
  /** How many directives start in the lines that stay. */
  keptDirectives: number;
  /** The kinds of those directives. */
  keptKinds: Set<DirectiveKind>;
  /**
   * How many rules move: directives that share a block with a volatile line or are nested under
   * one, and table rows that `readsAsRule` accepts.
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
  forced: boolean;
  keep: boolean;
}

const SUB_HEADING_MARK = /^ {0,3}(#{4,6})[ \t]+/;
const LIST_ITEM = /^(\s*)(?:([-*+])|\d{1,9}[.)])\s+\S/;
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

function indentOf(leading: string): number {
  let width = 0;
  for (const ch of leading) width += ch === '\t' ? 4 : 1;
  return width;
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
  };
}

/** The blocks of a section's body. `lines[0]` is the heading line and belongs to no block. */
function parseBlocks(lines: readonly string[]): Block[] {
  const fences = scanFencedLines(lines.join('\n'));
  const blocks: Block[] = [];
  /** Open list items, outermost first. Empty outside a list. */
  let open: number[] = [];
  let group = 0;
  let blank = false;

  const endList = (): void => {
    if (open.length > 0) group++;
    open = [];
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
    const lead = indentOf(/^\s*/.exec(line)![0]);

    if (fences[i]?.kind === 'open') {
      let end = i;
      while (end + 1 < lines.length && fences[end + 1]?.inFence && fences[end + 1]?.kind !== 'open') end++;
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
      const indent = indentOf(item[1]!);
      while (open.length > 0 && blocks[open[open.length - 1]!]!.indent >= indent) open.pop();
      const block = newBlock('item', i, blank);
      block.indent = indent;
      block.ordered = item[2] === undefined;
      block.parent = open.length > 0 ? open[open.length - 1]! : -1;
      block.group = group;
      block.siblings = `${group}:${block.parent}:${block.ordered ? 'ordered' : 'bullet'}`;
      // The lines that follow without a blank line, up to the next block, are the item's own text.
      let end = i;
      while (end + 1 < lines.length && continuesText(lines, fences, end + 1)) end++;
      block.end = end;
      open.push(blocks.length);
      blocks.push(block);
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
    let end = i;
    while (end + 1 < lines.length && continuesText(lines, fences, end + 1)) end++;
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

/** True when line `i` carries on the paragraph or list item above it. */
function continuesText(lines: readonly string[], fences: ReturnType<typeof scanFencedLines>, i: number): boolean {
  const line = lines[i]!.replace(/\r$/, '');
  if (isBlank(line)) return false;
  if (fences[i]?.inFence) return false;
  return subHeading(line) === undefined && !LIST_ITEM.test(line) && !TABLE_LINE.test(line);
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
function decide(blocks: Block[]): void {
  for (const block of blocks) block.keep = block.directive && !block.forced;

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
    }
    // A pointer from an earlier run stays, as a directive would, and whatever it quotes: under a
    // heading such as "Current task: refactor the cache" the pointer is itself a volatile line.
    if (block.kind === 'paragraph' && block.start === block.end && isPointerLine(lines[block.start]!)) {
      block.directive = true;
      block.forced = false;
    }
    // What is nested under a volatile item moves with it. Left behind, a nested rule would stand
    // without its parent, and Markdown reads a line indented that far as code.
    if (block.parent >= 0 && blocks[block.parent]!.forced) block.forced = true;
  }

  decide(blocks);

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
    if (block.forced) {
      moves[b] = true;
    } else if (block.keep) {
      stays[b] = true;
      moves[b] = moveUnder;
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

  const emit = (side: string[], b: number, previous: number): void => {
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
    for (let i = block.start; i <= block.end; i++) side.push(lines[i]!);
  };

  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    const fate: LineFate = stays[b] && moves[b] ? 'both' : stays[b] ? 'stay' : 'move';
    if (stays[b]) {
      emit(stay, b, lastStay);
      lastStay = b;
    }
    if (moves[b]) {
      emit(move, b, lastMove);
      lastMove = b;
      const first = lines[block.start]!.replace(/\r$/, '');
      // A volatile sub-heading or lead-in is not named in the pointer: that would put the text the
      // move is for back into the file.
      if (block.kind === 'heading') {
        if (!block.forced) moved.topics.push(topicOf(subHeading(first)!.text));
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
    for (let i = block.start; i <= block.end; i++) {
      const text = lines[i]!;
      if (fate === 'move') movedCharacters += text.length + 1;
      if (isBlank(text)) continue;
      const kind = directiveLines.get(startLine + i);
      if (kind && stays[b]) {
        keptDirectives++;
        keptKinds.add(kind);
      } else if (kind) {
        movedDirectives++;
      } else if (block.kind === 'table-row' && fate === 'move' && input.readsAsRule?.(text.replace(/\r$/, ''))) {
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
  /** How many rules moved, with a volatile block or in a table row. The pointer then says the file holds rules. */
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
 * When a rule had to move, with volatile text or in a table row, the pointer says so first: a reader
 * who is not told that a file holds a required step does not open it.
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
