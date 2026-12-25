/**
 * Rewrites the relative links of text that moves to another folder (#622).
 *
 * `context optimize` moves text from an instruction file into a new document under `Docs/`. A
 * relative link in that text was written against the instruction file's folder:
 * `[guide](CONTRIBUTING.md)` in the root `AGENTS.md` names `CONTRIBUTING.md` at the root, and in
 * `Docs/commands.md` the same target names `Docs/CONTRIBUTING.md`, which does not exist. So each
 * relative target is rewritten to name the same file from the new folder.
 *
 * Rewritten: the targets of inline links and images (`[a](x.md)`, `![a](x.png)`), of reference
 * definitions (`[a]: x.md`) and of the `href` and `src` attributes of an HTML tag (`<a href="x.md">`;
 * `href="x.md"` in a sentence is text). A link to a heading of the same
 * file (`#setup`) is pointed back at the instruction file, unless that heading moved too.
 *
 * Left alone: a target with a scheme (`https:`, `mailto:`), one that starts with `/`, `~` or a
 * drive letter, one that holds a placeholder (`<name>`, `{name}`, `$NAME`, `*`), and anything in a
 * code span, a code fence or an indented code block, where a path is text to copy and not a link.
 *
 * A link's text, like a tag, may be wrapped over the lines of a paragraph, so the open brackets
 * and the open tag are carried from line to line, up to a blank line or a code block.
 *
 * Instruction files also write a link in a subfolder against the repository root, which the
 * directive inventory follows too. So when the caller can say which paths exist (`exists`), a
 * target that names nothing from its own folder and a file from the root is read from the root.
 *
 * Read by hand, one pass per line: no pattern here can back off without bound on a hostile line.
 * Rule-based and deterministic: paths are worked out as text, and nothing but `exists` is asked.
 */

import { scanFencedLines } from './markdown-fences.js';

export interface RebaseLinksInput {
  /** The lines of the new document. */
  lines: readonly string[];
  /** The folder the text was written in, relative to the repository root, with `/`. `''` for the root. */
  fromDir: string;
  /** The folder of the new document, in the same form. */
  toDir: string;
  /** The name of the file the text was written in, for links to its own headings. */
  fromFile: string;
  /** Whether a path, relative to the repository root with `/`, names a file or folder. */
  exists?: (path: string) => boolean;
}

/** `target` from `dir` as a path from the repository root, or undefined when it leaves the repository. */
function fromRoot(target: string, dir: readonly string[]): string | undefined {
  const at = [...dir];
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') at.push(part);
    else if (at.length > 0) at.pop();
    else return undefined;
  }
  return at.join('/');
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const PLACEHOLDER = /[<>{}$*]/;

function segments(dir: string): string[] {
  return dir.split('/').filter((part) => part !== '' && part !== '.');
}

/**
 * `target`, a path written against `fromDir`, as a path against `toDir`. Undefined when it cannot
 * be worked out as text: one of the folders lies outside the repository.
 */
function rebasePath(target: string, fromDir: readonly string[], toDir: readonly string[]): string | undefined {
  if (fromDir.includes('..') || toDir.includes('..')) return undefined;
  // Where the target is, from the repository root: `up` folders above it, then `at`.
  const at = [...fromDir];
  let up = 0;
  for (const part of target.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') at.push(part);
    else if (at.length > 0 && at[at.length - 1] !== '..') at.pop();
    else up++;
  }
  let common = 0;
  if (up === 0) while (common < at.length && common < toDir.length && at[common] === toDir[common]) common++;
  const out: string[] = [];
  for (let i = common; i < toDir.length + up; i++) out.push('..');
  out.push(...at.slice(common));
  const path = out.length === 0 ? '.' : out.join('/');
  return target.endsWith('/') && !path.endsWith('/') ? `${path}/` : path;
}

/** The anchor GitHub gives a heading: lower case, punctuation dropped, spaces as hyphens. */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const HEADING = /^ {0,3}#{1,6}[ \t]+/;

