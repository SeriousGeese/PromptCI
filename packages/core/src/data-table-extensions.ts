/**
 * Data-table shapes, and add-only user extension of the built-in tables (#464).
 *
 * {@link DATA_TABLE_SHAPES} says, for every built-in table, which fields an
 * entry holds. data-tables.test.ts checks the built-in tables against it, and
 * {@link parseDataTableExtensions} checks a user's entries against the same
 * rules at run time, so the two cannot drift.
 *
 * The `dataTables` key of `.promptci/config.json`, and `ScanInput.dataTables`
 * for a core API caller, is a sparse object keyed by table name:
 *
 *   { "vague-phrases": [{ "phrase": "keep it tidy", "signal": "soft" }] }
 *
 * Add-only (decision 2026-12-11): an entry can be added, never removed or
 * changed, so a key that a built-in entry already uses is an error. Only the
 * tables marked `extensible` below accept entries.
 *
 * Everything here is a pure function of its arguments: no filesystem, clock or
 * randomness, and no module state. The validated entries travel with one scan
 * (`RepoContext.dataTables`), so two scans in one process never see each
 * other's entries.
 */

import { closestUniqueMatch } from './close-match.js';
import {
  ALIAS_LIKE_IMPORT_NAMES_TABLE,
  BIN_PROVIDERS_TABLE,
  BOILERPLATE_HEADINGS_TABLE,
  CI_SERVICE_SYNONYMS_TABLE,
  CLAUDE_CODE_TOOLS_TABLE,
  COMPETING_TECHNOLOGIES_TABLE,
  CREDENTIAL_VENDOR_DOMAINS_TABLE,
  DEPRECATED_PACKAGES_TABLE,
  DESTRUCTIVE_COMMANDS_TABLE,
  GENERIC_BARE_FILENAMES_TABLE,
  GITIGNORED_CREDENTIAL_PATHS_TABLE,
  OLD_VERSION_PATTERNS_TABLE,
  PACKAGE_MANAGER_BUILTINS_TABLE,
  PLACEHOLDER_PACKAGE_NAMES_TABLE,
  PLACEHOLDER_PACKAGE_SCOPES_TABLE,
  PLACEHOLDER_PASSWORDS_TABLE,
  SECRET_SHAPES_TABLE,
  VAGUE_PHRASES_TABLE,
} from './data-tables.js';
import type {
  CompetingTechnologyEntry,
  DataTable,
  DeprecatedPackageEntry,
  DestructiveCommandEntry,
  OldVersionPatternEntry,
  SecretShapeEntry,
  VaguePhraseEntry,
} from './data-tables.js';

// ── Shapes ───────────────────────────────────────────────────────────────────

/**
 * What a field holds. `string` and `lower` are non-empty (`lower` has no upper
 * case letter), `flags` is a string of regular expression flags (explicit even
 * when there are none), `number` is a non-negative integer, `strings` is a
 * non-empty array of distinct non-empty strings, and an array of strings is an
 * enum.
 */
export type TableFieldType = 'string' | 'lower' | 'flags' | 'boolean' | 'number' | 'strings' | readonly string[];

/** Field name to its type; a trailing `?` on the name marks it optional. */
export type TableFields = Readonly<Record<string, TableFieldType>>;

/** Whether, and how, users may add entries to a table. */
export type TableExtension = {
  /** Why a repository would sensibly add entries. */
  reason: string;
  /** For a table of patterns: flags an added entry must carry, and flags it must not. */
  flags?: { required: string; forbidden: string; why: string };
};

export type DataTableShape = {
  table: DataTable<unknown>;
  /** The fields of an entry (besides the optional `note`), or `null` for a list of strings. */
  fields: TableFields | null;
  /** Set when users may add entries; otherwise `closed` says why not. */
  extensible?: TableExtension;
  closed?: string;
};

const PATTERN: TableFields = { pattern: 'string', flags: 'flags' };

const ALLOW_LIST = 'An entry only removes findings. A finding that is wrong for one repository is handled with promptci-ignore or by turning the check off.';
const VOCABULARY = 'Vocabulary of the tools themselves, not of one repository.';

