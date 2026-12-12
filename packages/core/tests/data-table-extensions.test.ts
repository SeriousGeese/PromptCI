/**
 * #464: add-only user extension of the built-in data tables.
 *
 *  - validation: `parseDataTableExtensions` is strict and names the key;
 *  - fixtures: `fixture-data-tables` has one finding per extensible table, each
 *    saying in its evidence that the entry came from the config, and
 *    `fixture-data-tables-clean` holds the same config and reports nothing more
 *    than it does without it;
 *  - isolation: entries belong to one scan, so scans with different entries in
 *    one process do not see each other's.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scan } from '../src/scan.js';
import {
  DATA_TABLE_SHAPES,
  EXTENSIBLE_DATA_TABLES,
  MAX_USER_PATTERN_LENGTH,
  MAX_USER_TABLE_ENTRIES,
  dataTablesConfigSchema,
  hasNestedUnboundedQuantifier,
  parseDataTableExtensions,
} from '../src/data-table-extensions.js';
import type { UserDataTables } from '../src/data-table-extensions.js';
import { DATA_TABLES, DEPRECATED_PACKAGES_TABLE } from '../src/data-tables.js';
import { BUILT_IN_COMMAND_NAMES, deprecatedCommandPattern } from '../src/dependency-staleness.js';
import { detectStaleInstructions } from '../src/stale-instructions.js';
import { parseSections } from '../src/scanner.js';
import type { InstructionFile, PromptCiIssue, ScanReport } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const FIXTURE = path.join(EXAMPLES, 'fixture-data-tables');
const CLEAN = path.join(EXAMPLES, 'fixture-data-tables-clean');
const SOURCE = 'from .promptci/config.json dataTables.';

function configTables(dir: string): unknown {
  return (JSON.parse(fs.readFileSync(path.join(dir, '.promptci', 'config.json'), 'utf8')) as { dataTables: unknown }).dataTables;
}

/** A report without the one field that changes between runs. */
function stable(report: ScanReport): Omit<ScanReport, 'generatedAt'> {
  const rest: Partial<ScanReport> = { ...report };
  delete rest.generatedAt;
  return rest as Omit<ScanReport, 'generatedAt'>;
}

function userEvidence(issues: readonly PromptCiIssue[]): string[] {
  return issues.flatMap((issue) => issue.evidence.filter((line) => line.includes(SOURCE)));
}

const parse = (raw: unknown) => parseDataTableExtensions(raw, '.promptci/config.json: dataTables');

describe('extensible tables', () => {
  it('every table is either extensible with a reason or closed with a reason', () => {
    expect(DATA_TABLE_SHAPES.map((shape) => shape.table.name)).toEqual(DATA_TABLES.map((table) => table.name));
    for (const shape of DATA_TABLE_SHAPES) {
      expect(Boolean(shape.extensible) !== Boolean(shape.closed), shape.table.name).toBe(true);
      expect((shape.extensible?.reason ?? shape.closed ?? '').length, shape.table.name).toBeGreaterThan(20);
    }
  });

  it('lists the tables that take entries', () => {
    expect(EXTENSIBLE_DATA_TABLES).toEqual([
      'competing-technologies',
      'deprecated-packages',
      'destructive-commands',
      'old-version-patterns',
      'secret-shapes',
      'vague-phrases',
    ]);
  });

  it('the built-in entries of an extensible pattern table meet the rules a user entry must meet', () => {
    for (const shape of DATA_TABLE_SHAPES) {
      if (!shape.extensible || !shape.fields || !('pattern' in shape.fields)) continue;
      for (const entry of shape.table.entries as ReadonlyArray<{ pattern: string; flags: string }>) {
        const where = `${shape.table.name}: ${entry.pattern}`;
        expect(entry.pattern.length, where).toBeLessThanOrEqual(MAX_USER_PATTERN_LENGTH);
        expect(hasNestedUnboundedQuantifier(entry.pattern), where).toBe(false);
        expect(new RegExp(entry.pattern, entry.flags.replace(/[gy]/g, '')).test(''), where).toBe(false);
        for (const flag of shape.extensible.flags!.required) expect(entry.flags, where).toContain(flag);
        for (const flag of shape.extensible.flags!.forbidden) expect(entry.flags, where).not.toContain(flag);
      }
    }
  });
});

