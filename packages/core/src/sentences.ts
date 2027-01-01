/**
 * The sentence layer (epic #412): an instruction file's Markdown, read once into blocks and
 * sentences that keep their place in the source.
 *
 * Wording checks used to match words line by line, so a heading, a table header, a link title, a
 * quoted example and a rule all looked alike. This module answers the structural half of "what
 * kind of sentence is this?": which Markdown container a piece of text sits in (heading, list item,
 * table cell, blockquote, code, comment, front matter), which headings it sits under, and where each
 * sentence starts and ends in the file. The other half, the sentence's role (directive,
 * description, example, ...), is sentence-roles.ts, built on this.
 *
 * Rules, kept close to CommonMark where it matters for prose and simpler where it does not:
 *
 * - Fenced blocks come from markdown-fences.ts and HTML comments from sample-text.ts, so a fence
 *   or comment bug stays fixable in one place. Both are `code` / `html-comment` blocks and hold no
 *   sentences.
 * - Front matter (`---` on the first line, up to the next `---`) is one block with no sentences.
 * - An indented line (4+ spaces or a tab) is indented code only when it follows a blank line or the
 *   start of the file and no list item is open: under a list it is the item's continuation
 *   (sample-text.ts `indentedCodeLines` counts every such line as code, which would drop nested
 *   bullets).
 * - ATX (`## x`) and setext (`x` over `===`/`---`) headings; the heading path of every block is the
 *   stack of enclosing headings.
 * - A table is a run of pipe rows with a delimiter row (`| --- |`) as its second line: the first row
 *   is the header, every cell its own block. Pipes inside code spans do not split cells.
 * - A line that starts with a pipe outside such a table (the delimiter row does not match the
 *   header, or there is none) is text, as Markdown renders it. Right under a line of a paragraph or
 *   list item it is more of that block. Anywhere else it is a paragraph of its own, its cells
 *   without the pipes: GFM would join such lines into one paragraph, and a sentence would run on
 *   from one row into the next. A rule on such a line is read; a line of dashes gives no block.
 * - A list item runs from its marker to the next marker, blank-line break with no indented
 *   continuation, heading or table; lazy continuation lines join it as CommonMark joins them.
 * - Lines of a paragraph join with a space, as Markdown renders them; a hard break (two trailing
 *   spaces or a backslash) ends a sentence.
 *
 * Every sentence carries absolute `[start, end)` offsets into the file content (not a section's
 * text), its 1-based lines, and `text`: the sentence as a reader sees it, with list and quote
 * markers, emphasis and link targets removed and inline code kept in backticks. `codeSpans` and
 * `quoteSpans` mark, in `text` coordinates, what sits inside a code span or quotation marks, so a
 * check can tell a phrase the file uses from one it only mentions.
 *
 * Linear in the text (pcic-1ik0.25: one 300 KB line or 20,000 short lines must not stall a scan),
 * memoized per content, deterministic.
 */

import { scanFencedLines } from './markdown-fences.js';
import { htmlCommentRanges } from './sample-text.js';
import { columnAfter, OpenItems, startsItemUnderLine, textOfItem } from './list-marker.js';

export type BlockKind =
  | 'heading'
  | 'paragraph'
  | 'list-item'
  | 'table-header'
  | 'table-cell'
  | 'code'
  | 'html-comment'
  | 'front-matter';

/** A piece of Markdown structure. Blocks never overlap and come in document order. */
export type Block = {
  kind: BlockKind;
  /** Absolute offsets into the content: the first and one-past-last character of the block's source. */
  start: number;
  end: number;
  /** 1-based physical lines. */
  startLine: number;
  endLine: number;
  /** Rendered text of a prose block (heading, paragraph, list item, table cell); '' for the rest. */
  text: string;
  /** Heading texts enclosing this block, outermost first (a heading's own path excludes itself). */
  headingPath: string[];
  /** Heading level 1-6 for a heading block, 0 otherwise. */
  headingLevel: number;
  /** Nesting depth of a list item (0 for a top-level item), -1 outside lists. */
  listDepth: number;
  /** Inside a `>` blockquote. */
  inBlockquote: boolean;
  /** Index of the table row (0 = header) and of the cell in it, for table blocks. */
  tableRow?: number;
  tableColumn?: number;
  /** Index of this block's first sentence in `SentenceLayer.sentences` (prose blocks only). */
  firstSentence: number;
  sentenceCount: number;
};

export type Sentence = {
  /** The sentence as rendered: markers, emphasis and link targets removed, code spans in backticks. */
  text: string;
  /** Absolute `[start, end)` offsets into the content. */
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  /** Index of the containing block in `SentenceLayer.blocks`. */
  block: number;
  /** 0-based position among its block's sentences. */
  indexInBlock: number;
  /** `[start, end)` ranges of `text` inside inline code, backticks included. */
  codeSpans: Array<[number, number]>;
  /** `[start, end)` ranges of `text` inside straight or curly double quotes, marks included. */
  quoteSpans: Array<[number, number]>;
  /** `[start, end)` ranges of `text` that were Markdown link text or a bare URL. */
  linkSpans: Array<[number, number]>;
};

export type SentenceLayer = {
  content: string;
  blocks: Block[];
  sentences: Sentence[];
};

// ── Memo ─────────────────────────────────────────────────────────────────────

const MEMO_LIMIT = 64;
const memo = new Map<string, SentenceLayer>();

/**
 * The blocks and sentences of `content`. Memoized: every check that reads the same file shares one
 * parse. The cache holds the {@link MEMO_LIMIT} most recently used texts.
 */