/** The heading text of a line: without its hashes, and without closing hashes. */
function headingText(line: string): string | undefined {
  const mark = HEADING.exec(line);
  if (!mark) return undefined;
  const rest = line.slice(mark[0].length).trim();
  let end = rest.length;
  while (end > 0 && rest[end - 1] === '#') end--;
  return rest.slice(0, end).trimEnd();
}

/** `path` with its percent-escapes read ("%20" is a space), or as written when one is not valid. */
function decoded(path: string): string {
  if (!path.includes('%')) return path;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** One relative target as written against the new folder, or the target unchanged. */
function rebaseTarget(
  target: string,
  fromDir: readonly string[],
  toDir: readonly string[],
  fromFile: string,
  anchors: ReadonlySet<string>,
  exists: ((path: string) => boolean) | undefined,
): string {
  if (target === '' || SCHEME.test(target) || PLACEHOLDER.test(target)) return target;
  if (target.startsWith('/') || target.startsWith('~') || target.startsWith('\\')) return target;
  const cut = target.search(/[?#]/);
  const path = cut < 0 ? target : target.slice(0, cut);
  const rest = cut < 0 ? '' : target.slice(cut);
  if (path === '') {
    // A link to a heading of the file the text came from. It still works if that heading moved too.
    if (!rest.startsWith('#') || anchors.has(rest.slice(1).toLowerCase())) return target;
    const back = rebasePath(fromFile, fromDir, toDir);
    return back === undefined ? target : back + rest;
  }
  // Written against the repository root, in a file of a subfolder: read it the way it was meant.
  // The file is asked for by its name ("my file.md"), and the link stays as written ("my%20file.md").
  let base = fromDir;
  if (exists && fromDir.length > 0 && !fromDir.includes('..')) {
    const named = decoded(path);
    const own = fromRoot(named, fromDir);
    const root = fromRoot(named, []);
    if ((own === undefined || !exists(own)) && root !== undefined && root !== '' && exists(root)) base = [];
  }
  const rebased = rebasePath(path, base, toDir);
  return rebased === undefined ? target : rebased + rest;
}

/**
 * For each character of `line`, whether it is inside a code span. A run of backticks opens a span
 * that the next run of the same length closes; a run that nothing closes is text.
 */
function codeMask(line: string): Uint8Array {
  const mask = new Uint8Array(line.length);
  // The backtick runs, and for each length the positions of its runs, so that "the next run of this
  // length" is a lookup and not a search.
  const runs: Array<{ at: number; length: number }> = [];
  for (let i = 0; i < line.length; ) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let end = i;
    while (end < line.length && line[end] === '`') end++;
    runs.push({ at: i, length: end - i });
    i = end;
  }
  const nextOfLength = new Int32Array(runs.length).fill(-1);
  const lastSeen = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r--) {
    const length = runs[r]!.length;
    nextOfLength[r] = lastSeen.get(length) ?? -1;
    lastSeen.set(length, r);
  }
  for (let r = 0; r < runs.length; ) {
    const close = nextOfLength[r]!;
    if (close < 0) {
      r++;
      continue;
    }
    mask.fill(1, runs[r]!.at, runs[close]!.at + runs[close]!.length);
    r = close + 1;
  }
  return mask;
}

/** A longer target than this is not read: the walk below must stay short from every "](". */
const MAX_TARGET = 1000;

/** Where the link target that starts at `start` ends: `[from, to)`, without a `<` `>` wrapper. */
function targetEnd(line: string, start: number): { from: number; to: number } | undefined {
  let from = start;
  while (line[from] === ' ' || line[from] === '\t') from++;
  const limit = Math.min(line.length, from + MAX_TARGET);
  if (line[from] === '<') {
    // "<docs/my file.md>" is a target only when the link ends after it, or a title follows. In
    // "(<name>.md)" the brackets are a placeholder, and the target is read as plain text below.
    let close = from + 1;
    while (close < limit && line[close] !== '>') close++;
    if (close >= limit) return undefined;
    let after = close + 1;
    while (after < limit && (line[after] === ' ' || line[after] === '\t')) after++;
    const next = line[after];
    if (next === ')' || next === '"' || next === "'" || next === '(') return { from: from + 1, to: close };
  }
  // Up to a space or the bracket that closes the link. Brackets inside a target come in pairs.
  let depth = 0;
  let to = from;
  for (; to < limit; to++) {
    const ch = line[to]!;
    if (ch === ' ' || ch === '\t') break;
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (depth === 0) break;
      depth--;
    }
  }
  if (to === from || to >= limit) return undefined;
  // A link ends with ")", after an optional title: "[a](b c)" is not a link.
  let after = to;
  while (after < limit && (line[after] === ' ' || line[after] === '\t')) after++;
  const next = line[after];
  return next === ')' || next === '"' || next === "'" || next === '(' ? { from, to } : undefined;
}