describe('parseDataTableExtensions', () => {
  it('accepts the fixture config and returns its entries by table', () => {
    const tables = parse(configTables(FIXTURE));
    expect(Object.keys(tables).sort()).toEqual([...EXTENSIBLE_DATA_TABLES]);
    expect(tables['vague-phrases']).toEqual([{ phrase: 'keep it tidy', signal: 'soft' }]);
  });

  it('accepts an empty object, and leaves a table with no entries out', () => {
    expect(parse({})).toEqual({});
    expect(parse({ 'vague-phrases': [] })).toEqual({});
  });

  it('keeps an optional note and optional fields', () => {
    const entry = { id: 'acme', kind: 'Acme token', pattern: 'acme_[a-z0-9]{20}', flags: 'g', minDistinct: 8, note: 'issued by the Acme console' };
    expect(parse({ 'secret-shapes': [entry] })).toEqual({ 'secret-shapes': [entry] });
  });

  const rejects: ReadonlyArray<readonly [name: string, raw: unknown, message: string]> = [
    ['a value that is not an object', [], '.promptci/config.json: dataTables must be an object keyed by table name'],
    [
      'an unknown table, with the close match',
      { 'vague-phrase': [] },
      '.promptci/config.json: dataTables has an unknown table "vague-phrase" (did you mean "vague-phrases"?); the tables that take entries are: competing-technologies, deprecated-packages, destructive-commands, old-version-patterns, secret-shapes, vague-phrases',
    ],
    [
      'a built-in table that is not extensible',
      { 'claude-code-tools': [{ name: 'Mine', status: 'current' }] },
      '.promptci/config.json: dataTables: the table "claude-code-tools" does not take added entries; the tables that do are: competing-technologies, deprecated-packages, destructive-commands, old-version-patterns, secret-shapes, vague-phrases',
    ],
    ['a table that is not an array', { 'vague-phrases': { phrase: 'x' } }, '.promptci/config.json: dataTables["vague-phrases"] must be an array of entries'],
    ['an entry that is not an object', { 'vague-phrases': ['keep it tidy'] }, '.promptci/config.json: dataTables["vague-phrases"][0] is not an object'],
    [
      'a missing field',
      { 'vague-phrases': [{ phrase: 'keep it tidy', signal: 'soft' }, { phrase: 'nice and neat' }] },
      '.promptci/config.json: dataTables["vague-phrases"][1]: missing signal',
    ],
    [
      'an unknown field',
      { 'vague-phrases': [{ phrase: 'keep it tidy', signal: 'soft', weight: 2 }] },
      '.promptci/config.json: dataTables["vague-phrases"][0]: unknown field weight',
    ],
    [
      'a value outside the enum',
      { 'vague-phrases': [{ phrase: 'keep it tidy', signal: 'medium' }] },
      '.promptci/config.json: dataTables["vague-phrases"][0]: signal is not one of high, soft',
    ],
    [
      'a phrase that is not lower case (it would never match)',
      { 'vague-phrases': [{ phrase: 'Keep it tidy', signal: 'soft' }] },
      '.promptci/config.json: dataTables["vague-phrases"][0]: phrase is not lower case',
    ],
    [
      'a wrong field type',
      { 'deprecated-packages': [{ name: 'left-pad', status: 'is unmaintained', replacement: 'padStart', distinctive: 'yes', command: false }] },
      '.promptci/config.json: dataTables["deprecated-packages"][0]: distinctive is not a boolean',
    ],
    [
      'a key a built-in entry already uses',
      { 'deprecated-packages': [{ name: 'moment', status: 'is fine here', replacement: 'nothing', distinctive: true, command: false }] },
      '.promptci/config.json: dataTables["deprecated-packages"][0]: "moment" is already a built-in entry (entries can be added, not changed)',
    ],
    [
      'a built-in competing pair in the other order',
      { 'competing-technologies': [{ termA: 'camelcase', termB: 'kebab-case', dimension: 'naming' }] },
      '.promptci/config.json: dataTables["competing-technologies"][0]: "camelcase" + "kebab-case" is already a built-in entry (entries can be added, not changed)',
    ],
    [
      'a key used twice',
      { 'vague-phrases': [{ phrase: 'keep it tidy', signal: 'soft' }, { phrase: 'keep it tidy', signal: 'high' }] },
      '.promptci/config.json: dataTables["vague-phrases"][1]: "keep it tidy" repeats entry 0',
    ],
    [
      'flags that are not flags',
      { 'old-version-patterns': [{ label: 'Acme 1', pattern: 'acme 1', flags: 'gx' }] },
      '.promptci/config.json: dataTables["old-version-patterns"][0]: flags is not a string of regular expression flags',
    ],
    [
      'missing flags (they are explicit, even when empty)',
      { 'destructive-commands': [{ name: 'acme wipe', pattern: 'acme wipe' }] },
      '.promptci/config.json: dataTables["destructive-commands"][0]: missing flags',
    ],
    [
      'a pattern that needs the global flag',
      { 'old-version-patterns': [{ label: 'Acme 1', pattern: 'acme 1', flags: 'i' }] },
      '.promptci/config.json: dataTables["old-version-patterns"][0]: flags must include "g" (every match in a section is collected)',
    ],
    [
      'a pattern that must not be global',
      { 'destructive-commands': [{ name: 'acme wipe', pattern: 'acme wipe', flags: 'gi' }] },
      '.promptci/config.json: dataTables["destructive-commands"][0]: flags must not include "g" (the pattern is tested once per file, and a global or sticky pattern keeps its position between files)',
    ],
    [
      'a pattern that matches the empty string',
      { 'secret-shapes': [{ id: 'acme', kind: 'Acme token', pattern: '(?:acme_[a-z]{20})?', flags: 'g' }] },
      '.promptci/config.json: dataTables["secret-shapes"][0]: pattern matches the empty string',
    ],
    [
      'a pattern with nested unbounded repeats',
      { 'secret-shapes': [{ id: 'acme', kind: 'Acme token', pattern: 'acme_(?:[a-z]+_?)+!', flags: 'g' }] },
      '.promptci/config.json: dataTables["secret-shapes"][0]: pattern repeats a group that itself holds an unbounded repeat, like (a+)+, which can take exponential time to match; give one of the two an upper bound',
    ],
    [
      'a pattern that is too long',
      { 'secret-shapes': [{ id: 'acme', kind: 'Acme token', pattern: 'a'.repeat(MAX_USER_PATTERN_LENGTH + 1), flags: 'g' }] },
      `.promptci/config.json: dataTables["secret-shapes"][0]: pattern is longer than ${MAX_USER_PATTERN_LENGTH} characters`,
    ],
    [
      'too many entries',
      { 'vague-phrases': Array.from({ length: MAX_USER_TABLE_ENTRIES + 1 }, (_, at) => ({ phrase: `filler ${at}`, signal: 'soft' })) },
      `.promptci/config.json: dataTables["vague-phrases"] has ${MAX_USER_TABLE_ENTRIES + 1} entries; at most ${MAX_USER_TABLE_ENTRIES} may be added to one table`,
    ],
  ];
  for (const [name, raw, message] of rejects) {
    it(`rejects ${name}`, () => {
      expect(() => parse(raw)).toThrow(new Error(message));
    });
  }

  it('rejects a pattern that does not compile, naming the entry', () => {
    expect(() => parse({ 'old-version-patterns': [{ label: 'Acme 1', pattern: 'acme (1', flags: 'g' }] })).toThrow(
      /^\.promptci\/config\.json: dataTables\["old-version-patterns"\]\[0\]: pattern does not compile with flags "g": /,
    );
    // A flag given twice is a compile error too.
    expect(() => parse({ 'old-version-patterns': [{ label: 'Acme 1', pattern: 'acme 1', flags: 'gg' }] })).toThrow(/pattern does not compile with flags "gg"/);
  });

  it('a key from Object.prototype is an unknown table, not a crash', () => {
    expect(() => parse(JSON.parse('{"__proto__": []}'))).toThrow(/unknown table "__proto__"/);
    expect(() => parse({ constructor: [] })).toThrow(/unknown table "constructor"/);
  });
});