export function sentenceLayer(content: string): SentenceLayer {
  const known = memo.get(content);
  if (known) {
    // Least recently used goes first: refresh a hit.
    memo.delete(content);
    memo.set(content, known);
    return known;
  }
  const layer = buildLayer(content);
  if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value as string);
  memo.set(content, layer);
  return layer;
}

/** The block a sentence sits in. */
export function blockOf(layer: SentenceLayer, sentence: Sentence): Block {
  return layer.blocks[sentence.block]!;
}

/** Sentences whose span overlaps the 1-based line range `[startLine, endLine]`. */
export function sentencesInLines(layer: SentenceLayer, startLine: number, endLine: number): Sentence[] {
  return layer.sentences.filter((s) => s.endLine >= startLine && s.startLine <= endLine);
}

/** Whether `[start, end)` of `text` lies wholly inside one of `spans`. */
export function inSpans(spans: ReadonlyArray<[number, number]>, start: number, end: number): boolean {
  return spans.some(([a, b]) => start >= a && end <= b);
}

// ── Line model ───────────────────────────────────────────────────────────────

type Line = {
  /** Text without its terminator (a trailing `\r` removed). */
  text: string;
  /** Absolute offset of the line's first character. */
  start: number;
  number: number;
  /** Belongs to a fenced block, an HTML comment, or front matter: not prose. */
  opaque: BlockKind | null;
};

function readLines(content: string): { lines: Line[]; comments: Array<[number, number]> } {
  const fence = scanFencedLines(content);
  const comments = htmlCommentRanges(content);
  const lines: Line[] = [];
  let start = 0;
  let k = 0;
  const raw = content.split('\n');
  for (let i = 0; i < raw.length; i++) {
    let text = raw[i]!;
    const len = text.length;
    if (text.endsWith('\r')) text = text.slice(0, -1);
    const end = start + len;
    // A line counts as comment when a comment covers all of its non-space text.
    while (k < comments.length && comments[k]![1] <= start) k++;
    let opaque: BlockKind | null = fence[i]?.inFence ? 'code' : null;
    if (!opaque && k < comments.length) {
      const [a, b] = comments[k]!;
      const first = start + (text.length - text.trimStart().length);
      const last = start + text.trimEnd().length;
      if (a <= first && b >= last && last > first) opaque = 'html-comment';
    }
    lines.push({ text, start, number: i + 1, opaque });
    start = end + 1;
  }
  // Front matter: `---` first line, closed by the next `---` or `...` line.
  if (lines.length > 1 && /^---\s*$/.test(lines[0]!.text)) {
    let close = -1;
    for (let i = 1; i < lines.length; i++) {
      if (/^(?:---|\.\.\.)\s*$/.test(lines[i]!.text)) {
        close = i;
        break;
      }
    }
    if (close > 0) for (let i = 0; i <= close; i++) lines[i]!.opaque = 'front-matter';
  }
  return { lines, comments };
}

// ── Inline rendering with an offset map ──────────────────────────────────────

/** Text being built for one prose block, with the source offset of every character. */
class Rendered {
  chars: string[] = [];
  map: number[] = [];
  code: Array<[number, number]> = [];
  links: Array<[number, number]> = [];
  /** Positions (in `chars`) after which a hard line break ends a sentence. */
  hardBreaks: number[] = [];

  push(char: string, offset: number): void {
    this.chars.push(char);
    this.map.push(offset);
  }

  /** A joining space between two source lines; collapsed if one is already there. */
  space(offset: number): void {
    if (this.chars.length > 0 && this.chars[this.chars.length - 1] !== ' ') this.push(' ', offset);
  }

  get length(): number {
    return this.chars.length;
  }
}

/**
 * HTML tag names dropped from prose. Anything else in angle brackets (`<your-token>`, `<path>`) is
 * a placeholder the author meant to show and stays as text.
 */
const HTML_TAGS = new Set(
  (
    'a abbr address article aside audio b bdi bdo big blockquote br button caption center cite code col ' +
    'colgroup dd del details dfn div dl dt em figcaption figure font footer form h1 h2 h3 h4 h5 h6 header hr ' +
    'i iframe img input ins kbd label li main mark nav ol option p picture pre q s samp section select small ' +
    'source span strike strong sub summary sup svg table tbody td textarea tfoot th thead tr tt u ul var video wbr'
  ).split(' '),
);

const PUNCT_RE = /[\p{P}\p{S}]/u;
const SPACE_RE = /\s/;

/** Everything one line's inline pass needs, precomputed so no step rescans the line per character. */
type Inline = {
  text: string;
  base: number;
  out: Rendered;
  /** `nextX[i]`: the first index `>= i` holding that character, or -1. */
  nextParen: Int32Array;
  nextAngle: Int32Array;
  nextLt: Int32Array;
  nextBracket: Int32Array;
  /** For a `[`, the index of its matching `]` (escapes skipped), or -1. */
  match: Int32Array;
  /** Backticks before index `i`. */
  ticks: Int32Array;
  /** 1 where an emphasis delimiter run is dropped. */
  emphasis: Uint8Array;
  /** 1 where a character is inside an HTML comment. */
  hidden: Uint8Array;
  /** Start of every maximal backtick run, by run length, ascending. */
  runs: Map<number, number[]>;
};

function nextOf(text: string, char: string): Int32Array {
  const next = new Int32Array(text.length + 1).fill(-1);
  for (let i = text.length - 1; i >= 0; i--) next[i] = text[i] === char ? i : next[i + 1]!;
  return next;
}

