/**
 * #463: the built-in data tables under packages/core/src/data/.
 *
 *  - shape: every table has a name that matches its file, a description, entries
 *    with exactly the documented fields and a key that no two entries share;
 *  - patterns: every pattern stored as a string compiles to the same source and
 *    flags as the regular expression literal the detector held before the move.
 *    The literals below are those originals, in table order.
 *
 * Nothing here is checked at run time, so a malformed table fails in this file.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALIAS_LIKE_IMPORT_NAMES_TABLE,
  BIN_PROVIDERS_TABLE,
  BOILERPLATE_HEADINGS_TABLE,
  CI_SERVICE_SYNONYMS_TABLE,
  CLAUDE_CODE_TOOLS_TABLE,
  COMPETING_TECHNOLOGIES_TABLE,
  CREDENTIAL_VENDOR_DOMAINS_TABLE,
  DATA_TABLES,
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
  compileTablePattern,
} from '../src/data-tables.js';
import type { DataTable, TablePattern } from '../src/data-tables.js';
import { BUILTINS_BY_TOOL, BUN_BUILTINS } from '../src/command-validity.js';
import { MIN_DISTINCT_CHARS_AWS, SECRET_SHAPES } from '../src/inline-secrets.js';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data');

type FieldType = 'string' | 'flags' | 'boolean' | 'number' | 'strings' | readonly string[];
/** Field name to its type; a trailing `?` on the name marks it optional. An array of strings is an enum. */
type Fields = Record<string, FieldType>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function fieldProblem(value: unknown, type: FieldType): string | null {
  if (type === 'string') return isNonEmptyString(value) ? null : 'is not a non-empty string';
  // Flags are explicit even when there are none: an empty string, never a missing field.
  if (type === 'flags') return typeof value === 'string' && /^[dgimsuvy]*$/.test(value) ? null : 'is not a string of regular expression flags';
  if (type === 'boolean') return typeof value === 'boolean' ? null : 'is not a boolean';
  if (type === 'number') return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? null : 'is not a non-negative integer';
  if (type === 'strings') {
    if (!Array.isArray(value) || value.length === 0 || !value.every(isNonEmptyString)) return 'is not a non-empty array of strings';
    return new Set(value).size === value.length ? null : 'repeats a string';
  }
  return typeof value === 'string' && type.includes(value) ? null : `is not one of ${type.join(', ')}`;
}

/** Every way `table` departs from its documented shape; empty when it is well formed. */
function shapeProblems(table: DataTable<unknown>, fields: Fields | null): string[] {
  const problems: string[] = [];
  if (!/^[a-z][a-z0-9-]*$/.test(table.name)) problems.push(`name ${JSON.stringify(table.name)} is not kebab-case`);
  if (!isNonEmptyString(table.description)) problems.push('description is empty');
  if (!Array.isArray(table.entries) || table.entries.length === 0) return [...problems, 'entries is not a non-empty array'];

  const keys = new Set<string>();
  const keyed = (key: string, at: number) => {
    if (keys.has(key)) problems.push(`entry ${at}: key ${JSON.stringify(key)} is used twice`);
    keys.add(key);
  };

  if (fields === null) {
    if (table.key !== null) problems.push('a list of strings has no key fields');
    table.entries.forEach((entry, at) => {
      if (!isNonEmptyString(entry)) problems.push(`entry ${at} is not a non-empty string`);
      else keyed(entry, at);
    });
    return problems;
  }

  const spec = new Map(Object.entries({ ...fields, 'note?': 'string' as const }).map(([name, type]) => [name.replace(/\?$/, ''), { type, optional: name.endsWith('?') }]));
  if (table.key === null || table.key.length === 0) return [...problems, 'a table of objects needs key fields'];
  for (const field of table.key) {
    const known = spec.get(field);
    if (!known || known.optional || (known.type !== 'string' && typeof known.type === 'string')) problems.push(`key field ${field} is not a required string field`);
  }
  table.entries.forEach((entry, at) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      problems.push(`entry ${at} is not an object`);
      return;
    }
    const row = entry as Record<string, unknown>;
    for (const name of Object.keys(row)) if (!spec.has(name)) problems.push(`entry ${at}: unknown field ${name}`);
    for (const [name, { type, optional }] of spec) {
      if (!(name in row)) {
        if (!optional) problems.push(`entry ${at}: missing ${name}`);
        continue;
      }
      const problem = fieldProblem(row[name], type);
      if (problem) problems.push(`entry ${at}: ${name} ${problem}`);
    }
    keyed(table.key!.map((field) => String(row[field])).join('\u0000'), at);
  });
  return problems;
}