/** Every built-in table with the fields its entries hold, in name order. */
export const DATA_TABLE_SHAPES: readonly DataTableShape[] = [
  { table: ALIAS_LIKE_IMPORT_NAMES_TABLE, fields: null, closed: ALLOW_LIST },
  { table: BIN_PROVIDERS_TABLE, fields: { bin: 'string', packages: 'strings' }, closed: ALLOW_LIST },
  { table: BOILERPLATE_HEADINGS_TABLE, fields: null, closed: ALLOW_LIST },
  { table: CI_SERVICE_SYNONYMS_TABLE, fields: { id: 'string', ...PATTERN, terms: 'strings' }, closed: VOCABULARY },
  { table: CLAUDE_CODE_TOOLS_TABLE, fields: { name: 'string', status: ['current', 'legacy'] }, closed: VOCABULARY },
  {
    table: COMPETING_TECHNOLOGIES_TABLE,
    fields: { termA: 'lower', termB: 'lower', dimension: 'string' },
    extensible: { reason: 'A team has its own either-or choices: two internal libraries, or two conventions it has settled between.' },
  },
  { table: CREDENTIAL_VENDOR_DOMAINS_TABLE, fields: { id: 'string', prefixes: 'strings', domains: 'strings' }, closed: VOCABULARY },
  {
    table: DEPRECATED_PACKAGES_TABLE,
    fields: { name: 'string', status: 'string', replacement: 'string', distinctive: 'boolean', command: 'boolean' },
    extensible: { reason: 'A team knows which packages it has retired: an internal package at end of life, or a public one it is migrating off.' },
  },
  {
    table: DESTRUCTIVE_COMMANDS_TABLE,
    fields: { name: 'string', ...PATTERN },
    extensible: {
      reason: 'A team has its own destructive commands: a deploy, reset or wipe script.',
      flags: { required: '', forbidden: 'gy', why: 'the pattern is tested once per file, and a global or sticky pattern keeps its position between files' },
    },
  },
  { table: GENERIC_BARE_FILENAMES_TABLE, fields: null, closed: ALLOW_LIST },
  { table: GITIGNORED_CREDENTIAL_PATHS_TABLE, fields: { id: 'string', ...PATTERN }, closed: ALLOW_LIST },
  {
    table: OLD_VERSION_PATTERNS_TABLE,
    fields: { label: 'string', ...PATTERN },
    extensible: {
      reason: 'A team knows which versions of its own platform, framework or runtime are end of life.',
      flags: { required: 'g', forbidden: 'y', why: 'every match in a section is collected' },
    },
  },
  { table: PACKAGE_MANAGER_BUILTINS_TABLE, fields: { tool: ['pnpm', 'npm', 'yarn', 'bun'], commands: 'strings' }, closed: VOCABULARY },
  { table: PLACEHOLDER_PACKAGE_NAMES_TABLE, fields: null, closed: ALLOW_LIST },
  { table: PLACEHOLDER_PACKAGE_SCOPES_TABLE, fields: null, closed: ALLOW_LIST },
  {
    table: PLACEHOLDER_PASSWORDS_TABLE,
    fields: null,
    closed: 'An entry would hide a possible credential, and security findings are deferred with a reason, never switched off (#491).',
  },
  {
    table: SECRET_SHAPES_TABLE,
    fields: { id: 'string', kind: 'string', ...PATTERN, 'prefix?': 'number', 'minDistinct?': 'number' },
    extensible: {
      reason: 'A team issues its own credentials: an internal service token with a fixed prefix. Data only; the acceptance tests and redactions some built-in shapes have stay in code.',
      flags: { required: 'g', forbidden: 'y', why: 'every match in a file is collected' },
    },
  },
  {
    table: VAGUE_PHRASES_TABLE,
    fields: { phrase: 'lower', signal: ['high', 'soft'] },
    extensible: { reason: 'A team has its own filler phrases it wants replaced with a concrete rule.' },
  },
];

const SHAPE_BY_NAME: ReadonlyMap<string, DataTableShape> = new Map(DATA_TABLE_SHAPES.map((shape) => [shape.table.name, shape]));

/** The names of the tables users may add entries to, in name order. */
export const EXTENSIBLE_DATA_TABLES: readonly string[] = DATA_TABLE_SHAPES.filter((shape) => shape.extensible).map((shape) => shape.table.name);