/**
 * Append the inline content of `text` (one source line's prose part, starting at absolute offset
 * `base`) to `out`: code spans kept with their backticks, link text kept and targets dropped,
 * images, HTML tags and comments dropped, emphasis delimiters dropped. Linear in the line.
 */
function renderInline(text: string, base: number, out: Rendered, comments: ReadonlyArray<[number, number]>): void {
  const n = text.length;
  const ticks = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) ticks[i + 1] = ticks[i]! + (text.charCodeAt(i) === 96 ? 1 : 0);
  const runs = new Map<number, number[]>();
  for (let i = 0; i < n; ) {
    if (text.charCodeAt(i) !== 96) {
      i++;
      continue;
    }
    let len = 1;
    while (text.charCodeAt(i + len) === 96) len++;
    const list = runs.get(len);
    if (list) list.push(i);
    else runs.set(len, [i]);
    i += len;
  }
  const match = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '[') stack.push(i);
    else if (c === ']' && stack.length > 0) match[stack.pop()!] = i;
  }
  const hidden = new Uint8Array(n);
  for (let k = firstRangeEndingAfter(comments, base); k < comments.length; k++) {
    const [a, b] = comments[k]!;
    if (a >= base + n) break;
    hidden.fill(1, Math.max(0, a - base), Math.min(n, b - base));
  }
  const ctx: Inline = {
    text,
    base,
    out,
    nextParen: nextOf(text, ')'),
    nextAngle: nextOf(text, '>'),
    nextLt: nextOf(text, '<'),
    nextBracket: nextOf(text, ']'),
    match,
    ticks,
    emphasis: new Uint8Array(n),
    hidden,
    runs,
  };
  markEmphasis(ctx);
  renderRange(ctx, 0, n);
}

