/**
 * Config mismatch (#610): an instruction that states a setting the repository's own config sets
 * differently. One check id per setting, so each can be measured and turned off alone:
 *
 *  - `config-mismatch-indent`: an indentation width or tabs/spaces against Prettier `tabWidth` /
 *    `useTabs` and EditorConfig `indent_style` / `indent_size`.
 *  - `config-mismatch-quotes`: single or double quotes against Prettier `singleQuote`.
 *  - `config-mismatch-semicolons`: semicolons on or off against Prettier `semi`.
 *  - `config-mismatch-dev-port`: the port this project's dev server is said to use against a
 *    literal `--port` in the `vite` or `next dev` script that starts it.
 *  - `config-mismatch-coverage`: a coverage gate against a Jest `coverageThreshold`, a Vitest
 *    `coverage.thresholds` or a coverage.py `fail_under`.
 *  - `config-mismatch-import-alias`: an import alias that no tsconfig `paths`, bundler config or
 *    package.json `imports` in the repository defines, while the nearest tsconfig defines others.
 *
 * Quiet comes first. A sentence states a formatting setting, a port or a coverage gate only when
 * the whole sentence is one of a few plain shapes ("Use 4-space indentation.", "The dev server runs
 * on port 4000.", "Coverage must be at least 90%."), optionally narrowed to JavaScript or
 * TypeScript. Anything else in the sentence (a file type, a path, a package, another service, a
 * qualifier such as "for test names") leaves it unread. The sentence-role layer drops examples,
 * questions, quotations, conditions and headings first. The config side is read only where it is a
 * static literal: JSON, flat YAML, TOML, INI, EditorConfig, and an object literal in a JS or TS
 * config. Nothing is reported when the config is computed, extends a package, sets the value per
 * glob in a way that could cover the files meant, or when two configs disagree with each other.
 * A style rule is held against the JS settings only when it names JS or TS, or when nothing around
 * it names another language and the files it covers are JS and TS only. A port or a coverage gate is
 * read only under headings that name no part of the repository ("Commands", not "Storybook").
 *
 * Findings say "may not match", quote both sides with file and line, and are unscored hints.
 * Deterministic and offline: no clock, no network; the one walk is bounded, and a walk that could
 * not see the whole tree makes the checks say nothing.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import micromatch from 'micromatch';
import type { RepoContext } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import type { RepoTree } from './repo-tree.js';
import { treeFor } from './repo-tree.js';
import { walk } from './dead-references.js';
import { parseJsonc } from './dependency-staleness.js';
import { parseTomlSubset, tomlTable } from './repo-map-formats.js';
import type { TomlValue } from './repo-map-formats.js';
import { repoMapOf } from './repo-map.js';
import { sentenceRoles } from './sentence-roles.js';
import type { RoledSentence } from './sentence-roles.js';
import { fileIdPath } from './finding-id.js';
import { lineStableFingerprints } from './baseline.js';
import { UNSCORED_TAG } from './health-score.js';

/** The settings, in the order they were built (#610). */
export const CONFIG_MISMATCH_SETTINGS = ['indent', 'quotes', 'semicolons', 'dev-port', 'coverage', 'import-alias'] as const;
export type ConfigSetting = (typeof CONFIG_MISMATCH_SETTINGS)[number];

/** Statement lines and config lines shown per finding. */
const MAX_EVIDENCE = 5;
/** Only the start of a sentence is read: a rule states itself early, and a long run of text is a pasted paragraph. */
const ANALYSED_CHARS = 600;
/** Characters read of each heading, lead-in line and front matter around a sentence. */
const MAX_SCOPE_CHARS = 2000;
/** Config files larger than this are not read. */
const MAX_CONFIG_BYTES = 256 * 1024;
/** A JS object literal nested deeper than this is not read. */
const MAX_LITERAL_DEPTH = 24;
/** EditorConfig sections matched against file names; a file with more is not read. */
const MAX_EDITOR_SECTIONS = 100;
/** Entries read in directories the walk leaves out, looking for a build config. */
const MAX_UNWALKED_ENTRIES = 5000;

// ── Small helpers ─────────────────────────────────────────────────────────────

const posixDir = (rel: string): string => {
  const d = path.posix.dirname(rel);
  return d === '' ? '.' : d;
};
const joinRel = (dir: string, name: string): string => (dir === '.' ? name : `${dir}/${name}`);
const isAtOrUnder = (dir: string, parent: string): boolean => parent === '.' || dir === parent || dir.startsWith(`${parent}/`);

/** `dir`, its parent, ..., `.`. */
function ancestors(dir: string): string[] {
  const out: string[] = [];
  for (let d = dir; ; d = posixDir(d)) {
    out.push(d);
    if (d === '.') break;
  }
  return out;
}

/** The 1-based line of the first match of `re` in `text` outside JS-style comments, or 1. */
function lineOf(text: string, re: RegExp): number {
  // JS comments, and whole-line `#` and `;` comments (YAML, TOML, INI, EditorConfig).
  const m = re.exec(blankComments(text).replace(/^[ \t]*[#;].*$/gm, (c) => ' '.repeat(c.length)));
  if (!m) return 1;
  let line = 1;
  for (let i = 0; i < m.index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function lineText(text: string, line: number): string {
  const lines = text.split(/\r?\n/);
  const t = (lines[line - 1] ?? '').trim();
  return t.length > 160 ? `${t.slice(0, 160)}…` : t;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── Where the configs are: one bounded walk per scan, made only when a statement needs it ─────

/** Config and manifest file names the checks read or that change what they may say. */
const INDEX_PATTERNS = [
  '.prettierrc', '.prettierrc.*', 'prettier.config.*', 'package.json', '.editorconfig',
  'biome.json', 'biome.jsonc', 'dprint.json', '.dprint.json', 'dprint.jsonc', '.dprint.jsonc',
  'deno.json', 'deno.jsonc', '.eslintrc', '.eslintrc.*', 'eslint.config.*',
  'tsconfig*.json', 'jsconfig*.json',
  'vite.config.*', 'vitest.config.*', 'vitest.workspace.*', 'jest.config.*', 'webpack.config.*',
  'rollup.config.*', 'next.config.*', 'nuxt.config.*', '.nuxtrc', 'svelte.config.*', 'astro.config.*',
  'babel.config.*', '.babelrc', '.babelrc.*', '.swcrc', 'metro.config.*', 'rspack.config.*',
  'rsbuild.config.*', 'tsup.config.*', 'vue.config.*', 'quasar.config.*', 'angular.json',
  'remix.config.*', 'react-router.config.*', 'craco.config.*', 'esbuild.config.*', 'farm.config.*',
  '.coveragerc', '.coveragerc.toml', 'setup.cfg', 'tox.ini', 'pyproject.toml', '.nycrc', '.nycrc.*',
  '.c8rc', '.c8rc.*', 'Makefile', 'noxfile.py', 'karma.conf.*',
  'codecov.yml', 'codecov.yaml', '.codecov.yml', '.codecov.yaml', 'sonar-project.properties', '.coveralls.yml',
  'setup.py', 'Pipfile', 'requirements.txt', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle',
  'build.gradle.kts', 'Package.swift', 'mix.exs', 'CMakeLists.txt', '*.csproj', '*.fsproj', '*.sln',
];
const INDEX_NAMES = new Set(INDEX_PATTERNS.filter((p) => !p.includes('*')));
const INDEX_GLOBS = INDEX_PATTERNS.filter((p) => p.includes('*')).map((p) => micromatch.matcher(p, { dot: true }));
const isIndexed = (name: string): boolean => INDEX_NAMES.has(name) || INDEX_GLOBS.some((m) => m(name));

type ConfigIndex = {
  /** Every file the walk listed, repo-relative POSIX paths, sorted. */
  all: readonly string[];
  /** The config and manifest files among them. */
  files: readonly string[];
  /** By directory (`.` = root): the config names found there. */
  byDir: ReadonlyMap<string, ReadonlySet<string>>;
  /** False when a directory could not be listed: a file may sit where the walk never looked. */
  complete: boolean;
};

const indexCache = new WeakMap<RepoTree, ConfigIndex>();

/** One walk of the whole tree (dependency, VCS and output trees left out), indexed by config name. */
function configIndex(tree: RepoTree): ConfigIndex {
  const known = indexCache.get(tree);
  if (known) return known;
  const found = walk(tree, ['**/*'], true);
  const all = found.entries.map((e) => e.replace(/\\/g, '/')).sort();
  const files = all.filter((e) => isIndexed(path.posix.basename(e)));
  const byDir = new Map<string, Set<string>>();
  for (const f of files) {
    const dir = posixDir(f);
    let set = byDir.get(dir);
    if (!set) byDir.set(dir, (set = new Set()));
    set.add(path.posix.basename(f));
  }
  const index = { all, files, byDir, complete: found.complete && !repoMapOf(tree).unlisted };
  indexCache.set(tree, index);
  return index;
}

/** The directories at or under `dir` that hold a file whose name `test` accepts, from the index. */
function dirsUnder(index: ConfigIndex, dir: string, test: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const [d, names] of index.byDir) if (isAtOrUnder(d, dir) && [...names].some(test)) out.push(d);
  return out.sort();
}

type Read = { state: 'found'; text: string } | { state: 'missing' } | { state: 'unknown' };

/** A per-scan cache: each config file is read once, and each per-directory answer worked out once. */
const memoCache = new WeakMap<RepoTree, Map<string, unknown>>();

function memo<T>(tree: RepoTree, key: string, make: () => T): T {
  let cache = memoCache.get(tree);
  if (!cache) memoCache.set(tree, (cache = new Map()));
  if (cache.has(key)) return cache.get(key) as T;
  const value = make();
  cache.set(key, value);
  return value;
}

function readRel(tree: RepoTree, rel: string): Read {
  return memo(tree, `read:${rel}`, (): Read => {
    const r = tree.readText(path.join(tree.root, ...rel.split('/')), { maxBytes: MAX_CONFIG_BYTES });
    // A byte-order mark is not part of the config.
    if (r.state === 'found') return { state: 'found', text: r.content.replace(/^\uFEFF/, '') };
    return r.state === 'missing' ? { state: 'missing' } : { state: 'unknown' };
  });
}

// ── Static literals in JS and TS configs ─────────────────────────────────────────

/** `text` with comments blanked (same length, newlines kept), strings left as they are. */
function blankComments(text: string): string {
  const out = text.split('');
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === '`') {
      i++;
      // A quote or apostrophe left open ends at the line's end, so it cannot hide a later comment.
      while (i < text.length && text[i] !== c && (c === '`' || text[i] !== '\n')) i += text[i] === '\\' ? 2 : 1;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') out[i++] = ' ';
    } else if (c === '/' && text[i + 1] === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] !== '\n') out[i] = ' ';
        i++;
      }
      if (i < text.length) out[i] = out[i + 1] = ' ';
      i += 2;
    } else i++;
  }
  return out.join('');
}

type Literal = string | number | boolean | null | Literal[] | { [key: string]: Literal };
/** A literal that holds something computed: a call, a variable, a spread, a template with `${}`. */
const COMPUTED = Symbol('computed');
type LiteralOrComputed = Literal | typeof COMPUTED;