const REGEX_FLAGS_RE = /^[dgimsuvy]*$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** What is wrong with `value` as a field of `type` ("is not a boolean"), or `null`. */
export function tableFieldProblem(value: unknown, type: TableFieldType): string | null {
  if (type === 'string') return isNonEmptyString(value) ? null : 'is not a non-empty string';
  if (type === 'lower') {
    if (!isNonEmptyString(value)) return 'is not a non-empty string';
    return value === value.toLowerCase() ? null : 'is not lower case';
  }
  // Flags are explicit even when there are none: an empty string, never a missing field.
  if (type === 'flags') return typeof value === 'string' && REGEX_FLAGS_RE.test(value) ? null : 'is not a string of regular expression flags';
  if (type === 'boolean') return typeof value === 'boolean' ? null : 'is not a boolean';
  if (type === 'number') return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? null : 'is not a non-negative integer';
  if (type === 'strings') {
    if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString)) return 'is not a non-empty array of strings';
    return new Set(value).size === value.length ? null : 'repeats a string';
  }
  return typeof value === 'string' && type.includes(value) ? null : `is not one of ${type.join(', ')}`;
}

type FieldSpec = ReadonlyMap<string, { type: TableFieldType; optional: boolean }>;

/** `fields` by bare field name, with the optional `note` every object entry may carry. */
export function tableFieldSpec(fields: TableFields): FieldSpec {
  return new Map(
    Object.entries({ ...fields, 'note?': 'string' as const }).map(([name, type]) => [name.replace(/\?$/, ''), { type, optional: name.endsWith('?') }]),
  );
}

/**
 * Every way `entry` departs from `fields`, each as text to put straight after
 * the entry's name (" is not an object", ": missing pattern"); empty when it is
 * well formed.
 */
export function tableEntryProblems(entry: unknown, fields: TableFields | null): string[] {
  if (fields === null) return isNonEmptyString(entry) ? [] : [' is not a non-empty string'];
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [' is not an object'];
  const spec = tableFieldSpec(fields);
  const row = entry as Record<string, unknown>;
  const problems: string[] = [];
  for (const name of Object.keys(row)) if (!spec.has(name)) problems.push(`: unknown field ${name}`);
  for (const [name, { type, optional }] of spec) {
    if (!Object.hasOwn(row, name)) {
      if (!optional) problems.push(`: missing ${name}`);
      continue;
    }
    const problem = tableFieldProblem(row[name], type);
    if (problem) problems.push(`: ${name} ${problem}`);
  }
  return problems;
}

/** The key of a well-formed entry: the entry itself for a list of strings, else its key fields joined. */
export function tableEntryKey(entry: unknown, key: readonly string[] | null): string {
  if (key === null) return String(entry);
  return key.map((field) => String((entry as Record<string, unknown>)[field])).join('\u0000');
}

// ── User patterns ────────────────────────────────────────────────────────────

/** The longest pattern source a user entry may hold. The longest built-in one is under 200 characters. */
export const MAX_USER_PATTERN_LENGTH = 1000;
/** The most entries a user may add to one table. */
export const MAX_USER_TABLE_ENTRIES = 500;

/**
 * Whether `source` holds an unbounded quantifier (`*`, `+`, `{n,}`) applied to
 * a group that itself holds one: `(a+)+`, `(\w*\s?)*`, `(?:x+|y){2,}`. Matching
 * such a pattern can take time exponential in the input. This is a syntactic
 * check, not a proof: it does not see two alternatives that match the same text
 * (`(a|a)+`), and it rejects a few patterns that are in fact fast. A quantifier
 * with an upper bound is not counted, so `(?:\d+\.){1,3}` is accepted.
 */
