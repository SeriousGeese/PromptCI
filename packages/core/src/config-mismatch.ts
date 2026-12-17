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
 *  - `config-mismatch-env-var`: a variable name that appears nowhere in the repository while one
 *    name of the `.env.example` beside it differs from it by a letter or two.
 *
 * Quiet comes first. The instruction side is read through the sentence-role layer: a rule or a
 * stated fact, never an example, a question, a heading, a table cell, a quotation, a condition, a
 * hedge ("may", "usually"), history ("used to"), or a goal for new code. The config side is read
 * only where it is a static literal: JSON, YAML key-value pairs, TOML, INI, EditorConfig, and an
 * object literal in a JS or TS config. Nothing is reported when the config is computed, extends a
 * package, sets the value per glob in a way that could cover the files meant, or when two configs
 * disagree with each other. A rule about one language is held only against that language's setting
 * (and these settings are read for JavaScript and TypeScript only), and a nested instruction file
 * is held against the configs that govern its own directory.
 *
 * Findings say "may not match", quote both sides with file and line, and are unscored hints.
 * Deterministic and offline: no clock, no network; every walk is bounded and a walk that could not
 * see the whole tree makes the checks that need it say nothing.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import micromatch from 'micromatch';
import type { RepoContext } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import type { RepoTree } from './repo-tree.js';
import { treeFor } from './repo-tree.js';
import { SUFFIX_SEARCH_IGNORED_DIRS, walk } from './dead-references.js';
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
export const CONFIG_MISMATCH_SETTINGS = ['indent', 'quotes', 'semicolons', 'dev-port', 'coverage', 'import-alias', 'env-var'] as const;
export type ConfigSetting = (typeof CONFIG_MISMATCH_SETTINGS)[number];

/** Statement lines and config lines shown per finding. */
const MAX_EVIDENCE = 5;
/** Only the start of a sentence is read: a rule states itself early, and a long run of text is a pasted paragraph. */
const ANALYSED_CHARS = 600;
/** Config files larger than this are not read. */
const MAX_CONFIG_BYTES = 256 * 1024;
/** A JS object literal nested deeper than this is not read. */
const MAX_LITERAL_DEPTH = 24;
/** Files read when proving a variable name appears nowhere in the repository; past it, nothing is reported. */
const MAX_ENV_SEARCH_FILES = 20_000;
/** Bytes read in all when proving a variable name appears nowhere; past it, nothing is reported. */
const MAX_ENV_SEARCH_BYTES = 64 * 1024 * 1024;
/** How far a documented variable name may be from the stated one, in single-letter edits, to be its counterpart. */
const ENV_NEAR_MISS_EDITS = 2;
/** EditorConfig sections matched against file names; a file with more is not read. */
const MAX_EDITOR_SECTIONS = 100;
/** Distinct undocumented variable names compared with the documented ones per scan; past it, nothing is reported. */
const MAX_ENV_NAMES_COMPARED = 50;
/** Distinct variable names searched for across the repository per scan; past it, nothing is reported. */
const MAX_ENV_NAMES_SEARCHED = 5;
/** Below this length a documented name is a counterpart only one edit away. */
const ENV_SHORT_NAME = 12;
/** Documented variable names compared with a stated one; past it, nothing is reported. */
const MAX_DOCUMENTED_NAMES = 1000;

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

/** The 1-based line of the first match of `re` in `text`, or 1. */
function lineOf(text: string, re: RegExp): number {
  const m = re.exec(text);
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
  '**/.prettierrc', '**/.prettierrc.*', '**/prettier.config.*', '**/package.json', '**/.editorconfig',
  '**/biome.json', '**/biome.jsonc', '**/dprint.json', '**/.dprint.json', '**/dprint.jsonc', '**/.dprint.jsonc',
  '**/deno.json', '**/deno.jsonc', '**/.eslintrc', '**/.eslintrc.*', '**/eslint.config.*',
  '**/tsconfig*.json', '**/jsconfig*.json',
  '**/vite.config.*', '**/vitest.config.*', '**/vitest.workspace.*', '**/jest.config.*', '**/webpack.config.*',
  '**/rollup.config.*', '**/next.config.*', '**/nuxt.config.*', '**/.nuxtrc', '**/svelte.config.*', '**/astro.config.*',
  '**/babel.config.*', '**/.babelrc', '**/.babelrc.*', '**/.swcrc', '**/metro.config.*', '**/rspack.config.*',
  '**/rsbuild.config.*', '**/tsup.config.*', '**/vue.config.*', '**/quasar.config.*', '**/angular.json',
  '**/remix.config.*', '**/react-router.config.*', '**/craco.config.*', '**/esbuild.config.*', '**/farm.config.*',
  '**/.coveragerc', '**/.coveragerc.toml', '**/setup.cfg', '**/tox.ini', '**/pyproject.toml', '**/.nycrc', '**/.nycrc.*',
  '**/.c8rc', '**/.c8rc.*', '**/Makefile', '**/noxfile.py', '**/karma.conf.*',
  '**/codecov.yml', '**/codecov.yaml', '**/.codecov.yml', '**/.codecov.yaml', '**/sonar-project.properties', '**/.coveralls.yml',
  '**/.env.example', '**/.env.sample', '**/.env.template', '**/.env.dist', '**/example.env', '**/env.example',
  '**/.env.*.example', '**/.env.example.*',
  '**/setup.py', '**/Cargo.toml', '**/go.mod', '**/Gemfile', '**/composer.json', '**/pom.xml', '**/build.gradle',
  '**/build.gradle.kts', '**/Package.swift', '**/mix.exs', '**/CMakeLists.txt', '**/*.csproj', '**/*.fsproj', '**/*.sln',
];

type ConfigIndex = {
  /** Repo-relative POSIX paths, sorted. */
  files: readonly string[];
  /** By directory (`.` = root): the names found there. */
  byDir: ReadonlyMap<string, ReadonlySet<string>>;
  /** False when a directory could not be listed: a file may sit where the walk never looked. */
  complete: boolean;
};

const indexCache = new WeakMap<RepoTree, ConfigIndex>();

let indexMatcher: ((name: string) => boolean) | undefined;