/** Index of the first of the ascending, disjoint `ranges` that ends after `offset`. */
function firstRangeEndingAfter(ranges: ReadonlyArray<[number, number]>, offset: number): number {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid]![1] <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function renderRange(ctx: Inline, from: number, to: number): void {
  const { text, base, out } = ctx;
  let i = from;
  while (i < to) {
    if (ctx.hidden[i]) {
      i++;
      continue;
    }
    const c = text[i]!;
    if (c === '\\' && i + 1 < to && /[!-/:-@[-`{-~]/.test(text[i + 1]!)) {
      out.push(text[i + 1]!, base + i + 1);
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (i + run < to && text[i + run] === '`') run++;
      const close = findBacktickRun(ctx, i + run, run, to);
      if (close === -1) {
        for (let j = 0; j < run; j++) out.push('`', base + i + j);
        i += run;
        continue;
      }
      const from = out.length;
      out.push('`', base + i);
      for (let j = i + run; j < close; j++) out.push(text[j]!, base + j);
      out.push('`', base + close + run - 1);
      out.code.push([from, out.length]);
      i = close + run;
      continue;
    }
    if (c === '!' && text[i + 1] === '[') {
      const link = parseLink(ctx, i + 1, to);
      if (link) {
        i = link.end;
        continue;
      }
    }
    if (c === '[') {
      const link = parseLink(ctx, i, to);
      if (link) {
        const from = out.length;
        renderRange(ctx, i + 1, link.labelEnd);
        out.links.push([from, out.length]);
        i = link.end;
        continue;
      }
    }
    if (c === '<') {
      const close = ctx.nextAngle[i + 1] ?? -1;
      const lt = ctx.nextLt[i + 1] ?? -1;
      // No `<` inside: the inner text of distinct candidates never overlaps, so slicing stays linear.
      if (close !== -1 && close < to && close - i <= 2000 && (lt === -1 || lt > close)) {
        const inner = text.slice(i + 1, close);
        if (/^(?:https?|mailto):[^\s<>]*$/i.test(inner)) {
          const from = out.length;
          for (let j = i + 1; j < close; j++) out.push(text[j]!, base + j);
          out.links.push([from, out.length]);
          i = close + 1;
          continue;
        }
        const tag = /^\/?([A-Za-z][A-Za-z0-9]*)(?:\s[^<>]*)?\/?$/.exec(inner);
        if (tag && HTML_TAGS.has(tag[1]!.toLowerCase())) {
          // An HTML tag: dropped, but <br> is a line break.
          if (tag[1]!.toLowerCase() === 'br') out.hardBreaks.push(out.length);
          i = close + 1;
          continue;
        }
      }
    }
    if (ctx.emphasis[i]) {
      i++;
      continue;
    }
    if ((c === 'h' || c === 'H') && /^https?:\/\//i.test(text.slice(i, i + 8))) {
      let j = i;
      while (j < to && !SPACE_RE.test(text[j]!)) j++;
      while (j > i && /[.,;:!?)]/.test(text[j - 1]!)) j--;
      const from = out.length;
      for (let k = i; k < j; k++) out.push(text[k]!, base + k);
      out.links.push([from, out.length]);
      i = j;
      continue;
    }
    if (c === '\t') {
      out.space(base + i);
      i++;
      continue;
    }
    out.push(c, base + i);
    i++;
  }
}

/** Index of the next run of exactly `run` backticks at or after `from` and before `to`, or -1. */
function findBacktickRun(ctx: Inline, from: number, run: number, to: number): number {
  const list = ctx.runs.get(run);
  if (!list) return -1;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  const at = list[lo];
  return at !== undefined && at + run <= to ? at : -1;
}

/** `[label](target)` or `[label][ref]` starting at `open`: where the label ends and the link ends. */
function parseLink(ctx: Inline, open: number, to: number): { labelEnd: number; end: number } | null {
  const close = ctx.match[open] ?? -1;
  // A label longer than this is not a link label; one holding a backtick is a code span's.
  if (close === -1 || close >= to || close - open > 1000) return null;
  if (ctx.ticks[close]! - ctx.ticks[open]! > 0) return null;
  const next = ctx.text[close + 1];
  if (next === '(') {
    const end = ctx.nextParen[close + 2] ?? -1;
    if (end === -1 || end >= to || end - close > 2000) return null;
    return { labelEnd: close, end: end + 1 };
  }
  if (next === '[') {
    const end = ctx.nextBracket[close + 2] ?? -1;
    if (end === -1 || end >= to || end - close > 200) return null;
    return { labelEnd: close, end: end + 1 };
  }
  return null;
}

/**
 * Mark the emphasis delimiter runs of a line that pair up, close to CommonMark: a run of `*` or `_`
 * opens when left-flanking and closes when right-flanking (`_` also not inside a word), openers and
 * closers pair innermost first, and a pair whose lengths add up to a multiple of three is refused
 * when either run could both open and close. `~~` pairs like `*`. Unpaired runs stay text, so glob
 * patterns such as `src/**` or `*.md` and names such as `snake_case` keep their characters. Code
 * spans are skipped.
 */
function markEmphasis(ctx: Inline): void {
  const { text } = ctx;
  const n = text.length;
  type Run = { start: number; len: number; canOpen: boolean; canClose: boolean };
  const stacks = new Map<string, Run[]>([
    ['*', []],
    ['_', []],
    ['~', []],
  ]);
  /** Starts of runs already known to be text (the closing half of a dunder name). */
  const literal = new Set<number>();
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (i + run < n && text[i + run] === '`') run++;
      const close = findBacktickRun(ctx, i + run, run, n);
      i = close === -1 ? i + run : close + run;
      continue;
    }
    const stack = stacks.get(c);
    if (!stack) {
      i++;
      continue;
    }
    let len = 1;
    while (i + len < n && text[i + len] === c) len++;
    const before = i > 0 ? text[i - 1]! : ' ';
    const after = i + len < n ? text[i + len]! : ' ';
    const spaceBefore = SPACE_RE.test(before);
    const spaceAfter = SPACE_RE.test(after);
    const punctBefore = PUNCT_RE.test(before);
    const punctAfter = PUNCT_RE.test(after);
    const left = !spaceAfter && (!punctAfter || spaceBefore || punctBefore);
    const right = !spaceBefore && (!punctBefore || spaceAfter || punctAfter);
    let canOpen = left;
    let canClose = right;
    if (c === '_') {
      canOpen = left && (!right || punctBefore);
      canClose = right && (!left || punctAfter);
      // `__init__.py`: an underscore run followed by a file extension is part of the name.
      if (/^\.[A-Za-z0-9]/.test(text.slice(i + len, i + len + 2))) canClose = false;
    }
    if (c === '~' && len !== 2) canOpen = canClose = false;
    // Path and glob characters: a run touching `/` (`src/**/*.ts`) or a `*` before an extension
    // (`*.md`) is part of a pattern, not emphasis.
    if ((c === '*' || c === '_') && (before === '/' || after === '/')) canOpen = canClose = false;
    if (c === '*' && /^\.[A-Za-z0-9]/.test(text.slice(i + len, i + len + 2))) canOpen = canClose = false;
    // `__pycache__`, `__init__`: a dunder name, not bold. Both of its runs are text.
    if (literal.has(i)) canOpen = canClose = false;
    else if (c === '_' && len >= 2 && !/[A-Za-z0-9]/.test(before)) {
      const name = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*/.exec(text.slice(i + len, i + len + 64));
      const close = name ? i + len + name[0].length : -1;
      if (name && text.startsWith('__', close) && !/[A-Za-z0-9]/.test(text[close + 2] ?? ' ')) {
        canOpen = canClose = false;
        literal.add(close);
      }
    }
    const run: Run = { start: i, len, canOpen, canClose };
    let paired = false;
    if (canClose) {
      // Bounded look-back keeps a line of refused pairs linear.
      for (let k = stack.length - 1; k >= Math.max(0, stack.length - 8); k--) {
        const opener = stack[k]!;
        const either = opener.canClose || run.canOpen;
        if (either && (opener.len + len) % 3 === 0 && !(opener.len % 3 === 0 && len % 3 === 0)) continue;
        if (opener.start + opener.len === i) continue; // nothing between them
        ctx.emphasis.fill(1, opener.start, opener.start + opener.len);
        ctx.emphasis.fill(1, i, i + len);
        stack.length = k;
        paired = true;
        break;
      }
    }
    if (!paired && canOpen) stack.push(run);
    i += len;
  }
}

// ── Block structure ──────────────────────────────────────────────────────────

const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
/** A list marker: its indent, a bullet or the number of a numbered item, and the blanks after it. */
const LIST_RE = /^([ \t]*)(?:([-*+])|(\d{1,9})[.)])([ \t]+|$)/;

/** An open list item: the column of its marker, and the column in which its text starts. */
type OpenItem = { indent: number; column: number };
const QUOTE_RE = /^ {0,3}>[ \t]?/;
const DELIM_CELL_RE = /^:?-{1,}:?$/;
/** A line that starts with a pipe: a row to its author, and to the section splitter (section-split.ts). */
const PIPE_ROW_RE = /^\s*\|/;