describe('hasNestedUnboundedQuantifier', () => {
  it('finds an unbounded repeat of a group that holds one', () => {
    for (const source of ['(a+)+', '(a*)*', '(?:a+)*b', '(\\w+\\s?)+$', '((a+)b)+', '(a+){2,}', '(?:x|y+)*', '(?<n>a+)+', '([a-z]+)*'])
      expect(hasNestedUnboundedQuantifier(source), source).toBe(true);
  });

  it('accepts bounded repeats, and quantifier characters that are literal', () => {
    for (const source of [
      'a+b*',
      '(ab)+',
      '(?:\\d+\\.){1,3}\\d+',
      '(a{1,5})+',
      '(a\\+)+',
      '([+*]x)+',
      '(a+)(b+)',
      '(a+)?',
      '\\bacme_live_[A-Za-z0-9]{32}\\b',
      '(?:a+|b)c+',
    ])
      expect(hasNestedUnboundedQuantifier(source), source).toBe(false);
  });
});

describe('scan with added entries', () => {
  it('rejects malformed dataTables like the CLI does', async () => {
    await expect(scan({ repoPath: CLEAN, dataTables: { 'vague-phrases': [{ phrase: 'x' }] } as unknown as UserDataTables })).rejects.toThrow(
      'dataTables["vague-phrases"][0]: missing signal',
    );
  });

  it('fixture-data-tables: each extensible table adds one finding, and its evidence names the config key', async () => {
    const dataTables = parse(configTables(FIXTURE));
    const without = await scan({ repoPath: FIXTURE });
    const withEntries = await scan({ repoPath: FIXTURE, dataTables });

    expect(userEvidence(without.issues)).toEqual([]);
    const withoutIds = new Set(without.issues.map((issue) => issue.id));
    const added = withEntries.issues.filter((issue) => !withoutIds.has(issue.id));
    // Nothing the built-in tables found is lost or changed.
    expect(withEntries.issues.filter((issue) => withoutIds.has(issue.id))).toEqual(without.issues);

    expect(added.map((issue) => [issue.id.replace(/-[0-9a-f]{12}$/, ''), issue.severity, issue.title]).sort()).toEqual([
      ['competing-tech', 'info', 'Possible message transport conflict: "acme-queue" vs "acme-stream"'],
      ['dep-staleness-deprecated', 'warning', 'Instructions point at a deprecated package: orders-http-v1'],
      ['destructive-command', 'warning', 'Destructive command "acme db reset" without safety language'],
      ['inline-secret', 'high', 'Possible credential in AGENTS.md'],
      ['stale', 'warning', 'Instruction may reference outdated content'],
      ['vague', 'info', 'Vague guidance detected'],
    ]);
    expect(userEvidence(added).sort()).toEqual([
      '"acme db reset" is from .promptci/config.json dataTables.destructive-commands',
      '"keep it tidy" is from .promptci/config.json dataTables.vague-phrases',
      'Line 24: Acme service token acme_live_7Hq2… (42 characters), shape from .promptci/config.json dataTables.secret-shapes',
      'Old version reference: Acme Platform 2 or earlier ("Acme Platform 2"), from .promptci/config.json dataTables.old-version-patterns',
      'The deprecation entry for orders-http-v1 is from .promptci/config.json dataTables.deprecated-packages',
      'The pair "acme-queue" and "acme-stream" is from .promptci/config.json dataTables.competing-technologies',
    ]);
    // Every added finding says where its entry came from.
    for (const issue of added) expect(userEvidence([issue]), issue.id).toHaveLength(1);
    // The secret is redacted as a built-in shape's is.
    expect(JSON.stringify(withEntries.issues)).not.toContain('acme_live_7Hq2LmZ9');
  });

  it('fixture-data-tables-clean: the same entries change nothing', async () => {
    const dataTables = parse(configTables(CLEAN));
    expect(configTables(CLEAN)).toEqual(configTables(FIXTURE));
    const without = await scan({ repoPath: CLEAN });
    const withEntries = await scan({ repoPath: CLEAN, dataTables });
    expect(stable(withEntries)).toEqual(stable(without));
    expect(userEvidence(withEntries.issues)).toEqual([]);
  });

  it('entries belong to one scan: concurrent and later scans do not see them', async () => {
    const dataTables = parse(configTables(FIXTURE));
    const onlyVague = parse({ 'vague-phrases': [{ phrase: 'acme-queue', signal: 'high' }] });
    const before = await scan({ repoPath: FIXTURE });
    const [a, plain, b] = await Promise.all([
      scan({ repoPath: FIXTURE, dataTables }),
      scan({ repoPath: FIXTURE }),
      scan({ repoPath: FIXTURE, dataTables: onlyVague }),
    ]);
    const after = await scan({ repoPath: FIXTURE });

    expect(stable(plain)).toEqual(stable(before));
    expect(stable(after)).toEqual(stable(before));
    expect(userEvidence(a.issues)).toHaveLength(6);
    expect(userEvidence(b.issues)).toEqual(['"acme-queue" is from .promptci/config.json dataTables.vague-phrases']);
    // A scan run again with the same entries reports the same thing.
    expect(stable(await scan({ repoPath: FIXTURE, dataTables }))).toEqual(stable(a));
  });
});

