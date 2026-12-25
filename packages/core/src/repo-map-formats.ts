/**
 * The small readers behind the repository map (#438): just enough of each
 * format to list what a file declares, and to say when the list may not be the
 * whole truth.
 *
 * None of these is an implementation of its format. Each reads the subset the
 * map needs (a TOML table of strings, a justfile's recipe names, the `use`
 * lines of a go.work, a Gradle settings file's `include` calls, a pom's
 * `<module>` elements, a workflow's `working-directory` keys) and reports
 * anything it cannot enumerate as "not complete", never as "nothing there".
 *
 * The input is untrusted and bounded by the caller (one file, at most
 * `MAX_MANIFEST_BYTES`). Every reader is a single pass or a set of linear
 * scans: nothing here backtracks over the whole text. Deterministic and
 * offline: text in, plain data out.
 */

import * as path from 'node:path';
import { withoutHashComment } from './linear-readers.js';

// ── Paths ────────────────────────────────────────────────────────────────────

/**
 * `target` resolved from the repo-relative POSIX directory `base` (`.` = root),
 * as a repo-relative POSIX directory; `null` when it leaves the repository or
 * cannot be known from the text (absolute, `~`, a variable, a glob, a flag).
 * The checkout root under its usual CI names (`${{ github.workspace }}`,
 * `$GITHUB_WORKSPACE`) is the root, whatever `base` is. A `null` base stays
 * `null`: an unknown directory never stands in for the root.
 */
