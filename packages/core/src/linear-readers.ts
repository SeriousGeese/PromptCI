/**
 * Readers that each give what one pattern gave, in one pass over the text.
 *
 * A scan runs on any repository, so a line can be built against a pattern. Each pattern replaced
 * here let two of its parts share one run of the input (`\s+(.*)$`, `[-─\s]+(.+)$`), or was tried
 * again from every character of a run (`\/+$`, `#.*$`), so it took time that grows with the square
 * of the line (CodeQL: polynomial regular expression). The readers below walk the text once.
 *
 * Each one says which pattern it replaces, and gives the same answer for every input, the odd ones
 * too: `.` does not match a line break (`\n`, `\r`, U+2028, U+2029) and `\s` does, so `(.*)$` fails
 * on a line that holds one, and the readers keep that. They were checked against the patterns on
 * generated lines.
 */

const LINE_BREAK = /[\n\r\u2028\u2029]/;
const SPACE = /\s/;

/** True when `.` matches every character of `text`, so `(.*)$` can take all of it. */
const isOneLine = (text: string): boolean => !LINE_BREAK.test(text);
const isLineBreak = (ch: string | undefined): boolean => ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
const isSpace = (ch: string | undefined): boolean => ch !== undefined && SPACE.test(ch);
const isBlank = (ch: string | undefined): boolean => ch === ' ' || ch === '\t';

/** The offset of the last line break in `text`, or -1. */
function lastLineBreak(text: string): number {
  let at = text.length - 1;
  while (at >= 0 && !isLineBreak(text[at])) at--;
  return at;
}

/**
 * A question asked of offsets that only move forward: `first(from)` is the first offset at or after
 * `from` that `holds`, or `length`. Each part of the text is looked at once over all the questions.
 *
 * Correct only while each call asks about an offset no earlier than the call before it. The answer
 * to the last question is kept and nothing before it is looked at again, so a call with an earlier
 * `from` gets that kept answer back, and can miss an offset that holds between the two. A caller
 * that needs to go back makes a new one.
 */
function forwardFirst(length: number, holds: (at: number) => boolean): (from: number) => number {
  let found = -1;
  return (from: number): number => {
    if (found < from) {
      found = from;
      while (found < length && !holds(found)) found++;
    }
    return found;
  };
}

// ── Ends of a text ───────────────────────────────────────────────────────────

/**
 * `text` without the run of `marks` at its end: `text.replace(/[marks]+$/, '')`. That pattern tries
 * every run of marks in the text, not only the last, and each one again from every character of it.
 */
export function withoutTrailing(text: string, marks: string): string {
  let end = text.length;
  while (end > 0 && marks.includes(text[end - 1]!)) end--;
  return end === text.length ? text : text.slice(0, end);
}

/** `text` without the dashes at its start and at its end: `text.replace(/^-+|-+$/g, '')`. */
export function withoutEdgeDashes(text: string): string {
  let start = 0;
  while (start < text.length && text[start] === '-') start++;
  let end = text.length;
  while (end > start && text[end - 1] === '-') end--;
  return text.slice(start, end);
}

/**
 * What may stand before the `#` of a comment, and is cut with it: `nothing` (`/#.*$/`), `any space`
 * (`/\s*#.*$/`), `space` (`/\s+#.*$/`: a `#` with no white space before it is not a comment) or
 * `blank` (`/[ \t]+#.*$/`: the same, for spaces and tabs only).
 */
export type SpaceBeforeHash = 'nothing' | 'any space' | 'space' | 'blank';

/** `text` without its `#` comment: `text.replace(/#.*$/, '')` and the three patterns {@link SpaceBeforeHash} names. */
export function withoutHashComment(text: string, before: SpaceBeforeHash): string {
  const fits = before === 'blank' ? isBlank : isSpace;
  // `.*$` does not pass a line break, so a `#` before the last one is not followed by the rest of the text.
  for (let hash = text.indexOf('#', lastLineBreak(text) + 1); hash !== -1; hash = text.indexOf('#', hash + 1)) {
    if (before === 'nothing') return text.slice(0, hash);
    let start = hash;
    while (start > 0 && fits(text[start - 1])) start--;
    if (start < hash || before === 'any space') return text.slice(0, start);
  }
  return text;
}

// ── The value after a key ────────────────────────────────────────────────────

/** What `\s*(.*)$` captures at the start of `rest`, or `\s+(.*)$` when the space is `needed`. */
function lineAfterSpace(rest: string, needed: boolean): string | undefined {
  const text = rest.trimStart();
  if (needed && text.length === rest.length) return undefined;
  return isOneLine(text) ? text : undefined;
}