/** One source line's prose part. `breakBefore`: a blank line separates it from the part before. */
type Part = { text: string; start: number; number: number; breakBefore?: boolean };

type Pending = {
  kind: 'paragraph' | 'list-item';
  lines: Part[];
  listDepth: number;
  inBlockquote: boolean;
};

function buildLayer(content: string): SentenceLayer {
  const { lines, comments } = readLines(content);
  const blocks: Block[] = [];
  const sentences: Sentence[] = [];
  const headings: Array<{ level: number; text: string }> = [];
  const path = (): string[] => headings.map((h) => h.text);

  let pending: Pending | null = null;
  /** The open list items, innermost last. */
  let openItems: OpenItem[] = [];
  /** The items that are open as Markdown reads them, for the reading of a list marker under text. */
  const marked = new OpenItems();
  /** The index of the last line that is indented code a list item opened with, or more of it. */
  let codeAt = -2;
  let lastBlank = true;
  /** The previous non-blank line was indented code. */
  let inIndentedCode = false;
  /** An open code fence inside a blockquote (scanFencedLines reads unquoted fences only). */
  let quoteFence: { char: string; len: number } | null = null;
  let opaqueRun: { kind: BlockKind; first: Line; last: Line } | null = null;

  const flushOpaque = (): void => {
    if (!opaqueRun) return;
    const { kind, first, last } = opaqueRun;
    blocks.push({
      kind,
      start: first.start,
      end: last.start + last.text.length,
      startLine: first.number,
      endLine: last.number,
      text: '',
      headingPath: path(),
      headingLevel: 0,
      listDepth: -1,
      inBlockquote: false,
      firstSentence: sentences.length,
      sentenceCount: 0,
    });
    opaqueRun = null;
  };

  const emitProse = (
    kind: BlockKind,
    parts: Part[],
    extra: Partial<Block> = {},
  ): void => {
    const out = new Rendered();
    parts.forEach((p, idx) => {
      if (idx > 0) {
        const prev = parts[idx - 1]!;
        if (p.breakBefore || prev.text.endsWith('  ') || prev.text.endsWith('\\')) out.hardBreaks.push(out.length);
        out.space(p.start);
      }
      const body = p.text.endsWith('\\') ? p.text.slice(0, -1) : p.text;
      renderInline(body, p.start, out, comments);
    });
    // Trim surrounding space.
    let lo = 0;
    let hi = out.length;
    while (lo < hi && /\s/.test(out.chars[lo]!)) lo++;
    while (hi > lo && /\s/.test(out.chars[hi - 1]!)) hi--;
    const first = parts[0]!;
    const last = parts[parts.length - 1]!;
    const block: Block = {
      kind,
      start: out.map[lo] ?? first.start,
      end: hi > lo ? out.map[hi - 1]! + 1 : first.start,
      startLine: first.number,
      endLine: last.number,
      text: out.chars.slice(lo, hi).join(''),
      headingPath: path(),
      headingLevel: 0,
      listDepth: -1,
      inBlockquote: false,
      firstSentence: sentences.length,
      sentenceCount: 0,
      ...extra,
    };
    const index = blocks.length;
    blocks.push(block);
    if (hi <= lo) return;
    const sourceEnd = last.start + last.text.length;
    for (const sentence of makeSentences(out, splitSentences(out, lo, hi), index, content, sourceEnd)) {
      sentences.push(sentence);
      block.sentenceCount++;
    }
  };

  const flushPending = (): void => {
    if (!pending) return;
    const p: Pending = pending;
    pending = null;
    emitProse(p.kind, p.lines, { listDepth: p.kind === 'list-item' ? p.listDepth : -1, inBlockquote: p.inBlockquote });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.opaque) {
      flushPending();
      if (opaqueRun && opaqueRun.kind === line.opaque && opaqueRun.last.number === line.number - 1) {
        opaqueRun.last = line;
      } else {
        flushOpaque();
        opaqueRun = { kind: line.opaque, first: line, last: line };
      }
      // A comment block or code fence does not close a list item.
      lastBlank = false;
      continue;
    }

    let text = line.text;
    let start = line.start;
    let inQuote = false;
    // Strip blockquote markers (nested `> >` too); quoted prose is read like any other.
    for (let m = QUOTE_RE.exec(text); m; m = QUOTE_RE.exec(text)) {
      inQuote = true;
      text = text.slice(m[0].length);
      start += m[0].length;
    }

    // A fence inside a blockquote: code until its closing fence or the end of the quote.
    if (quoteFence && !inQuote) quoteFence = null;
    if (quoteFence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(text);
      if (close && close[1]![0] === quoteFence.char && close[1]!.length >= quoteFence.len) quoteFence = null;
      codeLine(line);
      continue;
    }
    if (inQuote) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(text);
      if (open) {
        flushPending();
        quoteFence = { char: open[1]![0]!, len: open[1]!.length };
        codeLine(line);
        continue;
      }
    }

    if (!text.trim()) {
      // Blank line: a paragraph ends; a list item may continue with indented lines after it.
      flushOpaque();
      if (pending?.kind === 'paragraph') flushPending();
      lastBlank = true;
      continue;
    }

    const indent = text.length - text.trimStart().length;
    /** The column the line's text starts in: a tab in the indent runs to the next tab stop. */
    const lead = columnAfter(text.slice(0, indent));

    // Indented code: after a blank line (or more indented code), outside any list.
    if (/^(?: {4,}|\t)/.test(text) && (lastBlank || inIndentedCode) && openItems.length === 0 && !pending) {
      codeLine(line);
      inIndentedCode = true;
      continue;
    }
    inIndentedCode = false;
    flushOpaque();

    // Entering or leaving a blockquote ends the paragraph or list item before it.
    if (pending && pending.inBlockquote !== inQuote) {
      flushPending();
      openItems = [];
      marked.clear();
    }

    // ATX heading.
    const atx = ATX_RE.exec(text);
    if (atx) {
      flushPending();
      openItems = [];
      marked.clear();
      const level = atx[1]!.length;
      const body = stripClosingHashes(text.slice(atx[0].length));
      while (headings.length > 0 && headings[headings.length - 1]!.level >= level) headings.pop();
      const part = { text: body, start: start + atx[0].length, number: line.number };
      emitHeading(level, [part], inQuote);
      lastBlank = false;
      continue;
    }

    // Setext underline: turns a one-paragraph pending block into a heading.
    const setext = SETEXT_RE.exec(text);
    if (setext && pending?.kind === 'paragraph' && !lastBlank && pending.lines.length > 0) {
      const p: Pending = pending;
      pending = null;
      const level = setext[1]![0] === '=' ? 1 : 2;
      while (headings.length > 0 && headings[headings.length - 1]!.level >= level) headings.pop();
      emitHeading(level, p.lines, p.inBlockquote);
      lastBlank = false;
      continue;
    }

    if (THEMATIC_RE.test(text)) {
      flushPending();
      openItems = [];
      marked.clear();
      lastBlank = false;
      continue;
    }

    // Table: this line has a pipe and the next is a delimiter row.
    if (i + 1 < lines.length && !lines[i + 1]!.opaque) {
      if (startsTable(text, stripQuote(lines[i + 1]!.text).text)) {
        flushPending();
        openItems = [];
        marked.clear();
        let row = 0;
        emitTableRow(text, start, line.number, 0, inQuote);
        i++; // the delimiter row
        for (let j = i + 1; j < lines.length; j++) {
          const r = lines[j]!;
          if (r.opaque) break;
          const q = stripQuote(r.text);
          if (!q.text.trim() || !q.text.includes('|')) break;
          row++;
          emitTableRow(q.text, r.start + q.skip, r.number, row, inQuote);
          i = j;
        }
        lastBlank = false;
        continue;
      }
    }

    // A line that starts with a pipe and is in no table as GFM reads one: there is no delimiter
    // row under the line above it, or that row's cells do not match the header's. Markdown renders
    // it as text, and a rule on it is a rule. Right under a line of a paragraph or list item it is
    // more of that text and is read below. Anywhere else it is a paragraph of its own: its cells,
    // without the pipes. To its author it is one row, and the section splitter keeps or moves it by
    // itself (section-split.ts). As a line of a paragraph that runs over the rows, a sentence would
    // run on from the end of one row into the next, and the same row would hold a rule in one file
    // and none in another.
    if (PIPE_ROW_RE.test(text) && (pending === null || lastBlank)) {
      flushPending();
      openItems = [];
      marked.clear();
      emitPipeLine(text, start, line.number, inQuote);
      lastBlank = false;
      continue;
    }

    // List item. Directly under a line of text, the marker starts one only where Markdown reads it
    // so (list-marker.ts): "2019. It was slow." on a wrapped line of that text is text.
    const list = LIST_RE.exec(text);
    const underText = pending !== null && !lastBlank;
    const bullet = list !== null && list[2] !== undefined;
    if (list && (!underText || startsItemUnderLine({ bullet, number: Number(list[3]) }, lead, marked, codeAt === i - 1))) {
      flushPending();
      // A marker indented at least two columns past the open item's marker nests under it.
      while (openItems.length > 0 && openItems[openItems.length - 1]!.indent > lead - 2) openItems.pop();
      const blank = text.slice(list[0].length).trim() === '';
      const opened = textOfItem(lead, bullet ? 1 : list[3]!.length + 1, blank ? '' : list[4]!);
      openItems.push({ indent: lead, column: opened.column });
      marked.open(lead, opened.column);
      if (opened.code) codeAt = i;
      const bodyStart = list[0].length;
      pending = {
        kind: 'list-item',
        lines: [{ text: text.slice(bodyStart), start: start + bodyStart, number: line.number }],
        listDepth: openItems.length - 1,
        inBlockquote: inQuote,
      };
      lastBlank = false;
      continue;
    }

    // Continuation of an open list item: indented past its marker, or a lazy line right after it.
    if (pending?.kind === 'list-item' && (!lastBlank || lead >= 2)) {
      // Under the code an item opened with, the line may be more code, or stand outside the item.
      if (codeAt === i - 1 && marked.underCode(lead)) codeAt = i;
      pending.lines.push({ text: text.trimStart(), start: start + indent, number: line.number, breakBefore: lastBlank });
      lastBlank = false;
      continue;
    }

    // Paragraph text.
    if (pending?.kind === 'list-item' || (lastBlank && pending)) flushPending();
    // A new paragraph is in the open items whose text it is indented as far as. It ends the others:
    // after a blank line, and also right after a code fence or a comment in an item, where no text
    // is open to carry on.
    if (!pending) {
      while (openItems.length > 0 && openItems[openItems.length - 1]!.column > lead) openItems.pop();
      marked.closeRightOf(lead);
    }
    if (!pending) pending = { kind: 'paragraph', lines: [], listDepth: -1, inBlockquote: inQuote };
    pending.lines.push({ text: text.trimStart(), start: start + indent, number: line.number });
    lastBlank = false;
  }
  flushPending();
  flushOpaque();

  return { content, blocks, sentences };

  function emitHeading(level: number, parts: Part[], inBlockquote: boolean): void {
    const before = blocks.length;
    emitProse('heading', parts, { headingLevel: level, inBlockquote });
    const block = blocks[before]!;
    // An empty heading (`##` alone) closes deeper sections but names none.
    if (block.text) headings.push({ level, text: block.text });
  }

  /** A line of indented or blockquoted fenced code: joins the code block right above it. */
  function codeLine(line: Line): void {
    if (opaqueRun && opaqueRun.kind === 'code' && opaqueRun.last.number === line.number - 1) opaqueRun.last = line;
    else {
      flushOpaque();
      opaqueRun = { kind: 'code', first: line, last: line };
    }
    lastBlank = false;
  }

  function emitTableRow(rowText: string, rowStart: number, number: number, row: number, inQuote: boolean): void {
    for (const [cellIndex, cell] of splitCells(rowText).entries()) {
      const lead = cell.text.length - cell.text.trimStart().length;
      const body = cell.text.trim();
      emitProse(row === 0 ? 'table-header' : 'table-cell', [{ text: body, start: rowStart + cell.start + lead, number }], {
        tableRow: row,
        tableColumn: cellIndex,
        inBlockquote: inQuote,
      });
    }
  }

  /**
   * A line that starts with a pipe, outside a table: one paragraph of the text between its pipes. A
   * cell that is empty, or holds dashes alone as under a table's header, adds nothing to it, and a
   * line of such cells gives no block.
   */
  function emitPipeLine(rowText: string, rowStart: number, number: number, inQuote: boolean): void {
    const parts: Part[] = [];
    for (const cell of splitCells(rowText)) {
      const body = cell.text.trim();
      if (body === '' || DELIM_CELL_RE.test(body)) continue;
      parts.push({ text: body, start: rowStart + cell.start + (cell.text.length - cell.text.trimStart().length), number });
    }
    if (parts.length > 0) emitProse('paragraph', parts, { inBlockquote: inQuote });
  }
}