/** Whether a file name is one of {@link INDEX_PATTERNS}, matched on the name alone. */
function indexNameMatcher(): (name: string) => boolean {
  if (!indexMatcher) {
    const exact = new Set(INDEX_PATTERNS.filter((p) => !/[*?[{]/.test(p.slice(3))).map((p) => p.slice(3)));
    const globs = INDEX_PATTERNS.filter((p) => /[*?[{]/.test(p.slice(3))).map((p) => micromatch.matcher(p.slice(3), { dot: true }));
    indexMatcher = (name) => exact.has(name) || globs.some((m) => m(name));
  }
  return indexMatcher;
}

function configIndex(tree: RepoTree): ConfigIndex {
  const known = indexCache.get(tree);
  if (known) return known;
  // One listing of the whole tree, shared with the checks that need every file, filtered by name:
  // far cheaper than a walk that matches every entry against each pattern.
  const found = fullListing(tree);
  const isIndexed = indexNameMatcher();
  const files = found.entries.filter((e) => isIndexed(path.posix.basename(e)));
  const byDir = new Map<string, Set<string>>();
  for (const f of files) {
    const dir = posixDir(f);
    let set = byDir.get(dir);
    if (!set) byDir.set(dir, (set = new Set()));
    set.add(path.posix.basename(f));
  }
  const index = { files, byDir, complete: found.complete && !repoMapOf(tree).unlisted };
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
    if (r.state === 'found') return { state: 'found', text: r.content };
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
      while (i < text.length && text[i] !== c) i += text[i] === '\\' ? 2 : 1;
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
            if (v === COMPUTED) {
              computed = true;
              Object.defineProperty(obj, key, { value: COMPUTED as unknown as Literal, enumerable: true, configurable: true, writable: true });
            } else Object.defineProperty(obj, key, { value: v, enumerable: true, configurable: true, writable: true });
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
    if (c === '"' || c === "'" || c === '`') {
      const s = readString();
      if (s === undefined) return undefined;
      return s;
    }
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
  const readString = (): string | typeof COMPUTED | undefined => {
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
    if (c === '"' || c === "'") {
      const s = readString();
      return typeof s === 'string' ? s : undefined;
    }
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
  /** Headings over the sentence and the file's front matter, for language scope. */
  scopeText: string;
  /** The instruction file's directory (repo-relative; `.` for root and tool directories). */
  dir: string;
  line: number;
  /**
   * The sentence says what a gate does ("CI fails if coverage drops below 80%"). Only the coverage
   * check reads such a sentence: for the others, "Lint fails if you indent with tabs" states the
   * opposite of what it names.
   */
  gateCondition: boolean;
  /** The rule says when to act ("before you start it"). Only the env-var check reads such a rule. */
  timed: boolean;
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
  /\b(?:may|might|could|can|cannot|can't|usually|typically|generally|normally|often|sometimes|occasionally|optionally|perhaps|maybe|consider|e\.g|for\s+example|for\s+instance|such\s+as|used\s+to|previously|formerly|originally|no\s+longer|anymore|was|were|had|until|migrat\w*|legacy|deprecated|old|aim|aims|aiming|goal|goals|target|targets|targeting|strive|ideally|try|tries|trying|wish|hope|plan|planned|planning|todo|eventually|new\s+code|new\s+modules?|new\s+files?|new\s+features?|new\s+tests?|changed\s+code|code\s+you\s+(?:add|write|change))\b/i;
const EXAMPLE_HEADING_RE = /\b(?:examples?|samples?|anti-?patterns?|bad|wrong|incorrect|history|changelog|migrat\w*|legacy|deprecated|faq|troubleshooting|templates?|prompts?)\b/i;

function blankSpans(text: string, spans: ReadonlyArray<[number, number]>): string {
  let out = text;
  for (const [a, b] of spans) if (a < out.length) out = out.slice(0, a) + ' '.repeat(Math.min(b, out.length) - a) + out.slice(Math.min(b, out.length));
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
  const dir = scopeDir(tree, file);
  const out: Statement[] = [];
  for (const s of sentences) {
    if (s.role !== 'directive' && s.role !== 'description') continue;
    // A condition limits the rule to some case; "before you start" only says when to do it.
    const condition = s.directive?.scope.condition;
    if (condition && !/^(?:before|after)\b/i.test(condition)) continue;
    const block = layer.blocks[s.block]!;
    if (block.inBlockquote || (block.kind !== 'paragraph' && block.kind !== 'list-item')) continue;
    if (block.headingPath.some((h) => EXAMPLE_HEADING_RE.test(h))) continue;
    const text = s.text.slice(0, ANALYSED_CHARS);
    const prose = blankSpans(blankSpans(text, s.quoteSpans), s.codeSpans);
    if (NOT_A_SETTING_RE.test(prose)) continue;
    const kind = conditionKind(prose);
    if (kind === 'other') continue;
    out.push({ file, sentence: s, text, prose, scopeText: `${block.headingPath.join(' \n ')} \n ${frontText}`, dir, line: s.startLine, gateCondition: kind === 'gate', timed: condition !== undefined && condition !== '' });
  }
  statementCache.set(file, out);
  return out;
}

/** A negation in a description: "Tabs are not used" states nothing this reads cleanly. */
const NEGATION_RE = /\b(?:not|never|no|none|nor|don't|doesn't|isn't|aren't|won't|without)\b/i;

// ── Language scope (formatting settings) ───────────────────────────────────────

/** JavaScript and TypeScript: the languages these formatting settings are read for. */
const JS_LANG_RE = /\b(?:javascript|typescript|jsx|tsx|node\.?js|react|vue|svelte|angular|next\.js)\b|\bJS\b|\bTS\b|\*?\.(?:[cm]?[jt]sx?|vue|svelte)\b/i;
/** Another language or file type, or text that is not code: a rule about it is not about the JS settings. */
const OTHER_LANG_RE =
  /\b(?:python|golang|rust|java|kotlin|scala|swift|ruby|php|c\+\+|cpp|c#|csharp|\.net|dotnet|elixir|erlang|haskell|lua|perl|dart|shell|bash|zsh|powershell|yaml|yml|json|jsonc|json5|toml|xml|html|css|scss|sass|less|markdown|mdx|sql|graphql|protobuf|terraform|hcl|makefile|dockerfile|nix|qml|zig|objective-c|docstrings?|commit|commits|messages?|prose|writing|sentences?|punctuation|docs|documentation|comments?|readme|changelog|titles?|headings?|templates?)\b|\*?\.(?:py|go|rs|java|kt|rb|php|cs|cpp|hpp|cc|swift|sh|ya?ml|json|toml|xml|html?|css|scss|md|mdx|sql|qml|lua|ex|exs)\b/i;
/** Language names that are ordinary words in lower case: matched as written. */
const CASED_LANG_RE = /\bGo\b|\bR\b|\bC\b(?![-+#])/;
/** A formatter or linter other than Prettier and EditorConfig: its settings are not read here. */
const OTHER_TOOL_RE = /\b(?:biome|dprint|deno\s+fmt|eslint|tslint|standard(?:js)?|xo|black|ruff|yapf|autopep8|gofmt|rustfmt|clang-format|ktlint|rubocop|stylelint|oxlint|oxfmt)\b/i;

/** Project manifests of languages other than JS. */
const OTHER_MANIFESTS = new Set([
  'pyproject.toml', 'setup.py', 'setup.cfg', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle',
  'build.gradle.kts', 'Package.swift', 'mix.exs', 'CMakeLists.txt',
]);
const OTHER_MANIFEST_EXT_RE = /\.(?:csproj|fsproj|sln)$/i;
/** Directories whose projects are not the repository's own (fixtures, docs, vendored code). */
const NOT_THE_PROJECT_RE = /^(?:fixtures?|__fixtures__|testdata|test-data|test_data|docs?|documentation|examples?|samples?|vendor(?:ed)?|third[-_]?party|thirdparty)$/i;

type Lang = 'js' | 'other' | 'unscoped';

/** The language a statement is about: JS/TS, another one, or none named. */
function languageOf(st: Statement): Lang {
  const own = st.prose;
  if (OTHER_TOOL_RE.test(own) || OTHER_TOOL_RE.test(st.scopeText)) return 'other';
  if (OTHER_LANG_RE.test(own) || CASED_LANG_RE.test(own)) return 'other';
  if (JS_LANG_RE.test(own)) return 'js';
  // The headings and front matter (a rule file's `globs:`) say what the section is about.
  if (OTHER_LANG_RE.test(st.scopeText) || CASED_LANG_RE.test(st.scopeText)) return 'other';
  if (JS_LANG_RE.test(st.scopeText)) return 'js';
  return 'unscoped';
}

/**
 * An unscoped formatting rule is held against the JS settings only where JS is the only language:
 * a package.json at or above the directory and no other language's manifest at, above or under
 * it, leaving out fixtures, docs, vendored code and tool directories.
 */
const jsOnlyCache = new WeakMap<ConfigIndex, Map<string, boolean>>();

function jsOnlyScope(index: ConfigIndex, dir: string): boolean {
  let cache = jsOnlyCache.get(index);
  if (!cache) jsOnlyCache.set(index, (cache = new Map()));
  let known = cache.get(dir);
  if (known === undefined) cache.set(dir, (known = readJsOnlyScope(index, dir)));
  return known;
}

function readJsOnlyScope(index: ConfigIndex, dir: string): boolean {
  if (!index.complete) return false;
  if (!ancestors(dir).some((d) => index.byDir.get(d)?.has('package.json'))) return false;
  for (const [d, names] of index.byDir) {
    const onPath = isAtOrUnder(d, dir) || isAtOrUnder(dir, d);
    if (!onPath) continue;
    if (d !== '.' && d.split('/').some((seg) => NOT_THE_PROJECT_RE.test(seg) || seg.startsWith('.'))) continue;
    if ([...names].some((n) => OTHER_MANIFESTS.has(n) || OTHER_MANIFEST_EXT_RE.test(n))) return false;
  }
  return true;
}

/** Whether a formatting statement is about JS files this directory's configs govern. */
function aboutJs(st: Statement, index: ConfigIndex): boolean {
  const lang = languageOf(st);
  if (lang === 'other') return false;
  if (lang === 'js') return true;
  return jsOnlyScope(index, st.dir);
}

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
function flatYaml(text: string): { values: Map<string, { raw: string; line: number }>; overrides: string | undefined } | undefined {
  const values = new Map<string, { raw: string; line: number }>();
  const lines = text.split(/\r?\n/);
  let overrides: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*(?:#.*)?$/.test(l) || l.trim() === '---') continue;
    if (/^\s/.test(l)) {
      if (overrides !== undefined) {
        overrides += `${l}\n`;
        continue;
      }
      return undefined;
    }
    // Key, colon, value; a comment starts at a `#` after a space. No two runs of spaces side by side.
    const m = /^([A-Za-z_][\w-]*)[ \t]*:(.*)$/.exec(l);
    if (!m) return undefined;
    if (m[1] === 'overrides') {
      overrides = '';
      continue;
    }
    // A key after the overrides block is a top-level option again.
    const hash = m[2]!.search(/[ \t]#/);
    values.set(m[1]!, { raw: (hash === -1 ? m[2]! : m[2]!.slice(0, hash)).trim(), line: i + 1 });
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

const prettierCache = new WeakMap<RepoTree, Map<string, PrettierConfig | null>>();

/** The Prettier config one directory holds, or null when it holds none. */
function prettierConfigAt(tree: RepoTree, index: ConfigIndex, dir: string): PrettierConfig | null {
  let cache = prettierCache.get(tree);
  if (!cache) prettierCache.set(tree, (cache = new Map()));
  if (cache.has(dir)) return cache.get(dir)!;
  const names = index.byDir.get(dir);
  let result: PrettierConfig | null = null;
  for (const name of PRETTIER_NAMES) {
    if (!names?.has(name)) continue;
    const file = joinRel(dir, name);
    const read = readRel(tree, file);
    if (read.state === 'missing') continue;
    if (read.state === 'unknown') {
      result = { state: 'unknown', file };
      break;
    }
    if (name === 'package.json') {
      const pkg = parseJsonc(read.text);
      const cfg = own(pkg, 'prettier');
      if (cfg === undefined) continue;
      result = fromObject(file, read.text, cfg);
      break;
    }
    result = parsePrettier(file, name, read.text);
    break;
  }
  cache.set(dir, result);
  return result;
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
    if (!toml) return { state: 'unknown', file };
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of toml) obj[k] = tomlLiteral(v);
    if (toml.has('overrides')) return { state: 'unknown', file };
    return fromObject(file, raw, obj);
  }
  // trimStart also drops a byte-order mark.
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('"') || name.endsWith('.json') || name.endsWith('.json5')) {
    const parsed = parseJsonc(raw);
    return parsed === undefined ? { state: 'unknown', file } : fromObject(file, raw, parsed);
  }
  // `.prettierrc` / `.prettierrc.yaml`: YAML. Only a flat mapping is read.
  const yaml = flatYaml(raw);
  if (!yaml) return { state: 'unknown', file };
  const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of yaml.values) obj[k] = yamlScalar(v.raw);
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
  return memo(tree, `prettier:${dir}`, () => readGoverningPrettier(tree, index, dir));
}

function readGoverningPrettier(tree: RepoTree, index: ConfigIndex, dir: string): PrettierConfig[] | 'unknown' {
  if (!index.complete) return 'unknown';
  const out: PrettierConfig[] = [];
  for (const d of ancestors(dir)) {
    const c = prettierConfigAt(tree, index, d);
    if (c) {
      out.push(c);
      break;
    }
  }
  const below = dirsUnder(index, dir, (n) => PRETTIER_NAMES.includes(n)).filter((d) => d !== dir);
  for (const d of below) {
    const c = prettierConfigAt(tree, index, d);
    if (c) out.push(c);
  }
  return out.some((c) => c.state === 'unknown') ? 'unknown' : out;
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

/** Another formatter's config, or an ESLint config that sets this style rule, at or under `dir` or above it. */
function otherFormatterGoverns(tree: RepoTree, index: ConfigIndex, dir: string, eslintRule: RegExp): boolean {
  return memo(tree, `formatter:${dir}:${eslintRule.source}`, () => readOtherFormatterGoverns(tree, index, dir, eslintRule));
}

function readOtherFormatterGoverns(tree: RepoTree, index: ConfigIndex, dir: string, eslintRule: RegExp): boolean {
  const formatter = (n: string) => /^(?:biome\.jsonc?|\.?dprint\.jsonc?)$/.test(n);
  for (const [d, names] of index.byDir) {
    if (!(isAtOrUnder(d, dir) || isAtOrUnder(dir, d))) continue;
    for (const n of names) {
      if (formatter(n)) return true;
      if (/^deno\.jsonc?$/.test(n)) {
        const r = readRel(tree, joinRel(d, n));
        if (r.state !== 'found' || /"fmt"\s*:/.test(r.text)) return true;
      }
      if (/^(?:\.eslintrc(?:\..+)?|eslint\.config\..+)$/.test(n)) {
        const r = readRel(tree, joinRel(d, n));
        if (r.state !== 'found' || eslintRule.test(r.text)) return true;
      }
      if (n === 'package.json') {
        const r = readRel(tree, joinRel(d, n));
        if (r.state !== 'found') return true;
        // `standard` and `xo` decide quotes, semicolons and indentation themselves; an eslintConfig key may set the rule.
        if (/"(?:standard|xo|ts-standard|@biomejs\/biome|dprint)"\s*:/.test(r.text)) return true;
        if (/"eslintConfig"\s*:/.test(r.text) && eslintRule.test(r.text)) return true;
      }
    }
  }
  return false;
}

// EditorConfig.

type EditorSection = { glob: string; pairs: Map<string, { value: string; line: number }> };
type EditorFile = { file: string; dir: string; root: boolean; sections: EditorSection[]; raw: string };

const editorCache = new WeakMap<RepoTree, Map<string, EditorFile | 'unknown' | null>>();

function editorConfigAt(tree: RepoTree, index: ConfigIndex, dir: string): EditorFile | 'unknown' | null {
  let cache = editorCache.get(tree);
  if (!cache) editorCache.set(tree, (cache = new Map()));
  if (cache.has(dir)) return cache.get(dir)!;
  let result: EditorFile | 'unknown' | null = null;
  if (index.byDir.get(dir)?.has('.editorconfig')) {
    const file = joinRel(dir, '.editorconfig');
    const r = readRel(tree, file);
    if (r.state === 'unknown') result = 'unknown';
    else if (r.state === 'found') result = parseEditorConfig(file, dir, r.text);
  }
  cache.set(dir, result);
  return result;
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

/** The probe files an indentation rule for JS is about. */
const JS_PROBES = ['x.js', 'x.jsx', 'x.ts', 'x.tsx', 'x.mjs', 'x.cjs'];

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
 * The indentation EditorConfig gives JS files directly in `dir`: the files from the farthest to the
 * nearest (closer files and later sections win), stopping above a `root = true`. `unknown` when a
 * file cannot be read, the probes disagree, or a section with a path sets indentation (it covers
 * some files under the directory and not others).
 */
function editorIndentAt(tree: RepoTree, index: ConfigIndex, dir: string): Indent | 'unknown' {
  return memo(tree, `editor-indent:${dir}`, () => readEditorIndentAt(tree, index, dir));
}

function readEditorIndentAt(tree: RepoTree, index: ConfigIndex, dir: string): Indent | 'unknown' {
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
  for (const probe of JS_PROBES) {
    const got: Indent = {};
    for (const f of chain) {
      const rel = path.posix.relative(f.dir === '.' ? '' : f.dir, joinRel(dir, probe)) || probe;
      for (const s of f.sections) {
        const setsIndent = s.pairs.has('indent_style') || s.pairs.has('indent_size') || s.pairs.has('tab_width');
        if (setsIndent && s.glob.includes('/')) return 'unknown';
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
    const key = `${got.style?.value}/${got.size?.value}`;
    if (agreed === undefined) agreed = got;
    else if (`${agreed.style?.value}/${agreed.size?.value}` !== key) return 'unknown';
  }
  return agreed ?? {};
}

// ── Findings ───────────────────────────────────────────────────────────────────

const TITLES: Record<ConfigSetting, string> = {
  indent: 'Possible indentation mismatch with the repository config',
  quotes: 'Possible quote-style mismatch with the repository config',
  semicolons: 'Possible semicolon mismatch with the repository config',
  'dev-port': 'Possible dev-server port mismatch with the repository config',
  coverage: 'Possible coverage-threshold mismatch with the repository config',
  'import-alias': 'Possible import-alias mismatch with the repository config',
  'env-var': 'Possible environment-variable name mismatch with the documented names',
};

/** What may go wrong when an agent follows the instruction, per setting. */
const CONSEQUENCES: Record<ConfigSetting, string> = {
  indent: 'an agent that follows the instruction may write code the formatter then rewrites.',
  quotes: 'an agent that follows the instruction may write code the formatter then rewrites.',
  semicolons: 'an agent that follows the instruction may write code the formatter then rewrites.',
  'dev-port': 'an agent may look for the dev server on a port it does not use.',
  coverage: 'an agent may aim for a threshold the test run does not enforce.',
  'import-alias': 'an import written through that alias may not resolve.',
  'env-var': 'an agent may set a variable the code never reads.',
};

type Hit = { st: Statement; stated: string; config: Array<ConfigValue<unknown>>; configSays: string };

function evidenceLine(st: Statement, root: string): string {
  const rel = (st.file.relativePath ?? path.relative(root, st.file.path)).replace(/\\/g, '/');
  return `${rel}:${st.line}: ${lineText(st.file.content, st.line)}`;
}

function issueFor(setting: ConfigSetting, hits: Hit[], root: string, key: ReturnType<typeof lineStableFingerprints>): PromptCiIssue {
  const file = hits[0]!.st.file;
  const shown = hits.slice(0, MAX_EVIDENCE);
  const configs = new Map<string, ConfigValue<unknown>>();
  for (const h of shown) for (const c of h.config) configs.set(`${c.file}:${c.line}`, c);
  const configLines = [...configs.values()].slice(0, MAX_EVIDENCE).map((c) => `${c.file}:${c.line}: ${c.text}`);
  const first = hits[0]!;
  return {
    id: `config-mismatch-${setting}-${crypto.createHash('sha1').update(`${setting}:${fileIdPath(file)}`).digest('hex').slice(0, 12)}`,
    severity: 'warning',
    category: 'conflict',
    title: TITLES[setting],
    summary: `An instruction names ${first.stated}, but ${first.configSays}. The two may not match: ${CONSEQUENCES[setting]}`,
    filePaths: [file.path],
    locations: shown.map((h) => ({ filePath: file.path, startLine: h.st.line, endLine: h.st.sentence.endLine })),
    evidence: [...shown.map((h) => evidenceLine(h.st, root)), ...configLines],
    ...key(`config-mismatch-${setting}`, [fileIdPath(file)], [...configLines.map((l) => l.replace(/^[^:]*:\d+: /, '')), ...shown.map((h) => h.st.text)]),
    recommendation: 'Make the instruction match the config, or change the config if the instruction is right.',
    confidence: 0.6,
    tags: [UNSCORED_TAG],
  };
}

// ── 1. Indentation ──────────────────────────────────────────────────────────────

const INDENT_WORD_RE = /\bindent(?:ation|ed|ing|s)?\b/i;
const SPACES_RE = /\b(\d{1,2}|two|three|four|eight)[- ]?spaces?\b/gi;
const TABS_RE = /\btabs?\b/i;
const SPACES_OVER_TABS_RE = /\bspaces?\b[^.;]{0,30}?\b(?:not|no|never|instead\s+of|rather\s+than|over)\s+(?:hard\s+)?tabs?\b/i;
const TABS_OVER_SPACES_RE = /\btabs?\b[^.;]{0,30}?\b(?:not|no|never|instead\s+of|rather\s+than|over)\s+spaces?\b/i;
const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, eight: 8 };

type StatedIndent = { style: 'tab' | 'space'; size?: number };

const LOCAL_INDENT_RE = /\b(?:continuation|wrapped|nested|lists?|bullets?|hanging|align\w*|sub-?items?|sub-?lists?|line\s+breaks?)\b/i;

/** Verbs that state an indentation: "use", "indent with". "Never convert tabs" states none. */
const INDENT_VERBS = new Set(['use', 'prefer', 'indent', 'format', 'write', 'keep', 'stick', 'apply', 'follow', 'adopt', 'choose']);

/**
 * How a statement reads a setting: a `do` or `dont` rule whose verb states it (one of `verbs`), a
 * stated fact, or undefined for a rule whose verb does something else with the value ("escape
 * double quotes", "convert tabs"), which neither states nor rules it out.
 */
function readingOf(st: Statement, verbs: ReadonlySet<string>): 'do' | 'dont' | 'fact' | undefined {
  const d = st.sentence.directive;
  if (!d) return 'fact';
  return verbs.has(d.verb) ? d.polarity : undefined;
}

function statedIndent(st: Statement): StatedIndent | undefined {
  const p = st.prose;
  if (!INDENT_WORD_RE.test(p)) return undefined;
  const sizes = new Set<number>();
  for (const m of p.matchAll(SPACES_RE)) sizes.add(NUMBER_WORDS[m[1]!.toLowerCase()] ?? Number(m[1]));
  if (sizes.size > 1) return undefined;
  const size = [...sizes][0];
  const tabs = TABS_RE.test(p);
  // A rule about some lines only (continuation lines, nested bullets, alignment) is not the width.
  if (LOCAL_INDENT_RE.test(p)) return undefined;
  const reading = readingOf(st, INDENT_VERBS);
  if (reading === undefined) return undefined;
  const dont = reading === 'dont';
  // "Don't use tabs" rules tabs out; "don't use tabs inside strings" is about something else.
  if (dont && !/^(?:with\s+)?(?:hard\s+)?tabs?(?:\s+(?:for|in)\s+indentation)?$/.test(st.sentence.directive!.object)) return undefined;
  let stated: StatedIndent | undefined;
  if (size !== undefined && tabs) {
    if (SPACES_OVER_TABS_RE.test(p)) stated = { style: 'space', size };
    else if (TABS_OVER_SPACES_RE.test(p)) return undefined; // "tabs, not 4 spaces": the number is what is ruled out.
    else return undefined;
    return dont ? undefined : stated;
  }
  if (size !== undefined) {
    if (dont || (st.sentence.role === 'description' && NEGATION_RE.test(p))) return undefined;
    if (size < 1 || size > 8) return undefined;
    return { style: 'space', size };
  }
  if (tabs) {
    if (/\bspaces?\b/i.test(p)) {
      if (SPACES_OVER_TABS_RE.test(p)) return dont ? undefined : { style: 'space' };
      if (TABS_OVER_SPACES_RE.test(p)) return dont ? undefined : { style: 'tab' };
      return undefined;
    }
    if (st.sentence.role === 'description' && NEGATION_RE.test(p)) return undefined;
    return dont ? { style: 'space' } : { style: 'tab' };
  }
  return undefined;
}

function describeIndent(s: StatedIndent): string {
  return s.style === 'tab' ? 'indentation with tabs' : s.size ? `${s.size}-space indentation` : 'indentation with spaces, not tabs';
}

function checkIndent(st: Statement, tree: RepoTree, index: ConfigIndex): Hit | undefined {
  const stated = statedIndent(st);
  if (!stated || !aboutJs(st, index)) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /\b(?:indent|@stylistic)\b/)) return undefined;
  const prettier = governingPrettier(tree, index, st.dir);
  if (prettier === 'unknown') return undefined;
  const tabWidth = prettierValues(prettier, 'tabWidth');
  const useTabs = prettierValues(prettier, 'useTabs');
  if (tabWidth === 'unknown' || useTabs === 'unknown') return undefined;
  // EditorConfig for the directory and for every directory below it that has its own.
  const editorDirs = [st.dir, ...dirsUnder(index, st.dir, (n) => n === '.editorconfig').filter((d) => d !== st.dir)];
  const styles: Array<ConfigValue<'tab' | 'space'>> = [];
  const sizes: Array<ConfigValue<number>> = [];
  for (const d of editorDirs) {
    const e = editorIndentAt(tree, index, d);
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
  if (stated.style === 'tab') {
    if (style?.value !== 'space') return undefined;
    return { st, stated: describeIndent(stated), config: [style], configSays: `\`${style.file}\` indents with spaces (${style.text})` };
  }
  if (style?.value === 'tab') {
    return { st, stated: describeIndent(stated), config: [style], configSays: `\`${style.file}\` indents with tabs (${style.text})` };
  }
  if (stated.size !== undefined && size && size.value !== stated.size) {
    return { st, stated: describeIndent(stated), config: [size, ...(style ? [style] : [])], configSays: `\`${size.file}\` sets an indentation width of ${size.value} (${size.text})` };
  }
  return undefined;
}

// ── 2. Quotes ──────────────────────────────────────────────────────────────────

const QUOTE_KIND_RE = /\b(single|double)(?:[- ]quot(?:es?|ed|ing|ation\s+marks?)|\s+quotation\s+marks?)\b/gi;
const QUOTE_CONTRAST_RE = /\b(single|double)\b[^.;]{0,30}?\b(?:not|no|never|instead\s+of|rather\s+than|over)\s+(single|double)\b/i;
/** Quotes in something other than JS string literals: shell arguments, JSX attributes, paths, UI text. */
const NOT_JS_STRINGS_RE = /\b(?:jsx|attributes?|shell|commands?|arguments?|args|paths?|filenames?|globs?|cli|terminal|ui|copy|labels?|text|keys?|properties|imports?\s+of\s+json|i18n|translations?|smart|curly|typographic)\b/i;

/** Verbs that state a quote style: "use", "prefer". "Escape double quotes" states none. */
const QUOTE_VERBS = new Set(['use', 'prefer', 'write', 'wrap', 'enclose', 'choose', 'pick', 'stick', 'keep']);

function checkQuotes(st: Statement, tree: RepoTree, index: ConfigIndex): Hit | undefined {
  const p = st.prose;
  const kinds = new Set<string>();
  for (const m of p.matchAll(QUOTE_KIND_RE)) kinds.add(m[1]!.toLowerCase());
  if (kinds.size === 0) return undefined;
  const reading = readingOf(st, QUOTE_VERBS);
  if (reading === undefined) return undefined;
  let stated: string | undefined;
  if (kinds.size === 2) {
    const c = QUOTE_CONTRAST_RE.exec(p);
    if (!c || c[1]!.toLowerCase() === c[2]!.toLowerCase()) return undefined;
    stated = c[1]!.toLowerCase();
    if (reading === 'dont') return undefined;
  } else {
    stated = [...kinds][0]!;
    if (reading === 'dont') {
      // "Don't use double quotes" rules them out; "don't use double quotes inside templates" does not.
      if (!/^(?:single|double)[- ]quot(?:es|ation\s+marks)$/.test(st.sentence.directive!.object)) return undefined;
      stated = stated === 'single' ? 'double' : 'single';
    }
    else if (reading === 'fact' && NEGATION_RE.test(p)) return undefined;
  }
  if (NOT_JS_STRINGS_RE.test(p) || !aboutJs(st, index)) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /["']?(?:quotes|@stylistic\/quotes|@stylistic\/js\/quotes)["']?\s*:|\bquotes\b/)) return undefined;
  const prettier = governingPrettier(tree, index, st.dir);
  if (prettier === 'unknown') return undefined;
  const values = prettierValues(prettier, 'singleQuote');
  if (values === 'unknown' || values.length === 0) return undefined;
  if (values.some((v) => typeof v.value !== 'boolean') || new Set(values.map((v) => v.value)).size > 1) return undefined;
  const single = values[0]!.value === true;
  if ((stated === 'single') === single) return undefined;
  return {
    st,
    stated: `${stated} quotes`,
    config: [values[0]!],
    configSays: `\`${values[0]!.file}\` sets \`singleQuote: ${single}\`, so Prettier writes ${single ? 'single' : 'double'} quotes (${values[0]!.text})`,
  };
}

// ── 3. Semicolons ─────────────────────────────────────────────────────────────

const SEMI_RE = /\bsemi-?colons?\b/i;
/** Verbs that take semicolons away: "omit semicolons". Ruled out ("never omit"), they state nothing clear. */
const SEMI_OFF_VERBS = new Set(['omit', 'drop', 'skip', 'remove', 'strip']);
/** Verbs that put semicolons in: "use", "add", "don't forget" (read as "remember"). */
const SEMI_ON_VERBS = new Set(['use', 'add', 'include', 'end', 'terminate', 'put', 'keep', 'require', 'write', 'enforce', 'append', 'remember']);
/**
 * The object of a semicolon rule, unqualified: "semicolons", "no semicolons", "semicolons at the
 * end of statements". "Unnecessary semicolons" or "semicolons as they are" is something else.
 */
const SEMI_OBJECT_RE =
  /^(?:(?:no|code\s+without|statements\s+without)\s+)?(?:trailing\s+)?semi-?colons?(?:\s+(?:at\s+the\s+end\s+of\s+(?:every\s+|each\s+)?(?:statements?|lines?)|everywhere|in\s+(?:javascript|typescript|js|ts|all\s+code|code)))?$/;

/** What a semicolon rule states: on, off, or undefined when it states neither clearly. */
function statedSemicolons(st: Statement): boolean | undefined {
  const d = st.sentence.directive;
  if (!d) return undefined;
  // "No semicolons." is a `dont` rule whose verb is "no".
  if (d.verb === 'no') return d.polarity === 'dont' && /^(?:trailing\s+)?semi-?colons?$/.test(d.object) ? false : undefined;
  if (!SEMI_OBJECT_RE.test(d.object)) return undefined;
  const without = /^(?:no|code\s+without|statements\s+without)\s/.test(d.object);
  if (SEMI_OFF_VERBS.has(d.verb)) return d.polarity === 'do' && !without ? false : undefined;
  if (!SEMI_ON_VERBS.has(d.verb)) return undefined;
  if (without) return d.polarity === 'do' ? false : undefined;
  return d.polarity === 'do';
}

function checkSemicolons(st: Statement, tree: RepoTree, index: ConfigIndex): Hit | undefined {
  const p = st.prose;
  if (!SEMI_RE.test(p)) return undefined;
  let stated: boolean | undefined;
  if (st.sentence.directive) stated = statedSemicolons(st);
  else if (/\bsemi-?colons?\s+(?:are|is)\s+(?:required|mandatory|always\s+used|used\s+everywhere)\b/i.test(p) && !NEGATION_RE.test(p)) stated = true;
  if (stated === undefined) return undefined;
  if (!aboutJs(st, index)) return undefined;
  if (otherFormatterGoverns(tree, index, st.dir, /["']?(?:semi|@stylistic\/semi|@stylistic\/js\/semi)["']?\s*:|\bsemi\b/)) return undefined;
  const prettier = governingPrettier(tree, index, st.dir);
  if (prettier === 'unknown') return undefined;
  const values = prettierValues(prettier, 'semi');
  if (values === 'unknown' || values.length === 0) return undefined;
  if (values.some((v) => typeof v.value !== 'boolean') || new Set(values.map((v) => v.value)).size > 1) return undefined;
  const semi = values[0]!.value === true;
  if (semi === stated) return undefined;
  return {
    st,
    stated: stated ? 'semicolons at the end of statements' : 'statements without semicolons',
    config: [values[0]!],
    configSays: `\`${values[0]!.file}\` sets \`semi: ${semi}\`, so Prettier ${semi ? 'adds' : 'removes'} them (${values[0]!.text})`,
  };
}

// ── 4. Dev-server port ────────────────────────────────────────────────────────

const PORT_RE = /\b(?:port\s*`?|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):)(\d{2,5})\b/gi;
const DEV_SERVER_RE = /\b(\S+\s+)?(\S+\s+)?(?:dev|development)\s+server\b/i;
/** Words that may stand before "dev server" when it is this project's own. */
const OWN_SERVER_WORDS = new Set(['the', 'our', 'local', 'this', 'a', 'its', 'app', "app's", "project's", 'vite', 'next.js', 'next', 'start', 'starts', 'run', 'runs', 'launch', 'launches', 'open', 'opens']);
/** Another service: a port named beside one of these is not the dev server's. */
const OTHER_SERVICE_RE =
  /\b(?:database|db|postgres(?:ql)?|mysql|mariadb|redis|mongo(?:db)?|sqlite|elastic\w*|kafka|rabbitmq|api|backend|back-end|server-side|storybook|docs|documentation|mintlify|docusaurus|proxy|mock|emulator|worker|mcp|grpc|websocket|ws|sidecar|debugger|inspector|devtools|engine|admin|dashboard|metrics|prometheus|grafana|jaeger|minio|s3|smtp|mail\w*|ollama|llm|docker|container|tunnel|ngrok|preview|e2e|playwright|cypress|test\w*|hmr|livereload)\b/i;
const SCRIPT_NAME_RE = /`(?:pnpm|yarn|bun|npm)\s+(?:run\s+)?([\w:-]+)`/g;
/** Script commands that start more than one process, or pass the work on: the port they end up on is not read. */
const MULTI_RE = /&&|\|\||[;|&]|\b(?:concurrently|npm-run-all|run-p|run-s|turbo|nx|lerna|wireit|pnpm\s+(?:-r|--recursive|--filter|-F)|yarn\s+workspaces?|start-server-and-test)\b/;

function checkDevPort(st: Statement, tree: RepoTree, index: ConfigIndex): Hit | undefined {
  const t = st.text;
  const ports = new Set<number>();
  for (const m of t.matchAll(PORT_RE)) ports.add(Number(m[1]));
  if (ports.size !== 1) return undefined;
  const port = [...ports][0]!;
  if (port < 1 || port > 65535) return undefined;
  if (OTHER_SERVICE_RE.test(st.prose)) return undefined;
  // The sentence passes its own port ("`pnpm dev --port 4000`", "`PORT=4000 pnpm dev`"): it agrees with itself.
  if (/(?:^|[\s`])(?:--port\b|-p[\s=]\d)|\bPORT=/.test(t)) return undefined;
  // The script the sentence names, or `dev` when it speaks of this project's dev server.
  const scripts = new Set<string>();
  for (const m of t.matchAll(SCRIPT_NAME_RE)) scripts.add(m[1]!);
  let script: string | undefined;
  if (scripts.size === 1) script = [...scripts][0]!;
  else if (scripts.size === 0) {
    const ds = DEV_SERVER_RE.exec(st.prose);
    if (!ds) return undefined;
    const before = [ds[1], ds[2]].filter((w): w is string => w !== undefined).map((w) => w.trim().toLowerCase());
    if (before.length > 0 && !OWN_SERVER_WORDS.has(before[before.length - 1]!)) return undefined;
    script = 'dev';
  } else return undefined;
  // The package the instruction file speaks for: the nearest package.json at or above its directory.
  const pkgDir = ancestors(st.dir).find((d) => index.byDir.get(d)?.has('package.json'));
  if (pkgDir === undefined) return undefined;
  const pkgFile = joinRel(pkgDir, 'package.json');
  const read = readRel(tree, pkgFile);
  if (read.state !== 'found') return undefined;
  const scriptsObj = own(parseJsonc(read.text), 'scripts');
  const cmd = own(scriptsObj, script);
  if (typeof cmd !== 'string' || MULTI_RE.test(cmd)) return undefined;
  const words = cmd.trim().split(/\s+/);
  if (words.some((w) => /^PORT=/.test(w))) return undefined;
  const bin = words.find((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w));
  const binAt = bin === undefined ? -1 : words.indexOf(bin);
  // The dev server: `vite`, `vite dev` or `vite serve` (not `vite build` or `vite preview`), and `next dev`.
  const sub = words[binAt + 1];
  const viteDev = sub === undefined || sub.startsWith('-') || sub === 'dev' || sub === 'serve';
  const tool = bin === 'vite' && viteDev ? 'vite' : bin === 'next' && sub === 'dev' ? 'next' : undefined;
  if (!tool) return undefined;
  const flags = [...cmd.matchAll(tool === 'next' ? /(?:^|\s)(?:--port|-p)(?:=|\s+)(\S+)/g : /(?:^|\s)--port(?:=|\s+)(\S+)/g)];
  if (flags.length !== 1 || !/^\d{1,5}$/.test(flags[0]![1]!)) return undefined;
  const configured = Number(flags[0]![1]);
  if (configured === port) return undefined;
  // A port in the Vite config too: which one wins is not documented, so two configs may disagree.
  if (tool === 'vite') {
    for (const n of index.byDir.get(pkgDir) ?? []) {
      if (!/^vite\.config\./.test(n)) continue;
      const r = readRel(tree, joinRel(pkgDir, n));
      if (r.state !== 'found' || /\bport\s*:/.test(r.text)) return undefined;
    }
  }
  const line = lineOf(read.text, new RegExp(`"${escapeRe(script)}"\\s*:`));
  const config: ConfigValue<unknown> = { value: configured, file: pkgFile, line, text: lineText(read.text, line) };
  return { st, stated: `port ${port} for the dev server`, config: [config], configSays: `the \`${script}\` script in \`${pkgFile}\` starts it on port ${configured} (${config.text})` };
}

// ── 5. Coverage threshold ──────────────────────────────────────────────────────

const PERCENT_RE = /(\d{1,3}(?:\.\d+)?)\s*%/g;
const COVERAGE_RE = /\bcoverage\b/i;
/** The number is the gate: CI or the test run fails below it. */
const GATE_RE = /\b(?:fail|fails|failing|failed|gate|gates|gated|threshold|thresholds|enforce[sd]?|enforcing|minimum|at\s+least|required|requires?|must|blocks?|ci)\b/i;
const METRIC_RE = /\b(lines?|statements?|branch(?:es)?|functions?)\b(?=[^.;]{0,12}\bcoverage\b)|\bcoverage\b[^.;]{0,12}\bfor\s+(lines?|statements?|branch(?:es)?|functions?)\b/i;
type Metric = 'lines' | 'statements' | 'branches' | 'functions';
const METRIC_NOUN: Record<Metric, string> = { lines: 'line', statements: 'statement', branches: 'branch', functions: 'function' };

function metricOf(word: string | undefined): Metric | undefined {
  if (word === undefined) return undefined;
  if (word.startsWith('line')) return 'lines';
  if (word.startsWith('statement')) return 'statements';
  if (word.startsWith('branch')) return 'branches';
  return word.startsWith('function') ? 'functions' : undefined;
}
const ALL_METRICS: readonly Metric[] = ['lines', 'statements', 'branches', 'functions'];

type CoverageGate = { metrics: Map<Metric, ConfigValue<number>> } | { total: ConfigValue<number> } | 'unknown';

/** A Jest `coverageThreshold` or Vitest `thresholds` object: its global numbers, or unknown. */
function thresholdObject(obj: unknown, file: string, raw: string, line: number, jest: boolean): CoverageGate {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj) || isComputed(obj)) return 'unknown';
  const metrics = new Map<Metric, ConfigValue<number>>();
  const global = jest ? own(obj, 'global') : obj;
  if (jest) {
    // Paths and globs beside `global`: per-glob thresholds may cover the files meant.
    if (Object.keys(obj).some((k) => k !== 'global')) return 'unknown';
  } else {
    for (const k of Object.keys(obj)) {
      if (!['lines', 'statements', 'branches', 'functions', 'perFile'].includes(k)) return 'unknown';
    }
  }
  if (typeof global !== 'object' || global === null || isComputed(global)) return 'unknown';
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
    if (!inSection) continue;
    const kv = /^([\w-]+)\s*[=:]\s*(.*)$/.exec(l);
    if (kv && kv[1] === key) {
      if (found) return 'unknown';
      found = { value: kv[2]!.trim(), line: i + 1 };
    }
  }
  return found;
}

const gateCache = new WeakMap<RepoTree, Map<string, CoverageGate[] | 'unknown'>>();

/** Every coverage gate configured for the package at `dir`, by tool. Read once per directory. */
function coverageGates(tree: RepoTree, index: ConfigIndex, dir: string, ctx: RepoContext): CoverageGate[] | 'unknown' {
  let cache = gateCache.get(tree);
  if (!cache) gateCache.set(tree, (cache = new Map()));
  const known = cache.get(dir);
  if (known) return known;
  const gates = readCoverageGates(tree, index, dir, ctx);
  cache.set(dir, gates);
  return gates;
}

function readCoverageGates(tree: RepoTree, index: ConfigIndex, dir: string, ctx: RepoContext): CoverageGate[] | 'unknown' {
  const gates: CoverageGate[] = [];
  const names = index.byDir.get(dir) ?? new Set<string>();
  for (const n of names) {
    if (/^\.nycrc|^\.c8rc|^karma\.conf\.|^\.coveragerc\.toml$/.test(n)) return 'unknown';
  }
  // Jest: package.json `jest`, or a jest.config.* file.
  if (names.has('package.json')) {
    const r = readRel(tree, joinRel(dir, 'package.json'));
    if (r.state !== 'found') return 'unknown';
    const pkg = parseJsonc(r.text);
    // nyc and c8 read their own thresholds from these keys.
    if (own(pkg, 'nyc') !== undefined || own(pkg, 'c8') !== undefined) return 'unknown';
    const jest = own(pkg, 'jest');
    if (jest !== undefined) {
      const ct = own(jest, 'coverageThreshold');
      if (typeof jest === 'string') return 'unknown';
      if (ct !== undefined) gates.push(thresholdObject(ct, joinRel(dir, 'package.json'), r.text, lineOf(r.text, /"coverageThreshold"/), true));
    }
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
      const ct = own(parseJsonc(r.text), 'coverageThreshold');
      if (ct !== undefined) gates.push(thresholdObject(ct, file, r.text, lineOf(r.text, /"coverageThreshold"/), true));
      continue;
    }
    const occurrences = keyedObjects(r.text, jestFile ? 'coverageThreshold' : 'thresholds');
    if (occurrences.length > 1) return 'unknown';
    if (occurrences.length === 1) {
      const o = occurrences[0]!;
      gates.push(o.value === undefined ? 'unknown' : thresholdObject(o.value, file, r.text, o.line, jestFile));
    }
    if (vitestFile && /\bautoUpdate\b/.test(r.text)) return 'unknown';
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

function checkCoverage(st: Statement, tree: RepoTree, index: ConfigIndex, ctx: RepoContext): Hit | undefined {
  const p = st.prose;
  if (!COVERAGE_RE.test(p) || !GATE_RE.test(p)) return undefined;
  // A gate on the change (patch, diff, new lines) or one a hosted service enforces is not the test run's.
  if (/\b(?:patch|diff|codecov|coveralls|sonar\w*|new\s+lines?|changed\s+lines?|per[-\s]file)\b/i.test(p)) return undefined;
  // A hosted coverage service in the repository may hold the gate the sentence means.
  if (index.files.some((f) => /^(?:\.?codecov\.ya?ml|sonar-project\.properties|\.coveralls\.yml)$/.test(path.posix.basename(f)))) return undefined;
  const numbers = [...p.matchAll(PERCENT_RE)];
  if (numbers.length !== 1) return undefined;
  const stated = Number(numbers[0]![1]);
  if (stated <= 0 || stated > 100) return undefined;
  // The number belongs to coverage: within a few words of it.
  const at = numbers[0]!.index;
  if (!COVERAGE_RE.test(p.slice(Math.max(0, at - 50), at + 50))) return undefined;
  if (st.sentence.directive?.polarity === 'dont' || (st.sentence.role === 'description' && /\b(?:not|never|no)\b/i.test(p))) return undefined;
  const metricWord = METRIC_RE.exec(p);
  const metric = metricOf((metricWord?.[1] ?? metricWord?.[2])?.toLowerCase());
  if (!index.complete) return undefined;
  // The gates of the package the file speaks for (the nearest directory with one), and of every package below it.
  const dirs = [
    ancestors(st.dir).find((d) => { const g = coverageGates(tree, index, d, ctx); return g === 'unknown' || g.length > 0; }),
    ...[...index.byDir.keys()].filter((d) => d !== st.dir && isAtOrUnder(d, st.dir)),
  ].filter((d): d is string => d !== undefined);
  const found: Array<ConfigValue<number>> = [];
  for (const d of [...new Set(dirs)]) {
    const gates = coverageGates(tree, index, d, ctx);
    if (gates === 'unknown') return undefined;
    for (const g of gates) {
      if (g === 'unknown') return undefined;
      if ('total' in g) {
        // coverage.py's fail_under is one total, so only an unqualified or line rule is held against it.
        if (metric !== undefined && metric !== 'lines') return undefined;
        found.push(g.total);
      } else if (metric) {
        const v = g.metrics.get(metric);
        if (v) found.push(v);
      } else {
        found.push(...g.metrics.values());
      }
    }
  }
  if (found.length === 0 || new Set(found.map((f) => f.value)).size > 1) return undefined;
  if (found[0]!.value === stated) return undefined;
  return {
    st,
    stated: `a ${metric ? `${METRIC_NOUN[metric]} ` : ''}coverage gate of ${stated}%`,
    config: [found[0]!],
    configSays: `\`${found[0]!.file}\` sets the threshold to ${found[0]!.value}% (${found[0]!.text})`,
  };
}

// ── 6. Import alias ─────────────────────────────────────────────────────────────

const ALIAS_SPAN_RE = /^([@~#][\w-]*)\/(?:\*)?$|^([@~#])$/;
const ALIAS_WORD_RE = /\balias(?:es|ed)?\b|\bimport(?:s|ed|ing)?\b[^.;]{0,40}\b(?:through|via|from|with|using)\b/i;
/** Frameworks and plugins that define aliases themselves, outside any config this reads. */
const BUILTIN_ALIAS_CONFIG_RE = /^(?:nuxt\.config\.|\.nuxtrc$|svelte\.config\.|vue\.config\.|quasar\.config\.|angular\.json$|astro\.config\.)/;
const BUNDLER_CONFIG_RE = /^(?:vite|vitest|webpack|rollup|next|babel|metro|rspack|rsbuild|tsup|remix|react-router|craco|esbuild|farm|jest)\.config\.|^\.babelrc|^\.swcrc$/;

/** The `paths` keys a tsconfig resolves, following relative `extends`; unknown when a base is a package. */
function tsconfigPaths(tree: RepoTree, file: string, depth = 0): { keys: string[]; line: number; file: string; text: string } | null | 'unknown' {
  if (depth > 5) return 'unknown';
  const r = readRel(tree, file);
  if (r.state !== 'found') return 'unknown';
  const parsed = parseJsonc(r.text);
  if (typeof parsed !== 'object' || parsed === null) return 'unknown';
  const paths = own(own(parsed, 'compilerOptions'), 'paths');
  const ext = own(parsed, 'extends');
  const bases = ext === undefined ? [] : Array.isArray(ext) ? ext : [ext];
  const baseResults: Array<{ keys: string[]; line: number; file: string; text: string } | null> = [];
  for (const b of bases) {
    if (typeof b !== 'string' || !/^\.{1,2}\//.test(b)) return 'unknown';
    const joined = path.posix.normalize(path.posix.join(posixDir(file), b));
    if (joined.startsWith('..')) return 'unknown';
    const res = tsconfigPaths(tree, /\.json$/i.test(joined) ? joined : `${joined}.json`, depth + 1);
    if (res === 'unknown') return 'unknown';
    baseResults.push(res);
  }
  if (paths !== undefined) {
    if (typeof paths !== 'object' || paths === null || Array.isArray(paths)) return 'unknown';
    // Whether paths merge across `extends` is not documented: a base that sets them too is unknown.
    if (baseResults.some((b) => b !== null)) return 'unknown';
    const line = lineOf(r.text, /"paths"\s*:/);
    return { keys: Object.keys(paths), line, file, text: lineText(r.text, line) };
  }
  const set = baseResults.filter((b) => b !== null);
  if (set.length > 1) return 'unknown';
  return set[0] ?? null;
}

const aliasPrefix = (key: string): string => key.replace(/\*$/, '').replace(/\/$/, '');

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
    // A config in a directory the walk never enters could define it.
    if (unsearchedSourceDirs(tree)) return true;
    for (const f of index.files) {
      const name = path.posix.basename(f);
      if (BUILTIN_ALIAS_CONFIG_RE.test(name)) return true;
      if (/^(?:tsconfig|jsconfig).*\.json$/.test(name)) {
        const r = readRel(tree, f);
        if (r.state !== 'found') return true;
        const paths = own(own(parseJsonc(r.text), 'compilerOptions'), 'paths');
        if (paths === undefined && !/"paths"/.test(r.text)) continue;
        // `~/*`, or a longer key under it (`~/components/*`), defines the alias.
        if (typeof paths !== 'object' || paths === null || Object.keys(paths).some((k) => aliasPrefix(k) === alias || k.startsWith(`${alias}/`))) return true;
      } else if (BUNDLER_CONFIG_RE.test(name)) {
        const r = readRel(tree, f);
        // Quoted (`'~'`, `"~/"`) or in a regular expression literal (`find: /^~\//`).
        if (r.state !== 'found' || quoted.test(r.text) || r.text.includes(`${alias}\\/`)) return true;
      } else if (name === 'package.json') {
        const r = readRel(tree, f);
        if (r.state !== 'found') return true;
        const pkg = parseJsonc(r.text);
        const imports = own(pkg, 'imports');
        if (imports !== undefined && (typeof imports !== 'object' || imports === null || Object.keys(imports).some((k) => aliasPrefix(k) === alias || k.startsWith(`${alias}/`)))) return true;
        const pkgName = own(pkg, 'name');
        if (typeof pkgName === 'string' && (pkgName === alias || pkgName.startsWith(`${alias}/`))) return true;
        // A dependency in that scope, a plugin that adds aliases, or a mapping such as a Jest
        // `moduleNameMapper` key in the manifest.
        if (scoped.test(r.text) || quoted.test(r.text)) return true;
      }
    }
    return false;
  });
}

function checkImportAlias(st: Statement, tree: RepoTree, index: ConfigIndex): Hit | undefined {
  if (!ALIAS_WORD_RE.test(st.prose)) return undefined;
  if (st.sentence.directive?.polarity === 'dont' || NEGATION_RE.test(st.prose)) return undefined;
  const aliases = new Set<string>();
  for (const [a, b] of st.sentence.codeSpans) {
    if (b > st.text.length) continue;
    const m = ALIAS_SPAN_RE.exec(st.text.slice(a + 1, b - 1).trim());
    if (m) aliases.add(m[1] ?? m[2]!);
  }
  if (aliases.size !== 1) return undefined;
  const alias = [...aliases][0]!;
  if (!index.complete) return undefined;
  // The nearest tsconfig or jsconfig at or above the file's directory: the config side of the claim.
  const nearestDir = ancestors(st.dir).find((d) => index.byDir.get(d)?.has('tsconfig.json') || index.byDir.get(d)?.has('jsconfig.json'));
  if (nearestDir === undefined) return undefined;
  const nearestFile = joinRel(nearestDir, index.byDir.get(nearestDir)!.has('tsconfig.json') ? 'tsconfig.json' : 'jsconfig.json');
  const nearest = tsconfigPaths(tree, nearestFile);
  if (nearest === 'unknown' || nearest === null || nearest.keys.length === 0) return undefined;
  if (aliasDefinedAnywhere(tree, index, alias)) return undefined;
  const shown = nearest.keys.slice(0, 6).map((k) => `\`${k}\``).join(', ');
  const config: ConfigValue<unknown> = { value: nearest.keys, file: nearest.file, line: nearest.line, text: nearest.text };
  return {
    st,
    stated: `the \`${alias}/\` import alias`,
    config: [config],
    configSays: `\`${nearest.file}\` \`paths\` defines ${shown}${nearest.keys.length > 6 ? ', ...' : ''}, and no config in the repository defines \`${alias}/\``,
  };
}

// ── 7. Environment variable names ───────────────────────────────────────────────

const ENV_NAME_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const ENV_WORD_RE = /\b(?:env|environment|variables?|vars?|export|\.env)\b/i;
const ENV_EXAMPLE_RE = /^(?:\.env\.example|\.env\.sample|\.env\.template|\.env\.dist|example\.env|env\.example|\.env\.[\w-]+\.example|\.env\.example\.[\w-]+)$/;

/** Single-letter edits (insert, delete, substitute, swap two neighbours) from `a` to `b`, or more than `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    cur[0] = i;
    let best = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      best = Math.min(best, v);
    }
    if (best > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j]!;
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Whether `other` is the stated `name` misspelled: one edit away below {@link ENV_SHORT_NAME}
 * characters, two at most above it, and not a name that differs only in its digits (`NODE_1` and
 * `NODE_2` are two variables, not one misspelled).
 */
function nearMiss(name: string, other: string): boolean {
  if (name.replace(/\d/g, '') === other.replace(/\d/g, '')) return false;
  const max = Math.min(name.length, other.length) < ENV_SHORT_NAME ? 1 : ENV_NEAR_MISS_EDITS;
  return editDistance(name, other, max) <= max;
}

/** The names a `.env.example`-style file documents, with their lines. */
function documentedNames(raw: string): Map<string, number> {
  const out = new Map<string, number>();
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    // Optional `export` and comment mark, each followed by its own run of spaces, then `NAME=`.
    const m = /^[ \t]*(?:export[ \t]+)?(?:#[ \t]*)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/.exec(lines[i]!);
    if (m && !out.has(m[1]!)) out.set(m[1]!, i + 1);
  }
  return out;
}

/** Every file and directory the repository walk lists (it leaves out dependency, VCS and output trees). */
function fullListing(tree: RepoTree): { complete: boolean; entries: string[] } {
  return memo(tree, 'full-listing', () => {
    const found = walk(tree, ['**/*'], true);
    return { complete: found.complete, entries: found.entries.map((e) => e.replace(/\\/g, '/')).sort() };
  });
}

/**
 * Directories the repository walk never enters that can hold the project's own files: `bin/`
 * scripts, a `build/` or `out/` of sources, `vendor/`, a Unity `Library/`. A name or an alias proven
 * absent everywhere else may live there, so a check that needs "absent everywhere" says nothing.
 */
const MAY_HOLD_SOURCE_DIRS = new Set(['build', 'out', 'bin', 'obj', 'target', 'Library', 'Temp', 'Logs', 'vendor', 'worktrees', '.worktrees']);

function unsearchedSourceDirs(tree: RepoTree): boolean {
  return memo(tree, 'unsearched-source-dirs', () => {
    // The directories the walk enters, breadth-first; one it skips that may hold sources ends it.
    const queue = [tree.root];
    for (let next = 0; next < queue.length; next++) {
      if (next >= MAX_ENV_SEARCH_FILES) return true;
      const listing = tree.entries(queue[next]!);
      if (listing === 'unreadable') return true;
      if (typeof listing === 'string') continue;
      for (const [entryName, entry] of listing) {
        if (!entry.isDirectory()) continue;
        if (MAY_HOLD_SOURCE_DIRS.has(entryName)) return true;
        if (!SUFFIX_SEARCH_IGNORED_DIRS.has(entryName)) queue.push(path.join(queue[next]!, entryName));
      }
    }
    return false;
  });
}

/**
 * Whether `name` appears in any file of the repository other than the instruction files: a bounded
 * read of every file. `unknown` past the bound, when a file or directory could not be read, or once
 * {@link MAX_ENV_NAMES_SEARCHED} names have been searched for in this scan.
 */
function appearsInRepo(tree: RepoTree, name: string, skip: ReadonlySet<string>): boolean | 'unknown' {
  return memo(tree, `env-appears:${name}`, (): boolean | 'unknown' => {
    const searched = memo(tree, 'env-searched', () => ({ count: 0 }));
    if (++searched.count > MAX_ENV_NAMES_SEARCHED) return 'unknown';
    const all = fullListing(tree);
    if (!all.complete || all.entries.length > MAX_ENV_SEARCH_FILES || unsearchedSourceDirs(tree)) return 'unknown';
    let bytes = 0;
    for (const rel of all.entries) {
      if (skip.has(rel)) continue;
      const r = tree.readText(path.join(tree.root, ...rel.split('/')), { maxBytes: 4 * 1024 * 1024 });
      if (r.state === 'too-large' || r.state === 'unreadable' || r.state === 'unfetched') return 'unknown';
      if (r.state !== 'found') continue;
      bytes += r.content.length;
      if (bytes > MAX_ENV_SEARCH_BYTES) return 'unknown';
      if (r.content.includes(name)) return true;
    }
    return false;
  });
}

type EnvDoc = { file: string; raw: string; names: Map<string, number> };

/**
 * The documented names for a directory: the `.env.example`-style files at or above it. Undefined
 * when one cannot be read, or they list more names than are compared one by one.
 */
function envDocs(tree: RepoTree, index: ConfigIndex, dir: string): EnvDoc[] | undefined {
  return memo(tree, `env-docs:${dir}`, () => {
    const docs: EnvDoc[] = [];
    let count = 0;
    for (const d of ancestors(dir)) {
      for (const n of [...(index.byDir.get(d) ?? [])].sort()) {
        if (!ENV_EXAMPLE_RE.test(n)) continue;
        const file = joinRel(d, n);
        const r = readRel(tree, file);
        if (r.state !== 'found') return undefined;
        const names = documentedNames(r.text);
        count += names.size;
        if (count > MAX_DOCUMENTED_NAMES) return undefined;
        docs.push({ file, raw: r.text, names });
      }
    }
    return docs;
  });
}

function checkEnvVar(st: Statement, tree: RepoTree, index: ConfigIndex, instructionPaths: ReadonlySet<string>): Hit | undefined {
  if (!ENV_WORD_RE.test(st.prose)) return undefined;
  const names = new Set<string>();
  for (const [a, b] of st.sentence.codeSpans) {
    if (b > st.text.length) continue;
    const raw = st.text.slice(a + 1, b - 1).trim().replace(/^\$\{?|\}$/g, '').replace(/=.*$/, '');
    if (ENV_NAME_RE.test(raw) && raw.length >= 6) names.add(raw);
  }
  if (names.size === 0 || !index.complete) return undefined;
  const docs = envDocs(tree, index, st.dir);
  if (docs === undefined || docs.length === 0) return undefined;
  for (const name of [...names].sort()) {
    const near = memo(tree, `env-near:${st.dir}:${name}`, () => {
      if (docs.some((d) => d.names.has(name))) return undefined;
      const compared = memo(tree, 'env-compared', () => ({ count: 0 }));
      if (++compared.count > MAX_ENV_NAMES_COMPARED) return undefined;
      const found: Array<{ doc: EnvDoc; other: string }> = [];
      for (const doc of docs) {
        for (const other of doc.names.keys()) {
          if (other.length < 6 || !nearMiss(name, other)) continue;
          found.push({ doc, other });
        }
      }
      // One clear counterpart, not a choice between several.
      return new Set(found.map((n) => n.other)).size === 1 ? found[0] : undefined;
    });
    if (!near) continue;
    if (appearsInRepo(tree, name, instructionPaths) !== false) continue;
    const { doc, other } = near;
    const line = doc.names.get(other)!;
    const config: ConfigValue<unknown> = { value: other, file: doc.file, line, text: lineText(doc.raw, line) };
    return {
      st,
      stated: `the environment variable \`${name}\``,
      config: [config],
      configSays: `no file in the repository uses that name, and \`${doc.file}\` documents \`${other}\` (${config.text})`,
    };
  }
  return undefined;
}

// ── Detector ───────────────────────────────────────────────────────────────────

/** Cheap tests that a sentence could state each setting, before any config is read. */
const PREFILTER: Record<ConfigSetting, RegExp> = {
  indent: /\bindent/i,
  quotes: /\b(?:single|double)\b/i,
  semicolons: SEMI_RE,
  'dev-port': /\bport\b|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d/i,
  coverage: COVERAGE_RE,
  'import-alias': /\balias|\bimport/i,
  'env-var': /`\$?\{?[A-Z][A-Z0-9]*_[A-Z0-9_]+/,
};

export function detectConfigMismatch(context: RepoContext): PromptCiIssue[] {
  const { files, repoRoot } = context;
  if (files.length === 0) return [];
  const tree = treeFor(context);
  const key = lineStableFingerprints();
  const instructionPaths = new Set(files.map((f) => (f.relativePath ?? tree.relative(f.path)).replace(/\\/g, '/')));
  const issues: PromptCiIssue[] = [];
  let index: ConfigIndex | undefined;
  for (const file of files) {
    const statements = statementsOf(tree, file);
    if (statements.length === 0) continue;
    for (const setting of CONFIG_MISMATCH_SETTINGS) {
      const candidates = statements.filter(
        (st) => (setting === 'coverage' || !st.gateCondition) && (setting === 'env-var' || !st.timed) && PREFILTER[setting].test(st.text),
      );
      if (candidates.length === 0) continue;
      index ??= configIndex(tree);
      const hits: Hit[] = [];
      for (const st of candidates) {
        if (hits.length >= MAX_EVIDENCE) break;
        let hit: Hit | undefined;
        switch (setting) {
          case 'indent': hit = checkIndent(st, tree, index); break;
          case 'quotes': hit = checkQuotes(st, tree, index); break;
          case 'semicolons': hit = checkSemicolons(st, tree, index); break;
          case 'dev-port': hit = checkDevPort(st, tree, index); break;
          case 'coverage': hit = checkCoverage(st, tree, index, context); break;
          case 'import-alias': hit = checkImportAlias(st, tree, index); break;
          case 'env-var': hit = checkEnvVar(st, tree, index, instructionPaths); break;
        }
        if (hit) hits.push(hit);
      }
      // One finding per setting per instruction file.
      if (hits.length > 0) issues.push(issueFor(setting, hits, repoRoot, key));
    }
  }
  return issues;
}