/** What `\s+(.+)$` captures at the start of `rest`. */
function textAfterSpace(rest: string): string | undefined {
  const text = rest.trimStart();
  const space = rest.length - text.length;
  if (space === 0) return undefined;
  if (text !== '') return isOneLine(text) ? text : undefined;
  // Nothing but white space: the pattern gives the last character of it to `(.+)`.
  const last = rest[rest.length - 1];
  return space >= 2 && !isLineBreak(last) ? last : undefined;
}

/** What `[ \t]*(.*)$` captures at the start of `rest`. */
function lineAfterBlanks(rest: string): string | undefined {
  let at = 0;
  while (isBlank(rest[at])) at++;
  const text = rest.slice(at);
  return isOneLine(text) ? text : undefined;
}

/** A `key: value` mapping line of YAML; `dash` is the `- ` of a list item whose first key this is. */
export type KeyLine = { indent: string; dash: string | undefined; key: string; value: string | undefined };

const KEY_LINE_HEAD = /^(\s*)(-\s+)?([\w.-]+)\s*:/;

/** The parts of a key line: `/^(\s*)(-\s+)?([\w.-]+)\s*:(?:\s+(.*))?$/`. `value` is undefined when nothing follows the colon. */
export function keyLine(line: string): KeyLine | undefined {
  const head = KEY_LINE_HEAD.exec(line);
  if (!head) return undefined;
  const rest = line.slice(head[0].length);
  const value = rest === '' ? undefined : lineAfterSpace(rest, true);
  if (rest !== '' && value === undefined) return undefined;
  return { indent: head[1]!, dash: head[2], key: head[3]!, value };
}

/** The value of a `uses:` entry of a flow mapping: group 1 of `/^\s*uses\s*:\s*(.*)$/`. */
export function usesEntryValue(entry: string): string | undefined {
  const head = /^\s*uses\s*:/.exec(entry);
  return head ? lineAfterSpace(entry.slice(head[0].length), false) : undefined;
}

/** The text of a `- item` line: group 2 of `/^(\s*)-\s+(.*)$/`. */
export function dashItem(line: string): string | undefined {
  const head = /^\s*-/.exec(line);
  return head ? lineAfterSpace(line.slice(head[0].length), true) : undefined;
}

/** The directory a `cd` (or, with `orPushd`, a `pushd`) command names: group 1 of `/^cd\s+(.+)$/` or `/^(?:cd|pushd)\s+(.+)$/`. */
export function cdTarget(segment: string, orPushd = false): string | undefined {
  if (segment.startsWith('cd')) return textAfterSpace(segment.slice(2));
  return orPushd && segment.startsWith('pushd') ? textAfterSpace(segment.slice(5)) : undefined;
}

/** The first line of `frontmatter` that sets `key`, after its colon: group 1 of `/^trigger[ \t]*:[ \t]*(.*)$/m`. */
export function frontmatterScalar(frontmatter: string, key: 'trigger' | 'inclusion'): string | undefined {
  const head = (key === 'trigger' ? /^trigger[ \t]*:/m : /^inclusion[ \t]*:/m).exec(frontmatter);
  if (!head) return undefined;
  let from = head.index + head[0].length;
  while (isBlank(frontmatter[from])) from++;
  let to = from;
  while (to < frontmatter.length && !isLineBreak(frontmatter[to])) to++;
  return frontmatter.slice(from, to);
}

/** The key and value of a frontmatter line: `/^[ \t]*([A-Za-z_]+)[ \t]*:[ \t]*(.*)$/`. */
export function frontmatterKeyLine(line: string): { key: string; value: string } | undefined {
  const head = /^[ \t]*([A-Za-z_]+)[ \t]*:/.exec(line);
  if (!head) return undefined;
  const value = lineAfterBlanks(line.slice(head[0].length));
  return value === undefined ? undefined : { key: head[1]!, value };
}

/** The text of a `- item` line of frontmatter: group 1 of `/^[ \t]*-[ \t]*(.*)$/`. */
export function frontmatterListItem(line: string): string | undefined {
  const head = /^[ \t]*-/.exec(line);
  return head ? lineAfterBlanks(line.slice(head[0].length)) : undefined;
}

/**
 * The event a line under a workflow's `on:` names: group 1 of `/^\s*-?\s*['"]?([\w-]+)['"]?\s*:?/`.
 * A dash is a list marker when a name follows it, and otherwise the start of the name.
 */