/**
 * Read the object or array literal that starts at `start` (a `{` or `[`) of comment-blanked `text`.
 * Values that are not literals (a call, a variable, a spread) are kept as {@link COMPUTED}, so a
 * caller can still read a literal sibling and knows that something there was not static. Returns
 * undefined when the text is not an object or array literal at all. Linear in the text read.
 */
function readLiteral(text: string, start: number): { value: LiteralOrComputed; end: number } | undefined {
  let i = start;
  const space = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  const value = (depth: number): LiteralOrComputed | undefined => {
    if (depth > MAX_LITERAL_DEPTH) return undefined;
    space();
    const c = text[i];
    if (c === '{') {
      i++;
      const obj: Record<string, Literal> = Object.create(null) as Record<string, Literal>;
      let computed = false;
      for (;;) {
        space();
        if (text[i] === '}') {
          i++;
          break;
        }
        if (text.startsWith('...', i)) {
          i += 3;
          if (skipExpression(depth) === undefined) return undefined;
          computed = true;
        } else {
          const key = readKey();
          if (key === undefined) return undefined;
          space();
          if (text[i] !== ':') {
            // Shorthand `{ port }` or a method: computed.
            if (skipExpression(depth) === undefined) return undefined;
            computed = true;
          } else {
            i++;
            const v = value(depth + 1);
            if (v === undefined) return undefined;
            if (v === COMPUTED) computed = true;
            Object.defineProperty(obj, key, { value: v, enumerable: true, configurable: true, writable: true });
          }
        }
        space();
        if (text[i] === ',') i++;
        else if (text[i] === '}') {
          i++;
          break;
        } else return undefined;
      }
      if (computed) Object.defineProperty(obj, '__computed__', { value: true, enumerable: false });
      return obj;
    }
    if (c === '[') {
      i++;
      const arr: LiteralOrComputed[] = [];
      for (;;) {
        space();
        if (text[i] === ']') {
          i++;
          break;
        }
        const v = text.startsWith('...', i) ? ((i += 3), skipExpression(depth) === undefined ? undefined : COMPUTED) : value(depth + 1);
        if (v === undefined) return undefined;
        arr.push(v);
        space();
        if (text[i] === ',') i++;
        else if (text[i] === ']') {
          i++;
          break;
        } else return undefined;
      }
      return arr as Literal[];
    }
    if (c === '"' || c === "'" || c === '`') return readString();
    const num = /^-?\d+(?:\.\d+)?(?![\w.])/.exec(text.slice(i, i + 32));
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const word = /^(true|false|null)(?![\w$])/.exec(text.slice(i, i + 6));
    if (word) {
      i += word[0].length;
      return word[1] === 'true' ? true : word[1] === 'false' ? false : null;
    }
    return skipExpression(depth) === undefined ? undefined : COMPUTED;
  };
  const readString = (): string | undefined => {
    const q = text[i]!;
    let out = '';
    i++;
    while (i < text.length && text[i] !== q) {
      if (text[i] === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (q === '`' && text[i] === '$' && text[i + 1] === '{') return undefined;
      if (text[i] === '\n' && q !== '`') return undefined;
      out += text[i];
      i++;
    }
    if (i >= text.length) return undefined;
    i++;
    return out;
  };
  const readKey = (): string | undefined => {
    const c = text[i];
    if (c === '"' || c === "'") return readString();
    const m = /^[A-Za-z_$][\w$]*|^\d+/.exec(text.slice(i, i + 128));
    if (!m) return undefined;
    i += m[0].length;
    return m[0];
  };
  // An expression that is not a literal: skip to the next `,` `}` or `]` at this nesting level.
  const skipExpression = (depth: number): true | undefined => {
    let nest = 0;
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"' || c === "'" || c === '`') {
        const q = c;
        i++;
        while (i < text.length && text[i] !== q) i += text[i] === '\\' ? 2 : 1;
        i++;
        continue;
      }
      if (c === '(' || c === '[' || c === '{') nest++;
      else if (c === ')' || c === ']' || c === '}') {
        if (nest === 0) return true;
        nest--;
      } else if (c === ',' && nest === 0) return true;
      if (nest > MAX_LITERAL_DEPTH * 4 || depth > MAX_LITERAL_DEPTH) return undefined;
      i++;
    }
    return undefined;
  };
  const v = value(0);
  return v === undefined ? undefined : { value: v, end: i };
}

const isComputed = (v: unknown): boolean =>
  v === COMPUTED || (typeof v === 'object' && v !== null && (v as Record<string, unknown>).__computed__ === true);

/** An own key of a literal object, never a prototype member. */
function own(obj: unknown, key: string): unknown {
  return typeof obj === 'object' && obj !== null && !Array.isArray(obj) && Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/**
 * The object a JS or TS config exports: `export default {...}`, `module.exports = {...}`,
 * `export default defineConfig({...})`, or a `const name = {...}` exported by name. Undefined when
 * there is no such literal (a function, an import of a shared config).
 */
function exportedObject(raw: string): LiteralOrComputed | undefined {
  const text = blankComments(raw);
  const direct = /(?:export\s+default|module\.exports\s*=)\s*(?:(?:defineConfig|defineProject|defineWorkspace)\s*\(\s*)?(?=[{[])/.exec(text);
  if (direct) return readLiteral(text, direct.index + direct[0].length)?.value;
  const named = /(?:export\s+default|module\.exports\s*=)\s*([A-Za-z_$][\w$]*)\s*;?/.exec(text);
  if (!named) return undefined;
  const decl = new RegExp(`(?:const|let|var)\\s+${escapeRe(named[1]!)}(?:\\s*:\\s*[\\w$.<>\\[\\]]+)?\\s*=\\s*(?:(?:defineConfig|defineProject)\\s*\\(\\s*)?(?=\\{)`).exec(text);
  return decl ? readLiteral(text, decl.index + decl[0].length)?.value : undefined;
}

/**
 * Every object literal that follows `key:` in comment-blanked JS `text` (`thresholds: { ... }`).
 * `undefined` entries stand for an occurrence whose value is not an object literal.
 */
function keyedObjects(raw: string, key: string): Array<{ value: LiteralOrComputed | undefined; line: number }> {
  const text = blankComments(raw);
  const re = new RegExp(`(?:^|[\\s{,])["']?${escapeRe(key)}["']?\\s*:\\s*`, 'g');
  const out: Array<{ value: LiteralOrComputed | undefined; line: number }> = [];
  for (let m = re.exec(text); m && out.length < 8; m = re.exec(text)) {
    const at = m.index + m[0].length;
    let line = 1;
    for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) line++;
    out.push({ value: text[at] === '{' ? readLiteral(text, at)?.value : undefined, line });
  }
  return out;
}

// ── The instruction side ──────────────────────────────────────────────────────

type Statement = {
  file: InstructionFile;
  sentence: RoledSentence;
  /** The sentence as read (its first {@link ANALYSED_CHARS} characters). */
  text: string;
  /** The text with code spans and quotations blanked, for prose matching. */
  prose: string;
  /** The sentence as one line, list marker, emphasis and final stop removed: what the shapes match. */
  plain: string;
  /** Headings over the sentence, the lines that introduce its list, and the file's front matter. */
  scopeText: string;
  /** What narrows the sentence, one label each: the file's name and description, its headings (not the title), its lead-in lines. */
  labels: string[];
  /** The instruction file's directory (repo-relative; `.` for root and tool directories). */
  dir: string;
  line: number;
  /** The sentence says what a gate does ("CI fails if coverage drops below 80%"); only coverage reads it. */
  gateCondition: boolean;
};

/**
 * A condition: the sentence states the setting only for some case. "Fails if" and "errors when"
 * are the one exception: they state what a gate does, not when a rule holds.
 */
const CONDITION_RE = /\b(?:if|unless|when|whenever|except|otherwise)\b/gi;
const GATE_CONDITION_RE = /\b(?:fails?|failing|errors?|exits?|blocks?|breaks?|rejects?)\s+$/i;

/** `other` for a condition on the rule, `gate` when every condition says what a gate does, else `none`. */
function conditionKind(prose: string): 'none' | 'gate' | 'other' {
  let kind: 'none' | 'gate' = 'none';
  for (const m of prose.matchAll(CONDITION_RE)) {
    if (!GATE_CONDITION_RE.test(prose.slice(Math.max(0, m.index - 20), m.index))) return 'other';
    kind = 'gate';
  }
  return kind;
}

/** History, hedges and goals: a sentence with one of these states no setting. */
const NOT_A_SETTING_RE =
  /\b(?:may|might|could|can|cannot|can't|usually|typically|generally|normally|often|sometimes|optionally|perhaps|maybe|consider|e\.g|for\s+example|for\s+instance|such\s+as|used\s+to|previously|formerly|originally|no\s+longer|anymore|was|were|had|until|migrat\w*|legacy|deprecated|old|aim|aims|goal|goals|target|targets|strive|ideally|try|trying|wish|hope|plan|planned|todo|eventually|new\s+code|new\s+modules?|new\s+files?|new\s+features?|new\s+tests?|changed\s+code)\b/i;
const EXAMPLE_HEADING_RE = /\b(?:examples?|samples?|anti-?patterns?|bad|wrong|incorrect|history|changelog|migrat\w*|legacy|deprecated|faq|troubleshooting|templates?|prompts?)\b/i;

function blankSpans(text: string, spans: ReadonlyArray<[number, number]>): string {
  let out = text;
  for (const [a, b] of spans) if (a < out.length) out = out.slice(0, a) + ' '.repeat(Math.min(b, out.length) - a) + out.slice(Math.min(b, out.length));
  return out;
}

/** The sentence as one plain line: no list marker, emphasis, curly apostrophe, final stop or run of spaces. */
function plainOf(text: string): string {
  return text
    .replace(/\*\*|__/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    // Not a colon: a line that ends in one introduces what narrows it.
    .replace(/[.!;]+$/, '');
}

const LIST_ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s/;

/**
 * The lines that introduce a list item: its parent items, and the paragraph line just above the
 * list ("Python:", "**Python**"), up to the heading. For a sentence outside a list, the line above
 * its paragraph when that line is a label: all bold, or ending in a colon.
 */
function leadIn(lines: readonly string[], index: number): string[] {
  const own = LIST_ITEM_RE.exec(lines[index] ?? '');
  if (!own) {
    let j = index - 1;
    while (j >= 0 && lines[j]!.trim() === '') j--;
    const above = j >= 0 ? lines[j]!.trim() : '';
    return /^(?:\*\*|__)[^*_]+(?:\*\*|__):?$/.test(above) || /^[^#|`].*:$/.test(above) ? [above] : [];
  }
  const out: string[] = [];
  let indent = own[1]!.length;
  for (let j = index - 1; j >= 0 && index - j <= 200; j--) {
    const l = lines[j]!;
    if (/^\s*#{1,6}\s/.test(l)) break;
    if (l.trim() === '') continue;
    const item = LIST_ITEM_RE.exec(l);
    if (!item) {
      out.push(l);
      break;
    }
    if (item[1]!.length < indent) {
      out.push(l);
      indent = item[1]!.length;
    }
  }
  return out;
}

/** The directory an instruction file speaks for: its own, or the root for a tool directory (`.github/`, `.cursor/rules/`). */
function scopeDir(tree: RepoTree, file: InstructionFile): string {
  const rel = (file.relativePath ?? tree.relative(file.path)).replace(/\\/g, '/');
  const dir = posixDir(rel);
  if (dir === '.' || dir.startsWith('..')) return '.';
  const segments = dir.split('/');
  const tool = segments.findIndex((s) => s.startsWith('.'));
  if (tool === -1) return dir;
  return tool === 0 ? '.' : segments.slice(0, tool).join('/');
}

const statementCache = new WeakMap<InstructionFile, Statement[]>();

/** The rules and stated facts of a file that could state a setting. */
function statementsOf(tree: RepoTree, file: InstructionFile): Statement[] {
  const known = statementCache.get(file);
  if (known) return known;
  const { layer, sentences } = sentenceRoles(file.content);
  const front = layer.blocks.find((b) => b.kind === 'front-matter');
  const frontText = front ? file.content.slice(front.start, Math.min(front.end, front.start + 2000)) : '';
  const lines = file.content.split(/\r?\n/);
  const dir = scopeDir(tree, file);
  const name = path.posix.basename((file.relativePath ?? tree.relative(file.path)).replace(/\\/g, '/')).replace(/(?:\.instructions)?\.mdc?$/i, '');
  const title = layer.blocks.find((b) => b.kind === 'heading' && b.headingLevel > 0);
  const about = /^description[ \t]*:[ \t]*(\S.*)$/m.exec(frontText)?.[1];
  const narrowed = /^(?:globs|paths|applyTo)[ \t]*:(?![ \t]*["']?\*\*(?:\/\*)?["']?[ \t]*\r?$)(?:[ \t]*[^\s]|[ \t]*\r?\n[ \t]*-)/m.test(frontText);
  const out: Statement[] = [];
  for (const s of sentences) {
    if (s.role !== 'directive' && s.role !== 'description') continue;
    if (s.directive?.scope.condition) continue;
    const block = layer.blocks[s.block]!;
    if (block.inBlockquote || (block.kind !== 'paragraph' && block.kind !== 'list-item')) continue;
    if (block.headingPath.some((h) => EXAMPLE_HEADING_RE.test(h))) continue;
    const text = s.text.slice(0, ANALYSED_CHARS);
    const prose = blankSpans(blankSpans(text, s.quoteSpans), s.codeSpans);
    if (NOT_A_SETTING_RE.test(prose)) continue;
    const kind = conditionKind(prose);
    if (kind === 'other') continue;
    const above = leadIn(lines, s.startLine - 1);
    const scopeText = [...block.headingPath, ...above, frontText].map((t) => t.slice(0, MAX_SCOPE_CHARS)).join(' \n ');
    // The first heading is the document's title when it is an H1: a project's name narrows nothing.
    const headings = title?.headingLevel === 1 && block.headingPath[0] === title.text ? block.headingPath.slice(1) : block.headingPath;
    const labels = [name, ...headings, ...above, ...(about === undefined ? [] : [about]), ...(narrowed ? ['globs'] : [])];
    out.push({ file, sentence: s, text, prose, plain: plainOf(text), scopeText, labels, dir, line: s.startLine, gateCondition: kind === 'gate' });
  }
  statementCache.set(file, out);
  return out;
}

/**
 * Words a heading, lead-in or rule-file name can hold without narrowing what is under it. Any other
 * word ("Storybook", "API", "Mobile", "Python service") may name a part of the repository with its
 * own port or coverage gate, so a sentence under it is not held against the root setting.
 */
const GENERIC_LABEL_WORDS = new Set((
  'a an and the for of to in on with your our this these how it is you we must should follow before after when ' +
  'project repo repository codebase agents agent claude gemini copilot cursorrules windsurfrules clinerules readme contributing ' +
  'instructions instruction guide guides guidelines guideline rules rule conventions convention standards standard practices practice best ' +
  'development dev develop developing developer local locally environment setup set up getting started start starting quick quickstart install installation ' +
  'run running commands command common useful key main basic essential port ports ' +
  'overview general about tech stack architecture working notes note important info information details usage tooling tools configuration config settings ' +
  'code coding style quality checks check requirements requirement'
).split(' '));
const COVERAGE_LABEL_WORDS = new Set([...GENERIC_LABEL_WORDS, ...(
  'build building script scripts workflow workflows test tests testing unit coverage threshold thresholds gate gates ci pull request requests pr prs commit commits committing ' +
  'verification verify validation policy expectations strategy definition done pre push pushing merge merging'
).split(' ')]);

/** Phrases whose words would name a part of the repository on their own ("Server", "App", "Integration tests"). */
const GENERIC_PHRASE_RE = /\b(?:(?:dev(?:elopment)?|local)\s+servers?|(?:run|start|launch)(?:ning|ing)?\s+the\s+app(?:lication)?|continuous\s+integration)\b/gi;
/** A label longer than this is prose, not a label. */
const MAX_LABEL = 200;

/** Whether nothing around the sentence names a part of the repository: every label holds only `words`. */
const unscoped = (st: Statement, words: ReadonlySet<string>): boolean =>
  st.labels.every((l) => l.length <= MAX_LABEL && (l.replace(GENERIC_PHRASE_RE, ' ').toLowerCase().match(/[\p{L}][\p{L}'+#]*/gu) ?? []).every((w) => words.has(w)));

/**
 * A sentence shape: the whole plain sentence, with "always", "please", "we" or "you must" in front
 * and, for formatting, an optional narrowing to JS or TS ("in TypeScript", "for `*.ts` files") and
 * "everywhere" at the end. `body` may hold named groups.
 */
const LEAD = String.raw`(?:(?:always|please|consistently|strictly|we|you\s+(?:must|should))\s+)*`;
// Not JSX: its attributes follow Prettier's `jsxSingleQuote`, not `singleQuote`.
const JS_WORD = String.raw`(?:javascript|typescript|js|ts|node(?:\.js)?)`;
const JS_SCOPE = String.raw`(?:\s+(?:in|for)\s+(?:all\s+)?(?:${JS_WORD}(?:\s+(?:and|or)\s+${JS_WORD})?(?:\s+(?:code|files|sources?|source\s+files))?|(?:the\s+)?(?:code(?:base)?|source(?:\s+code|\s+files)?|project|repo(?:sitory)?)|\x60\*\.(?:[cm]?[jt]sx?|\{[cmjtsx,]+\})\x60(?:\s+files)?))?`;
const TAIL = String.raw`(?:\s+(?:everywhere|always|throughout(?:\s+the\s+(?:code(?:base)?|project|repo(?:sitory)?))?))?`;

function shape(body: string, scoped: boolean): RegExp {
  return new RegExp(`^${LEAD}(?:${body})${scoped ? JS_SCOPE : ''}${TAIL}$`, 'i');
}

// ── Language scope (formatting settings) ───────────────────────────────────────

/** JavaScript and TypeScript named in the scope: a heading, a lead-in line or a rule file's `globs:`. */
const JS_LANG_RE = /\b(?:javascript|typescript|jsx|tsx|node\.?js|react|vue|svelte|angular|next\.js)\b|\bJS\b|\bTS\b|\*?\.(?:[cm]?[jt]sx?|vue|svelte)\b/i;
/** Another language, file type or tool, text that is not code, or code that is not the project's own. */
const OTHER_SCOPE_RE =
  /\b(?:python|golang|rust|java|kotlin|scala|swift|ruby|php|cpp|csharp|\.net|dotnet|elixir|erlang|haskell|lua|perl|dart|shell|bash|zsh|powershell|yaml|yml|json|jsonc|json5|toml|xml|html|css|scss|sass|less|markdown|mdx|sql|graphql|protobuf|terraform|hcl|makefiles?|dockerfiles?|workflows?|scripts?|nix|qml|zig|objective-c|docstrings?|commits?|messages?|prose|writing|docs|documentation|comments?|readme|changelog|generated|auto-?generated|vendor(?:ed)?|third[- ]party|biome|dprint|eslint|standard(?:js)?|black|ruff|gofmt|rustfmt|clang-format|rubocop|stylelint|kubernetes|helm|manifests?|charts?)\b|\bc(?:\+\+|#)|\*?\.(?:py|go|rs|java|kt|rb|php|cs|cpp|hpp|cc|swift|sh|ya?ml|json|toml|xml|html?|css|scss|md|mdx|sql|qml|lua|ex|exs|po)\b/i;
/** Language names that are ordinary words in lower case: matched as written. */
const CASED_SCOPE_RE = /\bGo\b|\bR\b|\bC\b(?![-+#])/;

/** Source files of a language other than JS and TS. */
const OTHER_SOURCE_RE = /\.(?:py|pyi|cs|fs|vb|go|rs|java|kt|kts|scala|rb|php|swift|mm?|c|h|cc|cpp|cxx|hpp|ex|exs|erl|hs|lua|dart|jl|zig|nim|clj|gd)$/i;
const JS_SOURCE_RE = /\.([cm]?[jt]sx?)$/;
/** Project manifests of languages other than JS. */
const OTHER_MANIFEST_RE = /^(?:pyproject\.toml|setup\.py|setup\.cfg|Pipfile|requirements\.txt|Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|Package\.swift|mix\.exs|CMakeLists\.txt|.+\.(?:csproj|fsproj|sln))$/;
const PYTHON_RE = /\.pyi?$|^(?:pyproject\.toml|setup\.py|setup\.cfg|Pipfile|requirements\.txt)$/;
/** Directories whose files are not the project's own (fixtures, docs, vendored code) or belong to a tool. */
const NOT_THE_PROJECT_RE = /^(?:\..+|fixtures?|__fixtures__|testdata|test-data|test_data|docs?|documentation|examples?|samples?|vendor(?:ed)?|third[-_]?party|thirdparty)$/i;

type SourceProfile = {
  /** A package.json at or above the directory, and no other language's sources or manifests on its path. */
  jsOnly: boolean;
  /** No package.json at or above the directory and no sources or manifests but Python's. */
  pyOnly: boolean;
  /** The JS and TS extensions present under the directory. */
  jsExtensions: Set<string>;
};

/** What the files under `dir` are, leaving out fixtures, docs, vendored code and tool directories. */
function sourceProfile(tree: RepoTree, index: ConfigIndex, dir: string): SourceProfile {
  return memo(tree, `profile:${dir}`, () => {
    const jsExtensions = new Set<string>();
    const manifest = ancestors(dir).some((d) => index.byDir.get(d)?.has('package.json'));
    let python = false;
    let other = !index.complete;
    const note = (name: string): void => {
      if (PYTHON_RE.test(name)) python = true;
      else if (OTHER_SOURCE_RE.test(name) || OTHER_MANIFEST_RE.test(name)) other = true;
    };
    for (const d of ancestors(dir)) for (const n of index.byDir.get(d) ?? []) note(n);
    for (const f of index.all) {
      if (!isAtOrUnder(posixDir(f), dir)) continue;
      const below = dir === '.' ? f : f.slice(dir.length + 1);
      if (below.split('/').slice(0, -1).some((seg) => NOT_THE_PROJECT_RE.test(seg))) continue;
      const name = path.posix.basename(f);
      note(name);
      const js = JS_SOURCE_RE.exec(name);
      if (js) jsExtensions.add(js[1]!);
    }
    return { jsOnly: manifest && !python && !other, pyOnly: !manifest && !other && jsExtensions.size === 0, jsExtensions };
  });
}

/**
 * Whether a formatting rule is about JS files: it names JS or TS itself, or nothing around it names
 * another language and the files it covers are JS and TS only.
 */
function aboutJs(st: Statement, tree: RepoTree, index: ConfigIndex, namesJs: boolean): boolean {
  if (OTHER_SCOPE_RE.test(st.scopeText) || CASED_SCOPE_RE.test(st.scopeText)) return false;
  if (namesJs || JS_LANG_RE.test(st.scopeText)) return true;
  return sourceProfile(tree, index, st.dir).jsOnly;
}

const NAMES_JS_RE = new RegExp(`\\b${JS_WORD}\\b|\\*\\.[cm]?[jt]sx?`, 'i');

// ── The config side: Prettier, EditorConfig, and formatters this does not read ─────────────────

type ConfigValue<T> = { value: T; file: string; line: number; text: string };

/** Prettier config file names in the documented order of precedence (package.json first). */
const PRETTIER_NAMES = [
  'package.json', '.prettierrc', '.prettierrc.json', '.prettierrc.yml', '.prettierrc.yaml', '.prettierrc.json5',
  '.prettierrc.js', 'prettier.config.js', '.prettierrc.ts', 'prettier.config.ts', '.prettierrc.mjs', 'prettier.config.mjs',
  '.prettierrc.mts', 'prettier.config.mts', '.prettierrc.cjs', 'prettier.config.cjs', '.prettierrc.cts', 'prettier.config.cts',
  '.prettierrc.toml',
];

type PrettierKey = 'tabWidth' | 'useTabs' | 'singleQuote' | 'semi';

type PrettierConfig =
  | {
      state: 'read';
      file: string;
      /** Top-level options, literal values only. */
      options: Map<PrettierKey, ConfigValue<unknown>>;
      /** Keys an `overrides` entry sets for some glob. */
      overridden: Set<PrettierKey>;
      /** Keys whose value is computed, or the whole config when it may hold anything. */
      unknownKeys: Set<PrettierKey> | 'all';
    }
  | { state: 'unknown'; file: string };

const PRETTIER_KEYS: readonly PrettierKey[] = ['tabWidth', 'useTabs', 'singleQuote', 'semi'];

/** A flat YAML mapping (`key: value` at the left margin); undefined when it holds more than this reads. */
function flatYaml(text: string): { values: Map<string, string>; overrides: string | undefined } | undefined {
  const values = new Map<string, string>();
  let overrides: string | undefined;
  for (const l of text.split(/\r?\n/)) {
    if (/^\s*(?:#.*)?$/.test(l) || l.trim() === '---') continue;
    if (/^\s/.test(l)) {
      if (overrides === undefined) return undefined;
      overrides += `${l}\n`;
      continue;
    }
    // Key, colon, value; a comment starts at a `#` after a space.
    const m = /^([A-Za-z_][\w-]*)[ \t]*:(.*)$/.exec(l);
    if (!m) return undefined;
    if (m[1] === 'overrides') {
      overrides = '';
      continue;
    }
    const hash = m[2]!.search(/[ \t]#/);
    values.set(m[1]!, (hash === -1 ? m[2]! : m[2]!.slice(0, hash)).trim());
  }
  return { values, overrides };
}

function yamlScalar(raw: string): unknown {
  if (/^(?:true|false)$/i.test(raw)) return raw.toLowerCase() === 'true';
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const q = /^(["'])(.*)\1$/.exec(raw);
  if (q) return q[2];
  return raw === '' ? undefined : raw;
}

/** The Prettier config one directory holds, or null when it holds none. */
function prettierConfigAt(tree: RepoTree, index: ConfigIndex, dir: string): PrettierConfig | null {
  return memo(tree, `prettier-at:${dir}`, () => {
    const names = index.byDir.get(dir);
    for (const name of PRETTIER_NAMES) {
      if (!names?.has(name)) continue;
      const file = joinRel(dir, name);
      const read = readRel(tree, file);
      if (read.state === 'missing') continue;
      if (read.state === 'unknown') return { state: 'unknown', file } as const;
      if (name !== 'package.json') return parsePrettier(file, name, read.text);
      const pkg = parseJsonc(read.text);
      // Malformed: it may hold a `prettier` key, so a config further up must not speak for it.
      if (pkg === undefined) return { state: 'unknown', file } as const;
      const cfg = own(pkg, 'prettier');
      if (cfg !== undefined) return fromObject(file, read.text, cfg);
    }
    return null;
  });
}

function fromObject(file: string, raw: string, obj: unknown): PrettierConfig {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return { state: 'unknown', file };
  const options = new Map<PrettierKey, ConfigValue<unknown>>();
  const unknownKeys = new Set<PrettierKey>();
  for (const key of PRETTIER_KEYS) {
    const v = own(obj, key);
    if (v === undefined) continue;
    if (isComputed(v)) {
      unknownKeys.add(key);
      continue;
    }
    const line = lineOf(raw, new RegExp(`["']?${key}["']?\\s*[:=]`));
    options.set(key, { value: v, file, line, text: lineText(raw, line) });
  }
  const overridden = new Set<PrettierKey>();
  const overrides = own(obj, 'overrides');
  if (overrides !== undefined) {
    if (!Array.isArray(overrides)) return { state: 'unknown', file };
    for (const o of overrides) {
      const opts = own(o, 'options');
      if (isComputed(o) || isComputed(opts)) return { state: 'unknown', file };
      for (const key of PRETTIER_KEYS) if (own(opts, key) !== undefined) overridden.add(key);
    }
  }
  // A spread or computed entry at the top may set any key.
  return { state: 'read', file, options, overridden, unknownKeys: isComputed(obj) ? 'all' : unknownKeys };
}

function parsePrettier(file: string, name: string, raw: string): PrettierConfig {
  if (/\.(?:[cm]?[jt]s)$/.test(name)) {
    const obj = exportedObject(raw);
    return obj === undefined ? { state: 'unknown', file } : fromObject(file, raw, obj);
  }
  if (name.endsWith('.toml')) {
    const toml = parseTomlSubset(raw);
    if (!toml || toml.has('overrides')) return { state: 'unknown', file };
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of toml) obj[k] = tomlLiteral(v);
    return fromObject(file, raw, obj);
  }
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('"') || name.endsWith('.json') || name.endsWith('.json5')) {
    const parsed = parseJsonc(raw);
    return parsed === undefined ? { state: 'unknown', file } : fromObject(file, raw, parsed);
  }
  // `.prettierrc` / `.prettierrc.yaml`: YAML. Only a flat mapping is read.
  const yaml = flatYaml(raw);
  if (!yaml) return { state: 'unknown', file };
  const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of yaml.values) obj[k] = yamlScalar(v);
  const cfg = fromObject(file, raw, obj);
  if (cfg.state === 'read' && yaml.overrides !== undefined) {
    for (const key of PRETTIER_KEYS) if (new RegExp(`\\b${key}\\b`).test(yaml.overrides)) cfg.overridden.add(key);
  }
  return cfg;
}

function tomlLiteral(v: TomlValue): unknown {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(tomlLiteral);
  if (v instanceof Map) return COMPUTED;
  const s = v.scalar;
  if (s === 'true' || s === 'false') return s === 'true';
  return /^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : COMPUTED;
}

/**
 * The Prettier configs that govern JS files under `dir`: the nearest at or above it (Prettier
 * searches up from the formatted file) and every one below it. `unknown` when one cannot be read,
 * or the walk did not see the whole tree.
 */
function governingPrettier(tree: RepoTree, index: ConfigIndex, dir: string): PrettierConfig[] | 'unknown' {
  return memo(tree, `prettier:${dir}`, () => {
    if (!index.complete) return 'unknown' as const;
    const out: PrettierConfig[] = [];
    const nearest = ancestors(dir).map((d) => prettierConfigAt(tree, index, d)).find((c) => c !== null);
    // Only configs below: they govern their own parts, and nothing says the sentence means one of them.
    if (!nearest) return out;
    out.push(nearest);
    for (const d of dirsUnder(index, dir, (n) => PRETTIER_NAMES.includes(n))) {
      const c = d === dir ? null : prettierConfigAt(tree, index, d);
      if (c) out.push(c);
    }
    return out.some((c) => c.state === 'unknown') ? ('unknown' as const) : out;
  });
}

/**
 * The literal values the governing Prettier configs give `key`: `unknown` when a config could set
 * it in a way this cannot read, or an override sets it for some files.
 */
function prettierValues(configs: readonly PrettierConfig[], key: PrettierKey): Array<ConfigValue<unknown>> | 'unknown' {
  const out: Array<ConfigValue<unknown>> = [];
  for (const c of configs) {
    if (c.state !== 'read') return 'unknown';
    if (c.unknownKeys === 'all' || c.unknownKeys.has(key) || c.overridden.has(key)) return 'unknown';
    const v = c.options.get(key);
    if (v) out.push(v);
  }
  return out;
}

/** `prettier/prettier` with a list value: its second entry can override the Prettier config. */
const ESLINT_PRETTIER_RE = /prettier\/prettier["']?\s*:\s*\[/;

/** Another formatter's config, or an ESLint config that sets this style rule, at or under `dir` or above it. */
function otherFormatterGoverns(tree: RepoTree, index: ConfigIndex, dir: string, eslintRule: RegExp): boolean {
  return memo(tree, `formatter:${dir}:${eslintRule.source}`, () => {
    for (const [d, names] of index.byDir) {
      if (!(isAtOrUnder(d, dir) || isAtOrUnder(dir, d))) continue;
      for (const n of names) {
        if (/^(?:biome\.jsonc?|\.?dprint\.jsonc?)$/.test(n)) return true;
        const reads = /^deno\.jsonc?$/.test(n) ? /"fmt"\s*:/ : /^(?:\.eslintrc(?:\..+)?|eslint\.config\..+)$/.test(n) ? eslintRule : undefined;
        if (reads) {
          const r = readRel(tree, joinRel(d, n));
          if (r.state !== 'found' || reads.test(r.text) || ESLINT_PRETTIER_RE.test(r.text)) return true;
        }
        if (n === 'package.json') {
          const r = readRel(tree, joinRel(d, n));
          if (r.state !== 'found') return true;
          // `standard` and `xo` decide quotes, semicolons and indentation themselves; an eslintConfig key may set the rule.
          if (/"(?:standard|xo|ts-standard|@biomejs\/biome|dprint)"\s*:/.test(r.text)) return true;
          if (/"eslintConfig"\s*:/.test(r.text) && (eslintRule.test(r.text) || ESLINT_PRETTIER_RE.test(r.text))) return true;
        }
      }
    }
    return false;
  });
}

// EditorConfig.

type EditorSection = { glob: string; pairs: Map<string, { value: string; line: number }> };
type EditorFile = { file: string; dir: string; root: boolean; sections: EditorSection[]; raw: string };

function editorConfigAt(tree: RepoTree, index: ConfigIndex, dir: string): EditorFile | 'unknown' | null {
  if (!index.byDir.get(dir)?.has('.editorconfig')) return null;
  const file = joinRel(dir, '.editorconfig');
  const r = readRel(tree, file);
  if (r.state === 'unknown') return 'unknown';
  return r.state === 'found' ? parseEditorConfig(file, dir, r.text) : null;
}

function parseEditorConfig(file: string, dir: string, raw: string): EditorFile {
  const sections: EditorSection[] = [];
  let root = false;
  let current: EditorSection | undefined;
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (l === '' || l.startsWith('#') || l.startsWith(';')) continue;
    const sec = /^\[(.*)\]$/.exec(l);
    if (sec) {
      current = { glob: sec[1]!, pairs: new Map() };
      sections.push(current);
      continue;
    }
    const kv = /^([^=:]+)[=:](.*)$/.exec(l);
    if (!kv) continue;
    const key = kv[1]!.trim().toLowerCase();
    const value = kv[2]!.trim().toLowerCase();
    if (!current) {
      if (key === 'root') root = value === 'true';
      continue;
    }
    current.pairs.set(key, { value, line: i + 1 });
  }
  return { file, dir, root, sections, raw };
}

/** Every JS and TS extension: the probes when the directory holds no source file to go by. */
const DEFAULT_JS_EXTENSIONS = ['js', 'ts'];

/** Whether an EditorConfig section glob matches `rel` (relative to the file's directory). */
function sectionMatches(glob: string, rel: string): boolean {
  try {
    if (glob.includes('/')) return micromatch.isMatch(rel, glob.replace(/^\//, ''), { dot: true });
    return micromatch.isMatch(path.posix.basename(rel), glob, { dot: true });
  } catch {
    return false;
  }
}

type Indent = { style?: ConfigValue<'tab' | 'space'>; size?: ConfigValue<number> };

/**
 * The indentation EditorConfig gives the JS and TS files directly in `dir` (one probe per extension
 * present under it): the files from the farthest to the nearest (closer files and later sections
 * win), stopping above a `root = true`. `unknown` when a file cannot be read, the probes disagree,
 * or a section with a path sets indentation (it covers some files under the directory and not others).
 */
function editorIndentAt(tree: RepoTree, index: ConfigIndex, dir: string, extensions: readonly string[]): Indent | 'unknown' {
  return memo(tree, `editor-indent:${dir}:${extensions.join(',')}`, (): Indent | 'unknown' => {
    const chain: EditorFile[] = [];
    for (const d of ancestors(dir)) {
      const f = editorConfigAt(tree, index, d);
      if (f === 'unknown') return 'unknown';
      if (f) {
        if (f.sections.length > MAX_EDITOR_SECTIONS) return 'unknown';
        chain.unshift(f);
        if (f.root) break;
      }
    }
    let agreed: Indent | undefined;
    for (const ext of extensions) {
      const got: Indent = {};
      for (const f of chain) {
        const rel = path.posix.relative(f.dir === '.' ? '' : f.dir, joinRel(dir, `x.${ext}`));
        for (const s of f.sections) {
          if ((s.pairs.has('indent_style') || s.pairs.has('indent_size') || s.pairs.has('tab_width')) && s.glob.includes('/')) return 'unknown';
          if (!sectionMatches(s.glob, rel)) continue;
          const style = s.pairs.get('indent_style');
          if (style) {
            if (style.value === 'unset') delete got.style;
            else if (style.value === 'tab' || style.value === 'space') got.style = { value: style.value, file: f.file, line: style.line, text: lineText(f.raw, style.line) };
            else return 'unknown';
          }
          const size = s.pairs.get('indent_size');
          if (size) {
            if (size.value === 'unset') delete got.size;
            else if (/^\d+$/.test(size.value)) got.size = { value: Number(size.value), file: f.file, line: size.line, text: lineText(f.raw, size.line) };
            else return 'unknown';
          }
        }
      }
      if (agreed === undefined) agreed = got;
      else if (`${agreed.style?.value}/${agreed.size?.value}` !== `${got.style?.value}/${got.size?.value}`) return 'unknown';
    }
    return agreed ?? {};
  });
}

// ── Findings ───────────────────────────────────────────────────────────────────

const TITLES: Record<ConfigSetting, string> = {
  indent: 'Possible indentation mismatch with the repository config',
  quotes: 'Possible quote-style mismatch with the repository config',
  semicolons: 'Possible semicolon mismatch with the repository config',
  'dev-port': 'Possible dev-server port mismatch with the repository config',
  coverage: 'Possible coverage-threshold mismatch with the repository config',
  'import-alias': 'Possible import-alias mismatch with the repository config',
};

/** What may go wrong when an agent follows the instruction, per setting. */
const CONSEQUENCES: Record<ConfigSetting, string> = {
  indent: 'an agent that follows the instruction may write code the formatter then rewrites.',
  quotes: 'an agent that follows the instruction may write code the formatter then rewrites.',
  semicolons: 'an agent that follows the instruction may write code the formatter then rewrites.',
  'dev-port': 'an agent may look for the dev server on a port it does not use.',
  coverage: 'an agent may aim for a threshold the test run does not enforce.',
  'import-alias': 'an import written through that alias may not resolve.',
};

type Hit = { st: Statement; stated: string; config: Array<ConfigValue<unknown>>; configSays: string };

function issueFor(setting: ConfigSetting, hits: Hit[], root: string, key: ReturnType<typeof lineStableFingerprints>): PromptCiIssue {
  const file = hits[0]!.st.file;
  const rel = (file.relativePath ?? path.relative(root, file.path)).replace(/\\/g, '/');
  const configs = new Map<string, ConfigValue<unknown>>();
  for (const h of hits) for (const c of h.config) configs.set(`${c.file}:${c.line}`, c);
  const configLines = [...configs.values()].slice(0, MAX_EVIDENCE).map((c) => `${c.file}:${c.line}: ${c.text}`);
  const first = hits[0]!;
  return {
    id: `config-mismatch-${setting}-${crypto.createHash('sha1').update(`${setting}:${fileIdPath(file)}`).digest('hex').slice(0, 12)}`,
    severity: 'warning',
    category: 'conflict',
    title: TITLES[setting],
    summary: `An instruction names ${first.stated}, but ${first.configSays}. The two may not match: ${CONSEQUENCES[setting]}`,
    filePaths: [file.path],
    locations: hits.map((h) => ({ filePath: file.path, startLine: h.st.line, endLine: h.st.sentence.endLine })),
    evidence: [...hits.map((h) => `${rel}:${h.st.line}: ${lineText(file.content, h.st.line)}`), ...configLines],
    ...key(`config-mismatch-${setting}`, [fileIdPath(file)], [...configLines.map((l) => l.replace(/^[^:]*:\d+: /, '')), ...hits.map((h) => h.st.text)]),
    recommendation: 'Make the instruction match the config, or change the config if the instruction is right.',
    confidence: 0.6,
    tags: [UNSCORED_TAG],
  };
}

/** A single literal boolean the governing Prettier configs agree on for `key`, or undefined. */
function prettierBoolean(tree: RepoTree, index: ConfigIndex, dir: string, key: PrettierKey): ConfigValue<boolean> | undefined {
  const prettier = governingPrettier(tree, index, dir);
  if (prettier === 'unknown') return undefined;
  const values = prettierValues(prettier, key);
  if (values === 'unknown' || values.length === 0) return undefined;
  if (values.some((v) => typeof v.value !== 'boolean') || new Set(values.map((v) => v.value)).size > 1) return undefined;
  return values[0] as ConfigValue<boolean>;
}

// ── 1. Indentation ──────────────────────────────────────────────────────────────

const N = String.raw`(?<n>\d|two|three|four|eight)`;
const NO_TABS = String.raw`(?:,?\s+(?:and\s+)?(?:not|no|never)\s+tabs)?`;
const SUBJECT = String.raw`(?:all\s+)?(?:the\s+)?(?:code(?:base)?|project|repo(?:sitory)?|source(?:\s+code)?|${JS_WORD}(?:\s+code)?)`;
const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, eight: 8 };

type StatedIndent = { style: 'tab' | 'space'; size?: number };

/** The indentation shapes, each with what it states. */
const INDENT_SHAPES: Array<[RegExp, StatedIndent['style']]> = [
  [shape(String.raw`(?:use|prefer)\s+${N}[- ]spaces?\s+indent(?:ation|s)?${NO_TABS}`, true), 'space'],
  [shape(String.raw`(?:use|prefer)\s+${N}\s+spaces\s+(?:for|per)\s+(?:indentation|each\s+(?:indentation\s+)?level|indentation\s+level)${NO_TABS}`, true), 'space'],
  [shape(String.raw`indent(?:\s+(?:all\s+)?code)?\s+(?:with|using)\s+${N}\s+spaces${NO_TABS}`, true), 'space'],
  [shape(String.raw`(?:${SUBJECT}\s+)?(?:is|are)\s+indented\s+(?:with|using)\s+${N}\s+spaces`, false), 'space'],
  [shape(String.raw`${SUBJECT}\s+uses?\s+${N}[- ]spaces?\s+indent(?:ation|s)?`, false), 'space'],
  [shape(String.raw`indent(?:ation)?(?:\s+width)?(?:\s+is|:)\s+${N}(?:[- ]spaces?)?`, true), 'space'],
  [shape(String.raw`(?:use|prefer)\s+tabs(?:\s+for\s+indentation)?(?:,?\s+not\s+spaces)?`, true), 'tab'],
  [shape(String.raw`indent\s+with\s+tabs|indentation(?:\s+is|:)\s+tabs|${SUBJECT}\s+(?:uses?\s+tabs(?:\s+for\s+indentation)?|is\s+indented\s+with\s+tabs)`, true), 'tab'],
  [shape(String.raw`(?:use\s+|indent\s+with\s+)?spaces,?\s+not\s+tabs(?:\s+for\s+indentation)?|(?:never|don't|do\s+not)\s+use\s+tabs(?:\s+for\s+indentation)?|no\s+tabs`, true), 'space'],
];

function statedIndent(st: Statement): StatedIndent | undefined {
  for (const [re, style] of INDENT_SHAPES) {
    const m = re.exec(st.plain);
    if (!m) continue;
    const n = m.groups?.n?.toLowerCase();
    if (n === undefined) return { style };
    const size = NUMBER_WORDS[n] ?? Number(n);
    return size >= 1 && size <= 8 ? { style, size } : undefined;
  }
  return undefined;
}

function checkIndent(st: Statement, tree: RepoTree): Hit | undefined {
  const stated = statedIndent(st);
  if (!stated) return undefined;
  const index = configIndex(tree);
  if (!aboutJs(st, tree, index, NAMES_JS_RE.test(st.plain))) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /\b(?:indent|@stylistic)\b/)) return undefined;
  const prettier = governingPrettier(tree, index, st.dir);
  if (prettier === 'unknown') return undefined;
  const tabWidth = prettierValues(prettier, 'tabWidth');
  const useTabs = prettierValues(prettier, 'useTabs');
  if (tabWidth === 'unknown' || useTabs === 'unknown') return undefined;
  // EditorConfig for the directory and for every directory below it that has its own, probed with
  // the JS and TS extensions the directory holds.
  const present = [...sourceProfile(tree, index, st.dir).jsExtensions].sort();
  const extensions = present.length > 0 ? present : DEFAULT_JS_EXTENSIONS;
  const styles: Array<ConfigValue<'tab' | 'space'>> = [];
  const sizes: Array<ConfigValue<number>> = [];
  for (const d of [st.dir, ...dirsUnder(index, st.dir, (n) => n === '.editorconfig').filter((d) => d !== st.dir)]) {
    const e = editorIndentAt(tree, index, d, extensions);
    if (e === 'unknown') return undefined;
    if (e.style) styles.push(e.style);
    if (e.size) sizes.push(e.size);
  }
  for (const v of useTabs) {
    if (typeof v.value !== 'boolean') return undefined;
    styles.push({ ...v, value: v.value ? 'tab' : 'space' });
  }
  for (const v of tabWidth) {
    if (typeof v.value !== 'number') return undefined;
    sizes.push(v as ConfigValue<number>);
  }
  // Two configs that disagree with each other: nothing to hold the instruction against.
  if (new Set(styles.map((s) => s.value)).size > 1 || new Set(sizes.map((s) => s.value)).size > 1) return undefined;
  const style = styles[0];
  const size = sizes[0];
  const said = stated.style === 'tab' ? 'indentation with tabs' : stated.size ? `${stated.size}-space indentation` : 'indentation with spaces, not tabs';
  if (stated.style === 'tab') {
    return style?.value === 'space' ? { st, stated: said, config: [style], configSays: `\`${style.file}\` indents with spaces (${style.text})` } : undefined;
  }
  if (style?.value === 'tab') return { st, stated: said, config: [style], configSays: `\`${style.file}\` indents with tabs (${style.text})` };
  if (stated.size !== undefined && size && size.value !== stated.size) {
    return { st, stated: said, config: [size, ...(style ? [style] : [])], configSays: `\`${size.file}\` sets an indentation width of ${size.value} (${size.text})` };
  }
  return undefined;
}

// ── 2. Quotes ──────────────────────────────────────────────────────────────────

const QUOTES = String.raw`[- ]quot(?:es|ation\s+marks)`;
const FOR_STRINGS = String.raw`(?:\s+for\s+(?:all\s+)?(?:strings?|string\s+literals))?`;

/** The quote shapes: the kind they name, and whether the sentence rules it out. */
const QUOTE_SHAPES: Array<[RegExp, 'use' | 'avoid']> = [
  [shape(String.raw`(?:use|prefer)\s+(?<q>single|double)${QUOTES}${FOR_STRINGS}(?:,?\s+not\s+(?<o>single|double)(?:${QUOTES})?)?`, true), 'use'],
  [shape(String.raw`(?:use|prefer)\s+(?<q>single|double)${QUOTES}\s+(?:over|instead\s+of|rather\s+than)\s+(?<o>single|double)${QUOTES}${FOR_STRINGS}`, true), 'use'],
  [shape(String.raw`(?:all\s+)?(?:strings?|string\s+literals)\s+(?:use|are)\s+(?<q>single|double)(?:${QUOTES}|-quoted)`, true), 'use'],
  [shape(String.raw`quote\s+style(?:\s+is|:)\s+(?<q>single|double)(?:${QUOTES})?`, true), 'use'],
  [shape(String.raw`(?:never|don't|do\s+not|avoid)\s+(?:use\s+|using\s+)?(?<q>single|double)${QUOTES}${FOR_STRINGS}`, true), 'avoid'],
];

function checkQuotes(st: Statement, tree: RepoTree): Hit | undefined {
  let stated: 'single' | 'double' | undefined;
  for (const [re, reading] of QUOTE_SHAPES) {
    const m = re.exec(st.plain);
    if (!m) continue;
    const q = m.groups!.q!.toLowerCase() as 'single' | 'double';
    if (m.groups?.o && m.groups.o.toLowerCase() === q) return undefined;
    stated = reading === 'use' ? q : q === 'single' ? 'double' : 'single';
    break;
  }
  if (!stated) return undefined;
  const index = configIndex(tree);
  if (!aboutJs(st, tree, index, NAMES_JS_RE.test(st.plain))) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /["']?(?:quotes|@stylistic\/quotes|@stylistic\/js\/quotes)["']?\s*:|\bquotes\b/)) return undefined;
  const v = prettierBoolean(tree, index, st.dir, 'singleQuote');
  if (!v || (stated === 'single') === v.value) return undefined;
  return {
    st,
    stated: `${stated} quotes`,
    config: [v],
    configSays: `\`${v.file}\` sets \`singleQuote: ${v.value}\`, so Prettier writes ${v.value ? 'single' : 'double'} quotes (${v.text})`,
  };
}

// ── 3. Semicolons ─────────────────────────────────────────────────────────────

const SEMI = String.raw`(?:trailing\s+)?semi-?colons?`;
const STATEMENTS = String.raw`(?:every\s+|each\s+|all\s+)?(?:statements?|lines?)`;

/** The semicolon shapes, each with whether it puts them in. */
const SEMI_SHAPES: Array<[RegExp, boolean]> = [
  [shape(String.raw`(?:use|add|include|keep|require|write|remember|don't\s+forget|do\s+not\s+forget)\s+${SEMI}(?:\s+at\s+the\s+end\s+of\s+${STATEMENTS})?`, true), true],
  [shape(String.raw`(?:end|terminate)\s+${STATEMENTS}\s+with\s+(?:a\s+)?${SEMI}`, true), true],
  [shape(String.raw`${STATEMENTS}\s+(?:must|should)\s+end\s+with\s+(?:a\s+)?${SEMI}`, true), true],
  [shape(String.raw`${SEMI}\s+are\s+(?:required|mandatory)`, true), true],
  [shape(String.raw`(?:no|omit|drop|avoid|prefer\s+no|never\s+use|don't\s+use|do\s+not\s+use)\s+${SEMI}`, true), false],
  [shape(String.raw`(?:write\s+)?(?:code|statements)\s+without\s+${SEMI}|(?:the\s+)?(?:code(?:base)?|project|repo(?:sitory)?)\s+is\s+semicolon-free`, true), false],
];

function checkSemicolons(st: Statement, tree: RepoTree): Hit | undefined {
  const stated = SEMI_SHAPES.find(([re]) => re.test(st.plain))?.[1];
  if (stated === undefined) return undefined;
  const index = configIndex(tree);
  if (!aboutJs(st, tree, index, NAMES_JS_RE.test(st.plain))) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /["']?(?:semi|@stylistic\/semi|@stylistic\/js\/semi)["']?\s*:|\bsemi\b/)) return undefined;
  const v = prettierBoolean(tree, index, st.dir, 'semi');
  if (!v || v.value === stated) return undefined;
  return {
    st,
    stated: stated ? 'semicolons at the end of statements' : 'statements without semicolons',
    config: [v],
    configSays: `\`${v.file}\` sets \`semi: ${v.value}\`, so Prettier ${v.value ? 'adds' : 'removes'} them (${v.text})`,
  };
}

// ── 4. Dev-server port ────────────────────────────────────────────────────────

const PORT = String.raw`(?:port\s+\x60?(?<p>\d{2,5})\x60?|\x60?https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(?<u>\d{2,5})/?\x60?)`;
const DEV_SCRIPT = String.raw`\x60(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?dev\x60`;
const SERVER = String.raw`(?:the\s+)?(?:local\s+)?(?:dev(?:elopment)?\s+server|app)`;
const SERVES = String.raw`(?:starts|serves|runs)\s+(?:${SERVER}\s+)?(?:locally\s+)?(?:on|at)\s+${PORT}`;

/** The shapes that tie a port to this project's dev server or its `dev` script. */
const PORT_SHAPES: RegExp[] = [
  shape(String.raw`${SERVER}\s+(?:runs|listens|starts|is(?:\s+(?:served|running|available))?)(?:\s+locally)?\s+(?:on|at)\s+${PORT}(?:\s+by\s+default)?`, false),
  shape(String.raw`(?:start|run|launch)\s+the\s+dev(?:elopment)?\s+server\s+\((?:on\s+)?${PORT}\)`, false),
  shape(String.raw`(?:run\s+)?${DEV_SCRIPT},?\s+(?:and|then)\s+open\s+${PORT}`, false),
  shape(String.raw`(?:use\s+)?${DEV_SCRIPT}(?:,?\s+which)?\s+${SERVES}`, false),
];
/** Script commands that start more than one process, or pass the work on: the port they end up on is not read. */
const MULTI_RE = /&&|\|\||[;|&]|\b(?:concurrently|npm-run-all|run-p|run-s|turbo|nx|lerna|wireit|pnpm\s+(?:-r|--recursive|--filter|-F)|yarn\s+workspaces?|start-server-and-test)\b/;

function checkDevPort(st: Statement, tree: RepoTree): Hit | undefined {
  const m = PORT_SHAPES.map((re) => re.exec(st.plain)).find((x) => x !== null);
  if (!m) return undefined;
  const port = Number(m.groups!.p ?? m.groups!.u);
  if (port < 1 || port > 65535 || !unscoped(st, GENERIC_LABEL_WORDS)) return undefined;
  const index = configIndex(tree);
  // The package the instruction file speaks for is the one in its own directory.
  if (!index.byDir.get(st.dir)?.has('package.json')) return undefined;
  const pkgFile = joinRel(st.dir, 'package.json');
  const read = readRel(tree, pkgFile);
  if (read.state !== 'found') return undefined;
  const cmd = own(own(parseJsonc(read.text), 'scripts'), 'dev');
  if (typeof cmd !== 'string' || MULTI_RE.test(cmd)) return undefined;
  const words = cmd.trim().split(/\s+/);
  if (words.some((w) => /^PORT=/.test(w))) return undefined;
  const binAt = words.findIndex((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
  const bin = words[binAt];
  // The dev server: `vite`, `vite dev` or `vite serve` (not `vite build` or `vite preview`), and `next dev`.
  const sub = words[binAt + 1];
  const tool = bin === 'vite' && (sub === undefined || sub.startsWith('-') || sub === 'dev' || sub === 'serve') ? 'vite' : bin === 'next' && sub === 'dev' ? 'next' : undefined;
  if (!tool) return undefined;
  const flags = [...cmd.matchAll(tool === 'next' ? /(?:^|\s)(?:--port|-p)(?:=|\s+)(\S+)/g : /(?:^|\s)--port(?:=|\s+)(\S+)/g)];
  if (flags.length !== 1 || !/^\d{1,5}$/.test(flags[0]![1]!)) return undefined;
  const configured = Number(flags[0]![1]);
  if (configured === port) return undefined;
  // A port in the Vite config too: which one wins is not documented, so two configs may disagree.
  for (const n of index.byDir.get(st.dir) ?? []) {
    if (!/^vite\.config\./.test(n)) continue;
    const r = readRel(tree, joinRel(st.dir, n));
    if (r.state !== 'found' || /\bport\s*:/.test(r.text)) return undefined;
  }
  const line = lineOf(read.text, /"dev"\s*:/);
  const config: ConfigValue<unknown> = { value: configured, file: pkgFile, line, text: lineText(read.text, line) };
  return { st, stated: `port ${port} for the dev server`, config: [config], configSays: `the \`dev\` script in \`${pkgFile}\` starts it on port ${configured} (${config.text})` };
}

// ── 5. Coverage threshold ──────────────────────────────────────────────────────

const COV = String.raw`(?:(?<m>line|statement|branch|function)s?\s+|(?:test|code|unit[- ]test)\s+)?coverage`;
const PCT = String.raw`(?<n>\d{1,3}(?:\.\d+)?)\s*%`;
const ABOVE = String.raw`(?:at\s+least|above|over|>=?)`;

/** The shapes of a coverage gate for the whole test run: no path, package, language or other kind of coverage. */
const COVERAGE_SHAPES: RegExp[] = [
  shape(String.raw`(?:the\s+)?${COV}\s+(?:must|should|has\s+to|needs\s+to)\s+(?:be|stay|remain)\s+${ABOVE}\s+${PCT}`, false),
  shape(String.raw`(?:the\s+)?(?:minimum\s+)?${COV}(?:\s+(?:threshold|gate|minimum))?(?:\s+is|:)\s+(?:at\s+least\s+)?${PCT}`, false),
  shape(String.raw`(?:ci|the\s+build|the\s+test\s+run|tests?|jest|vitest)\s+(?:fails?|errors?)\s+(?:if|when)\s+${COV}\s+(?:drops|falls|is)\s+(?:below|under)\s+${PCT}`, false),
  shape(String.raw`(?:ci|the\s+build|the\s+test\s+run)\s+(?:enforces|requires)\s+(?:at\s+least\s+)?${PCT}\s+${COV}`, false),
  shape(String.raw`keep\s+${COV}\s+(?:at\s+or\s+above|above|at\s+least|over)\s+${PCT}(?:[;,]?\s+(?:the\s+)?(?:gate|build|ci)\s+fails\s+below\s+(?:it|that))?`, false),
  shape(String.raw`maintain\s+(?:at\s+least\s+)?${PCT}\s+${COV}`, false),
  shape(String.raw`(?:at\s+least\s+)?${PCT}\s+${COV}\s+is\s+(?:required|enforced)`, false),
];
type Metric = 'lines' | 'statements' | 'branches' | 'functions';
const ALL_METRICS: readonly Metric[] = ['lines', 'statements', 'branches', 'functions'];
const METRIC_NOUN: Record<Metric, string> = { lines: 'line', statements: 'statement', branches: 'branch', functions: 'function' };

type CoverageGate = { metrics: Map<Metric, ConfigValue<number>> } | { total: ConfigValue<number> } | 'unknown';

/** A Jest `coverageThreshold` or Vitest `thresholds` object: its global numbers, or unknown. */
function thresholdObject(obj: unknown, file: string, raw: string, line: number, jest: boolean): CoverageGate {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj) || isComputed(obj)) return 'unknown';
  // Jest: paths and globs beside `global` may cover the files meant. Vitest: `perFile`, `autoUpdate`,
  // `100` or glob keys change what the numbers mean.
  if (Object.keys(obj).some((k) => (jest ? k !== 'global' : !(ALL_METRICS as readonly string[]).includes(k)))) return 'unknown';
  const global = jest ? own(obj, 'global') : obj;
  if (typeof global !== 'object' || global === null || isComputed(global)) return 'unknown';
  const metrics = new Map<Metric, ConfigValue<number>>();
  for (const m of ALL_METRICS) {
    const v = own(global, m);
    if (v === undefined) continue;
    // A negative number is a count of uncovered items, not a percentage.
    if (typeof v !== 'number' || v < 0) return 'unknown';
    const at = lineOf(raw.split(/\r?\n/).slice(line - 1).join('\n'), new RegExp(`\\b${m}\\b`)) + line - 1;
    metrics.set(m, { value: v, file, line: at, text: lineText(raw, at) });
  }
  return metrics.size > 0 ? { metrics } : 'unknown';
}

function iniValue(raw: string, section: string, key: string): { value: string; line: number } | undefined | 'unknown' {
  const lines = raw.split(/\r?\n/);
  let inSection = false;
  let found: { value: string; line: number } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    const sec = /^\[(.+)\]$/.exec(l);
    if (sec) {
      inSection = sec[1]!.trim() === section;
      continue;
    }
    const kv = inSection ? /^([\w-]+)\s*[=:]\s*(.*)$/.exec(l) : null;
    if (kv && kv[1] === key) {
      if (found) return 'unknown';
      found = { value: kv[2]!.trim(), line: i + 1 };
    }
  }
  return found;
}

/** Every coverage gate configured for the package at `dir`, by tool. Read once per directory. */
function coverageGates(tree: RepoTree, index: ConfigIndex, dir: string, ctx: RepoContext): CoverageGate[] | 'unknown' {
  return memo(tree, `coverage:${dir}`, () => readCoverageGates(tree, index, dir, ctx));
}

function readCoverageGates(tree: RepoTree, index: ConfigIndex, dir: string, ctx: RepoContext): CoverageGate[] | 'unknown' {
  const gates: CoverageGate[] = [];
  const names = index.byDir.get(dir) ?? new Set<string>();
  // nyc, c8, Karma and workspace projects keep thresholds this does not read.
  if ([...names].some((n) => /^\.nycrc|^\.c8rc|^karma\.conf\.|^\.coveragerc\.toml$|^vitest\.workspace\./.test(n))) return 'unknown';
  if (names.has('package.json')) {
    const r = readRel(tree, joinRel(dir, 'package.json'));
    if (r.state !== 'found') return 'unknown';
    const pkg = parseJsonc(r.text);
    if (pkg === undefined) return 'unknown';
    if (own(pkg, 'nyc') !== undefined || own(pkg, 'c8') !== undefined) return 'unknown';
    const jest = own(pkg, 'jest');
    if (typeof jest === 'string') return 'unknown';
    const ct = own(jest, 'coverageThreshold');
    if (ct !== undefined) gates.push(thresholdObject(ct, joinRel(dir, 'package.json'), r.text, lineOf(r.text, /"coverageThreshold"/), true));
    // A threshold passed on the command line in a script.
    for (const cmd of Object.values((own(pkg, 'scripts') ?? {}) as Record<string, unknown>)) {
      if (typeof cmd === 'string' && /--coverage[.-]thresholds?|--coverageThreshold|--cov-fail-under|--fail-under|--check-coverage/.test(cmd)) return 'unknown';
    }
  }
  for (const n of [...names].sort()) {
    const jestFile = /^jest\.config\./.test(n);
    const vitestFile = /^(?:vitest|vite)\.config\./.test(n);
    if (!jestFile && !vitestFile) continue;
    const file = joinRel(dir, n);
    const r = readRel(tree, file);
    if (r.state !== 'found') return 'unknown';
    if (n.endsWith('.json')) {
      const config = parseJsonc(r.text);
      if (config === undefined) return 'unknown';
      const ct = own(config, 'coverageThreshold');
      if (ct !== undefined) gates.push(thresholdObject(ct, file, r.text, lineOf(r.text, /"coverageThreshold"/), true));
      continue;
    }
    if (vitestFile && /\b(?:autoUpdate|projects|workspace)\b/.test(r.text)) return 'unknown';
    const occurrences = keyedObjects(r.text, jestFile ? 'coverageThreshold' : 'thresholds');
    if (occurrences.length > 1) return 'unknown';
    const o = occurrences[0];
    if (o) gates.push(o.value === undefined ? 'unknown' : thresholdObject(o.value, file, r.text, o.line, jestFile));
  }
  // coverage.py: the first of .coveragerc, setup.cfg, tox.ini, pyproject.toml with coverage settings.
  const pyFiles: Array<[string, (raw: string) => { value: string; line: number } | undefined | 'unknown' | 'none']> = [
    ['.coveragerc', (raw) => iniValue(raw, 'report', 'fail_under')],
    ['setup.cfg', (raw) => (/^[ \t]*\[coverage:/m.test(raw) ? iniValue(raw, 'coverage:report', 'fail_under') : 'none')],
    ['tox.ini', (raw) => (/^[ \t]*\[coverage:/m.test(raw) ? iniValue(raw, 'coverage:report', 'fail_under') : 'none')],
    ['pyproject.toml', (raw) => {
      const toml = parseTomlSubset(raw);
      if (!toml) return /\[tool\.coverage/.test(raw) ? 'unknown' : 'none';
      const cov = tomlTable(toml, 'tool', 'coverage');
      if (!cov) return 'none';
      const v = tomlTable(cov, 'report')?.get('fail_under');
      if (v === undefined) return undefined;
      if (typeof v === 'string' || Array.isArray(v) || v instanceof Map) return 'unknown';
      return { value: v.scalar, line: lineOf(raw, /^[ \t]*fail_under[ \t]*=/m) };
    }],
  ];
  for (const [name, read] of pyFiles) {
    if (!names.has(name)) continue;
    const file = joinRel(dir, name);
    const r = readRel(tree, file);
    if (r.state !== 'found') return 'unknown';
    const v = read(r.text);
    if (v === 'none') continue;
    if (v === 'unknown') return 'unknown';
    if (v !== undefined) {
      if (!/^\d+(?:\.\d+)?$/.test(v.value)) return 'unknown';
      gates.push({ total: { value: Number(v.value), file, line: v.line, text: lineText(r.text, v.line) } });
    }
    break;
  }
  // A fail-under flag on a command line elsewhere (tox, a Makefile, CI) is another gate this does not tie to one package.
  for (const n of ['tox.ini', 'Makefile', 'noxfile.py', 'setup.cfg', 'pyproject.toml']) {
    if (!names.has(n)) continue;
    const r = readRel(tree, joinRel(dir, n));
    if (r.state !== 'found' || /--(?:cov-)?fail-under\b/.test(r.text)) return 'unknown';
  }
  if (ctx.workflows.commands.some((c) => /--(?:cov-)?fail-under\b|--coverage\.thresholds|--coverageThreshold/.test(c.command))) return 'unknown';
  return gates;
}

function checkCoverage(st: Statement, tree: RepoTree, ctx: RepoContext): Hit | undefined {
  const m = COVERAGE_SHAPES.map((re) => re.exec(st.plain)).find((x) => x !== null);
  if (!m) return undefined;
  const index = configIndex(tree);
  if (!index.complete) return undefined;
  const stated = Number(m.groups!.n);
  if (stated <= 0 || stated > 100 || !unscoped(st, COVERAGE_LABEL_WORDS)) return undefined;
  const word = m.groups!.m?.toLowerCase();
  const metric = word === undefined ? undefined : ALL_METRICS.find((x) => x.startsWith(word));
  // A hosted coverage service in the repository may hold the gate the sentence means.
  if (index.files.some((f) => /^(?:\.?codecov\.ya?ml|sonar-project\.properties|\.coveralls\.yml)$/.test(path.posix.basename(f)))) return undefined;
  // The gates of the package the file speaks for (the nearest directory with one), and of every package below it.
  const nearest = ancestors(st.dir).find((d) => {
    const g = coverageGates(tree, index, d, ctx);
    return g === 'unknown' || g.length > 0;
  });
  const dirs = new Set([...(nearest === undefined ? [] : [nearest]), ...[...index.byDir.keys()].filter((d) => d !== st.dir && isAtOrUnder(d, st.dir))]);
  const profile = sourceProfile(tree, index, st.dir);
  const found: Array<ConfigValue<number>> = [];
  for (const d of dirs) {
    const gates = coverageGates(tree, index, d, ctx);
    if (gates === 'unknown') return undefined;
    for (const g of gates) {
      if (g === 'unknown') return undefined;
      if ('total' in g) {
        // coverage.py's fail_under is one total, so only an unqualified or line rule is held against it.
        if ((metric !== undefined && metric !== 'lines') || !profile.pyOnly) return undefined;
        found.push(g.total);
      } else if (!profile.jsOnly) {
        // Another language's tests may have a gate of their own.
        return undefined;
      } else if (metric) {
        const v = g.metrics.get(metric);
        if (v) found.push(v);
      } else found.push(...g.metrics.values());
    }
  }
  if (found.length === 0 || new Set(found.map((f) => f.value)).size > 1 || found[0]!.value === stated) return undefined;
  return {
    st,
    stated: `a ${metric ? `${METRIC_NOUN[metric]} ` : ''}coverage gate of ${stated}%`,
    config: [found[0]!],
    configSays: `\`${found[0]!.file}\` sets the threshold to ${found[0]!.value}% (${found[0]!.text})`,
  };
}

// ── 6. Import alias ─────────────────────────────────────────────────────────────

const ALIAS_SPAN_RE = /^([@~#][\w-]*)\/(?:\*)?$|^([@~#])$/;
/** The sentence calls it an alias: "imported from `@acme/`" may name an npm scope. */
const ALIAS_WORD_RE = /\balias(?:es|ed)?\b/i;
/** And says it is for imports: a shell or git alias is not. */
const IMPORT_WORD_RE = /\bimport(?:s|ed|ing)?\b|\bpath\s+alias/i;
const NEGATION_RE = /\b(?:not|never|no|none|nor|don't|doesn't|isn't|aren't|won't|without)\b/i;
/** Frameworks and plugins that define aliases themselves, outside any config this reads. */
const BUILTIN_ALIAS_CONFIG_RE = /^(?:nuxt\.config\.|\.nuxtrc$|svelte\.config\.|vue\.config\.|quasar\.config\.|angular\.json$|astro\.config\.)/;
/** Files that can define an alias for a bundler, test runner or Storybook: any JS or TS file named for a config. */
const BUNDLER_CONFIG_RE = /(?:^|\/)(?:[^/]*(?:config|webpack)[^/]*\.[cm]?[jt]s|\.storybook\/[^/]+\.[cm]?[jt]sx?|\.babelrc[^/]*|\.swcrc)$/i;
const TSCONFIG_RE = /^(?:tsconfig|jsconfig).*\.json$/;
/** Directories the repository walk never enters that can still hold a project's own build config. */
const UNWALKED_DIRS = ['build', 'out', 'bin', 'obj', 'target', 'vendor'];

type TsPaths = { keys: string[]; line: number; file: string; text: string };

/** The `paths` keys a tsconfig resolves, following relative `extends`; unknown when a base is a package. */
function tsconfigPaths(tree: RepoTree, file: string, depth = 0): TsPaths | null | 'unknown' {
  if (depth > 5) return 'unknown';
  const r = readRel(tree, file);
  if (r.state !== 'found') return 'unknown';
  const parsed = parseJsonc(r.text);
  if (typeof parsed !== 'object' || parsed === null) return 'unknown';
  const paths = own(own(parsed, 'compilerOptions'), 'paths');
  const ext = own(parsed, 'extends');
  const bases: TsPaths[] = [];
  for (const b of ext === undefined ? [] : Array.isArray(ext) ? ext : [ext]) {
    if (typeof b !== 'string' || !/^\.{1,2}\//.test(b)) return 'unknown';
    const joined = path.posix.normalize(path.posix.join(posixDir(file), b));
    if (joined.startsWith('..')) return 'unknown';
    const res = tsconfigPaths(tree, /\.json$/i.test(joined) ? joined : `${joined}.json`, depth + 1);
    if (res === 'unknown') return 'unknown';
    if (res) bases.push(res);
  }
  if (paths === undefined) return bases.length > 1 ? 'unknown' : (bases[0] ?? null);
  // Whether paths merge across `extends` is not documented: a base that sets them too is unknown.
  if (typeof paths !== 'object' || paths === null || Array.isArray(paths) || bases.length > 0) return 'unknown';
  const line = lineOf(r.text, /"paths"\s*:/);
  return { keys: Object.keys(paths), line, file, text: lineText(r.text, line) };
}

/** Whether a `paths` or `imports` key defines `alias`: `~/*`, or a longer key under it (`~/components/*`). */
const definesAlias = (keys: readonly string[], alias: string): boolean =>
  keys.some((k) => k.replace(/\*$/, '').replace(/\/$/, '') === alias || k.startsWith(`${alias}/`));

/**
 * Whether any config in the repository defines `alias`: a tsconfig or jsconfig `paths`, a bundler
 * config that quotes it, a package.json `imports` map, package name or dependency scope, or a
 * framework that brings its own aliases. True when one of them cannot be read.
 */
function aliasDefinedAnywhere(tree: RepoTree, index: ConfigIndex, alias: string): boolean {
  return memo(tree, `alias:${alias}`, () => {
    // Quoted, optionally anchored (Jest moduleNameMapper `'^~/(.*)$'`).
    const quoted = new RegExp(`["'\`]\\^?${escapeRe(alias)}(?:["'\`]|/)`);
    const scoped = new RegExp(`"${escapeRe(alias)}/|"(?:babel-plugin-module-resolver|babel-plugin-root-import|vite-tsconfig-paths|tsconfig-paths)"`);
    for (const f of index.all) {
      const name = path.posix.basename(f);
      if (BUILTIN_ALIAS_CONFIG_RE.test(name)) return true;
      const tsconfig = TSCONFIG_RE.test(name);
      if (!tsconfig && !BUNDLER_CONFIG_RE.test(f) && name !== 'package.json') continue;
      const r = readRel(tree, f);
      if (r.state !== 'found') return true;
      if (tsconfig) {
        const paths = own(own(parseJsonc(r.text), 'compilerOptions'), 'paths');
        if (paths === undefined && !/"paths"/.test(r.text)) continue;
        if (typeof paths !== 'object' || paths === null || definesAlias(Object.keys(paths), alias)) return true;
      } else if (name !== 'package.json') {
        // Quoted (`'~'`, `"~/"`) or in a regular expression literal (`find: /^~\//`).
        if (quoted.test(r.text) || r.text.includes(`${alias}\\/`)) return true;
      } else {
        const pkg = parseJsonc(r.text);
        const imports = own(pkg, 'imports');
        if (imports !== undefined && (typeof imports !== 'object' || imports === null || definesAlias(Object.keys(imports), alias))) return true;
        const pkgName = own(pkg, 'name');
        if (typeof pkgName === 'string' && (pkgName === alias || pkgName.startsWith(`${alias}/`))) return true;
        // A dependency in that scope, a plugin that adds aliases, or a mapping such as a Jest
        // `moduleNameMapper` key in the manifest.
        if (scoped.test(r.text) || quoted.test(r.text)) return true;
      }
    }
    return configInUnwalkedDir(tree, index);
  });
}

/** Whether a directory the walk leaves out (`build/webpack.config.js`) holds a config that could define an alias. */
function configInUnwalkedDir(tree: RepoTree, index: ConfigIndex): boolean {
  const walked = new Set(['.']);
  for (const f of index.all) for (const d of ancestors(posixDir(f))) walked.add(d);
  const queue = [...walked].flatMap((d) => UNWALKED_DIRS.map((n) => ({ dir: joinRel(d, n), depth: 0 })));
  let seen = 0;
  for (let i = 0; i < queue.length; i++) {
    const { dir, depth } = queue[i]!;
    const listing = tree.entries(path.join(tree.root, ...dir.split('/')));
    if (listing === 'unreadable') return true;
    if (typeof listing === 'string') continue;
    for (const [name, entry] of listing) {
      // Too much to look through: it may hold one.
      if (++seen > MAX_UNWALKED_ENTRIES) return true;
      if (entry.isDirectory()) {
        if (depth < 2 && name !== 'node_modules') queue.push({ dir: joinRel(dir, name), depth: depth + 1 });
      } else if (TSCONFIG_RE.test(name) || BUNDLER_CONFIG_RE.test(name)) return true;
    }
  }
  return false;
}

function checkImportAlias(st: Statement, tree: RepoTree): Hit | undefined {
  if (!ALIAS_WORD_RE.test(st.prose) || !IMPORT_WORD_RE.test(`${st.prose} ${st.scopeText}`)) return undefined;
  if (st.sentence.directive?.polarity === 'dont' || NEGATION_RE.test(st.prose)) return undefined;
  const aliases = new Set<string>();
  for (const [a, b] of st.sentence.codeSpans) {
    if (b > st.text.length) continue;
    const m = ALIAS_SPAN_RE.exec(st.text.slice(a + 1, b - 1).trim());
    if (m) aliases.add(m[1] ?? m[2]!);
  }
  if (aliases.size !== 1) return undefined;
  const index = configIndex(tree);
  if (!index.complete) return undefined;
  const alias = [...aliases][0]!;
  // The nearest tsconfig or jsconfig at or above the file's directory: the config side of the claim.
  const nearestDir = ancestors(st.dir).find((d) => index.byDir.get(d)?.has('tsconfig.json') || index.byDir.get(d)?.has('jsconfig.json'));
  if (nearestDir === undefined) return undefined;
  const nearest = tsconfigPaths(tree, joinRel(nearestDir, index.byDir.get(nearestDir)!.has('tsconfig.json') ? 'tsconfig.json' : 'jsconfig.json'));
  if (nearest === 'unknown' || nearest === null || nearest.keys.length === 0) return undefined;
  if (aliasDefinedAnywhere(tree, index, alias)) return undefined;
  const shown = nearest.keys.slice(0, 6).map((k) => `\`${k}\``).join(', ');
  return {
    st,
    stated: `the \`${alias}/\` import alias`,
    config: [{ value: nearest.keys, file: nearest.file, line: nearest.line, text: nearest.text }],
    configSays: `\`${nearest.file}\` \`paths\` defines ${shown}${nearest.keys.length > 6 ? ', ...' : ''}, and no config in the repository defines \`${alias}/\``,
  };
}

// ── Detector ───────────────────────────────────────────────────────────────────

/** Cheap tests that a sentence could state each setting, before any config is read. */
const PREFILTER: Record<ConfigSetting, RegExp> = {
  indent: /\b(?:indent|tabs?\b)/i,
  quotes: /\b(?:single|double)\b/i,
  semicolons: /\bsemi-?colon/i,
  'dev-port': /\bport\b|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d/i,
  coverage: /\bcoverage\b/i,
  'import-alias': /\balias/i,
};

export function detectConfigMismatch(context: RepoContext): PromptCiIssue[] {
  const { files, repoRoot } = context;
  if (files.length === 0) return [];
  const tree = treeFor(context);
  const key = lineStableFingerprints();
  const issues: PromptCiIssue[] = [];
  for (const file of files) {
    const statements = statementsOf(tree, file);
    for (const setting of CONFIG_MISMATCH_SETTINGS) {
      const candidates = statements.filter((st) => (setting === 'coverage' || !st.gateCondition) && PREFILTER[setting].test(st.text));
      if (candidates.length === 0) continue;
      // The configs are found by one walk of the tree, made only once a sentence has a shape (in each check).
      const hits: Hit[] = [];
      for (const st of candidates) {
        if (hits.length >= MAX_EVIDENCE) break;
        const hit =
          setting === 'indent' ? checkIndent(st, tree)
          : setting === 'quotes' ? checkQuotes(st, tree)
          : setting === 'semicolons' ? checkSemicolons(st, tree)
          : setting === 'dev-port' ? checkDevPort(st, tree)
          : setting === 'coverage' ? checkCoverage(st, tree, context)
          : checkImportAlias(st, tree);
        if (hit) hits.push(hit);
      }
      // One finding per setting per instruction file.
      if (hits.length > 0) issues.push(issueFor(setting, hits, repoRoot, key));
    }
  }
  return issues;
}
