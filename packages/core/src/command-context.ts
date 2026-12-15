/**
 * What the text around a documented command says about where and how it is run
 * (pcic-1ik0.2, issue #157).
 *
 * A script the root manifest lacks is often defined in the package the text
 * points at ("From `packages/docs/`:", a "Site (from `site/` directory)"
 * heading). The text that counts is narrow on purpose: the command's own line,
 * the sentence or list lead-in that introduces it, the `#` comment lines above
 * it in its block, and the nearest heading. Anything wider silences real
 * findings.
 *
 * Whether a script rewrite may be applied unseen is a different question and is
 * default-deny: see `cautionary` and the single-package rule in command-validity.ts.
 *
 * Pure text work: nothing here touches the filesystem. The detector resolves the
 * directory tokens against the repository.
 */

import { fencedBlocks } from './markdown-fences.js';

/** Per-line structure of one document: where the fences are, so a `# comment` in a block is not a heading. */
export type LineStructure = {
  lines: readonly string[];
  /** `inFence[n - 1]`: line `n` is a fence marker or sits inside a fenced block (closed or not). */
  inFence: readonly boolean[];
  /** Content line number -> the line number of the opening fence of its block. */
  opener: ReadonlyMap<number, number>;
};

export function lineStructure(content: string): LineStructure {
  const lines = content.split(/\r?\n/);
  const inFence = new Array<boolean>(lines.length).fill(false);
  const opener = new Map<number, number>();
  for (const block of fencedBlocks(content)) {
    const last = block.closed ? block.contentStartLine + block.lines.length : lines.length;
    for (let n = block.openLine; n <= last && n <= lines.length; n++) inFence[n - 1] = true;
    for (let n = block.contentStartLine; n < block.contentStartLine + block.lines.length; n++) opener.set(n, block.openLine);
  }
  return { lines, inFence, opener };
}

const ATX_RE = /^ {0,3}(#{1,6})(?:\s|$)/;
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-{2,})\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s/;

/** Every line's heading level, and each heading's parent, worked out once per document (pcic-1ik0.25). */
type HeadingIndex = {
  /** `level[n]`: the heading level of line `n`, 0 when it is not a heading. */
  level: Uint8Array;
  /** `nearest[n]`: the nearest heading line at or above `n`, 0 when there is none. */
  nearest: Int32Array;
  /** `parent[h]`: the nearest heading above heading `h` with a lower level, 0 when there is none. */
  parent: Int32Array;
};
const headingIndexes = new WeakMap<LineStructure, HeadingIndex>();

/**
 * Walking up from every command to its headings re-read the document once per command: 28 s for a
 * file of 20,000 commands with no top-level heading. The walk's answers are read from this index.
 */
function headingIndex(s: LineStructure): HeadingIndex {
  let index = headingIndexes.get(s);
  if (index) return index;
  const count = s.lines.length;
  const level = new Uint8Array(count + 1);
  const nearest = new Int32Array(count + 1);
  const parent = new Int32Array(count + 1);
  const lastAtLevel = new Int32Array(8);
  for (let n = 1; n <= count; n++) {
    level[n] = readHeadingLevel(s, n) ?? 0;
    nearest[n] = level[n] ? n : nearest[n - 1]!;
    if (level[n]) {
      for (let l = 1; l < level[n]!; l++) parent[n] = Math.max(parent[n]!, lastAtLevel[l]!);
      lastAtLevel[level[n]!] = n;
    }
  }
  index = { level, nearest, parent };
  headingIndexes.set(s, index);
  return index;
}

/** The level (1-6) of the heading at line `n`, from the index. */
function headingLevel(s: LineStructure, n: number): number | undefined {
  if (n < 1 || n > s.lines.length) return undefined;
  return headingIndex(s).level[n] || undefined;
}

/** The level (1-6) of the heading at line `n`: ATX, or the text line above a setext underline. Never inside a fence. */
function readHeadingLevel(s: LineStructure, n: number): number | undefined {
  if (n < 1 || n > s.lines.length || s.inFence[n - 1]) return undefined;
  const text = s.lines[n - 1]!;
  const atx = ATX_RE.exec(text);
  if (atx) return atx[1]!.length;
  if (text.trim() === '' || LIST_ITEM_RE.test(text) || /^\s*>/.test(text)) return undefined;
  const next = s.lines[n];
  if (next === undefined || s.inFence[n]) return undefined;
  const underline = SETEXT_UNDERLINE_RE.exec(next);
  return underline ? (underline[1]!.startsWith('=') ? 1 : 2) : undefined;
}

