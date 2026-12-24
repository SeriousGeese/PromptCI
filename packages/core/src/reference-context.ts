/**
 * Line-level context that decides whether a path-shaped code span is a claim
 * that a file exists in this checkout. Shared by the dead-reference and skill
 * detectors so both read a line the same way.
 *
 * Each rule was added for a shape seen on real repositories (the detector
 * precision audit, Docs/research/detector-precision/), and each is narrow: it
 * drops only the span the shape describes, never every reference on the line.
 */

import { withoutTrailing } from './linear-readers.js';

/**
 * The target of the markdown link whose LABEL contains `index` on `line`, or
 * `undefined` when `index` is not inside a link label.
 *
 * `[`crates/x/NOTES.md`](../../../crates/x/NOTES.md)` and
 * `[`reverse-changelog.py`](https://github.com/...)`: the label is display
 * text, often shortened, and the link target is what the reader follows.
 */
export type LinkLabel = { start: number; end: number; target: string };

/**
 * The link labels on one line, in order. Read once per line: a caller testing
 * many code spans on a long line checks each against this list rather than
 * re-reading the line per span.
 */
export function linkLabels(line: string): LinkLabel[] {
  // A label may hold code spans and plain text but no nested brackets.
  const re = /\[([^[\]]*)\]\(([^()\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
  const out: LinkLabel[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    const start = m.index + 1;
    out.push({ start, end: start + m[1]!.length, target: m[2]!.replace(/^<|>$/g, '') });
  }
  return out;
}

/**
 * True when the code span at `index` is the label of a link whose target is a
 * URL or a path: the target, not the label, is the reference. A link to an
 * in-page anchor (`[`docs/x.md`](#setup)`) leaves the label as the only path
 * on offer, so it is still read. Pass the line's {@link linkLabels} when
 * checking several spans on it.
 */
export function isLinkLabelWithTarget(line: string, index: number, labels: LinkLabel[] = linkLabels(line)): boolean {
  for (const label of labels) {
    if (label.start > index) return false;
    if (index < label.end) return label.target !== '' && !label.target.startsWith('#');
  }
  return false;
}

/**
 * The file an imperative step on its own line asks the reader to write:
 * "Create `.github/workflows/security.yml`:", "2. Add `docs/notes.md`.".
 * Only a whole-line step whose single code span follows the verb counts, so
 * "See `docs/x.md` and create a branch" is not read as one.
 */
export function imperativeCreationTarget(line: string): string | undefined {
  const m = /^\s*(?:(?:\d+[.)]|[-*+])\s+)?(?:create|add|write|scaffold)\s+(?:a\s+|an\s+|the\s+|new\s+)*`([^`\s]+)`\s*(?:[:.]\s*)?$/i.exec(line);
  return m?.[1];
}

/**
 * The file a step tells the reader to remove: "**Remove `DRAFT.md` before
 * opening the PR**", "2. Delete `notes.tmp.md`.". The file is meant to be
 * absent, so its absence is not a broken reference. Only a code span that
 * directly follows the verb at the start of the line (after a list marker or
 * bold) counts, and only when the instruction ends there or goes on with a
 * time or condition clause ("before ...", "after ...", "when ..."). So "Do not
 * remove `docs/x.md`", "Remove the entry from `docs/x.md`" and "Remove `x.md`
 * from the index" are still read as references.
 */
export function imperativeRemovalTarget(line: string): string | undefined {
  const m =
    /^\s*(?:(?:\d+[.)]|[-*+])\s+)?(?:\*\*|__)?(?:remove|delete)\s+(?:the\s+)?`([^`\s]+)`(?:\*\*|__)?(?=\s*(?:$|[.,;:!]|-\s|(?:before|after|when|once|until|if|unless)\b))/i.exec(
      line,
    );
  return m?.[1];
}

/**
 * #378: code spans a line says are NOT there: "the repo has no `CLAUDE.md`",
 * "there is no `docs/old.md` any more". Only a span written directly after
 * "has no", "have no", "there is no" or "there are no", and ending the clause
 * (or followed by "file", "yet", "any more"), counts, so "check that
 * `docs/x.md` has no broken links", "`a.md` has no `b.md` section" and "no
 * longer edit `docs/x.md`" still read the span as a reference.
 */
export function statedAbsentNames(line: string): string[] {
  const names = [
    ...line.matchAll(
      /\b(?:has|have|there\s+is|there\s+are)\s+no\s+`([^`\s]+)`(?=\s*(?:$|[.,;:)!]|(?:file|directory|folder|yet|any\s*more)\b))/gi,
    ),
  ].map((m) => m[1]!);
  // A name the same line also cites in another code span ("has no `x.md`; see `x.md`") is
  // read as a reference there, so it is not dropped.
  return names
    .filter((name) => line.split(`\`${name}\``).length === 2)
    .map((name) => name.replace(/^\.\//, ''));
}

/** Most names {@link alternativeFileNames} reads as one choice. */
const MAX_ALTERNATIVES = 6;

/** The extension of a bare name, `.ruff.toml` and `ruff.toml` alike: `.toml`; `''` when it has none. */
function extensionOf(name: string): string {
  const dot = name.replace(/^\./, '').lastIndexOf('.');
  return dot === -1 ? '' : name.replace(/^\./, '').slice(dot).toLowerCase();
}

/**
 * Bare file names offered as alternatives for one file: "the `pyproject.toml`,
 * `tool.toml`, or `.tool.toml` file". The sentence describes whichever of the
 * names a project uses, not one file per name, so each group is returned for
 * the caller to judge as a whole. Only bare names (no directory, so all in the
 * same place) with one shared extension, joined by "or" and followed by the
 * word "file", count.
 */
export function alternativeFileNames(line: string): string[][] {
  const groups: string[][] = [];
  // Find "or `last` file", then walk back over "`a`, `b`," by index: linear on
  // a hostile line of thousands of comma-joined code spans.
  for (const m of line.matchAll(/\bor\s+`([^`\s/\\]+)`\s+file\b/gi)) {
    const names = [m[1]!];
    let end = m.index; // exclusive end of the text still to read, backwards
    const skipSpace = (): void => {
      while (end > 0 && /\s/.test(line[end - 1]!)) end--;
    };
    skipSpace();
    if (line[end - 1] === ',') {
      end--;
      skipSpace();
    }
    // A choice of names for one file is short; a longer run is a list of
    // something else, and the cap keeps the caller's per-name lookups bounded.
    let broken = false;
    while (end > 0 && line[end - 1] === '`' && names.length <= MAX_ALTERNATIVES) {
      const open = line.lastIndexOf('`', end - 2);
      if (open < 0) break;
      const name = line.slice(open + 1, end - 1);
      // A path in the list (`src/ok.ts`, `x.ts`, or `y.ts` file): not one place.
      if (!/^[^`\s/\\]+$/.test(name)) {
        broken = true;
        break;
      }
      names.push(name); // read backwards; reversed below
      end = open;
      skipSpace();
      if (line[end - 1] !== ',') break;
      end--;
      skipSpace();
    }
    if (broken || names.length < 2 || names.length > MAX_ALTERNATIVES) continue;
    const ext = extensionOf(names[0]!);
    if (names.every((n) => extensionOf(n) === ext)) groups.push(names.reverse());
  }
  return groups;
}

/**
 * The hidden-file twin of a bare name in its own list: `.tool.toml` for
 * `tool.toml` and the other way round. A list that offers both forms is a
 * tool's config file names, the one shape {@link alternativeFileNames} groups
 * are trusted for.
 */
export function hasDotTwin(name: string, group: readonly string[]): boolean {
  const twin = name.startsWith('.') ? name.slice(1) : `.${name}`;
  return group.includes(twin);
}

/**
 * Paths a skill's text writes under a run-time directory it creates: with
 * `work_dir="$(mktemp -d)"` or `mkdir -p "$work_dir"` in the same text,
 * `$work_dir/report/diff.json` yields `report/diff.json`. A skill that
 * downloads into that directory and later says "read `report/diff.json`" means
 * the run-time copy, not a file bundled with the skill. A variable the text
 * never creates (`$APP_DIR/src/x.ts`) may point anywhere, the checkout
 * included, so its paths are not returned.
 */
export function runtimeRootedPaths(text: string): string[] {
  const created = createdDirVariables(text);
  if (created.size === 0) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))\/([\w.\-/]+)/g)) {
    const variable = m[1] ?? m[2]!;
    // `$REPO_ROOT/docs/x.md`, `$CLAUDE_PLUGIN_ROOT/scripts/x.py`, `$HOME/...`:
    // a variable that names the checkout, the skill or a home directory points
    // at files that should exist, not at a run-time download.
    if (!created.has(variable) || namesCheckout(variable)) continue;
    const rel = withoutTrailing(m[3]!, './');
    if (rel) out.push(rel);
    if (out.length >= MAX_RUNTIME_PATHS) break;
  }
  return out;
}

/**
 * Variables a text sets to a new directory: `name="$(mktemp -d ...)"`,
 * `name=$(mktemp ...)`, `mkdir [-p] "$name"`.
 */
function createdDirVariables(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Za-z_]\w*)=["']?\$\(\s*mktemp\b/g)) out.add(m[1]!);
  for (const m of text.matchAll(/\bmkdir\s+(?:-[A-Za-z]+\s+)*["']?\$\{?([A-Za-z_]\w*)\}?["']?(?=[\s;&|)]|$)/gm)) out.add(m[1]!);
  return out;
}

/** Words in a variable name that stand for the checkout, a plugin or skill directory, or a home directory. */
const CHECKOUT_VAR_WORDS: ReadonlySet<string> = new Set([
  'root', 'repo', 'repository', 'project', 'workspace', 'checkout', 'plugin', 'skill', 'skills', 'home', 'pwd', 'cwd',
]);

/** True for `REPO_ROOT`, `CLAUDE_PLUGIN_ROOT`, `GITHUB_WORKSPACE`, `projectDir`, `HOME`; false for `report_dir`. */
function namesCheckout(variable: string): boolean {
  return variable
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split('_')
    .some((word) => CHECKOUT_VAR_WORDS.has(word));
}

/** Most run-time paths read from one text: bounds what a hostile file can build. */
const MAX_RUNTIME_PATHS = 200;

/**
 * Version and date placeholders: `changelogs/0.MINOR.x.md`,
 * `notes/YYYY-MM-DD.md`. A name counts only when it has several dot-, dash- or
 * underscore-separated parts and EVERY part is one of these tokens, a number
 * or a single lower-case letter, so `PATCH-NOTES.md`, `VERSION_HISTORY.md`,
 * `NAME.md` and `CLAUDE.local.md` are real names and still checked.
 */
const TEMPLATE_TOKENS: ReadonlySet<string> = new Set([
  'MAJOR', 'MINOR', 'PATCH', 'LATEST', 'YYYY', 'MM', 'DD',
]);

/** Example project roots, only as a path's first segment: `./my_project/pyproject.toml`. */
const EXAMPLE_ROOT_RE = /^(?:my|your)[-_]?(?:project|repo|workspace)$/i;

/**
 * #378: a fill-in-the-blank name segment in a "create your own" template:
 * `nodes/YourService/`, `src/YourWidget.ts`. `Your` must be followed by an
 * upper-case word, so `Yourls/` and `yours/` are real names.
 */
const YOUR_NAME_RE = /^Your[A-Z][a-z][A-Za-z0-9]*$/;

/**
 * #378: a kebab or snake "<kind>-name" stand-in for one item of a collection:
 * `skills/skill-name/SKILL.md`, `packages/package_name/`. Only these generic
 * kinds count, in lower case and as a directory, so `display-name/`,
 * `Package-Name/` and a file `app_name.py` are still real names.
 */
const KIND_NAME_RE =
  /^(?:skill|package|plugin|project|component|module|feature|service|app|crate|command|agent|rule|node)[-_]name$/;

/** A template token, alone or after a `v` version prefix (`vYYYY_MM_DD.py`). */
function isTemplateToken(token: string): boolean {
  return TEMPLATE_TOKENS.has(token) || (token.startsWith('v') && TEMPLATE_TOKENS.has(token.slice(1)));
}

/**
 * #436: a directory named with a metasyntactic word (`foo/__init__.py`, `foo/AGENTS.md`): the
 * text shows a pattern. `bar` is left out: it is also a real name (a status bar, a pub).
 */
const METASYNTACTIC_DIR_RE = /^(?:foo|baz|qux|quux)$/;

/** #436: `NNN` in `report_trial_NNN.json`: a run of capital N stands for digits. */
const DIGIT_RUN_TOKEN_RE = /^N{3,}$/;

/** True when a path is a fill-in-the-blank template rather than a real name. */
export function hasTemplateSegment(ref: string): boolean {
  const segments = ref.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length > 1 && EXAMPLE_ROOT_RE.test(segments[0]!)) return true;
  if (segments.slice(0, -1).some((segment) => METASYNTACTIC_DIR_RE.test(segment))) return true;
  // #378: `path/to/file.ts`, the conventional "some path" placeholder.
  if (segments.length > 2 && segments[0] === 'path' && segments[1] === 'to') return true;
  return segments.some((segment, i) => {
    const stem = i === segments.length - 1 ? segment.replace(/\.[A-Za-z0-9]+$/, '') : segment;
    if (YOUR_NAME_RE.test(stem)) return true;
    if (i < segments.length - 1 && KIND_NAME_RE.test(segment)) return true;
    const tokens = stem.split(/[._-]/).filter(Boolean);
    if (tokens.length >= 2 && tokens.some((t) => DIGIT_RUN_TOKEN_RE.test(t))) return true;
    return (
      tokens.length >= 2 &&
      tokens.some(isTemplateToken) &&
      tokens.every((t) => isTemplateToken(t) || /^\d+$/.test(t) || /^[a-z]$/.test(t))
    );
  });
}

/**
 * Bare file names a line lists as the contents of a templated directory:
 * "Artifacts in `runs/<run-name>/`: `report.md`, `run.json`". Each run writes
 * its own copy, so the names describe output, not files of this checkout.
 * Only names written AFTER the templated directory, with no path of their own,
 * are returned.
 */
export function namesUnderTemplatedDir(line: string): string[] {
  const spans = [...line.matchAll(/`([^`\n]+)`/g)];
  const dirAt = spans.findIndex((s) => {
    const text = s[1]!.trim();
    return text.endsWith('/') && /<[A-Za-z][\w-]*>|\{[A-Za-z][\w-]*\}/.test(text);
  });
  if (dirAt === -1) return [];
  return spans
    .slice(dirAt + 1)
    .map((s) => s[1]!.trim())
    .filter((name) => !/[\\/]/.test(name) && /\.[A-Za-z][A-Za-z0-9]*$/.test(name));
}

// ── #387: list and sentence context from the unseen benchmark set ─────────────

const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;

/**
 * An ATX heading's level and text, or `undefined`. Read without a regex that
 * backtracks over trailing white space, so a line of thousands of spaces costs
 * one pass.
 */
function atxHeading(line: string): { level: number; text: string } | undefined {
  const m = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line);
  if (!m) return undefined;
  let text = line.slice(m[0].length).trim();
  const closing = /(?:^|[ \t])#+$/.exec(text);
  if (closing) text = text.slice(0, closing.index).trim();
  return { level: m[1]!.length, text };
}

/** A setext heading underline (`===` or `---`) under a line of text. */
function isSetextUnderline(line: string, previous: string | undefined): boolean {
  return /^ {0,3}(?:=+|-+)[ \t]*$/.test(line) && previous !== undefined && previous.trim() !== '' && !LIST_ITEM_RE.test(previous);
}

/**
 * A heading that marks the files below it as ones to leave alone: "Do Not
 * Modify", "Don't edit", "Never touch", "Out of scope". Only the heading is
 * read: a body sentence such as "a manual edit is overwritten" is not a deny
 * list, and a missing file it names is still reported.
 */
const DENY_HEADING_RE =
  /\b(?:do\s+not|don['’]t|never)\s+(?:modify|edit|touch|change)\b|\bout[-\s]of[-\s]scope\b/i;

/**
 * `line:name` keys for the files a deny list names: under a heading that
 * matches {@link DENY_HEADING_RE}, the code spans that open a list item, joined
 * only by commas, "and" or "or" ("- `X.md`, `Y.md` at the root"). A file such an
 * item names is one an agent must not edit; when it does not exist, nothing
 * sends an agent looking for it. The section ends at the next heading of any
 * kind (ATX or setext) that is not itself a deny list. A span later in the item
 * ("- `gen/` is generated; run `scripts/gen.sh`"), an item that opens with
 * words, prose lines, and lists under any other heading are still checked.
 * `inFence[i]` is true when line i+1 is inside a fenced block.
 */
export function denyListEntries(lines: readonly string[], inFence: readonly boolean[]): Set<string> {
  const out = new Set<string>();
  let inDeny = false;
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    const line = lines[i]!;
    const heading = atxHeading(line);
    if (heading) {
      inDeny = DENY_HEADING_RE.test(heading.text);
      continue;
    }
    if (isSetextUnderline(line, lines[i - 1])) {
      inDeny = DENY_HEADING_RE.test(lines[i - 1]!);
      continue;
    }
    if (!inDeny) continue;
    const marker = LIST_ITEM_RE.exec(line);
    if (!marker) continue;
    // Sticky, so a long run of spans is read in one pass.
    const opening = /`([^`]+)`[ \t]*(?:,[ \t]*)?(?:(?:and|or)[ \t]+)?/y;
    opening.lastIndex = marker[0].length;
    for (let m = opening.exec(line); m; m = opening.exec(line)) out.add(`${i + 1}:${m[1]!.trim()}`);
  }
  return out;
}

/**
 * The file names AI coding tools read their instructions from. A list made of
 * many of them names the convention ("the tool recognises these files"), not
 * files of this checkout.
 */
const INSTRUCTION_FILE_NAMES: ReadonlySet<string> = new Set([
  'AGENTS.md', 'AGENT.md', 'AGENTS.override.md', 'CLAUDE.md', 'CLAUDE.local.md', 'GEMINI.md',
  '.cursorrules', '.windsurfrules', '.clinerules', '.roorules', '.rules',
  '.github/copilot-instructions.md', '.junie/guidelines.md',
]);

/** Distinct instruction-file names a list must hold before it reads as a list of names. */
const MIN_RECOGNISED_NAMES = 5;

/**
 * `line:name` keys for the instruction-file names in a bare list of them: a run
 * of consecutive list items at one indent, each holding nothing but one code
 * span, with at least {@link MIN_RECOGNISED_NAMES} distinct names from
 * {@link INSTRUCTION_FILE_NAMES}. Such a list says which files a tool reads.
 * An item with any text beside its span ("- `CLAUDE.md` imports AGENTS.md")
 * describes this repository's own files and breaks the run, as does a change
 * of indent, and any other file in the run is still checked.
 */
export function recognisedNameListEntries(lines: readonly string[], inFence: readonly boolean[]): Set<string> {
  const out = new Set<string>();
  let run: Array<{ line: number; name: string }> = [];
  let indent = -1;
  const flush = (): void => {
    const known = run.filter((e) => INSTRUCTION_FILE_NAMES.has(e.name));
    if (new Set(known.map((e) => e.name)).size >= MIN_RECOGNISED_NAMES) {
      for (const e of known) out.add(`${e.line}:${e.name}`);
    }
    run = [];
    indent = -1;
  };
  for (let i = 0; i <= lines.length; i++) {
    const m = i < lines.length && !inFence[i] ? /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+`([^`\s]+)`[ \t\r]*$/.exec(lines[i]!) : null;
    if (m && indent !== -1 && m[1]!.length !== indent) flush();
    if (m) {
      indent = m[1]!.length;
      run.push({ line: i + 1, name: m[2]!.replace(/^\.\//, '') });
    } else flush();
  }
  return out;
}

/** The most directory spans returned for one name (the nearest ones). */
const MAX_LOCATING = 8;

/**
 * For a bare file name, the directory spans that locate it: code spans of at
 * least two segments ending in `/` (or holding a `node_modules` segment) that
 * come BEFORE the name in the same clause. The clause is read inside the name's
 * paragraph or list item, which may wrap over several lines, and ends at `.`,
 * `!` or `?` followed by white space, at `;`, or at ", then", outside a code
 * span; a table row is its own paragraph. Used to read "read the docs in
 * `node_modules/pkg/docs/` (start with `agents.md` there)" as a file inside
 * that directory, while "edit `dist/`, then update `CHANGELOG.md`" is not.
 * `lineOffsets[i]` is the offset where line i+1 starts. Returns a lookup
 * `(offset, line) => spans` (`line` 1-based); each paragraph is split once,
 * however many names it holds.
 */
export function sentencePathSpans(
  content: string,
  lineOffsets: readonly number[],
  inFence: readonly boolean[],
): (offset: number, line: number) => string[] {
  const lineCount = lineOffsets.length;
  const lineText = (i: number): string =>
    content.slice(lineOffsets[i]!, i + 1 < lineCount ? lineOffsets[i + 1]! : content.length);
  // First line (0-based) of the paragraph or list item each line belongs to; -1 for a break line.
  const paraStart = new Int32Array(lineCount).fill(-1);
  for (let i = 0, open = -1; i < lineCount; i++) {
    const text = lineText(i);
    if (inFence[i] === true || text.trim() === '' || atxHeading(text.replace(/[\r\n]+$/, '')) !== undefined) {
      open = -1;
      continue;
    }
    if (open === -1 || LIST_ITEM_RE.test(text) || /^\s*\|/.test(text)) open = i;
    paraStart[i] = open;
  }
  const locates = (span: string): boolean => {
    if (/\s/.test(span)) return false;
    const segments = span.split('/').filter((s) => s !== '' && s !== '.');
    return segments.length >= 2 && (span.endsWith('/') || segments.includes('node_modules'));
  };
  type Span = { at: number; text: string };
  const clausesOf = new Map<number, Array<{ end: number; spans: Span[] }>>();
  const split = (first: number): Array<{ end: number; spans: Span[] }> => {
    let last = first;
    while (last + 1 < lineCount && paraStart[last + 1] === first) last++;
    const start = lineOffsets[first]!;
    const end = last + 1 < lineCount ? lineOffsets[last + 1]! : content.length;
    const out: Array<{ end: number; spans: Span[] }> = [];
    let spans: Span[] = [];
    let spanStart = -1;
    const close = (to: number): void => {
      out.push({ end: to, spans });
      spans = [];
    };
    for (let i = start; i < end; i++) {
      const c = content[i]!;
      if (c === '\n') spanStart = -1; // a span never runs on past an unmatched backtick's line
      else if (c === '`') {
        if (spanStart === -1) spanStart = i;
        else {
          const text = content.slice(spanStart + 1, i);
          if (locates(text)) spans.push({ at: spanStart, text });
          spanStart = -1;
        }
      } else if (spanStart === -1) {
        if (((c === '.' || c === '!' || c === '?') && /\s/.test(content[i + 1] ?? ' ')) || c === ';') close(i);
        else if (c === ',' && /^,\s+then\b/i.test(content.slice(i, i + 8))) close(i);
      }
    }
    close(end);
    return out;
  };
  return (offset, line) => {
    const first = paraStart[line - 1] ?? -1;
    if (first === -1) return [];
    let clauses = clausesOf.get(first);
    if (clauses === undefined) {
      clauses = split(first);
      clausesOf.set(first, clauses);
    }
    let lo = 0;
    let hi = clauses.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (clauses[mid]!.end < offset) lo = mid + 1;
      else hi = mid;
    }
    // Locating spans only, nearest first and at most MAX_LOCATING of them, found
    // by binary search: one line of thousands of spans stays linear.
    const spans = clauses[lo]!.spans;
    let lo2 = 0;
    let hi2 = spans.length;
    while (lo2 < hi2) {
      const mid = (lo2 + hi2) >> 1;
      if (spans[mid]!.at < offset) lo2 = mid + 1;
      else hi2 = mid;
    }
    return spans.slice(Math.max(0, lo2 - MAX_LOCATING), lo2).map((s) => s.text);
  };
}

/**
 * #436: a path segment written as a bracketed name: `src/inputs/[name].ts`,
 * `__tests__/[feature].spec.ts`. It is a placeholder unless the repository names files that way
 * (bracket routes: `pages/[id].tsx`), which the caller checks.
 */
export function hasBracketPlaceholder(ref: string): boolean {
  return ref
    .replace(/\\/g, '/')
    .split('/')
    .some((segment) => /^[\w.-]{0,60}\[[A-Za-z][\w-]{0,40}\][\w.-]{0,60}$/.test(segment));
}

/**
 * #436: GitHub's address of a reusable workflow, `owner/repo/.github/workflows/file.yml` with
 * an optional `@ref`: the repository it names and the path inside that repository.
 */
export function reusableWorkflowAddress(ref: string): { repo: string; path: string } | undefined {
  const m = /^[\w.-]{1,100}\/([\w.-]{1,100})\/(\.github\/workflows\/[\w.-]{1,200}\.ya?ml)(?:@[\w./-]{1,200})?$/.exec(ref.trim());
  return m ? { repo: m[1]!, path: m[2]! } : undefined;
}

/** Lines above an "its `x`" read for the owner, and the most owners offered. */
const OWNER_LINES_BACK = 3;
const MAX_OWNERS = 12;
const MAX_OWNER_LINE_CHARS = 4000;

/**
 * #436: "Read [the placement skill](../skills/placing/SKILL.md). Its `scripts/split.py` is the
 * report": a path right after "its" / "their" belongs to something the text has just named.
 * Returns what it named, nearest first: the link targets and code spans before the path on its
 * line and on up to {@link OWNER_LINES_BACK} lines above in the same paragraph. Empty when the
 * path does not follow a possessive. The caller looks each one up and reads the path from there;
 * only a file the repository holds from an owner counts.
 */
export function possessiveOwners(lines: readonly string[], line: number, ref: string): string[] {
  const text = lines[line - 1] ?? '';
  if (ref === '' || text.length > MAX_OWNER_LINE_CHARS) return [];
  let at = -1;
  for (let i = text.indexOf(ref); i !== -1; i = text.indexOf(ref, i + 1)) {
    if (/(?:^|[^\w`])(?:its|their)\s+[`([]{0,2}$/i.test(text.slice(Math.max(0, i - 12), i))) {
      at = i;
      break;
    }
  }
  if (at === -1) return [];
  const owners: string[] = [];
  const collect = (source: string): void => {
    const found: Array<{ index: number; value: string }> = [];
    for (const m of source.matchAll(/\]\(<?([^()\s<>]{1,300})>?\)/g)) found.push({ index: m.index, value: m[1]! });
    for (const m of source.matchAll(/`([^`\n]{1,300})`/g)) found.push({ index: m.index, value: m[1]!.trim() });
    found.sort((a, b) => b.index - a.index);
    for (const { value } of found) {
      const owner = value.split('#')[0]!;
      if (owner === '' || /^[a-z][a-z0-9+.-]*:/i.test(owner) || /\s/.test(owner)) continue;
      if (owners.length < MAX_OWNERS && !owners.includes(owner)) owners.push(owner);
    }
  };
  collect(text.slice(0, at));
  for (let back = 1; back <= OWNER_LINES_BACK; back++) {
    const above = lines[line - 1 - back];
    if (above === undefined || above.trim() === '' || /^\s{0,3}#{1,6}\s/.test(above) || above.length > MAX_OWNER_LINE_CHARS) break;
    collect(above);
  }
  return owners;
}