const PATTERN: Fields = { pattern: 'string', flags: 'flags' };

/** Each table with the fields its entries hold (`null` for a list of strings). */
const SHAPES: ReadonlyArray<readonly [DataTable<unknown>, Fields | null]> = [
  [ALIAS_LIKE_IMPORT_NAMES_TABLE, null],
  [BIN_PROVIDERS_TABLE, { bin: 'string', packages: 'strings' }],
  [BOILERPLATE_HEADINGS_TABLE, null],
  [CI_SERVICE_SYNONYMS_TABLE, { id: 'string', ...PATTERN, terms: 'strings' }],
  [CLAUDE_CODE_TOOLS_TABLE, { name: 'string', status: ['current', 'legacy'] }],
  [COMPETING_TECHNOLOGIES_TABLE, { termA: 'string', termB: 'string', dimension: 'string' }],
  [CREDENTIAL_VENDOR_DOMAINS_TABLE, { id: 'string', prefixes: 'strings', domains: 'strings' }],
  [DEPRECATED_PACKAGES_TABLE, { name: 'string', status: 'string', replacement: 'string', distinctive: 'boolean', command: 'boolean' }],
  [DESTRUCTIVE_COMMANDS_TABLE, { name: 'string', ...PATTERN }],
  [GENERIC_BARE_FILENAMES_TABLE, null],
  [GITIGNORED_CREDENTIAL_PATHS_TABLE, { id: 'string', ...PATTERN }],
  [OLD_VERSION_PATTERNS_TABLE, { label: 'string', ...PATTERN }],
  [PACKAGE_MANAGER_BUILTINS_TABLE, { tool: ['pnpm', 'npm', 'yarn', 'bun'], commands: 'strings' }],
  [PLACEHOLDER_PACKAGE_NAMES_TABLE, null],
  [PLACEHOLDER_PACKAGE_SCOPES_TABLE, null],
  [PLACEHOLDER_PASSWORDS_TABLE, null],
  [SECRET_SHAPES_TABLE, { id: 'string', kind: 'string', ...PATTERN, 'prefix?': 'number', 'minDistinct?': 'number' }],
  [VAGUE_PHRASES_TABLE, { phrase: 'string', signal: ['high', 'soft'] }],
];