describe('added entries, detector by detector', () => {
  let tmpDir: string | undefined;
  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
  });

  function repo(files: Record<string, string>): string {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-data-tables-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(tmpDir, name), content);
    return tmpDir;
  }

  it('the command pattern for the built-in names is the built-in pattern', () => {
    expect(deprecatedCommandPattern(BUILT_IN_COMMAND_NAMES).source).toBe(
      /(?:^|[\s;&|(])(?:(?:npx|bunx|yarn|pnpm\s+(?:exec|dlx)|npm\s+exec)\s+)?(react-scripts|tslint|node-sass)(?=\s|$)/g.source,
    );
    expect([...BUILT_IN_COMMAND_NAMES].sort()).toEqual(
      DEPRECATED_PACKAGES_TABLE.entries.filter((entry) => entry.command).map((entry) => entry.name).sort(),
    );
  });

  it('a deprecated package marked as a command is found where it is invoked', async () => {
    const repoPath = repo({
      'package.json': JSON.stringify({ name: 'x', devDependencies: { typescript: '^5.0.0' } }),
      'AGENTS.md': '# Guide\n\n## Build\n\n```sh\nnpx orders-codegen --all\nnpx tslint src\n```\n',
    });
    const entry = { name: 'orders-codegen', status: 'was retired by the platform team', replacement: 'the `gen` script', distinctive: false, command: true };
    const titles = (report: ScanReport) => report.issues.filter((issue) => issue.id.startsWith('dep-staleness-deprecated')).map((issue) => issue.title);
    expect(titles(await scan({ repoPath }))).toEqual(['Instructions point at a deprecated package: tslint']);
    const report = await scan({ repoPath, dataTables: { 'deprecated-packages': [entry] } });
    expect(titles(report).sort()).toEqual([
      'Instructions point at a deprecated package: orders-codegen',
      'Instructions point at a deprecated package: tslint',
    ]);
    const added = report.issues.find((issue) => issue.title.endsWith('orders-codegen'))!;
    expect(added.summary).toContain('`orders-codegen`, which was retired by the platform team.');
    expect(added.summary).toContain('Consider the `gen` script instead');
    // The built-in entry's finding carries no such line.
    expect(userEvidence(report.issues)).toEqual(['The deprecation entry for orders-codegen is from .promptci/config.json dataTables.deprecated-packages']);
  });

  it('a high-signal phrase raises confidence, and a hyphenated one matches without the hyphen', async () => {
    const repoPath = repo({ 'AGENTS.md': '# Guide\n\n## Style\n\n- Make it world class.\n\n## Review\n\n- Stay on brand.\n\n## Goals\n\n- Make it shine.\n' });
    const report = await scan({
      repoPath,
      dataTables: {
        'vague-phrases': [
          { phrase: 'world-class', signal: 'soft' },
          { phrase: 'on brand', signal: 'soft' },
          { phrase: 'make it shine', signal: 'high' },
        ],
      },
    });
    const vague = report.issues.filter((issue) => issue.category === 'vague_guidance');
    expect(vague.map((issue) => [issue.summary, issue.confidence, issue.evidence])).toEqual([
      [
        'This section contains guidance that may be too vague to be actionable: "world class".',
        0.75,
        ['Line: "Make it world class."', '"world class" is from .promptci/config.json dataTables.vague-phrases'],
      ],
      [
        'This section contains guidance that may be too vague to be actionable: "on brand".',
        0.75,
        ['Line: "Stay on brand."', '"on brand" is from .promptci/config.json dataTables.vague-phrases'],
      ],
      [
        'This section contains guidance that may be too vague to be actionable: "make it shine".',
        0.8,
        ['Line: "Make it shine."', '"make it shine" is from .promptci/config.json dataTables.vague-phrases'],
      ],
    ]);
  });

  it('an old-version pattern that can match no characters does not hang the scan', () => {
    const content = '# Guide\n\n## Platform\n\nThis service targets acme platform 1.\n';
    const file: InstructionFile = {
      path: '/repo/AGENTS.md',
      relativePath: 'AGENTS.md',
      fileType: 'agents',
      content,
      sections: parseSections(content, '/repo/AGENTS.md', 'AGENTS.md'),
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: 20,
    };
    const { 'old-version-patterns': extra } = parse({
      'old-version-patterns': [{ label: 'Acme Platform 1', pattern: '(?=acme platform 1)', flags: 'g' }],
    });
    const issues = detectStaleInstructions([file], { extraOldVersionPatterns: extra });
    expect(issues.flatMap((issue) => issue.evidence).filter((line) => line.includes(SOURCE))).toEqual([
      'Old version reference: Acme Platform 1 (""), from .promptci/config.json dataTables.old-version-patterns',
    ]);
  });

  it('a secret shape with no prefix shows four characters, and a made-up value is still skipped', async () => {
    const repoPath = repo({
      'AGENTS.md': '# Guide\n\n## Access\n\nUse the key ORD-9fK2mQ7xLb4TzR8wNc3VdY6p for staging.\n\nA key looks like ORD-xxxxxxxxxxxxxxxxxxxxxxxx.\n',
    });
    const report = await scan({
      repoPath,
      dataTables: { 'secret-shapes': [{ id: 'orders-key', kind: 'Orders API key', pattern: '\\bORD-[A-Za-z0-9]{24}\\b', flags: 'g' }] },
    });
    const secret = report.issues.filter((issue) => issue.id.startsWith('inline-secret-'));
    expect(secret.map((issue) => issue.evidence)).toEqual([
      ['Line 5: Orders API key ORD-… (28 characters), shape from .promptci/config.json dataTables.secret-shapes'],
    ]);
  });
});

describe('dataTablesConfigSchema', () => {
  it('has one array property per extensible table, with the fields the parser requires', () => {
    const schema = dataTablesConfigSchema() as {
      additionalProperties: boolean;
      properties: Record<string, { type: string; items: { required: string[]; additionalProperties: boolean; properties: Record<string, unknown> } }>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual([...EXTENSIBLE_DATA_TABLES]);
    const secret = schema.properties['secret-shapes']!;
    expect(secret.type).toBe('array');
    expect(secret.items.additionalProperties).toBe(false);
    expect(secret.items.required).toEqual(['id', 'kind', 'pattern', 'flags']);
    expect(Object.keys(secret.items.properties)).toEqual(['id', 'kind', 'pattern', 'flags', 'prefix', 'minDistinct', 'note']);
    expect(schema.properties['vague-phrases']!.items.properties.signal).toEqual({ enum: ['high', 'soft'] });
    // Plain JSON: it can be written into a schema file as it is.
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
  });
});