export function joinRepoDir(base: string | null, target: string): string | null {
  if (base === null) return null;
  let t = target.trim().replace(/^['"]|['"]$/g, '');
  // The checkout root under its usual names: an absolute path to the root, whatever `base` is.
  const ROOT_RE = /^(?:\$\{\{\s*github\.workspace\s*\}\}|\$\{?GITHUB_WORKSPACE\}?)(?=\/|$)/;
  if (ROOT_RE.test(t)) {
    base = '.';
    t = t.replace(ROOT_RE, '.');
  }
  if (!t || t.startsWith('/') || t.startsWith('~') || /^[A-Za-z]:/.test(t) || /[$`%<>{}*?]/.test(t) || t.startsWith('-')) {
    return null;
  }
  const parts = base === '.' ? [] : base.split('/');
  for (const seg of t.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.pop() === undefined) return null;
    } else parts.push(seg);
  }
  return parts.length === 0 ? '.' : parts.join('/');
}

/** `text` with every `open … close` span removed, in one pass; an unclosed span runs to the end. */
function stripDelimited(text: string, open: string, close: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start === -1) return out + text.slice(at);
    out += text.slice(at, start) + ' ';
    const end = text.indexOf(close, start + open.length);
    if (end === -1) return out;
    at = end + close.length;
  }
}

// ── TOML (the subset manifests use) ──────────────────────────────────────────

/** A TOML value that is not a string, array or table (a number, boolean or date), as written. */
export type TomlScalar = { scalar: string };
export type TomlValue = string | TomlScalar | TomlValue[] | TomlTable;
/** A table by key. A `Map`, so a key named `__proto__` or `constructor` is a key like any other (#507). */
export type TomlTable = Map<string, TomlValue>;

/** Arrays and inline tables nested deeper than this are not read. */
const MAX_TOML_DEPTH = 32;

class TomlSyntaxError extends Error {}

function tomlFail(): never {
  throw new TomlSyntaxError();
}

/**
 * The tables, strings, arrays and inline tables of a TOML document, or `null`
 * when it is not well formed as far as this reader goes (an unterminated
 * string or array, a key assigned twice, a value where a table is expected).
 * Numbers, booleans and dates are kept as written and not validated.
 */
export function parseTomlSubset(text: string): TomlTable | null {
  try {
    return readToml(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    if (err instanceof TomlSyntaxError) return null;
    throw err;
  }
}

function readToml(src: string): TomlTable {
  let i = 0;
  const root: TomlTable = new Map();
  let current = root;

  const skipSpace = (): void => {
    while (src[i] === ' ' || src[i] === '\t') i++;
  };
  /** Spaces, line ends and comments: what may sit between the items of an array. */
  const skipBlank = (): void => {
    for (;;) {
      skipSpace();
      if (src[i] === '#') while (i < src.length && src[i] !== '\n') i++;
      else if (src[i] === '\n' || src[i] === '\r') i++;
      else return;
    }
  };
  /** Nothing but a comment may follow on the line. */
  const endOfLine = (): void => {
    skipSpace();
    if (src[i] === '#') while (i < src.length && src[i] !== '\n') i++;
    if (i >= src.length) return;
    if (src[i] === '\r') i++;
    if (src[i] !== '\n') tomlFail();
    i++;
  };

  /** The character an escape at `src[i]` (a backslash) stands for. */
  const escape = (): string => {
    const c = src[i + 1];
    i += 2;
    switch (c) {
      case 'b': return '\b';
      case 't': return '\t';
      case 'n': return '\n';
      case 'f': return '\f';
      case 'r': return '\r';
      case '"': return '"';
      case '\\': return '\\';
      case 'u':
      case 'U': {
        const length = c === 'u' ? 4 : 8;
        const hex = src.slice(i, i + length);
        if (hex.length !== length || !/^[0-9A-Fa-f]+$/.test(hex)) tomlFail();
        const codePoint = parseInt(hex, 16);
        if (codePoint > 0x10ffff) tomlFail();
        i += length;
        return String.fromCodePoint(codePoint);
      }
      default:
        return tomlFail();
    }
  };
  const basicString = (): string => {
    i++;
    let out = '';
    for (;;) {
      const ch = src[i];
      if (ch === undefined || ch === '\n') tomlFail();
      if (ch === '"') {
        i++;
        return out;
      }
      if (ch === '\\') out += escape();
      else {
        out += ch;
        i++;
      }
    }
  };
  const literalString = (): string => {
    const end = src.indexOf("'", i + 1);
    const out = end === -1 ? tomlFail() : src.slice(i + 1, end);
    if (out.includes('\n')) tomlFail();
    i = end + 1;
    return out;
  };
  const multiLineString = (quote: string): string => {
    i += 3;
    if (src[i] === '\r') i++;
    if (src[i] === '\n') i++;
    if (quote === "'''") {
      const end = src.indexOf(quote, i);
      const out = end === -1 ? tomlFail() : src.slice(i, end);
      i = end + 3;
      return out;
    }
    let out = '';
    for (;;) {
      const ch = src[i];
      if (ch === undefined) tomlFail();
      if (src.startsWith(quote, i)) {
        i += 3;
        return out;
      }
      if (ch === '\\' && /^\\[ \t]*\r?\n/.test(src.slice(i, i + 256))) {
        // A line-ending backslash: the line end and the next line's indentation are dropped.
        i++;
        while (src[i] === ' ' || src[i] === '\t' || src[i] === '\r' || src[i] === '\n') i++;
      } else if (ch === '\\') out += escape();
      else {
        out += ch;
        i++;
      }
    }
  };
  const string = (): string => {
    if (src.startsWith('"""', i)) return multiLineString('"""');
    if (src.startsWith("'''", i)) return multiLineString("'''");
    return src[i] === '"' ? basicString() : literalString();
  };

  /** A key, dotted or not: `a`, `a.b`, `"a b".c`. */
  const key = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      skipSpace();
      if (src[i] === '"') parts.push(basicString());
      else if (src[i] === "'") parts.push(literalString());
      else {
        const start = i;
        while (i < src.length && /[A-Za-z0-9_-]/.test(src[i]!)) i++;
        if (i === start) tomlFail();
        parts.push(src.slice(start, i));
      }
      skipSpace();
      if (src[i] !== '.') return parts;
      i++;
    }
  };

  /** The table at `parts` under `from`, made on the way; the last table of an array of tables. */
  const descend = (from: TomlTable, parts: string[]): TomlTable => {
    let table = from;
    for (const part of parts) {
      let next = table.get(part);
      if (next === undefined) {
        next = new Map();
        table.set(part, next);
      } else if (Array.isArray(next)) next = next[next.length - 1];
      if (!(next instanceof Map)) tomlFail();
      table = next;
    }
    return table;
  };

  const value = (depth: number): TomlValue => {
    if (depth > MAX_TOML_DEPTH) tomlFail();
    const ch = src[i];
    if (ch === '"' || ch === "'") return string();
    if (ch === '[' || ch === '{') {
      const close = ch === '[' ? ']' : '}';
      const items: TomlValue[] = [];
      const table: TomlTable = new Map();
      i++;
      for (;;) {
        skipBlank();
        if (src[i] === close) break;
        if (ch === '[') items.push(value(depth + 1));
        else assign(table, depth + 1);
        skipBlank();
        if (src[i] === ',') i++;
        else if (src[i] !== close) tomlFail();
      }
      i++;
      return ch === '[' ? items : table;
    }
    const start = i;
    while (i < src.length && /[A-Za-z0-9_+.:-]/.test(src[i]!)) i++;
    if (i === start) tomlFail();
    return { scalar: src.slice(start, i) };
  };

  function assign(table: TomlTable, depth: number): void {
    const parts = key();
    if (src[i] !== '=') tomlFail();
    i++;
    skipSpace();
    const leaf = parts.pop()!;
    const target = descend(table, parts);
    if (target.has(leaf)) tomlFail();
    target.set(leaf, value(depth));
  }

  for (;;) {
    skipBlank();
    if (i >= src.length) return root;
    if (src.startsWith('[[', i)) {
      i += 2;
      const parts = key();
      if (!src.startsWith(']]', i)) tomlFail();
      i += 2;
      endOfLine();
      const leaf = parts.pop()!;
      const parent = descend(root, parts);
      let list = parent.get(leaf);
      if (list === undefined) {
        list = [];
        parent.set(leaf, list);
      }
      if (!Array.isArray(list)) tomlFail();
      current = new Map();
      list.push(current);
    } else if (src[i] === '[') {
      i++;
      const parts = key();
      if (src[i] !== ']') tomlFail();
      i++;
      endOfLine();
      current = descend(root, parts);
    } else {
      assign(current, 0);
      endOfLine();
    }
  }
}

/** The table at `keys` under `table`, or `undefined` when a step is missing or is not a table. */
export function tomlTable(table: TomlTable, ...keys: string[]): TomlTable | undefined {
  let at: TomlValue | undefined = table;
  for (const key of keys) {
    if (!(at instanceof Map)) return undefined;
    at = at.get(key);
  }
  return at instanceof Map ? at : undefined;
}

/** `value` as a list of strings; `undefined` when it is anything else (so "not a list" is not "an empty list"). */
export function tomlStrings(value: TomlValue | undefined): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((v): v is string => typeof v === 'string') ? value : undefined;
}

// ── justfile ─────────────────────────────────────────────────────────────────

/** What a justfile, a Makefile or a table of scripts declares. */
export type DeclaredNames = {
  names: string[];
  /** False when the file can define names this reader cannot list. */
  complete: boolean;
};

/**
 * The recipes and aliases of a justfile. Recipe bodies (indented lines),
 * settings, assignments and attributes are skipped. `import` and `mod` bring
 * recipes from files this does not follow, `set fallback` sends a missing
 * recipe to a parent directory's justfile, and a multi-line string at the top
 * level can hold lines that look like recipes: each leaves the list
 * not complete.
 */
export function parseJustfile(text: string): DeclaredNames {
  const names = new Set<string>();
  let complete = true;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw || raw[0] === ' ' || raw[0] === '\t' || raw[0] === '#') continue;
    // A string or backtick block opened here and closed on a later line.
    for (const fence of ['"""', "'''", '```']) if ((raw.split(fence).length - 1) % 2 === 1) complete = false;
    // Attributes stand on their own line, or before the recipe on the same one (`[no-cd] [linux] build:`).
    const line = raw[0] === '[' ? raw.replace(/^(?:\[[^\]]*\]\s*)+/, '') : raw;
    if (!line) continue;
    if (/^(?:import|mod)\??(?:\s|$)/.test(line)) {
      complete = false;
      continue;
    }
    // `set fallback`: a recipe this file lacks is looked for in the justfile of a parent directory.
    if (/^set\s+fallback\b(?!\s*:=\s*false\b)/.test(line)) {
      complete = false;
      continue;
    }
    const alias = /^alias\s+([A-Za-z_][\w-]*)\s*:=/.exec(line);
    if (alias) {
      names.add(alias[1]!);
      continue;
    }
    if (/^(?:set|export|unexport)\s/.test(line) || line[0] === '[') continue;
    const head = /^@?([A-Za-z_][\w-]*)(?=[\s:])/.exec(line);
    if (!head) continue;
    // Parameters may carry defaults (`target="a:b"`): quoted text never holds the recipe's colon.
    const rest = line.slice(head[0].length).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '');
    const colon = rest.indexOf(':');
    if (colon === -1 || rest[colon + 1] === '=') continue; // not a recipe, or `name := value`
    names.add(head[1]!);
  }
  return { names: [...names].sort(), complete };
}

// ── go.work ──────────────────────────────────────────────────────────────────

/** The directories a go.work lists with `use`, as written; `null` when a `use (` block is never closed. */
export function parseGoWork(text: string): string[] | null {
  const uses: string[] = [];
  const unquote = (v: string): string => v.trim().replace(/^(["`])(.*)\1$/, '$2');
  let inUse = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (inUse) {
      if (line === ')') inUse = false;
      else uses.push(unquote(line));
      continue;
    }
    if (/^use\s*\($/.test(line)) inUse = true;
    else {
      const one = /^use\s+(\S.*)$/.exec(line);
      if (one) uses.push(unquote(one[1]!));
    }
  }
  return inUse ? null : uses;
}

// ── Gradle settings ──────────────────────────────────────────────────────────

/** `text` without `//` and block comments, quotes respected (`"https://…"` is not a comment). */
function stripSlashComments(text: string): string {
  let out = '';
  let quote: string | null = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        out += ch + (text[i + 1] ?? '');
        i += 2;
        continue;
      }
      // A line end closes a quote too, so one stray quote cannot swallow the file.
      if (ch === quote || ch === '\n') quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * The project directories a `settings.gradle` or `settings.gradle.kts`
 * includes, relative to the settings file: `include ':app', ':lib:core'` gives
 * `app` and `lib/core`, `includeFlat 'tools'` gives `../tools`. Only string
 * literals are read. An `include` with any other argument (a variable, a loop
 * value, an interpolated string) or a `projectDir` that moves a project
 * leaves the list not complete. `includeBuild` names a separate build and is
 * not a member.
 */
export function parseGradleSettings(text: string): DeclaredNames {
  const src = stripSlashComments(text);
  const dirs = new Set<string>();
  let complete = !/\.projectDir\b/.test(src);
  const call = /(?<![\w.$])include(Flat)?\b[ \t]*\(?/g;
  const literal = /\s*(?:'([^'\n]*)'|"([^"\n]*)")/y;
  const comma = /\s*,/y;
  for (let m = call.exec(src); m !== null; m = call.exec(src)) {
    let at = m.index + m[0].length;
    let listed = false;
    for (;;) {
      literal.lastIndex = at;
      const hit = literal.exec(src);
      if (!hit) {
        // A trailing comma before the closing parenthesis is fine; anything else is an argument this cannot read.
        if (!(listed && /^\s*\)/.test(src.slice(at, at + 256)))) complete = false;
        break;
      }
      listed = true;
      const raw = (hit[1] ?? hit[2])!;
      if (hit[2] !== undefined && raw.includes('$')) complete = false;
      else {
        const dir = raw.replace(/^:+/, '').split(':').filter(Boolean).join('/');
        if (dir) dirs.add(m[1] ? `../${dir}` : dir);
      }
      at = literal.lastIndex;
      comma.lastIndex = at;
      if (!comma.test(src)) break;
      at = comma.lastIndex;
    }
  }
  return { names: [...dirs].sort(), complete };
}

// ── Maven ────────────────────────────────────────────────────────────────────

/**
 * The `<module>` directories of a pom.xml (profiles included), relative to
 * it; `null` when the text holds no `<project>` element. A module that names
 * a pom file stands for that file's directory. A module written with a
 * `${property}` leaves the list not complete.
 */
export function parseMavenModules(text: string): DeclaredNames | null {
  const src = stripDelimited(text, '<!--', '-->');
  if (!/<project[\s>/]/.test(src)) return null;
  const modules = new Set<string>();
  let complete = true;
  for (const m of src.matchAll(/<module>([^<]*)<\/module>/g)) {
    const value = m[1]!.trim();
    if (!value) continue;
    if (value.includes('${')) complete = false;
    else modules.add(/\.xml$/i.test(value) ? path.posix.dirname(value.replace(/\\/g, '/')) : value);
  }
  return { names: [...modules].sort(), complete };
}

// ── GitHub Actions workflows: where each step runs ───────────────────────────

export const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;
export const isBlankOrComment = (line: string): boolean => !line.trim() || /^\s*#/.test(line);

/** The value of `key:` among `lines[from..to)` at exactly `indent`, with the index of its line. */
export function keyAt(lines: string[], from: number, to: number, indent: number, key: string): { at: number; value: string } | undefined {
  const re = new RegExp(`^\\s*(?:-\\s+)?${key}\\s*:(.*)$`);
  for (let i = from; i < to; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line)) continue;
    const m = re.exec(line);
    if (!m) continue;
    // The key's own column: after a list dash when the line starts an item.
    const col = line.indexOf(key);
    if (col === indent) return { at: i, value: withoutHashComment(m[1]!, 'space').trim() };
  }
  return undefined;
}

/** The end (exclusive) of the block whose header is `lines[at]`: the next line at or above its indent. */
export function blockEnd(lines: string[], at: number, indent: number): number {
  for (let i = at + 1; i < lines.length; i++) {
    if (isBlankOrComment(lines[i]!)) continue;
    if (indentOf(lines[i]!) <= indent) return i;
  }
  return lines.length;
}

/** `defaults: run: working-directory:` inside `lines[from..to)`, keys at `indent`; `undefined` when not set. */
function defaultsWorkingDirectory(lines: string[], from: number, to: number, indent: number): string | undefined {
  const defaults = keyAt(lines, from, to, indent, 'defaults');
  if (!defaults) return undefined;
  const dEnd = blockEnd(lines, defaults.at, indent);
  const firstChild = lines.slice(defaults.at + 1, dEnd).find((l) => !isBlankOrComment(l));
  if (!firstChild) return undefined;
  const run = keyAt(lines, defaults.at + 1, dEnd, indentOf(firstChild), 'run');
  if (!run) return undefined;
  const rEnd = blockEnd(lines, run.at, indentOf(firstChild));
  const runChild = lines.slice(run.at + 1, rEnd).find((l) => !isBlankOrComment(l));
  if (!runChild) return undefined;
  return keyAt(lines, run.at + 1, rEnd, indentOf(runChild), 'working-directory')?.value;
}

/**
 * The directory a `run:` step starts in: the step's own `working-directory`, else
 * its job's `defaults.run.working-directory`, else the workflow's, else the
 * checkout root. A `working-directory` under `with:` is an action input, not the
 * step's directory, so only a key beside `run:` counts. `undefined` when the
 * `run:` key at `runAt` is not a step's.
 */
function stepWorkingDirectory(lines: string[], runAt: number): string | null | undefined {
  const runLine = lines[runAt]!;
  const keyCol = runLine.indexOf('run');
  // The step: the list item holding the `run:` key.
  let start = runAt;
  if (!/^\s*-\s/.test(runLine)) {
    for (start = runAt - 1; start >= 0; start--) {
      const l = lines[start]!;
      if (isBlankOrComment(l)) continue;
      if (indentOf(l) < keyCol) break;
    }
    // No list item holds this key: `defaults: run:`, not a step.
    if (start < 0 || !/^\s*-\s/.test(lines[start]!)) return undefined;
  }
  const dashCol = indentOf(lines[start]!);
  const end = blockEnd(lines, start, dashCol);
  const own = keyAt(lines, start, end, keyCol, 'working-directory');
  if (own) return own.value ? joinRepoDir('.', own.value) : null;

  // The job: the line above the `steps:` key that holds this step (the list may sit
  // at the key's own indent: `steps:` then `- run:` in the same column).
  let stepsAt = start - 1;
  for (; stepsAt >= 0; stepsAt--) {
    const l = lines[stepsAt]!;
    if (isBlankOrComment(l)) continue;
    if (indentOf(l) < dashCol || (indentOf(l) === dashCol && !/^\s*-(?:\s|$)/.test(l))) break;
  }
  if (stepsAt < 0 || !/^\s*steps\s*:/.test(lines[stepsAt]!)) return null;
  const jobKeyIndent = indentOf(lines[stepsAt]!);
  let jobAt = stepsAt - 1;
  for (; jobAt >= 0; jobAt--) {
    const l = lines[jobAt]!;
    if (!isBlankOrComment(l) && indentOf(l) < jobKeyIndent) break;
  }
  if (jobAt < 0) return null;
  const jobDir = defaultsWorkingDirectory(lines, jobAt + 1, blockEnd(lines, jobAt, indentOf(lines[jobAt]!)), jobKeyIndent);
  if (jobDir !== undefined) return jobDir ? joinRepoDir('.', jobDir) : null;
  const top = defaultsWorkingDirectory(lines, 0, lines.length, 0);
  if (top !== undefined) return top ? joinRepoDir('.', top) : null;
  return '.';
}

/** One job of a workflow and the directory its `run:` steps start in unless a step says otherwise. */
export type WorkflowJobDir = {
  /** The job's key under `jobs:`. */
  id: string;
  /** 1-based line of that key. */
  line: number;
  /**
   * The job's `defaults.run.working-directory`, else the workflow's, else `.`;
   * repo-relative POSIX. `null` when it is set and cannot be known from the
   * text (an expression, a variable, a path out of the checkout).
   */
  dir: string | null;
};

/** Where the `run:` steps of one workflow start. */
export type WorkflowDirs = {
  /**
   * By the 1-based line of each `run:` key: the directory that step starts in
   * (its own `working-directory`, else its job's, else the workflow's, else
   * `.`), or `null` when it cannot be known. A `cd` inside the script is the
   * caller's to follow.
   */
  runs: Map<number, string | null>;
  /** The jobs under the top-level `jobs:`, in file order. */
  jobs: WorkflowJobDir[];
};

/** A `run:` key, the same line the workflow reader takes a command from. */
const RUN_KEY_RE = /^\s*(?:-\s*)?run:/;

/**
 * The working directory of every `run:` step and every job of a workflow,
 * read line by line (no YAML parser): block mappings only, so a flow mapping
 * (`defaults: { run: { working-directory: x } }`) is not seen.
 */
export function workflowWorkingDirectories(content: string): WorkflowDirs {
  const lines = content.split(/\r?\n/);
  const runs = new Map<number, string | null>();
  for (let i = 0; i < lines.length; i++) {
    if (!RUN_KEY_RE.test(lines[i]!)) continue;
    const dir = stepWorkingDirectory(lines, i);
    if (dir !== undefined) runs.set(i + 1, dir);
  }

  const jobs: WorkflowJobDir[] = [];
  const jobsAt = lines.findIndex((l) => /^jobs\s*:\s*(?:#.*)?$/.test(l));
  if (jobsAt === -1) return { runs, jobs };
  const jobsEnd = blockEnd(lines, jobsAt, 0);
  const firstJob = lines.findIndex((l, i) => i > jobsAt && i < jobsEnd && !isBlankOrComment(l));
  if (firstJob === -1) return { runs, jobs };
  const jobIndent = indentOf(lines[firstJob]!);
  const top = defaultsWorkingDirectory(lines, 0, lines.length, 0);
  for (let i = firstJob; i < jobsEnd; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line) || indentOf(line) !== jobIndent) continue;
    const id = /^\s*['"]?([\w.-]+)['"]?\s*:/.exec(line)?.[1];
    if (!id) continue;
    const end = blockEnd(lines, i, jobIndent);
    const firstKey = lines.findIndex((l, k) => k > i && k < end && !isBlankOrComment(l));
    const own = firstKey === -1 ? undefined : defaultsWorkingDirectory(lines, i + 1, end, indentOf(lines[firstKey]!));
    const value = own ?? top;
    jobs.push({ id, line: i + 1, dir: value === undefined ? '.' : value ? joinRepoDir('.', value) : null });
  }
  return { runs, jobs };
}