export function workflowEventName(line: string): string | undefined {
  const nameAt = (from: number): string | undefined => {
    const start = line[from] === "'" || line[from] === '"' ? from + 1 : from;
    let end = start;
    while (end < line.length && /[\w-]/.test(line[end]!)) end++;
    return end > start ? line.slice(start, end) : undefined;
  };
  let at = 0;
  while (isSpace(line[at])) at++;
  if (line[at] === '-') {
    let after = at + 1;
    while (isSpace(line[after])) after++;
    const listed = nameAt(after);
    if (listed !== undefined) return listed;
  }
  return nameAt(at);
}

// ── Code spans ───────────────────────────────────────────────────────────────

/** A code span: where its opening backticks start, how many they are, and the text between. */
export type CodeSpan = { index: number; ticks: number; text: string };

/**
 * The code spans of `text` that hold at least one character: the matches of `/(`+)([^`]+)\1/g`.
 * A span opens with as many of a run's last backticks as the next run can close.
 */
export function codeSpans(text: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  let from = text.indexOf('`');
  while (from !== -1) {
    let open = from;
    while (text[open] === '`') open++;
    const close = text.indexOf('`', open);
    if (close === -1) break;
    let closeEnd = close;
    while (text[closeEnd] === '`') closeEnd++;
    const ticks = Math.min(open - from, closeEnd - close);
    spans.push({ index: open - ticks, ticks, text: text.slice(open, close) });
    // Backticks the span did not use can open the next one.
    from = close + ticks < closeEnd ? close + ticks : text.indexOf('`', closeEnd);
  }
  return spans;
}

/**
 * `text` with `put` in place of each code span: `text.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, put)`.
 *
 * That pattern opens a span with as many backticks of a run as it can close: all of them when a
 * later run is at least as long, and otherwise the larger of two counts, the longest later run (the
 * span closes there) and half the run (the run closes itself, as an empty span).
 */
export function withoutCodeSpans(text: string, put: '' | ' '): string {
  if (!text.includes('`')) return text;
  // Every run of backticks: where it starts and how long it is.
  const starts: number[] = [];
  const lengths: number[] = [];
  for (let at = text.indexOf('`'); at !== -1; ) {
    let end = at;
    while (text[end] === '`') end++;
    starts.push(at);
    lengths.push(end - at);
    at = text.indexOf('`', end);
  }
  const count = starts.length;
  // The longest run from each run on, and for each run the next one that is longer.
  const longestFrom: number[] = new Array<number>(count + 1).fill(0);
  const nextLonger: number[] = new Array<number>(count).fill(-1);
  const waiting: number[] = [];
  for (let i = count - 1; i >= 0; i--) {
    longestFrom[i] = Math.max(lengths[i]!, longestFrom[i + 1]!);
    while (waiting.length > 0 && lengths[waiting[waiting.length - 1]!]! <= lengths[i]!) waiting.pop();
    nextLonger[i] = waiting.length > 0 ? waiting[waiting.length - 1]! : -1;
    waiting.push(i);
  }
  /** The first run after run `i` of at least `ticks` backticks. One exists when this is asked. */
  const firstOfAtLeast = (i: number, ticks: number): number => {
    let j = i + 1;
    while (lengths[j]! < ticks) j = nextLonger[j]!;
    return j;
  };

  let out = '';
  let kept = 0;
  let run = 0;
  let open = starts[0]!;
  while (run < count) {
    const runEnd = starts[run]! + lengths[run]!;
    const here = runEnd - open;
    const later = longestFrom[run + 1]!;
    const half = Math.floor(here / 2);
    let end: number;
    if (later >= here || later > half) {
      const ticks = Math.min(here, later);
      const closing = firstOfAtLeast(run, ticks);
      end = starts[closing]! + ticks;
      run = closing;
    } else if (half > 0) {
      end = open + 2 * half;
    } else {
      break; // one backtick and none after it
    }
    out += text.slice(kept, open) + put;
    kept = end;
    if (end < starts[run]! + lengths[run]!) {
      open = end;
    } else {
      run++;
      open = starts[run] ?? text.length;
    }
  }
  return out + text.slice(kept);
}

/** True when white space stands between two neighbouring backticks: `/`[^`]*\s[^`]*`/.test(text)`. */
export function hasCodeSpanWithSpace(text: string): boolean {
  let open = text.indexOf('`');
  while (open !== -1) {
    const close = text.indexOf('`', open + 1);
    if (close === -1) return false;
    if (SPACE.test(text.slice(open + 1, close))) return true;
    open = close;
  }
  return false;
}

// ── Paths ────────────────────────────────────────────────────────────────────