const isLetter = (ch: string | undefined): boolean => ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));

/** True when a tag name starts at `at`: letters, digits and dashes, then white space, `/`, `>` or the end. */
function isTagName(line: string, at: number): boolean {
  if (!isLetter(line[at])) return false;
  let end = at + 1;
  while (isLetter(line[end]) || (line[end]! >= '0' && line[end]! <= '9') || line[end] === '-') end++;
  const next = line[end];
  return next === undefined || next === ' ' || next === '\t' || next === '\r' || next === '/' || next === '>';
}

/**
 * Where an attribute name can stand: 1 for each character that is inside an HTML start tag
 * (`<a …>`, `<img …>`) and outside its quoted values. `open` says that a tag of an earlier line is
 * still open, and the answer says the same for the next line. One pass: a quote with no partner on
 * the line is looked for once.
 */
function tagMask(line: string, code: Uint8Array, open: boolean): { inTag: Uint8Array; open: boolean } {
  const inTag = new Uint8Array(line.length);
  const alone: Record<string, boolean> = { '"': false, "'": false };
  for (let i = 0; i < line.length; i++) {
    if (code[i]) continue;
    const ch = line[i]!;
    if (!open) {
      if (ch === '<' && isTagName(line, i + 1)) open = true;
    } else if (ch === '>') {
      open = false;
    } else if (ch === '"' || ch === "'") {
      if (alone[ch]) continue;
      const close = line.indexOf(ch, i + 1);
      if (close < 0) alone[ch] = true;
      else i = close;
    } else {
      inTag[i] = 1;
    }
  }
  return { inTag, open };
}

/** What a line of a paragraph leaves open for the next one. */
interface Carried {
  /** An HTML tag is open. */
  tagOpen: boolean;
  /** How many `[` are open: a link's text may be wrapped. */
  brackets: number;
}

/**
 * The link targets of one line that is not in a code block: `[from, to)` ranges, in order.
 * `carried` is what the lines before left open; it is updated for the next line.
 */