function stripQuote(text: string): { text: string; skip: number } {
  let skip = 0;
  for (let m = QUOTE_RE.exec(text); m; m = QUOTE_RE.exec(text)) {
    text = text.slice(m[0].length);
    skip += m[0].length;
  }
  return { text, skip };
}

/** A GFM delimiter row under `header`: pipes, and one `---` cell per header cell. */
function isDelimiterRow(text: string, header: string): boolean {
  if (!text.includes('-') || !text.includes('|')) return false;
  const cells = splitCells(text);
  if (cells.length === 0 || cells.length !== splitCells(header).length) return false;
  return cells.every((c) => DELIM_CELL_RE.test(c.text.trim()));
}

/**
 * True when `line` is the header row of a GFM table: it has a pipe, and `under`, the line below it,
 * is a delimiter row with as many cells. Both without their blockquote markers. The section
 * splitter asks the same question (section-split.ts), so that the two agree on where a table starts.
 */
export function startsTable(line: string, under: string): boolean {
  return line.includes('|') && isDelimiterRow(under, line);
}

/** An ATX heading's text without its optional closing `#` sequence. Linear, unlike a `$`-anchored regex. */
function stripClosingHashes(body: string): string {
  const blank = (c: string | undefined): boolean => c === ' ' || c === '\t';
  let end = body.length;
  while (end > 0 && blank(body[end - 1])) end--;
  let h = end;
  while (h > 0 && body[h - 1] === '#') h--;
  if (h === end) return body;
  if (h === 0) return '';
  if (!blank(body[h - 1])) return body;
  while (h > 0 && blank(body[h - 1])) h--;
  return body.slice(0, h);
}

