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
 *   The pointer then says that the file holds rules.
 *
 * Every line that stays is the author's own text, unchanged and in its original order. Nothing here
 * rewrites a rule. Rule-based and deterministic: no model, no clock, no randomness.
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
  /** How many directives start in the lines that move: rules that share a block with a volatile line. */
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
  /** The blocks whose side decides this block's side when it is not kept itself. */
  dependents: number[];
  directive: boolean;
  forced: boolean;
  keep: boolean;
}

const SUB_HEADING = /^ {0,3}(#{4,6})\s+(.+?)\s*#*\s*$/;
const LIST_ITEM = /^(\s*)(?:([-*+])|\d{1,9}[.)])\s+\S/;
const TABLE_LINE = /^\s*\|/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;
/** A lead-in: its last line ends with a colon, whatever emphasis closes it ("**Run:**"). */
const ENDS_WITH_COLON = /[:：]\s*(?:\*\*|__|\*|_)?\s*$/;

/**
 * A pointer that `context optimize` wrote: the old bare form and the descriptive one. It stays with
 * its section, so that a second run does not move the pointer itself into another file.
 */
const POINTER_LINE =
  /^(?:For details, see \[[^\]]+\]\([^)]+\)\.|[A-Z][^\n]*: \[[^\]]+\]\([^)]+\)\. (?:Read it when|It also holds rules) [^\n]*)$/;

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
    dependents: [],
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

    const heading = SUB_HEADING.exec(line);
    if (heading) {
      endList();
      const block = newBlock('heading', i, blank);
      block.level = heading[1]!.length;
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
      const hasHead = end - i >= 2 && TABLE_DELIMITER.test(lines[i + 1]!.replace(/\r$/, ''));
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
        head?.dependents.push(blocks.length);
        blocks.push(block);
      }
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
  return !SUB_HEADING.test(line) && !LIST_ITEM.test(line) && !TABLE_LINE.test(line);
}

/** Fills in what each block gives context to: a sub-heading, a parent item, a lead-in. */
function link(blocks: Block[], lines: readonly string[]): void {
  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b]!;
    if (block.kind === 'heading') {
      for (let d = b + 1; d < blocks.length; d++) {
        const below = blocks[d]!;
        if (below.kind === 'heading' && below.level <= block.level) break;
        block.dependents.push(d);
      }
    }
    if (block.parent >= 0) blocks[block.parent]!.dependents.push(b);

    if (block.kind !== 'paragraph' && block.kind !== 'item') continue;
    const next = blocks[b + 1];
    if (!next || !ENDS_WITH_COLON.test(lines[block.end]!.replace(/\r$/, ''))) continue;
    if (next.kind === 'heading' || next.kind === 'paragraph') continue;
    // An item's nested items are under it already. What it can introduce is what follows the list.
    if (block.kind === 'item' && next.parent >= 0) continue;
    block.introduces = b + 1;
    // The whole list or table when the next block starts one, else that block alone.
    for (let d = b + 1; d < blocks.length; d++) {
      if (d > b + 1 && (next.group < 0 || blocks[d]!.group !== next.group)) break;
      block.dependents.push(d);
    }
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
      // A kept lead-in keeps the list, fence or table it introduces.
      if (block.introduces >= 0 && block.keep) for (const d of block.dependents) keep(blocks[d]!);
    }
  }
}

function topicOf(text: string): string {
  const plain = text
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
    // A pointer from an earlier run stays, as a directive would.
    if (block.kind === 'paragraph' && block.start === block.end && POINTER_LINE.test(lines[block.start]!.trim())) {
      block.directive = true;
    }
  }

  decide(blocks);

  // Sides, last block first: a block that is not kept itself goes where the blocks under it go.
  const stays: boolean[] = new Array<boolean>(blocks.length).fill(false);
  const moves: boolean[] = new Array<boolean>(blocks.length).fill(false);
  for (let b = blocks.length - 1; b >= 0; b--) {
    const block = blocks[b]!;
    if (block.keep) {
      stays[b] = true;
      continue;
    }
    if (block.forced) {
      moves[b] = true;
      continue;
    }
    stays[b] = block.dependents.some((d) => stays[d]);
    moves[b] = !stays[b] || block.dependents.some((d) => moves[d]);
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
      if (block.kind === 'heading') moved.topics.push(topicOf(SUB_HEADING.exec(first)![2]!));
      else if (fate === 'move') {
        if (block.kind === 'fence') moved.code = true;
        else if (block.kind === 'table-row') moved.table = true;
        else if (block.kind !== 'table-head') {
          moved.prose = true;
          const lead = BOLD_LEAD_IN.exec(first);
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
  /** How many directives moved with a volatile block. The pointer then says the file holds rules. */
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
 * When a rule had to move with volatile text, the pointer says so first: a reader who is not told
 * that a file holds a required step does not open it.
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