export function hasNestedUnboundedQuantifier(source: string): boolean {
  /** One flag per open group: does it hold an unbounded quantifier? */
  const open: boolean[] = [];
  /** Whether the group that closed just before `at` held one. */
  let closedHeld = false;
  let justClosed = false;
  for (let at = 0; at < source.length; at++) {
    const ch = source[at]!;
    const afterGroup = justClosed;
    justClosed = false;
    if (ch === '\\') {
      at++;
      continue;
    }
    if (ch === '[') {
      // A character class: skip to its closing bracket.
      for (at++; at < source.length && source[at] !== ']'; at++) if (source[at] === '\\') at++;
      continue;
    }
    if (ch === '(') {
      open.push(false);
      continue;
    }
    if (ch === ')') {
      closedHeld = open.pop() ?? false;
      // What the group holds, its parent holds too.
      if (closedHeld && open.length > 0) open[open.length - 1] = true;
      justClosed = true;
      continue;
    }
    let unbounded = ch === '*' || ch === '+';
    if (ch === '{') {
      const bounds = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
      if (!bounds) continue;
      unbounded = bounds[2] !== undefined && bounds[3] === '';
      at += bounds[0].length - 1;
      // `{2}` after a group keeps the group as what the next quantifier applies to (`(a+){2}+` is not valid anyway).
    }
    if (!unbounded) continue;
    if (afterGroup && closedHeld) return true;
    if (open.length > 0) open[open.length - 1] = true;
  }
  return false;
}

/** What is wrong with a user entry's `pattern` and `flags` for this table, or `null`. */
function userPatternProblem(pattern: string, flags: string, rule: TableExtension['flags']): string | null {
  if (pattern.length > MAX_USER_PATTERN_LENGTH) return `pattern is longer than ${MAX_USER_PATTERN_LENGTH} characters`;
  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern, flags);
  } catch (err) {
    return `pattern does not compile with flags "${flags}": ${err instanceof Error ? err.message : String(err)}`;
  }
  if (rule) {
    for (const flag of rule.required) if (!flags.includes(flag)) return `flags must include "${flag}" (${rule.why})`;
    for (const flag of rule.forbidden) if (flags.includes(flag)) return `flags must not include "${flag}" (${rule.why})`;
  }
  if (new RegExp(compiled.source, compiled.flags.replace(/[gy]/g, '')).test('')) return 'pattern matches the empty string';
  if (hasNestedUnboundedQuantifier(pattern))
    return 'pattern repeats a group that itself holds an unbounded repeat, like (a+)+, which can take exponential time to match; give one of the two an upper bound';
  return null;
}

// ── User entries ─────────────────────────────────────────────────────────────

/**
 * #464: entries a repository adds to the built-in data tables, by table name.
 * Sparse: a table not named keeps its built-in entries only. Validate untrusted
 * input with {@link parseDataTableExtensions}.
 */
export type UserDataTables = {
  readonly 'competing-technologies'?: readonly CompetingTechnologyEntry[];
  readonly 'deprecated-packages'?: readonly DeprecatedPackageEntry[];
  readonly 'destructive-commands'?: readonly DestructiveCommandEntry[];
  readonly 'old-version-patterns'?: readonly OldVersionPatternEntry[];
  readonly 'secret-shapes'?: readonly SecretShapeEntry[];
  readonly 'vague-phrases'?: readonly VaguePhraseEntry[];
};