function targetsOf(line: string, carried: Carried): Array<{ from: number; to: number }> {
  const mask = codeMask(line);
  const found: Array<{ from: number; to: number }> = [];

  // A reference definition: "[label]: target". A footnote ("[^1]: text") is not one.
  const definition = /^ {0,3}\[(?!\^)/.exec(line);
  if (definition) {
    const close = line.indexOf(']', definition[0].length);
    if (close > definition[0].length && line[close + 1] === ':') {
      let from = close + 2;
      while (line[from] === ' ' || line[from] === '\t') from++;
      let to = from;
      if (line[from] === '<') {
        // A target in angle brackets may hold spaces.
        const end = line.indexOf('>', from + 1);
        if (end <= from + 1) {
          carried.tagOpen = false;
          carried.brackets = 0;
          return found;
        }
        from++;
        to = end;
      } else {
        while (to < line.length && line[to] !== ' ' && line[to] !== '\t' && line[to] !== '\r') to++;
      }
      // Only a title may follow the target: "[Note]: see the docs" is a sentence, not a definition.
      let after = line[to] === '>' ? to + 1 : to;
      while (line[after] === ' ' || line[after] === '\t' || line[after] === '\r') after++;
      const next = line[after];
      if (to > from && (next === undefined || next === '"' || next === "'" || next === '(')) found.push({ from, to });
      carried.tagOpen = false;
      carried.brackets = 0;
      return found;
    }
  }

  // Inline links and images: "](" after an open "[", on this line or on one before it.
  let open = carried.brackets;
  for (let i = 0; i < line.length; i++) {
    if (mask[i]) continue;
    const ch = line[i]!;
    if (ch === '\\') {
      i++;
    } else if (ch === '[') {
      open++;
    } else if (ch === ']' && open > 0) {
      open--;
      if (line[i + 1] !== '(') continue;
      const target = targetEnd(line, i + 2);
      if (!target) continue;
      found.push(target);
      i = target.to - 1;
    }
  }

  carried.brackets = open;

  // href="…" and src="…" of an HTML tag. In a sentence, outside a tag, they are text.
  const tags = tagMask(line, mask, carried.tagOpen);
  carried.tagOpen = tags.open;
  for (const attribute of ['href=', 'src=']) {
    for (let at = line.indexOf(attribute); at >= 0; at = line.indexOf(attribute, at + 1)) {
      const quote = line[at + attribute.length];
      if ((quote !== '"' && quote !== "'") || !tags.inTag[at] || /[\w-]/.test(line[at - 1] ?? ' ')) continue;
      const from = at + attribute.length + 1;
      const limit = Math.min(line.length, from + MAX_TARGET);
      let to = from;
      while (to < limit && line[to] !== quote) to++;
      if (to < limit) found.push({ from, to });
    }
  }
  // In order. One that overlaps the one before it is dropped by the caller.
  return found.sort((a, b) => a.from - b.from);
}

/** A list item: a bullet or a number, then white space or the end of the line. */
const LIST_START = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/** The width of a line's leading white space. A tab goes to the next stop of four. */
function indentWidth(line: string): number {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') width++;
    else if (line[i] === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

/** `input.lines` with every relative link written against `toDir`. */
export function rebaseLinks(input: RebaseLinksInput): string[] {
  const fromDir = segments(input.fromDir);
  const toDir = segments(input.toDir);
  const fences = scanFencedLines(input.lines.join('\n'));

  const anchors = new Set<string>();
  input.lines.forEach((line, i) => {
    if (fences[i]?.inFence) return;
    const heading = headingText(line.replace(/\r$/, ''));
    if (heading !== undefined) anchors.add(anchorOf(heading));
  });

  // A tag or a link's text can run over several lines of a paragraph. A blank line or a code
  // block ends it.
  const carried: Carried = { tagOpen: false, brackets: 0 };
  const endParagraph = (): void => {
    carried.tagOpen = false;
    carried.brackets = 0;
  };
  // An indented code block: lines indented by four columns or more that follow a blank line, a
  // heading or a code fence. Under a line of text they carry that text on, and in a list they are
  // text of an item.
  let afterBreak = true;
  let inList = false;
  let inCode = false;
  return input.lines.map((line, i) => {
    if (fences[i]?.inFence) {
      endParagraph();
      afterBreak = true;
      inCode = false;
      return line;
    }
    if (line.trim() === '') {
      endParagraph();
      afterBreak = true;
      return line;
    }
    const indent = indentWidth(line);
    if (indent >= 4 && (inCode || (afterBreak && !inList))) {
      endParagraph();
      inCode = true;
      afterBreak = false;
      return line;
    }
    inCode = false;
    const heading = HEADING.test(line);
    if (heading) inList = false;
    else if (LIST_START.test(line)) inList = true;
    else if (afterBreak && indent < 2) inList = false;
    afterBreak = heading;
    const targets = targetsOf(line, carried);
    if (targets.length === 0) return line;
    let out = '';
    let at = 0;
    for (const target of targets) {
      if (target.from < at) continue;
      const written = line.slice(target.from, target.to);
      out += line.slice(at, target.from) + rebaseTarget(written, fromDir, toDir, input.fromFile, anchors, input.exists);
      at = target.to;
    }
    return out + line.slice(at);
  });
}