describe('built-in data tables: registry', () => {
  it('registers every file under src/data, in name order, and nothing else', () => {
    const files = fs.readdirSync(DATA_DIR).filter((name) => name.endsWith('.json')).map((name) => name.replace(/\.json$/, '')).sort();
    expect(DATA_TABLES.map((table) => table.name)).toEqual(files);
    expect(fs.readdirSync(DATA_DIR).filter((name) => !name.endsWith('.json'))).toEqual([]);
  });

  it('has a shape test for every table', () => {
    expect(SHAPES.map(([table]) => table.name)).toEqual(DATA_TABLES.map((table) => table.name));
  });

  it('holds plain JSON: a table, a description and entries, with no other top-level field', () => {
    for (const table of DATA_TABLES) {
      const file: unknown = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${table.name}.json`), 'utf8'));
      expect(Object.keys(file as object), table.name).toEqual(['table', 'description', 'entries']);
      expect((file as { table: string }).table, table.name).toBe(table.name);
    }
  });
});

describe('built-in data tables: shape', () => {
  for (const [table, fields] of SHAPES) {
    it(`${table.name} is well formed`, () => {
      expect(shapeProblems(table, fields)).toEqual([]);
    });
  }

  it('the shape check reports a malformed table', () => {
    const bad: DataTable<unknown> = {
      name: 'Bad Name',
      description: '',
      key: ['id'],
      entries: [{ id: 'a', pattern: 'x', flags: 'q' }, { id: 'a', extra: 1 }, 'text'],
    };
    const problems = shapeProblems(bad, { id: 'string', pattern: 'string', flags: ['g', 'i', ''] });
    expect(problems).toEqual([
      'name "Bad Name" is not kebab-case',
      'description is empty',
      'entry 0: flags is not one of g, i, ',
      'entry 1: unknown field extra',
      'entry 1: missing pattern',
      'entry 1: missing flags',
      'entry 1: key "a" is used twice',
      'entry 2 is not an object',
    ]);
    expect(shapeProblems({ name: 'words', description: 'd', key: null, entries: ['a', '', 'a'] }, null)).toEqual([
      'entry 1 is not a non-empty string',
      'entry 2: key "a" is used twice',
    ]);
  });

  it('lower-case tables hold lower-case entries', () => {
    const lower = [
      ...VAGUE_PHRASES_TABLE.entries.map((entry) => entry.phrase),
      ...BOILERPLATE_HEADINGS_TABLE.entries,
      ...GENERIC_BARE_FILENAMES_TABLE.entries,
      ...PLACEHOLDER_PASSWORDS_TABLE.entries,
      ...COMPETING_TECHNOLOGIES_TABLE.entries.flatMap((entry) => [entry.termA, entry.termB]),
    ];
    expect(lower.filter((text) => text !== text.toLowerCase())).toEqual([]);
  });

  it('package-manager-builtins has one row per package manager', () => {
    expect(PACKAGE_MANAGER_BUILTINS_TABLE.entries.map((entry) => entry.tool)).toEqual(['pnpm', 'npm', 'yarn', 'bun']);
    for (const entry of PACKAGE_MANAGER_BUILTINS_TABLE.entries) {
      const built = entry.tool === 'bun' ? BUN_BUILTINS : BUILTINS_BY_TOOL[entry.tool];
      expect([...built], entry.tool).toEqual(entry.commands);
    }
  });

  it('credential-vendor-domains holds upper-case `NAME_` prefixes, used once, and lower-case domains', () => {
    const prefixes = CREDENTIAL_VENDOR_DOMAINS_TABLE.entries.flatMap((entry) => entry.prefixes);
    expect(prefixes.filter((prefix) => !/^[A-Z][A-Z0-9_]*_$/.test(prefix))).toEqual([]);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    const domains = CREDENTIAL_VENDOR_DOMAINS_TABLE.entries.flatMap((entry) => entry.domains);
    expect(domains.filter((domain) => !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain))).toEqual([]);
  });
});

/** The patterns of `table`, compiled, against the literals the detector held inline. */
function expectSamePatterns(table: DataTable<TablePattern>, originals: readonly RegExp[]): void {
  expect(table.entries.length).toBe(originals.length);
  table.entries.forEach((entry, at) => {
    // A flags string outside this set, or repeated, would throw in the RegExp constructor too.
    expect(entry.flags, `${table.name}[${at}] flags`).toMatch(/^[dgimsuvy]*$/);
    const compiled = compileTablePattern(entry);
    expect(compiled.source, `${table.name}[${at}] source`).toBe(originals[at]!.source);
    expect(compiled.flags, `${table.name}[${at}] flags`).toBe(originals[at]!.flags);
  });
}

describe('built-in data tables: patterns match the inline originals', () => {
  it('old-version-patterns', () => {
    expectSamePatterns(OLD_VERSION_PATTERNS_TABLE, [
      /\breact\s+v?1[0-6]\b/gi,
      /\bnext\.?js\s+v?[1-9]\b/gi,
      /\bunity\s+v?201[0-9]\b/gi,
      /\bangular\s+v?[1-9]\b/gi,
      /\bvue\s+v?[12]\b/gi,
      /\bwebpack\s+v?[1-3]\b/gi,
      /\bbabel\s+v?[1-6]\b/gi,
      /\bnode(?:\.js?)?\s+v?(1[0-6]|[1-9])\b/gi,
      /\btypescript\s+v?[1-3]\b/gi,
      /\bgo\s+v?1\.(1[0-7]|[0-9])\b/gi,
      /\bpython\s+v?2\./gi,
      /\bpython\s+v?3\.[0-9]\b/gi,
      /\.NET\s+v?[1-5]\b/gi,
    ]);
    expect(OLD_VERSION_PATTERNS_TABLE.entries.map((entry) => entry.label)).toEqual([
      'React 16 or earlier',
      'Next.js 9 or earlier',
      'Unity 2019 or earlier',
      'Angular 9 or earlier',
      'Vue 2 or earlier',
      'Webpack 3 or earlier',
      'Babel 6 or earlier',
      'Node.js 16 or earlier',
      'TypeScript 3 or earlier',
      'Go 1.17 or earlier',
      'Python 2',
      'Python 3.9 or earlier',
      '.NET 5 or earlier',
    ]);
  });

  it('gitignored-credential-paths', () => {
    expectSamePatterns(GITIGNORED_CREDENTIAL_PATHS_TABLE, [
      /(?:^|[/\\])\.promptci[/\\]/,
      /(?:^|[\\/])secrets?\.\w+$/i,
      /(?:^|[\\/])credentials?\.\w+$/i,
      /appsettings\.(?:Development|Production|Staging|Local)\.\w+$/i,
      /(?:^|[\\/])\.env(?:\.\w+)?$/i,
      /(?:^|[\\/])local\.(?:json|yaml|yml|toml|ini|conf|config)$/i,
      /\.local\.\w+$/i,
      /(?:^|[\\/])(?:private(?:key)?|id_rsa|id_ed25519)(?:\.\w+)?$/i,
      /\.(?:pem|key|pfx|p12)$/i,
    ]);
  });

  it('ci-service-synonyms', () => {
    const originals: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
      [/postgres|postgis|pgvector|timescale/, ['postgres', 'postgresql', 'psql', 'pgvector', 'postgis']],
      [/mysql|percona/, ['mysql']],
      [/mariadb/, ['mariadb', 'mysql']],
      [/redis|valkey/, ['redis', 'valkey']],
      [/mongo/, ['mongo', 'mongodb']],
      [/elasticsearch|elastic\//, ['elasticsearch']],
      [/opensearch/, ['opensearch']],
      [/rabbitmq/, ['rabbitmq', 'amqp']],
      [/kafka|redpanda/, ['kafka', 'redpanda']],
      [/clickhouse/, ['clickhouse']],
      [/mssql|sql-server|sqlserver/, ['mssql', 'sql server', 'sqlserver']],
      [/minio/, ['minio', 's3']],
      [/localstack/, ['localstack']],
      [/memcached/, ['memcached']],
      [/cassandra|scylla/, ['cassandra', 'scylla']],
      [/dind|docker:/, ['docker-in-docker', 'dind']],
      [/nats/, ['nats']],
      [/etcd/, ['etcd']],
    ];
    expectSamePatterns(CI_SERVICE_SYNONYMS_TABLE, originals.map(([re]) => re));
    expect(CI_SERVICE_SYNONYMS_TABLE.entries.map((entry) => entry.terms)).toEqual(originals.map(([, terms]) => terms));
  });

  it('destructive-commands', () => {
    expectSamePatterns(DESTRUCTIVE_COMMANDS_TABLE, [/\brm\s+-(?:rf|fr)\b/i, /drop\s+table/i, /git\s+push\s+--force/i]);
    expect(DESTRUCTIVE_COMMANDS_TABLE.entries.map((entry) => entry.name)).toEqual(['rm -rf', 'drop table', 'git push --force']);
  });

  it('secret-shapes', () => {
    expectSamePatterns(SECRET_SHAPES_TABLE, [
      /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g,
      /\bgh[pousr]_[A-Za-z0-9]{36}\b/g,
      /\bgithub_pat_\w{82}\b/g,
      /\bglpat-[\w-]{20}\b/g,
      /\bxox[bpae]-\d{10,13}-\d{10,13}[A-Za-z0-9-]{20,80}/g,
      /\b(?:sk|rk)_live_[A-Za-z0-9]{20,99}\b/g,
      /\bsk-ant-(?:api03|admin01)-[\w-]{93}AA(?![\w-])/g,
      /\bsk-(?:(?:proj|svcacct|admin)-)?[\w-]{20,200}T3BlbkFJ[\w-]{20,200}/g,
      /\bsk-(?:proj|svcacct)-[A-Za-z0-9_-]{100,200}(?![\w-])/g,
      /\bsk-or-v1-[a-f0-9]{64}\b/g,
      /\bgsk_[A-Za-z0-9]{52}\b/g,
      /\bsb_secret_[A-Za-z0-9_-]{22,48}(?![\w-])/g,
      /(?<![\w-])eyJ[A-Za-z0-9_-]{10,1500}\.eyJ[A-Za-z0-9_-]{10,3000}\.[A-Za-z0-9_-]{20,1000}(?![\w-])/g,
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s:@/'"<>`]{1,64}:([^\s@/'"<>`]{3,128})@([A-Za-z0-9.-]{1,255})/g,
      /\bAIza[\w-]{35}(?![\w-])/g,
      /\bnpm_[A-Za-z0-9]{36}\b/g,
      /\bhf_[A-Za-z]{34}\b/g,
      /\bSG\.[\w-]{22}\.[\w-]{43}(?![\w-])/g,
    ]);
  });
});