/** True when `ref` holds a brace alternation such as `{de,en}`: `/\{[^{}/\\]*,[^{}/\\]*\}/.test(ref)`. */
export function isBraceAlternation(ref: string): boolean {
  let open = false;
  let comma = false;
  for (let at = 0; at < ref.length; at++) {
    const ch = ref[at];
    if (ch === '{') {
      open = true;
      comma = false;
    } else if (ch === '}') {
      if (open && comma) return true;
      open = false;
    } else if (ch === '/' || ch === '\\') {
      open = false;
    } else if (ch === ',') {
      comma = true;
    }
  }
  return false;
}

/**
 * True for a `.md` file somewhere under a `.cursor/rules` directory, every part of the path being
 * at least one character: `/^(?:[^/]+\/)*\.cursor\/rules\/(?:[^/]+\/)*[^/]+\.[mM][dD]$/.test(p)`.
 */
export function isCursorMdRulePath(p: string): boolean {
  const parts = p.split('/');
  const name = parts[parts.length - 1]!;
  if (name.length < 4 || !/\.[mM][dD]$/.test(name) || parts.includes('')) return false;
  for (let i = 0; i + 2 < parts.length; i++) {
    if (parts[i] === '.cursor' && parts[i + 1] === 'rules') return true;
  }
  return false;
}

/**
 * True for a `.md` or `.mdc` file somewhere under a `.continue/rules` directory, in any letter case:
 * `/(?:^|\/)\.continue\/rules\/(?:[^/]+\/)*[^/]+\.(?:md|mdc)$/i.test(p)`.
 */
export function isContinueRulePath(p: string): boolean {
  const parts = p.split('/');
  const extension = /\.(?:md|mdc)$/i.exec(parts[parts.length - 1]!);
  if (!extension || extension.index === 0) return false;
  // Every part after the directory has at least one character, so it starts after the last empty part.
  for (let i = parts.lastIndexOf('') + 1; i + 2 < parts.length; i++) {
    if (/^\.continue$/i.test(parts[i]!) && /^rules$/i.test(parts[i + 1]!)) return true;
  }
  return false;
}

const CLAUDE_COMMANDS = '.claude/commands/';

/**
 * The directory that holds the `.claude/commands` directory of the command file `rel` (`''` for the
 * repository root), or undefined when `rel` is not one: `/^(?:(.*)\/)?\.claude\/commands\/.+\.md$/`,
 * group 1. The last `.claude/commands/` that a file name follows is the one that counts.
 */
export function claudeCommandDir(rel: string): string | undefined {
  if (!rel.endsWith('.md')) return undefined;
  const lastBreak = lastLineBreak(rel);
  const firstBreak = lastBreak === -1 ? rel.length : rel.search(LINE_BREAK);
  // The name is at least one character before `.md`, and `.` does not pass a line break.
  const nameAtMost = rel.length - 4;
  const inner = `/${CLAUDE_COMMANDS}`;
  const innerAtMost = Math.min(firstBreak, nameAtMost - inner.length);
  if (innerAtMost >= 0) {
    const at = rel.lastIndexOf(inner, innerAtMost);
    if (at !== -1 && at + inner.length > lastBreak) return rel.slice(0, at);
  }
  return rel.startsWith(CLAUDE_COMMANDS) && CLAUDE_COMMANDS.length <= nameAtMost && CLAUDE_COMMANDS.length > lastBreak ? '' : undefined;
}

// ── Lines of other formats ───────────────────────────────────────────────────

const isLayoutDash = (ch: string | undefined): boolean => ch === '-' || ch === '─';

/**
 * What follows the connector of a tree-drawing line (`├── src/`, `|-- docs`), or undefined when the
 * line has none: group 1 of `/^(?:[│|]\s*)*(?:[├└][-─\s]+|[|+`][-─]+\s*)(.+)$/`.
 */
export function layoutConnectorEntry(line: string): string | undefined {
  const length = line.length;
  /** What `(.+)$` takes after a connector that ends at `end`; `spare` is how many characters of it the pattern can give back. */
  const entryAfter = (end: number, spare: number): string | undefined => {
    if (end < length) {
      const text = line.slice(end);
      return isOneLine(text) ? text : undefined;
    }
    const last = line[length - 1];
    return spare >= 1 && !isLineBreak(last) ? last : undefined;
  };
  /** A connector of `[-─]+\s*` that starts at `from`. */
  const afterDashes = (from: number): string | undefined => {
    let dashes = from;
    while (isLayoutDash(line[dashes])) dashes++;
    if (dashes === from) return undefined;
    let end = dashes;
    while (isSpace(line[end])) end++;
    // The white space can all be given back, and every dash but the first.
    return entryAfter(end, end - from - 1);
  };

  // `(?:[│|]\s*)*`: the vertical bars of the levels above.
  let at = 0;
  let lastBar = -1;
  while (line[at] === '│' || line[at] === '|') {
    lastBar = at;
    at++;
    while (isSpace(line[at])) at++;
  }
  if (line[at] === '├' || line[at] === '└') {
    let end = at + 1;
    while (isLayoutDash(line[end]) || isSpace(line[end])) end++;
    return end === at + 1 ? undefined : entryAfter(end, end - at - 2);
  }
  if (line[at] === '+' || line[at] === '`') return afterDashes(at + 1);
  // The last bar is the connector itself when dashes follow it directly: `|-- docs`.
  return lastBar !== -1 && line[lastBar] === '|' ? afterDashes(lastBar + 1) : undefined;
}

