import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { scan } from '../src/scan.js';
import { generateJsonReport, writeReport } from '../src/report.js';
import { diffDirectiveInventories } from '../src/directive-inventory.js';
import { readDirectiveInventory } from '../src/directive-check.js';
import type { Baseline } from '../src/types.js';
import {
  buildReportSchema,
  reportSchemaId,
  serializeSchema,
  stampReportSchema,
  REPORT_SCHEMA_PATH,
} from '../../../scripts/report-schema.mjs';

/**
 * #462: report.schema.json is the published description of report.json.
 *
 * Two things keep it honest:
 *
 *  1. The committed schema must equal the one generated from the
 *     `ScanReportJson` TypeScript type, so a field added to the report type
 *     without regenerating the schema fails here.
 *  2. Every fixture's report, and this repository's own, must validate against
 *     a STRICT copy of the schema (`additionalProperties: false` on every
 *     object), so a key the serializer writes that the type does not declare
 *     fails here too.
 *
 * The published schema itself stays open (no `additionalProperties: false`): a
 * consumer validating a newer report against an older schema must not fail on
 * a field added since.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const EXAMPLES = path.join(REPO_ROOT, 'examples');

type JsonSchema = { [key: string]: unknown };

/** A copy of the schema in which every object with named properties refuses any other key. */
function strictCopy(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictCopy);
  if (node === null || typeof node !== 'object') return node;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    // `properties` maps property NAMES to schemas: recurse into the values only,
    // so a report key that happens to be called "properties" is not rewritten.
    out[key] =
      key === 'properties' || key === '$defs'
        ? Object.fromEntries(Object.entries(value as JsonSchema).map(([name, schema]) => [name, strictCopy(schema)]))
        : strictCopy(value);
  }
  if ('properties' in out && !('additionalProperties' in out)) out.additionalProperties = false;
  return out;
}