describe('secret-shapes joined with the hooks in inline-secrets.ts', () => {
  /** Each shape as it was written inline: kind, prefix (a number, or `fn` where code computes it), floor and hooks. */
  const ORIGINAL: ReadonlyArray<readonly [kind: string, prefix: number | 'fn', minDistinct: number | undefined, hooks: string]> = [
    ['AWS access key ID', 4, MIN_DISTINCT_CHARS_AWS, ''],
    ['GitHub token', 4, undefined, ''],
    ['GitHub fine-grained token', 11, undefined, ''],
    ['GitLab personal access token', 6, undefined, ''],
    ['Slack token', 5, undefined, ''],
    ['Stripe live key', 8, undefined, ''],
    ['Anthropic API key', 'fn', undefined, ''],
    ['OpenAI API key', 'fn', undefined, ''],
    ['OpenAI API key', 'fn', undefined, ''],
    ['OpenRouter API key', 9, 10, ''],
    ['Groq API key', 4, undefined, ''],
    ['Supabase secret key', 10, undefined, 'accept'],
    ['Supabase service_role JWT', 'fn', undefined, 'accept show'],
    ['connection string with a password', 0, 5, 'accept secretOf show'],
    ['Google API key', 4, undefined, ''],
    ['npm access token', 4, undefined, ''],
    ['Hugging Face token', 3, undefined, ''],
    ['SendGrid API key', 3, undefined, ''],
  ];

  it('builds the same shapes as before, in the same order', () => {
    const built = SECRET_SHAPES.map((shape) => [
      shape.kind,
      typeof shape.prefix === 'number' ? shape.prefix : 'fn',
      shape.minDistinct,
      (['accept', 'secretOf', 'show'] as const).filter((hook) => typeof shape[hook] === 'function').join(' '),
    ]);
    expect(built).toEqual(ORIGINAL.map((row) => [...row]));
    SECRET_SHAPES.forEach((shape, at) => {
      expect(shape.re.source).toBe(SECRET_SHAPES_TABLE.entries[at]!.pattern);
      expect(shape.re.flags).toBe('g');
    });
  });

  it('keeps the computed prefixes', () => {
    const prefixOf = (at: number, token: string) => {
      const prefix = SECRET_SHAPES[at]!.prefix;
      return typeof prefix === 'number' ? prefix : prefix(token);
    };
    expect(prefixOf(6, 'sk-ant-api03-x')).toBe(13);
    expect(prefixOf(6, 'sk-ant-admin01-x')).toBe(15);
    expect(prefixOf(7, 'sk-proj-x')).toBe(8);
    expect(prefixOf(7, 'sk-x')).toBe(3);
    expect(prefixOf(8, 'sk-proj-x')).toBe(8);
    expect(prefixOf(8, 'sk-svcacct-x')).toBe(11);
    expect(prefixOf(12, 'a.b.c')).toBe(4);
  });

  it('a row computes its prefix in code exactly when the table gives none', () => {
    SECRET_SHAPES_TABLE.entries.forEach((entry, at) => {
      expect(typeof SECRET_SHAPES[at]!.prefix === 'function', entry.id).toBe(entry.prefix === undefined);
    });
  });
});

describe('vague-phrases', () => {
  it('marks the same phrases high-signal as before', () => {
    expect(VAGUE_PHRASES_TABLE.entries.filter((entry) => entry.signal === 'high').map((entry) => entry.phrase).sort()).toEqual(
      [
        'write clean code',
        'write clean',
        'use best practices',
        'best practices',
        'follow best practices',
        'make it production ready',
        'production ready',
        'production-ready',
        'production quality',
        'production-quality',
        'be careful',
        'solid principles',
        'follow solid',
        'clean architecture',
        'make it maintainable',
      ].sort(),
    );
  });
});