/** Whether line `n` (1-based) is a heading. */
export function isHeadingLine(s: LineStructure, n: number): boolean {
  return headingLevel(s, n) !== undefined;
}

/** The nearest heading at or above line `n`, as a line number. */
export function nearestHeading(s: LineStructure, n: number): number | undefined {
  if (n < 1) return undefined;
  return headingIndex(s).nearest[Math.min(n, s.lines.length)] || undefined;
}

/** The nearest heading at or above line `n` and every heading above it of a lower level (its parents), nearest first. */
export function headingChain(s: LineStructure, n: number): number[] {
  const chain: number[] = [];
  if (n < 1) return chain;
  const { level, nearest, parent } = headingIndex(s);
  for (let h = nearest[Math.min(n, s.lines.length)]!; h !== 0; h = level[h] === 1 ? 0 : parent[h]!) chain.push(h);
  return chain;
}

/** Straight quotes in place of the curly ones, so a marker is found whichever apostrophe the author typed. */
export function normalizeQuotes(text: string): string {
  return text.replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"');
}

export type CommandContext = {
  /**
   * Text that may name the directory the command runs from: its own line, the
   * paragraph or list lead-in that introduces it, the comment lines above it in
   * its block, the nearest heading (for a command written in a heading, the
   * paragraph under it), the list items that enclose it, a `<details>` summary and
   * a table's header row.
   */
  text: string[];
  /**
   * A cautionary or negating marker anywhere that frames the command: its whole heading chain, whole block
   * or paragraph, every enclosing list item, its table row and header, an enclosing blockquote or
   * `<details>` summary, or a trailing comment on its own line. Wide on purpose (non-English cautions
   * are a known gap).
   */
  cautionary: boolean;
  /**
   * The command's own sentence, or the sentence that introduces its block, says
   * un-negated that it runs at the repository root and names no directory itself.
   * A directory named in the same sentence wins over a root phrase.
   */
  explicitRoot: boolean;
  /**
   * #388: the command's own sentence, or the sentence that introduces its block,
   * list or table, says un-negated that it runs inside a workspace package without
   * naming which one ("run `pnpm build` in the package folder").
   */
  inPackageDir: boolean;
};

const ROOT_RE =
  /\b(?:at|in|from|on|under)\s+(?:the\s+)?(?:(?:repo(?:sitory)?|project|workspace|monorepo)\s+)?root\b|\b(?:repo(?:sitory)?|project|workspace|monorepo)\s+root\b|\broot\s+(?:directory|folder|of\s+(?:the\s+)?(?:repo(?:sitory)?|project|monorepo))\b/i;
const NEGATION_RE = /\b(?:not|never|without|instead\s+of|rather\s+than|other\s+than|except|unlike)\b|n't\b/i;
/** Words and marks that say a command is shown as something not to do. Applied to text with straight quotes. */
const CAUTION_RE =
  /\b(?:don'?t|do\s+not|doesn'?t|never|avoid|wrong|bad|incorrect|invalid|broken|deprecated|outdated|obsolete|legacy|old|removed|renamed|anti-?pattern|typo|mistakes?|warning|should\s+not|shouldn'?t|must\s+not|can'?t|cannot|fails?|failing|instead\s+of|no\s+longer|gone|previously|dropped|not\s+(?:this|that|like\s+this|recommended|to))\b|[❌✗✘✖⚠\u{1f6ab}⛔]|~~|<\/?(?:del|s|strike)>|\bbefore\s*:/iu;

/** Up to `max` contiguous non-blank, non-heading, non-fence lines ending at line `from` (1-based). */
function paragraphEndingAt(s: LineStructure, from: number, max: number): string[] {
  const out: string[] = [];
  for (let n = from; n >= 1 && out.length < max; n--) {
    if (s.inFence[n - 1] || isHeadingLine(s, n) || s.lines[n - 1]!.trim() === '') break;
    out.unshift(s.lines[n - 1]!);
  }
  return out;
}

/** The sentence that introduces the list a list item belongs to: the paragraph above the list, past its other items. */
function listLeadIn(s: LineStructure, line: number): string[] {
  for (let n = line - 1; n >= 1 && line - n <= 40; n--) {
    if (s.inFence[n - 1] || isHeadingLine(s, n)) return [];
    const text = s.lines[n - 1]!;
    if (text.trim() === '' || LIST_ITEM_RE.test(text) || /^\s{2,}\S/.test(text)) continue;
    return paragraphEndingAt(s, n, 3);
  }
  return [];
}