/** Cells of a pipe-table row: split on `|` outside code spans and not escaped; outer pipes dropped. */
function splitCells(row: string): Array<{ text: string; start: number }> {
  const cells: Array<{ text: string; start: number }> = [];
  let cellStart = 0;
  let inCode = 0;
  for (let i = 0; i < row.length; i++) {
    const c = row[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '`') {
      let run = 1;
      while (row[i + run] === '`') run++;
      if (inCode === 0) inCode = run;
      else if (inCode === run) inCode = 0;
      i += run - 1;
      continue;
    }
    if (c === '|' && inCode === 0) {
      cells.push({ text: row.slice(cellStart, i), start: cellStart });
      cellStart = i + 1;
    }
  }
  cells.push({ text: row.slice(cellStart), start: cellStart });
  // Outer pipes leave an empty first and/or last cell.
  if (cells.length > 1 && !cells[0]!.text.trim() && /^\s*\|/.test(row)) cells.shift();
  if (cells.length > 1 && !cells[cells.length - 1]!.text.trim() && /\|\s*$/.test(row)) cells.pop();
  return cells;
}

// ── Sentence splitting ───────────────────────────────────────────────────────

/** Words that end in a period without ending a sentence. Lowercased, without the final period. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'eg', 'ie', 'vs', 'cf', 'approx', 'incl', 'excl', 'mr', 'mrs', 'dr', 'al', 'n.b', 'a.k.a', 'aka']);

const CLOSERS = new Set([')', ']', '"', "'", '”', '’', '*', '_']);

/**
 * `[start, end)` ranges (in `out` coordinates) of the sentences between `lo` and `hi`. A sentence
 * ends at `.`, `!`, `?` or `…` (plus closing brackets or quotes) followed by whitespace and a
 * character that is not a lowercase letter, outside code spans and links, unless the word before
 * the period is an abbreviation or a number inside a run of text; and at a hard line break.
 */