/** How a finding's evidence names the place a user-added entry came from. */
export function userTableSource(table: keyof UserDataTables): string {
  return `from .promptci/config.json dataTables.${table}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The key a duplicate check compares: a competing pair is the same pair in either order. */
function duplicateKey(shape: DataTableShape, entry: unknown): string {
  if (shape.table === COMPETING_TECHNOLOGIES_TABLE) {
    const pair = entry as CompetingTechnologyEntry;
    return [pair.termA, pair.termB].sort().join('\u0000');
  }
  return tableEntryKey(entry, shape.table.key);
}

function keyText(shape: DataTableShape, entry: unknown): string {
  const key = shape.table.key;
  if (key === null) return JSON.stringify(entry);
  return key.map((field) => JSON.stringify((entry as Record<string, unknown>)[field])).join(' + ');
}

/**
 * Validate a `dataTables` value and return it as {@link UserDataTables}. Strict,
 * so a typo is never silently ignored. Throws an `Error` naming the key when:
 * a table name is unknown or names a table that cannot be extended; an entry is
 * malformed by the table's shape in {@link DATA_TABLE_SHAPES}; an entry's key is
 * already used by a built-in entry or an earlier added one; or a pattern does
 * not compile with its flags, carries flags the detector cannot use, matches the
 * empty string, or nests unbounded repeats ({@link hasNestedUnboundedQuantifier}).
 * `label` starts every message (the CLI passes `.promptci/config.json: dataTables`).
 * A table given an empty array is left out of the result.
 */
export function parseDataTableExtensions(raw: unknown, label = 'dataTables'): UserDataTables {
  if (!isPlainObject(raw)) throw new Error(`${label} must be an object keyed by table name`);
  const out: Record<string, readonly unknown[]> = {};
  for (const [name, value] of Object.entries(raw)) {
    const shape = SHAPE_BY_NAME.get(name);
    if (!shape) {
      const close = closestUniqueMatch(name, new Set(EXTENSIBLE_DATA_TABLES));
      throw new Error(
        `${label} has an unknown table "${name}"${close ? ` (did you mean "${close}"?)` : ''}; the tables that take entries are: ${EXTENSIBLE_DATA_TABLES.join(', ')}`,
      );
    }
    if (!shape.extensible)
      throw new Error(`${label}: the table "${name}" does not take added entries; the tables that do are: ${EXTENSIBLE_DATA_TABLES.join(', ')}`);
    const where = `${label}["${name}"]`;
    if (!Array.isArray(value)) throw new Error(`${where} must be an array of entries`);
    if (value.length > MAX_USER_TABLE_ENTRIES) throw new Error(`${where} has ${value.length} entries; at most ${MAX_USER_TABLE_ENTRIES} may be added to one table`);

    const builtIn = new Set(shape.table.entries.map((entry) => duplicateKey(shape, entry)));
    const added = new Map<string, number>();
    const entries: unknown[] = [];
    value.forEach((entry: unknown, at) => {
      const problems = tableEntryProblems(entry, shape.fields);
      if (problems.length > 0) throw new Error(`${where}[${at}]${problems[0]}`);
      const row = entry as Record<string, unknown>;
      if (typeof row.pattern === 'string' && typeof row.flags === 'string') {
        const problem = userPatternProblem(row.pattern, row.flags, shape.extensible!.flags);
        if (problem) throw new Error(`${where}[${at}]: ${problem}`);
      }
      const key = duplicateKey(shape, entry);
      if (builtIn.has(key)) throw new Error(`${where}[${at}]: ${keyText(shape, entry)} is already a built-in entry (entries can be added, not changed)`);
      const earlier = added.get(key);
      if (earlier !== undefined) throw new Error(`${where}[${at}]: ${keyText(shape, entry)} repeats entry ${earlier}`);
      added.set(key, at);
      entries.push({ ...row });
    });
    if (entries.length > 0) out[name] = entries;
  }
  return out as UserDataTables;
}

// ── JSON Schema ──────────────────────────────────────────────────────────────

type JsonSchema = Record<string, unknown>;

function fieldSchema(type: TableFieldType): JsonSchema {
  if (type === 'string') return { type: 'string', minLength: 1 };
  // An editor hint for the common case; the parser compares with toLowerCase(), which covers every script.
  if (type === 'lower') return { type: 'string', minLength: 1, pattern: '^[^A-Z]*$' };
  if (type === 'flags') return { type: 'string', pattern: REGEX_FLAGS_RE.source };
  if (type === 'boolean') return { type: 'boolean' };
  if (type === 'number') return { type: 'integer', minimum: 0 };
  if (type === 'strings') return { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } };
  return { enum: [...type] };
}

/**
 * The JSON Schema of the `dataTables` config key, built from
 * {@link DATA_TABLE_SHAPES} so the config schema cannot drift from what
 * {@link parseDataTableExtensions} accepts. It states the shape only: the
 * duplicate-key and pattern checks are made at run time.
 */
export function dataTablesConfigSchema(): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const shape of DATA_TABLE_SHAPES) {
    if (!shape.extensible || shape.fields === null) continue;
    const spec = tableFieldSpec(shape.fields);
    properties[shape.table.name] = {
      type: 'array',
      maxItems: MAX_USER_TABLE_ENTRIES,
      description: `Entries added to the built-in ${shape.table.name} table. ${shape.table.description}`,
      items: {
        type: 'object',
        additionalProperties: false,
        required: [...spec].filter(([, field]) => !field.optional).map(([name]) => name),
        properties: Object.fromEntries([...spec].map(([name, field]) => [name, fieldSchema(field.type)])),
      },
    };
  }
  return {
    type: 'object',
    additionalProperties: false,
    description: 'Entries added to built-in data tables, by table name. Add-only: a built-in entry cannot be removed or changed.',
    properties,
  };
}