function indentOf(text: string): number {
  return /^\s*/.exec(text)![0].replace(/\t/g, '    ').length;
}

/** The list items that enclose line `from` (a list item, or a line or block nested under one), nearest first. */
function ancestorListItems(s: LineStructure, from: number): string[] {
  const out: string[] = [];
  let indent = indentOf(s.lines[from - 1] ?? '');
  for (let n = from - 1; n >= 1 && from - n <= 200 && indent > 0; n--) {
    if (s.inFence[n - 1] || isHeadingLine(s, n)) continue;
    const text = s.lines[n - 1]!;
    if (LIST_ITEM_RE.test(text) && indentOf(text) < indent) {
      out.push(text);
      indent = indentOf(text);
    }
  }
  return out;
}

/**
 * #388: the sentence that introduces a table, the way one introduces a fenced block:
 * the paragraph just above the table's first row (blank lines between them do not
 * break the link). Never a heading, a fence or another table.
 */
const TABLE_DELIMITER_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
function tableLeadIn(s: LineStructure, line: number): string[] {
  let first = line;
  while (first > 1 && line - first < 60 && s.lines[first - 2]!.includes('|') && !s.inFence[first - 2]) first--;
  // Only a real table: its second line is the delimiter row (`| --- | :-: |`).
  if (!TABLE_DELIMITER_RE.test(s.lines[first] ?? '')) return [];
  let n = first - 1;
  while (n >= 1 && s.lines[n - 1]!.trim() === '') n--;
  const paragraph = paragraphEndingAt(s, n, 3);
  return paragraph.some((text) => text.includes('|')) ? [] : paragraph;
}

/**
 * #388: the sentence says the command runs inside a package of the workspace without
 * naming one ("in the package folder", "from within a package directory"; not "the workspace
 * folder", which often means the repository root): a script
 * that only workspace packages define is where the text says it is.
 */