function splitSentences(out: Rendered, lo: number, hi: number): Array<[number, number]> {
  const chars = out.chars;
  const masked = new Uint8Array(chars.length);
  for (const [a, b] of out.code) masked.fill(1, a, b);
  for (const [a, b] of out.links) masked.fill(1, a, b);
  const breaks = new Set(out.hardBreaks);
  const ranges: Array<[number, number]> = [];
  let start = lo;
  for (let i = lo; i < hi; i++) {
    if (breaks.has(i) && i > start) {
      ranges.push([start, i]);
      start = i;
      continue;
    }
    const c = chars[i]!;
    if (masked[i] || (c !== '.' && c !== '!' && c !== '?' && c !== '…')) continue;
    let j = i + 1;
    while (j < hi && CLOSERS.has(chars[j]!)) j++;
    if (j >= hi) continue;
    if (!/\s/.test(chars[j]!)) continue;
    let k = j;
    while (k < hi && /\s/.test(chars[k]!)) k++;
    if (k >= hi) continue;
    const next = chars[k]!;
    if (/[a-z]/.test(next)) continue;
    if (c === '.' && !periodEndsSentence(chars, i, start)) continue;
    ranges.push([start, j]);
    start = k;
    i = k - 1;
  }
  if (start < hi) ranges.push([start, hi]);
  return ranges;
}

function periodEndsSentence(chars: string[], i: number, floor: number): boolean {
  // The word before the period, dots included ("e.g").
  let w = i;
  const stop = Math.max(floor, i - 40);
  while (w > stop && /[A-Za-z0-9.]/.test(chars[w - 1]!)) w--;
  const word = chars.slice(w, i).join('');
  if (!word) return true;
  if (ABBREVIATIONS.has(word.toLowerCase())) return false;
  if (/^\d+$/.test(word) && w > floor && /\S/.test(chars[w - 1]!)) return false;
  return true;
}

/**
 * The sentences for `ranges` of `out` (whitespace trimmed, empty ones dropped), each with the code
 * and link spans it overlaps clipped to it. Spans are placed by halving over the ranges, so a block
 * of many sentences and many spans stays linear-logarithmic.
 */
function makeSentences(
  out: Rendered,
  ranges: Array<[number, number]>,
  block: number,
  content: string,
  sourceEnd: number,
): Sentence[] {
  const trimmed: Array<[number, number]> = [];
  for (let [a, b] of ranges) {
    while (a < b && /\s/.test(out.chars[a]!)) a++;
    while (b > a && /\s/.test(out.chars[b - 1]!)) b--;
    if (b > a) trimmed.push([a, b]);
  }
  const place = (spans: Array<[number, number]>): Array<Array<[number, number]>> => {
    const per: Array<Array<[number, number]>> = trimmed.map(() => []);
    for (const [s, e] of spans) {
      let lo = 0;
      let hi = trimmed.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (trimmed[mid]![1] <= s) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo; k < trimmed.length && trimmed[k]![0] < e; k++) {
        const [a, b] = trimmed[k]!;
        per[k]!.push([Math.max(s, a) - a, Math.min(e, b) - a]);
      }
    }
    for (const list of per) list.sort((x, y) => x[0] - y[0]);
    return per;
  };
  const code = place(out.code);
  const links = place(out.links);
  const sentences: Sentence[] = [];
  trimmed.forEach(([a, b], k) => {
    const text = out.chars.slice(a, b).join('');
    if (!/[A-Za-z0-9]/.test(text)) return;
    const start = out.map[a]!;
    // The source of a sentence runs on past its last rendered character over what rendering
    // dropped on the same line (a link target, a closing `**`), up to the next sentence.
    const limit = k + 1 < trimmed.length ? out.map[trimmed[k + 1]![0]]! : sourceEnd;
    let end = out.map[b - 1]! + 1;
    let at = end;
    while (at < limit && content[at] !== '\n') at++;
    while (at > end && /\s/.test(content[at - 1]!)) at--;
    end = at;
    sentences.push({
      text,
      start,
      end,
      startLine: lineAt(content, start),
      endLine: lineAt(content, end - 1),
      block,
      indexInBlock: sentences.length,
      codeSpans: code[k]!,
      quoteSpans: quoteSpansOf(text, code[k]!),
      linkSpans: links[k]!,
    });
  });
  return sentences;
}

/** Double-quoted ranges of `text` outside code spans. Straight quotes pair in order; curly ones by shape. */
function quoteSpansOf(text: string, code: Array<[number, number]>): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let open = -1;
  let curlyOpen = -1;
  let ci = 0;
  for (let i = 0; i < text.length; i++) {
    while (ci < code.length && code[ci]![1] <= i) ci++;
    if (ci < code.length && i >= code[ci]![0]) continue;
    const c = text[i];
    if (c === '"') {
      if (open === -1) open = i;
      else {
        spans.push([open, i + 1]);
        open = -1;
      }
    } else if (c === '“') curlyOpen = i;
    else if (c === '”' && curlyOpen !== -1) {
      spans.push([curlyOpen, i + 1]);
      curlyOpen = -1;
    }
  }
  return spans.sort((x, y) => x[0] - y[0]);
}

// Line lookup shared by every sentence of one content: binary search over cached line starts.
let lineStartsFor = '';
let lineStarts: number[] = [0];
function lineAt(content: string, offset: number): number {
  if (content !== lineStartsFor) {
    lineStartsFor = content;
    lineStarts = [0];
    for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  }
  let lo = 0;
  let hi = lineStarts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(1, lo);
}