const BUILD_BACKEND_OPEN = /build-backend\s*=\s*["']/gi;

/** True when a quoted `build-backend` value names poetry: `/build-backend\s*=\s*["'][^"']*poetry[^"']*["']/i.test(content)`. */
export function namesPoetryBuildBackend(content: string): boolean {
  const quote = /["']/g;
  for (const open of content.matchAll(BUILD_BACKEND_OPEN)) {
    quote.lastIndex = open.index + open[0].length;
    const close = quote.exec(content);
    if (!close) return false; // no quote after this one, so no later value either
    if (/poetry/i.test(content.slice(open.index + open[0].length, close.index))) return true;
  }
  return false;
}

/** A command that prose tells the reader to run: the tool, and its arguments as written. */
export type ProseRun = { tool: string; args: string };

const RUN_TOOL = /\brun\s+(pnpm|npm|yarn|bun|node|tsx|ts-node|bash|python|dotnet|docker)\s+/gi;

/**
 * The "run pnpm test" commands of one line of prose: groups 1 and 2 of each match of
 * `/\brun\s+(pnpm|npm|…|docker)\s+(.+?)(?=[.!?](?:\s|$)|[,;!]|$)/gi`. The arguments end before the
 * first sentence mark or comma, and a line break before that means there is no command.
 */
export function proseRunCommands(line: string): ProseRun[] {
  const length = line.length;
  const endsHere = (at: number): boolean => {
    const ch = line[at];
    if (ch === undefined || ch === ',' || ch === ';' || ch === '!') return true;
    return (ch === '.' || ch === '?') && (at + 1 === length || isSpace(line[at + 1]));
  };
  const firstEnd = forwardFirst(length, endsHere);
  const firstBreak = forwardFirst(length, (at) => isLineBreak(line[at]));
  const out: ProseRun[] = [];
  const tool = new RegExp(RUN_TOOL.source, RUN_TOOL.flags);
  for (let m = tool.exec(line); m !== null; m = tool.exec(line)) {
    const rest = m.index + m[0].length;
    const space = m[0].length - m[0].trimEnd().length;
    let start = rest;
    let end = -1;
    if (rest < length && firstBreak(rest) >= firstEnd(rest + 1)) {
      end = firstEnd(rest + 1);
    } else if (space >= 2 && !isLineBreak(line[rest - 1]) && endsHere(rest)) {
      // Nothing to take after the white space: the pattern gives the last character of it to `(.+?)`.
      start = rest - 1;
      end = rest;
    }
    if (end === -1) {
      tool.lastIndex = m.index + 1;
      continue;
    }
    out.push({ tool: m[1]!, args: line.slice(start, end) });
    tool.lastIndex = end;
  }
  return out;
}

/**
 * The text after the first `reason:` of a comment body that a line end follows: group 1 of
 * `/reason:\s*(.+?)(?:\r?\n|$)/i`. A text that ends at a lone `\r`, U+2028 or U+2029 is not one.
 */
export function reasonText(body: string): string | undefined {
  const length = body.length;
  const firstBreak = forwardFirst(length, (at) => isLineBreak(body[at]));
  const endsLine = (at: number): boolean => at === length || body[at] === '\n' || (body[at] === '\r' && body[at + 1] === '\n');
  for (const word of body.matchAll(/reason:/gi)) {
    const spaceFrom = word.index + word[0].length;
    let rest = spaceFrom;
    while (isSpace(body[rest])) rest++;
    // The pattern tries the text after all the white space first, then gives the white space back
    // one character at a time: a text can start in it and end at a line break inside it.
    let lineEnd = firstBreak(rest);
    for (let start = rest; start >= spaceFrom; start--) {
      if (start === length) continue;
      if (isLineBreak(body[start])) lineEnd = start;
      else if (endsLine(lineEnd)) return body.slice(start, lineEnd);
    }
  }
  return undefined;
}