function errorsOf(validate: ValidateFunction): string {
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`).join('\n');
}

const committedText = fs.readFileSync(REPORT_SCHEMA_PATH, 'utf8');
const committed = JSON.parse(committedText) as JsonSchema;

let validatePublished: ValidateFunction;
let validateStrict: ValidateFunction;

beforeAll(() => {
  // strict mode on: an unknown keyword or a malformed schema is an error, not a silent pass.
  validatePublished = new Ajv2020({ allErrors: true }).compile(committed);
  validateStrict = new Ajv2020({ allErrors: true }).compile(strictCopy(committed) as JsonSchema);
});

describe('report.schema.json is generated from the ScanReportJson type', () => {
  it('the committed schema matches the type (run `pnpm report-schema` after changing a report type)', async () => {
    const generated = serializeSchema(await buildReportSchema());
    expect(committedText).toBe(generated);
  });

  it('the committed source names no release, so a version bump does not change it', () => {
    expect(committed.$id).toBe('https://promptci.seriousgeese.dev/schemas/report.schema.json');
    expect(committed.$id).toBe(reportSchemaId());
  });

  it('the published schema leaves every object open to properties added later', () => {
    expect(committedText).not.toContain('"additionalProperties": false');
  });

  it('describes every key of the report type, required or not', () => {
    const properties = Object.keys(committed.properties as JsonSchema);
    for (const key of ['schemaVersion', 'healthScore', 'issues', 'filesScanned', 'metrics', 'trend', 'effectiveContext']) {
      expect(properties).toContain(key);
    }
    // In memory only: generateJsonReport does not write these (see ScanReportJson).
    expect(properties).not.toContain('newIssues');
    expect(properties).not.toContain('baselinedIssues');
  });
});

describe('the release copy of the schema', () => {
  it('differs from the committed source only in $id, which names the release', () => {
    const stamped = stampReportSchema(committed, '1.2.3') as JsonSchema;
    expect(stamped.$id).toBe('https://promptci.seriousgeese.dev/schemas/1.2.3/report.schema.json');
    expect({ ...stamped, $id: committed.$id }).toEqual(committed);
    expect(Object.keys(stamped)).toEqual(Object.keys(committed));
  });

  it('refuses a release that is not a version', () => {
    expect(() => stampReportSchema(committed, 'latest')).toThrow(/not a release version/);
    expect(() => stampReportSchema(committed, '../1.2.3')).toThrow(/not a release version/);
  });
});

describe('the strict copy used by these tests', () => {
  const minimal = {
    schemaVersion: '0.1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    repoPath: '/repo',
    projectType: 'unknown',
    healthScore: 100,
    issues: [],
    topFixes: [],
    filesScanned: [],
  };

  it('accepts a minimal report', () => {
    expect(validateStrict(minimal), errorsOf(validateStrict)).toBe(true);
    expect(validatePublished(minimal), errorsOf(validatePublished)).toBe(true);
  });

  it('rejects a key the schema does not name, at the top level and inside a finding', () => {
    expect(validateStrict({ ...minimal, addedLater: 1 })).toBe(false);
    const issue = {
      id: 'x',
      severity: 'high',
      category: 'conflict',
      title: 't',
      summary: 's',
      filePaths: [],
      locations: [],
      evidence: [],
      recommendation: 'r',
      confidence: 0.5,
    };
    expect(validateStrict({ ...minimal, issues: [issue] }), errorsOf(validateStrict)).toBe(true);
    expect(validateStrict({ ...minimal, issues: [{ ...issue, addedLater: 1 }] })).toBe(false);
  });

  it('the published schema accepts the same report: an older schema must read a newer report', () => {
    expect(validatePublished({ ...minimal, addedLater: 1 }), errorsOf(validatePublished)).toBe(true);
  });

  it('both reject a report that breaks a declared type', () => {
    expect(validatePublished({ ...minimal, healthScore: '100' })).toBe(false);
    expect(validatePublished({ ...minimal, schemaVersion: '9.9' })).toBe(false);
    const { issues: _issues, ...withoutIssues } = minimal;
    expect(validatePublished(withoutIssues)).toBe(false);
  });
});

describe('every report validates against the schema', () => {
  const fixtures = fs
    .readdirSync(EXAMPLES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  /** Optional top-level keys seen across all validated reports, so the check below knows they were exercised. */
  const seen = new Set<string>();
  let tmp: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-report-schema-'));
  });

  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function expectValid(json: string): void {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(validateStrict(parsed), errorsOf(validateStrict)).toBe(true);
    expect(validatePublished(parsed), errorsOf(validatePublished)).toBe(true);
    for (const key of Object.keys(parsed)) seen.add(key);
  }

  it('has fixtures to check', () => {
    expect(fixtures.length).toBeGreaterThan(50);
  });

  it.each(fixtures)('examples/%s', async (name) => {
    const report = await scan({ repoPath: path.join(EXAMPLES, name) });
    expectValid(generateJsonReport(report));
  });

  it('the self-scan report, with the committed baseline', async () => {
    const baseline = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.promptci', 'baseline.json'), 'utf8')) as Baseline;
    const report = await scan({ repoPath: REPO_ROOT, projectType: 'typescript', actionPinning: true, baseline });
    expectValid(generateJsonReport(report));
  });

  it('the file scan writes, on a second run that adds the trend section', async () => {
    const jsonPath = path.join(tmp, 'report.json');
    const mdPath = path.join(tmp, 'report.md');
    const repoPath = path.join(EXAMPLES, 'fixture-basic');
    await writeReport(await scan({ repoPath }), { mdPath, jsonPath });
    await writeReport(await scan({ repoPath }), { mdPath, jsonPath });
    const written = fs.readFileSync(jsonPath, 'utf8');
    expect(JSON.parse(written)).toHaveProperty('trend');
    expectValid(written);
  });

  it('a priced report with a monthly figure', async () => {
    const report = await scan({
      repoPath: path.join(EXAMPLES, 'fixture-basic'),
      pricing: { sessionsPerMonth: 100 },
      pricingModel: 'claude-sonnet-5-5',
    });
    expect(report.estimatedCost).toBeDefined();
    expectValid(generateJsonReport(report));
  });

  it('a report with cross-reference hints set aside', async () => {
    const report = await scan({ repoPath: path.join(EXAMPLES, 'fixture-evidence-policy'), hideCrossReferenceHints: true });
    expect(report.hiddenHints?.length).toBeGreaterThan(0);
    expectValid(generateJsonReport(report));
  });

  it('a report with a directive comparison, whole and incomplete (#624)', async () => {
    const baseDir = path.join(EXAMPLES, 'fixture-directive-diff-base');
    const repoPath = path.join(EXAMPLES, 'fixture-directive-diff-lost');
    const diff = diffDirectiveInventories(await readDirectiveInventory({ repoPath: baseDir }), await readDirectiveInventory({ repoPath }));
    const report = await scan({ repoPath, directiveComparison: { base: 'main (1a2b3c4d)', diff } });
    expect(report.directiveComparison).toMatchObject({ lost: 1 });
    expectValid(generateJsonReport(report));
    const incomplete = await scan({ repoPath, directiveComparison: { base: 'main (1a2b3c4d)', diff: { ...diff, incomplete: ['The comparison stopped early.'] } } });
    expect(incomplete.directiveComparison?.incomplete).toEqual(['The comparison stopped early.']);
    expectValid(generateJsonReport(incomplete));
  });

  it('exercised every top-level key the schema describes', () => {
    expect([...seen].sort()).toEqual(Object.keys(committed.properties as JsonSchema).sort());
  });
});