const PACKAGE_DIR_RE =
  /\b(?:in|from|inside|within|under)\s+(?:within\s+|inside\s+)?(?:the|a|an|each|any|every|its|your|that|this)\s+(?:(?:individual|specific|relevant|respective|corresponding|target|given|own)\s+)?(?:package|sub-?package)(?:'s)?\s+(?:folder|directory|dir)\b/i;

/** Contiguous lines around `line` that satisfy `keep`, up to 60 each way (a table, a blockquote). */
function runOfLines(s: LineStructure, line: number, keep: (text: string) => boolean): string[] {
  let first = line;
  while (first > 1 && line - first < 60 && keep(s.lines[first - 2]!)) first--;
  let last = line;
  while (last < s.lines.length && last - line < 60 && keep(s.lines[last]!)) last++;
  return s.lines.slice(first - 1, last);
}

/** Which lines close or open a `<details>` element, read once per document (pcic-1ik0.25). */
const detailsTags = new WeakMap<LineStructure, { closes: Uint8Array; opens: Uint8Array }>();
function detailsTagsOf(s: LineStructure): { closes: Uint8Array; opens: Uint8Array } {
  let tags = detailsTags.get(s);
  if (!tags) {
    const closes = new Uint8Array(s.lines.length);
    const opens = new Uint8Array(s.lines.length);
    s.lines.forEach((text, i) => {
      closes[i] = /<\/details>/i.test(text) ? 1 : 0;
      opens[i] = /<details\b/i.test(text) ? 1 : 0;
    });
    tags = { closes, opens };
    detailsTags.set(s, tags);
  }
  return tags;
}

/** The `<summary>` text of the `<details>` element that encloses line `from`, if any. */
function enclosingSummary(s: LineStructure, from: number): string[] {
  let depth = 0;
  const { closes, opens } = detailsTagsOf(s);
  for (let n = from - 1; n >= 1 && from - n <= 300; n--) {
    const text = s.lines[n - 1]!;
    if (closes[n - 1]) depth++;
    if (opens[n - 1]) {
      if (depth > 0) {
        depth--;
        continue;
      }
      const block = s.lines.slice(n - 1, Math.min(s.lines.length, n + 6)).join('\n');
      return /<summary[\s\S]*?<\/summary>/i.exec(block)?.slice(0, 1) ?? [text];
    }
  }
  return [];
}

const CLAUSE_END = '.!?;:';

/**
 * The matches of /[^.!?;:]+(?:[.!?;:]+(?=\s|$)|$)/g, in order, or `null` when there are none,
 * without its backtracking (#436): on a long run whose terminator is not before whitespace
 * (`a/a/a/.../x.md`) the regex gave the run back one character at a time from every start,
 * seconds on one 60 KB code span. A run of other characters and the terminators after it match
 * when whitespace or the end follows; if not, the regex finds nothing until past those terminators.
 */
export function clauseMatches(text: string): string[] | null {
  const out: string[] = [];
  const len = text.length;
  let i = 0;
  while (i < len) {
    if (CLAUSE_END.includes(text[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j < len && !CLAUSE_END.includes(text[j]!)) j++;
    let k = j;
    while (k < len && CLAUSE_END.includes(text[k]!)) k++;
    if (k === len || /\s/.test(text[k]!)) out.push(text.slice(i, k));
    i = k;
  }
  return out.length > 0 ? out : null;
}

/** Splits text into sentences (and colon clauses); a terminator counts only before whitespace or the end. */
export function sentencesOf(text: string): string[] {
  return (clauseMatches(text) ?? [text]).map((x) => x.trim()).filter(Boolean);
}

/** The sentence of `lineText` that holds `command` (the whole line when it is not found in it). */
function sentenceHolding(lineText: string, command: string): string {
  const at = lineText.indexOf(command);
  if (at === -1) return lineText;
  let cursor = 0;
  for (const raw of clauseMatches(lineText) ?? [lineText]) {
    const end = cursor + raw.length;
    if (at < end) return raw.trim();
    cursor = end;
  }
  return lineText;
}

/**
 * The text that frames the command at `line` (1-based; `command` is its text).
 * `namesDirectory` says whether a piece of text names an existing directory.
 */
export function commandContext(
  s: LineStructure,
  line: number,
  command: string,
  namesDirectory: (text: string) => boolean,
): CommandContext {
  const own = s.lines[line - 1] ?? '';
  const text: string[] = [own];
  const open = s.opener.get(line);
  const rootCandidates: string[] = [];
  let anchor = line;
  let introduction: string[] = [];

  if (open !== undefined) {
    anchor = open;
    for (let n = line - 1; n > open; n--) {
      const above = s.lines[n - 1]!.trim();
      if (!above.startsWith('#')) break;
      text.push(above);
    }
    // The blank lines between an introducing sentence and its block do not break the link.
    let intro = open - 1;
    while (intro >= 1 && s.lines[intro - 1]!.trim() === '') intro--;
    introduction = paragraphEndingAt(s, intro, 4);
    // A trailing comment on the command line can say where it runs (`npm run dev  # at the repo root`).
    rootCandidates.push(own);
  } else if (LIST_ITEM_RE.test(own)) {
    introduction = listLeadIn(s, line);
    rootCandidates.push(sentenceHolding(own, command));
  } else if (!isHeadingLine(s, line)) {
    introduction = paragraphEndingAt(s, line - 1, 3);
    rootCandidates.push(sentenceHolding(own, command));
  }
  text.push(...introduction);
  // What encloses the command: the list items it sits under, a <details> summary, a table's header row.
  const around: string[] = [...ancestorListItems(s, anchor), ...enclosingSummary(s, anchor)];
  // Sentences that may say "in the package folder": never a heading.
  const placing: string[] = rootCandidates.slice();
  if (own.includes('|') && open === undefined) {
    const table = runOfLines(s, line, (t) => t.includes('|'));
    around.push(...table.slice(0, 2));
    // #388: "Run these from within `packages/x`:" above a table places every row.
    const leadIn = tableLeadIn(s, line);
    around.push(...leadIn);
    const leadSentence = sentencesOf(leadIn.join(' ')).pop();
    if (leadSentence) placing.push(leadSentence);
  }
  text.push(...around);
  const lastIntroSentence = sentencesOf(introduction.join(' ')).pop();
  if (lastIntroSentence) {
    rootCandidates.push(lastIntroSentence);
    placing.push(lastIntroSentence);
  }

  const headingLines = headingChain(s, anchor);
  const nearest = headingLines[0];
  if (nearest !== undefined) {
    text.push(s.lines[nearest - 1]!);
    rootCandidates.push(s.lines[nearest - 1]!);
  }
  if (isHeadingLine(s, line)) {
    let started = false;
    for (let n = line + 1; n <= s.lines.length && n <= line + 8; n++) {
      if (s.inFence[n - 1] || isHeadingLine(s, n)) break;
      const below = s.lines[n - 1]!;
      if (below.trim() === '') {
        if (started) break;
        continue;
      }
      started = true;
      text.push(below);
      const first = sentencesOf(below)[0];
      if (first) rootCandidates.push(first);
    }
  }

  // Caution is wide on purpose (RULE 2): the whole block, paragraph, table, blockquote and every ancestor heading.
  const scope: string[] = [...text, ...headingLines.map((n) => s.lines[n - 1]!)];
  if (open !== undefined) {
    scope.push(s.lines[open - 1]!);
    let n = open + 1;
    while (n <= s.lines.length && s.opener.get(n) === open) scope.push(s.lines[n++ - 1]!);
    if (n <= s.lines.length && s.inFence[n - 1]) scope.push(s.lines[n - 1]!);
  } else if (!isHeadingLine(s, line)) {
    scope.push(...paragraphEndingAt(s, line, 30));
    for (let n = line + 1; n <= s.lines.length && n <= line + 30; n++) {
      if (s.inFence[n - 1] || isHeadingLine(s, n) || s.lines[n - 1]!.trim() === '') break;
      scope.push(s.lines[n - 1]!);
    }
  }
  if (/^\s*>/.test(own)) scope.push(...runOfLines(s, line, (t) => /^\s*>/.test(t)));
  if (own.includes('|') && open === undefined) scope.push(...runOfLines(s, line, (t) => t.includes('|')));
  const cautionary = CAUTION_RE.test(normalizeQuotes(scope.join('\n')));
  const explicitRoot = rootCandidates.some((sentence) => {
    const plain = normalizeQuotes(sentence);
    return ROOT_RE.test(plain) && !NEGATION_RE.test(plain) && !namesDirectory(sentence);
  });
  // A negation anywhere on the command's own line counts: the sentence split cuts at
  // the colon inside a script name (`lint:other`), which would drop a leading "Never".
  const inPackageDir =
    !NEGATION_RE.test(normalizeQuotes(own)) &&
    placing.some((sentence) => {
      const plain = normalizeQuotes(sentence);
      return PACKAGE_DIR_RE.test(plain) && !NEGATION_RE.test(plain);
    });
  return { text, cautionary, explicitRoot, inPackageDir };
}

/**
 * A backticked token, a bare token ending in `/`, or the argument of `cd`: the
 * ways prose names a directory. A bare `dir/` that runs into a word (`site/index.html`)
 * or a glob (`packages/*`) is a path, not a directory name.
 */
const DIR_TOKEN_RE =
  /`([^`\s]+)`|(?<![\w./@-])((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\/)(?![\w@.*?[{-])|\bcd\s+(?:\.\/)?([\w@.-]+(?:\/[\w@.-]+)*)|\b(?:from|in|inside|under|within|into)\s+(?:the\s+)?([\w@.-]+(?:\/[\w@.-]+)*)/gi;
const NOT_A_DIR_RE = /[*?<>{}[\]$~%\\]/;
const MAX_TOKENS = 24;

/** Candidate directory names in `texts`, in order, without duplicates. They are claims about the text, not yet checked against the repository. */
export function directoryTokens(texts: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(DIR_TOKEN_RE)) {
      const token = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').replace(/^\.\//, '').replace(/\/+$/, '');
      if (!token || token === '.' || NOT_A_DIR_RE.test(token)) continue;
      seen.add(token);
      if (seen.size >= MAX_TOKENS) return [...seen];
    }
  }
  return [...seen];
}

/**
 * #411: prose that tells the reader to change directory ("navigate to the `docs`
 * subdirectory", "cd into the extension", "change into `site/`", "go to `apps/web`").
 * Applied to a line with its code spans removed and straight quotes.
 */
const CHANGE_DIR_PROSE_RE =
  /\b(?:navigate|go|change|move|switch|step)\s+(?:back\s+)?(?:in)?to\b|\bcd\s+into\b|\benter\s+(?:the\s+)?\S+\s+(?:sub-?)?(?:directory|folder|dir)\b/i;
/**
 * A code span that changes directory: `` `cd apps/vscode` ``, `` `pushd site` ``, or one that
 * chains a command after the move (`` `cd apps/vscode && bun run test` ``, #435): the shell
 * stays where the `cd` left it, so the steps after it run there too.
 */
const CD_SPAN_RE = /`\s*(?:\$\s*)?(?:cd|pushd)\s+([^`&|;\s]+)\s*(?:&&[^`]*)?`/g;
/** A fenced line that changes directory, alone or chained (a trailing `# comment` allowed). */
const CD_LINE_RE = /^\s*(?:\$\s*)?(?:cd|pushd)\s+([^&|;\s#]+)\s*(?:&&.*|#.*)?$/;
/** A code span or fenced line that leaves a directory: `popd`, a bare `cd`. */
const LEAVE_RE = /^\s*(?:\$\s*)?(?:popd|cd)\s*(?:#.*)?$/;

/**
 * #411: one directive of an earlier step. `cd` targets resolve against the directory the
 * steps before left (`cd ..` undoes `cd docs`); a prose directive names its directory
 * afresh, as candidate tokens read after the verb; `leave` returns to an unknown place.
 */
export type StepDirective = { kind: 'cd'; target: string } | { kind: 'prose'; tokens: string[] } | { kind: 'leave' };

/** The directives one line of an earlier step gives, left to right. */
function lineDirectives(text: string, fenced: boolean): StepDirective[] {
  if (fenced) {
    const m = CD_LINE_RE.exec(text);
    if (m) return [{ kind: 'cd', target: m[1]! }];
    return LEAVE_RE.test(text) ? [{ kind: 'leave' }] : [];
  }
  const plain = normalizeQuotes(text);
  // "Do not `cd docs` yet", "you don't need to navigate to …": a negated line places nothing.
  if (NEGATION_RE.test(plain.replace(/`[^`]*`/g, ' '))) return [];
  const out: StepDirective[] = [...plain.matchAll(CD_SPAN_RE)].map((m) => ({ kind: 'cd' as const, target: m[1]! }));
  // A `cd` span, chained or not, is read above; the prose test below skips it.
  const prose = plain.replace(/`[^`]*`/g, (span) => (/^`\s*(?:cd|pushd)\s/.test(span) ? ' ' : span));
  // A line that spells the move as a `cd` span ("cd into the extension, `cd apps/vscode`") is
  // read by the span alone: the prose around it describes the same move.
  const verb = out.length > 0 ? null : CHANGE_DIR_PROSE_RE.exec(prose.replace(/`[^`]*`/g, (span) => ' '.repeat(span.length)));
  if (verb) {
    // Only what follows the directive names where to go ("go to the docs in `docs`" reads `docs`).
    const tokens = directoryTokens([prose.slice(verb.index)]);
    if (tokens.length > 0) out.push({ kind: 'prose', tokens });
  }
  return out;
}

/**
 * #411: the directives that the earlier steps of the procedure holding line `line`
 * give, in document order (tokens are not yet checked against the repository).
 * A procedure is a list: the steps are the list item holding the command (its lines
 * above the command) and the earlier items of that same list, with everything nested
 * under them. Only a directive counts (`cd x` in a code span or fenced line, alone or
 * chained, or prose such as "navigate to the `docs` subdirectory"), never a bare
 * mention, and the walk stops at a heading or where the list ends.
 */
export function earlierStepDirectives(s: LineStructure, line: number): StepDirective[] {
  const anchor = s.opener.get(line) ?? line;
  const isItem = (n: number): boolean => !s.inFence[n - 1] && LIST_ITEM_RE.test(s.lines[n - 1] ?? '');
  let item: number | undefined;
  if (isItem(anchor)) item = anchor;
  else {
    const indent = indentOf(s.lines[anchor - 1] ?? '');
    for (let n = anchor - 1; n >= 1 && anchor - n <= 200 && indent > 0; n--) {
      if (isHeadingLine(s, n) && !s.inFence[n - 1]) break;
      if (isItem(n) && indentOf(s.lines[n - 1]!) < indent) {
        item = n;
        break;
      }
    }
  }
  if (item === undefined) return [];
  const itemIndent = indentOf(s.lines[item - 1]!);
  let first = item;
  for (let n = item - 1; n >= 1 && item - n <= 200; n--) {
    const text = s.lines[n - 1]!;
    if (text.trim() === '') continue;
    if (!s.inFence[n - 1] && isHeadingLine(s, n)) break;
    const indent = indentOf(text);
    // Anything at the item's own indent or less that is not a sibling item (a paragraph, a
    // parent item, a fence at the margin) means the list has ended above it.
    if (indent > itemIndent || (indent === itemIndent && isItem(n))) first = n;
    else break;
  }
  const out: StepDirective[] = [];
  for (let n = first; n < anchor; n++) {
    out.push(...lineDirectives(s.lines[n - 1]!, s.inFence[n - 1] === true && s.opener.has(n)));
  }
  return out;
}
