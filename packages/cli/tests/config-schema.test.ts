import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import { RULE_REGISTRY, isSecurityCheck, parseCustomRules } from '@promptci/core';
import { buildConfigSchema, buildCustomRulesSchema } from '../../core/src/config-schema.js';
import { loadConfig } from '../src/config.js';
import { runInit } from '../src/commands/init.js';
import { SCHEMA_BASE_URL, configSchemaUrl, customRulesSchemaUrl } from '../src/lib/schema-url.js';
import {
  CONFIG_SCHEMA_ASSET_NAME,
  CONFIG_SCHEMA_PATH,
  CUSTOM_RULES_SCHEMA_ASSET_NAME,
  CUSTOM_RULES_SCHEMA_PATH,
  SCHEMAS,
  SCHEMA_BASE_URL as SCRIPT_SCHEMA_BASE_URL,
  schemaId,
  serializeSchema,
  stampSchema,
} from '../../../scripts/report-schema.mjs';

/**
 * #461: config.schema.json and custom-rules.schema.json describe the files the
 * validators accept (`loadConfig`, `parseCheckOverrides`, `parseCustomRules`).
 *
 * Three things keep the schemas and the validators in step:
 *
 *  1. The committed schemas must equal the ones generated from source, so a new
 *     check id, severity, project type or model reaches them or fails here.
 *  2. One corpus of good and bad files is fed to the validator AND the schema,
 *     and each case states the verdict both must give. The few cases where they
 *     differ on purpose are marked `validator-only` or `schema-only`, so a new
 *     disagreement is a failure and not a surprise.
 *  3. The keys `loadConfig` reads are compared with the schema's properties, so
 *     a config key added to the loader without the schema fails here.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const EXAMPLES = path.join(REPO_ROOT, 'examples');

type JsonSchema = { [key: string]: unknown };

/**
 * What both sides must say about a case:
 *
 * - `valid`: the validator accepts it and so does the schema.
 * - `invalid`: both reject it.
 * - `validator-only`: only the validator rejects it. The rule cannot be written
 *   in JSON Schema (it compares two keys, or compiles a regular expression).
 * - `schema-only`: only the schema rejects it. The validator ignores a key it
 *   does not read; the schema flags it, because that is how an editor shows a typo.
 */
type Verdict = 'valid' | 'invalid' | 'validator-only' | 'schema-only';
type Case = { name: string; value: unknown; verdict: Verdict };

const configText = fs.readFileSync(CONFIG_SCHEMA_PATH, 'utf8');
const customRulesText = fs.readFileSync(CUSTOM_RULES_SCHEMA_PATH, 'utf8');
const configSchema = JSON.parse(configText) as JsonSchema;
const customRulesSchema = JSON.parse(customRulesText) as JsonSchema;

let validateConfig: ValidateFunction;
let validateCustomRules: ValidateFunction;
let tmp: string;

beforeAll(() => {
  // strict mode on: an unknown keyword or a malformed schema is an error, not a silent pass.
  validateConfig = new Ajv2020({ allErrors: true }).compile(configSchema);
  validateCustomRules = new Ajv2020({ allErrors: true }).compile(customRulesSchema);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promptci-config-schema-'));
  // A config with a deferral is judged against the scan date: fix it, so the cases do not age.
  vi.stubEnv('PROMPTCI_AS_OF', AS_OF);
});

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function errorsOf(validate: ValidateFunction): string {
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message} ${JSON.stringify(e.params)}`).join('\n');
}

let caseCount = 0;

/** Whether `loadConfig` accepts `value` as the content of `.promptci/config.json`. */
async function loaderAccepts(value: unknown): Promise<boolean> {
  const dir = path.join(tmp, `case-${caseCount++}`);
  fs.mkdirSync(path.join(dir, '.promptci'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.promptci', 'config.json'), JSON.stringify(value));
  try {
    await loadConfig(dir);
    return true;
  } catch {
    return false;
  }
}

function customRulesAccepts(value: unknown): boolean {
  try {
    parseCustomRules(value);
    return true;
  } catch {
    return false;
  }
}

/** Every `<name>` file in a `.promptci/` directory under `dir`, at any depth. */
function promptciFiles(dir: string, name: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .filter((rel) => rel.split(path.sep).slice(-2).join('/') === `.promptci/${name}`)
    .map((rel) => path.join(dir, rel))
    .sort();
}

const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));

// ── Generated, not hand-kept ────────────────────────────────────────────────

describe('the committed schemas are generated from source', () => {
  it('config.schema.json matches the registry and the lists (run `pnpm build && pnpm report-schema` after a change)', () => {
    expect(configText).toBe(serializeSchema(buildConfigSchema(schemaId(CONFIG_SCHEMA_ASSET_NAME))));
  });

  it('custom-rules.schema.json matches the validator\'s lists', () => {
    expect(customRulesText).toBe(serializeSchema(buildCustomRulesSchema(schemaId(CUSTOM_RULES_SCHEMA_ASSET_NAME))));
  });

  it('the committed sources name no release, so a version bump does not change them', () => {
    expect(configSchema.$id).toBe('https://promptci.seriousgeese.dev/schemas/config.schema.json');
    expect(customRulesSchema.$id).toBe('https://promptci.seriousgeese.dev/schemas/custom-rules.schema.json');
  });

  it('the script knows both, under their stable asset names', () => {
    expect(SCHEMAS.map((s: { asset: string }) => s.asset)).toEqual([
      'report.schema.json',
      'config.schema.json',
      'custom-rules.schema.json',
    ]);
  });

  it('publish.yml attaches every schema the script knows (#465: the site serves them by these names)', () => {
    const workflow = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/publish.yml'), 'utf8');
    const attached = /^\s*SCHEMA_ASSETS:\s*(.+?)\s*$/m.exec(workflow)?.[1]?.split(/\s+/);
    expect(attached).toEqual(SCHEMAS.map((s: { asset: string }) => s.asset));
  });

  it('check ids are the registry ids, each completed by an editor as its own property', () => {
    const checks = (configSchema.properties as Record<string, JsonSchema>).checks!;
    expect(Object.keys(checks.properties as JsonSchema)).toEqual(RULE_REGISTRY.map((rule) => rule.id));
    expect(checks.additionalProperties).toBe(false);
  });

  it('every key loadConfig reads is a property of the schema, and the reverse', () => {
    const source = fs.readFileSync(path.join(REPO_ROOT, 'packages/cli/src/config.ts'), 'utf8');
    const loaderBody = source.slice(source.indexOf('export async function loadConfig'));
    const read = [...loaderBody.matchAll(/'(\w+)' in obj\b/g)].map((m) => m[1]!);
    expect(read.length).toBeGreaterThan(5);
    const described = Object.keys(configSchema.properties as JsonSchema).filter((key) => key !== '$schema');
    expect(described).toEqual(read);
  });
});

describe('the release copies', () => {
  it('differ from the committed source only in $id, which names the release', () => {
    for (const [asset, committed] of [
      [CONFIG_SCHEMA_ASSET_NAME, configSchema],
      [CUSTOM_RULES_SCHEMA_ASSET_NAME, customRulesSchema],
    ] as const) {
      const stamped = stampSchema(asset, committed, '1.2.3') as JsonSchema;
      expect(stamped.$id).toBe(`https://promptci.seriousgeese.dev/schemas/1.2.3/${asset}`);
      expect({ ...stamped, $id: committed.$id }).toEqual(committed);
      expect(Object.keys(stamped)).toEqual(Object.keys(committed));
    }
  });

  it('are served at the address `promptci init` and `promptci doctor` write', () => {
    expect(SCHEMA_BASE_URL).toBe(SCRIPT_SCHEMA_BASE_URL);
    expect(configSchemaUrl('1.2.3')).toBe((stampSchema(CONFIG_SCHEMA_ASSET_NAME, configSchema, '1.2.3') as JsonSchema).$id);
    expect(customRulesSchemaUrl('1.2.3')).toBe(
      (stampSchema(CUSTOM_RULES_SCHEMA_ASSET_NAME, customRulesSchema, '1.2.3') as JsonSchema).$id,
    );
  });

  it('refuse a release that is not a version', () => {
    expect(() => stampSchema(CONFIG_SCHEMA_ASSET_NAME, configSchema, 'latest')).toThrow(/not a release version/);
  });
});

// ── Real files ──────────────────────────────────────────────────────────────

describe('every committed config validates', () => {
  const configs = [path.join(REPO_ROOT, '.promptci', 'config.json'), ...promptciFiles(EXAMPLES, 'config.json')];
  const customRules = promptciFiles(EXAMPLES, 'custom-rules.json');

  it('has files to check', () => {
    expect(configs.length).toBeGreaterThanOrEqual(5);
    expect(customRules.length).toBeGreaterThanOrEqual(1);
  });

  it.each(configs.map((file) => path.relative(REPO_ROOT, file)))('%s', async (rel) => {
    const value = readJson(path.join(REPO_ROOT, rel));
    expect(validateConfig(value), errorsOf(validateConfig)).toBe(true);
    expect(await loaderAccepts(value)).toBe(true);
  });

  it.each(customRules.map((file) => path.relative(REPO_ROOT, file)))('%s', (rel) => {
    const value = readJson(path.join(REPO_ROOT, rel));
    expect(validateCustomRules(value), errorsOf(validateCustomRules)).toBe(true);
    expect(customRulesAccepts(value)).toBe(true);
  });

  it('the config `promptci init` writes carries the versioned $schema, validates and loads', async () => {
    const dir = path.join(tmp, 'init');
    fs.mkdirSync(dir);
    await runInit(dir, { interactive: false });
    const written = readJson(path.join(dir, '.promptci', 'config.json')) as Record<string, unknown>;
    const { version } = readJson(path.join(REPO_ROOT, 'packages/cli/package.json')) as { version: string };
    expect(Object.keys(written)[0]).toBe('$schema');
    expect(written.$schema).toBe(`https://promptci.seriousgeese.dev/schemas/${version}/config.schema.json`);
    expect(validateConfig(written), errorsOf(validateConfig)).toBe(true);
    // The loader accepts the key and passes nothing of it on.
    expect(await loadConfig(dir)).toEqual({ severityThreshold: 'high', projectType: 'auto' });
  });
});

// ── The same files through the validator and the schema ─────────────────────

const rates = { inputPerMTok: 3, cacheReadPerMTok: 0.3 };

/** The scan date the loader judges every deferral in this file against (#491). */
const AS_OF = '2026-12-12';
const nearDeferral = { until: '2027-01-31', reason: 'migration in progress' };
// #464: one well-formed entry of a table that takes a pattern, and of one that does not.
const phrase = { phrase: 'keep it tidy', signal: 'soft' };
const oldVersion = { label: 'Acme Platform 2 or earlier', pattern: '\\bacme\\s+platform\\s+v?[12]\\b', flags: 'gi' };
const tables = (name: string, ...entries: unknown[]) => ({ dataTables: { [name]: entries } });

const CONFIG_CASES: Case[] = [
  { name: 'an empty config', value: {}, verdict: 'valid' },
  { name: '$schema alone', value: { $schema: 'https://example.com/config.schema.json' }, verdict: 'valid' },
  {
    name: 'every key at once',
    value: {
      $schema: configSchemaUrl('1.2.3'),
      include: ['docs/AGENTS.md'],
      exclude: ['vendor/**'],
      severityThreshold: 'warning',
      projectType: 'nextjs',
      contextBudget: 40000,
      fileContextBudget: 12000.5,
      targetModel: 'claude',
      vagueGuidanceSeverity: 'warning',
      actionPinning: true,
      checks: { vague: 'off', 'dead-ref': { severity: 'high' } },
      dataTables: { 'vague-phrases': [phrase], 'old-version-patterns': [oldVersion] },
      pricing: {
        currency: 'USD',
        defaultModel: 'house-model',
        models: { 'house-model': { ...rates, cacheWritePerMTok: 3.75 } },
        sessionsPerMonth: 200,
      },
    },
    verdict: 'valid',
  },
  { name: 'empty include and exclude', value: { include: [], exclude: [] }, verdict: 'valid' },
  { name: 'an empty checks object', value: { checks: {} }, verdict: 'valid' },
  { name: 'an empty pricing object', value: { pricing: {} }, verdict: 'valid' },
  // #491: a deferral, alone or with a severity, on any check. Dates are judged against AS_OF below.
  { name: 'a deferred check', value: { checks: { vague: { defer: nearDeferral } } }, verdict: 'valid' },
  { name: 'a deferred security check', value: { checks: { 'security-pack': { defer: nearDeferral } } }, verdict: 'valid' },
  { name: 'a severity and a deferral together', value: { checks: { vague: { severity: 'high', defer: nearDeferral } } }, verdict: 'valid' },
  { name: 'a security check raised', value: { checks: { 'agent-permissions-claude-bypass-mode': { severity: 'critical' } } }, verdict: 'valid' },
  { name: 'a security check at its default', value: { checks: { 'agent-permissions-claude-bypass-mode': { severity: 'warning' } } }, verdict: 'valid' },
  { name: 'a deferral that ends today', value: { checks: { vague: { defer: { ...nearDeferral, until: AS_OF } } } }, verdict: 'valid' },
  { name: 'a deferral that has lapsed', value: { checks: { vague: { defer: { ...nearDeferral, until: '2026-01-01' } } } }, verdict: 'valid' },
  { name: 'a free rate', value: { pricing: { models: { m: { inputPerMTok: 0, cacheReadPerMTok: 0 } } } }, verdict: 'valid' },

  { name: 'a top-level array', value: [], verdict: 'invalid' },
  { name: 'a top-level string', value: 'high', verdict: 'invalid' },
  { name: 'include as a string', value: { include: 'CLAUDE.md' }, verdict: 'invalid' },
  { name: 'exclude with a number in it', value: { exclude: ['a', 1] }, verdict: 'invalid' },
  { name: 'a severityThreshold that is not a severity', value: { severityThreshold: 'blocker' }, verdict: 'invalid' },
  { name: 'a projectType that is not one', value: { projectType: 'cobol' }, verdict: 'invalid' },
  { name: 'contextBudget of zero', value: { contextBudget: 0 }, verdict: 'invalid' },
  { name: 'a negative fileContextBudget', value: { fileContextBudget: -1 }, verdict: 'invalid' },
  { name: 'contextBudget as a string', value: { contextBudget: '40000' }, verdict: 'invalid' },
  { name: 'a targetModel that is not one', value: { targetModel: 'gpt-99' }, verdict: 'invalid' },
  { name: 'a vagueGuidanceSeverity above warning', value: { vagueGuidanceSeverity: 'high' }, verdict: 'invalid' },
  { name: 'actionPinning as a string', value: { actionPinning: 'true' }, verdict: 'invalid' },

  { name: 'checks as an array', value: { checks: [] }, verdict: 'invalid' },
  { name: 'an unknown check id', value: { checks: { vauge: 'off' } }, verdict: 'invalid' },
  { name: 'a finding id in place of a check id', value: { checks: { 'vague-0123456789ab': 'off' } }, verdict: 'invalid' },
  { name: 'a check set to "on"', value: { checks: { vague: 'on' } }, verdict: 'invalid' },
  { name: 'a check set to false', value: { checks: { vague: false } }, verdict: 'invalid' },
  { name: 'a check severity that is not one', value: { checks: { vague: { severity: 'blocker' } } }, verdict: 'invalid' },
  { name: 'a check object without severity', value: { checks: { vague: {} } }, verdict: 'invalid' },
  { name: 'a check object with an unknown key', value: { checks: { vague: { severity: 'high', level: 1 } } }, verdict: 'invalid' },

  // #491: a security check cannot be turned off or lowered.
  { name: 'a security check turned off', value: { checks: { 'security-pack': 'off' } }, verdict: 'invalid' },
  { name: 'the opt-in security check turned off', value: { checks: { 'action-pin': 'off' } }, verdict: 'invalid' },
  { name: 'a security check lowered', value: { checks: { 'agent-permissions-claude-bypass-mode': { severity: 'info' } } }, verdict: 'invalid' },
  { name: 'a security check lowered and deferred', value: { checks: { 'agent-permissions-claude-bypass-mode': { severity: 'info', defer: nearDeferral } } }, verdict: 'invalid' },
  { name: 'defer as a string', value: { checks: { vague: { defer: '2027-01-31' } } }, verdict: 'invalid' },
  { name: 'a deferral without a reason', value: { checks: { vague: { defer: { until: '2027-01-31' } } } }, verdict: 'invalid' },
  { name: 'a deferral with a blank reason', value: { checks: { vague: { defer: { until: '2027-01-31', reason: '  ' } } } }, verdict: 'invalid' },
  { name: 'a deferral without a date', value: { checks: { vague: { defer: { reason: 'migration' } } } }, verdict: 'invalid' },
  { name: 'a deferral in days', value: { checks: { vague: { defer: { days: 30, reason: 'migration' } } } }, verdict: 'invalid' },
  { name: 'a deferral with an unknown key', value: { checks: { vague: { defer: { ...nearDeferral, owner: 'me' } } } }, verdict: 'invalid' },
  { name: 'a deferral date with a time', value: { checks: { vague: { defer: { ...nearDeferral, until: '2027-01-31T00:00:00Z' } } } }, verdict: 'invalid' },
  { name: 'a deferral date in month 13', value: { checks: { vague: { defer: { ...nearDeferral, until: '2027-13-01' } } } }, verdict: 'invalid' },
  { name: 'a deferral date not zero-padded', value: { checks: { vague: { defer: { ...nearDeferral, until: '2027-1-31' } } } }, verdict: 'invalid' },

  { name: 'pricing as a string', value: { pricing: 'cheap' }, verdict: 'invalid' },
  { name: 'pricing with an unknown key', value: { pricing: { sessions: 5 } }, verdict: 'invalid' },
  { name: 'a currency other than USD', value: { pricing: { currency: 'EUR' } }, verdict: 'invalid' },
  { name: 'pricing.models as an array', value: { pricing: { models: [] } }, verdict: 'invalid' },
  { name: 'a blank model id', value: { pricing: { models: { ' ': rates } } }, verdict: 'invalid' },
  { name: 'a model without cacheReadPerMTok', value: { pricing: { models: { m: { inputPerMTok: 3 } } } }, verdict: 'invalid' },
  { name: 'a negative rate', value: { pricing: { models: { m: { ...rates, inputPerMTok: -1 } } } }, verdict: 'invalid' },
  { name: 'a rate with an unknown key', value: { pricing: { models: { m: { ...rates, outputPerMTok: 15 } } } }, verdict: 'invalid' },
  { name: 'a cacheWritePerMTok that is not a number', value: { pricing: { models: { m: { ...rates, cacheWritePerMTok: '3' } } } }, verdict: 'invalid' },
  { name: 'a fractional sessionsPerMonth', value: { pricing: { sessionsPerMonth: 1.5 } }, verdict: 'invalid' },
  { name: 'sessionsPerMonth of zero', value: { pricing: { sessionsPerMonth: 0 } }, verdict: 'invalid' },
  { name: 'defaultModel as a number', value: { pricing: { defaultModel: 5 } }, verdict: 'invalid' },

  { name: 'an empty dataTables object', value: { dataTables: {} }, verdict: 'valid' },
  { name: 'a table given no entries', value: tables('vague-phrases'), verdict: 'valid' },
  { name: 'an entry with a note', value: tables('vague-phrases', { ...phrase, note: 'house style' }), verdict: 'valid' },
  { name: 'dataTables as an array', value: { dataTables: [] }, verdict: 'invalid' },
  { name: 'an unknown table', value: tables('vague-phrase', phrase), verdict: 'invalid' },
  { name: 'a table that takes no added entries', value: tables('claude-code-tools', 'Teleport'), verdict: 'invalid' },
  { name: 'a table that is not an array', value: { dataTables: { 'vague-phrases': phrase } }, verdict: 'invalid' },
  { name: 'a table entry that is a string', value: tables('vague-phrases', 'keep it tidy'), verdict: 'invalid' },
  { name: 'a table entry missing a field', value: tables('vague-phrases', { phrase: 'keep it tidy' }), verdict: 'invalid' },
  { name: 'a table entry with an unknown field', value: tables('vague-phrases', { ...phrase, weight: 2 }), verdict: 'invalid' },
  { name: 'a table entry with a value outside its list', value: tables('vague-phrases', { ...phrase, signal: 'loud' }), verdict: 'invalid' },
  { name: 'a phrase in capitals', value: tables('vague-phrases', { ...phrase, phrase: 'Keep it tidy' }), verdict: 'invalid' },
  { name: 'an empty pattern in a table entry', value: tables('old-version-patterns', { ...oldVersion, pattern: '' }), verdict: 'invalid' },
  { name: 'a table entry without flags', value: tables('old-version-patterns', { label: 'a', pattern: 'b' }), verdict: 'invalid' },
  { name: 'a table entry flag that is not a regex flag', value: tables('old-version-patterns', { ...oldVersion, flags: 'gx' }), verdict: 'invalid' },
  { name: 'a fractional secret prefix', value: tables('secret-shapes', { id: 'a', kind: 'A', pattern: 'a{20}', flags: 'g', prefix: 1.5 }), verdict: 'invalid' },
  { name: 'more entries than one table takes', value: tables('vague-phrases', ...Array.from({ length: 501 }, (_, i) => ({ phrase: `tidy ${i}`, signal: 'soft' }))), verdict: 'invalid' },

  // Compiles the pattern, reads its flags against what the detector needs, and compares entries with the built-in ones.
  { name: 'a table pattern that does not compile', value: tables('old-version-patterns', { ...oldVersion, pattern: '(' }), verdict: 'validator-only' },
  { name: 'a table pattern without the flag its detector needs', value: tables('old-version-patterns', { ...oldVersion, flags: 'i' }), verdict: 'validator-only' },
  { name: 'a table pattern that nests unbounded repeats', value: tables('old-version-patterns', { ...oldVersion, pattern: '(a+)+b' }), verdict: 'validator-only' },
  { name: 'a table entry a built-in entry already has', value: tables('vague-phrases', { phrase: 'best practices', signal: 'soft' }), verdict: 'validator-only' },
  { name: 'one table entry given twice', value: tables('vague-phrases', phrase, phrase), verdict: 'validator-only' },
  // The parser compares with toLowerCase(); the schema only knows A to Z.
  { name: 'a phrase with a capital outside A to Z', value: tables('vague-phrases', { ...phrase, phrase: '\u00c9l\u00e9gant' }), verdict: 'validator-only' },

  // Compares two keys: the model must be bundled or a key of pricing.models.
  { name: 'a defaultModel with no price', value: { pricing: { defaultModel: 'no-such-model' } }, verdict: 'validator-only' },

  // #491: needs the scan date, which a schema does not have.
  { name: 'a deferral more than 90 days ahead', value: { checks: { vague: { defer: { ...nearDeferral, until: '2027-06-01' } } } }, verdict: 'validator-only' },
  // #491: the schema checks the form of the date, the scan whether the day exists.
  { name: 'a deferral date that is not a day', value: { checks: { vague: { defer: { ...nearDeferral, until: '2027-02-30' } } } }, verdict: 'validator-only' },

  // The loader ignores a top-level key it does not read; the schema flags it as a likely typo.
  { name: 'a misspelt top-level key', value: { severityTreshold: 'high' }, verdict: 'schema-only' },
  // The loader lowercases and trims a model name; the schema lists the names as written.
  { name: 'a targetModel in capitals', value: { targetModel: 'Claude' }, verdict: 'schema-only' },
];

const rule = { id: 'no-todo', type: 'forbiddenPattern', pattern: 'TODO', message: 'Leftover TODO' };
const section = { id: 'setup', type: 'requiredSection', heading: 'Setup', message: 'Needs a Setup section' };

const CUSTOM_RULES_CASES: Case[] = [
  { name: 'no rules', value: { rules: [] }, verdict: 'valid' },
  { name: 'a bare empty array', value: [], verdict: 'valid' },
  { name: 'a bare array of rules', value: [rule, section], verdict: 'valid' },
  { name: '$schema beside rules', value: { $schema: customRulesSchemaUrl('1.2.3'), rules: [rule] }, verdict: 'valid' },
  {
    name: 'every key of a pattern rule',
    value: { rules: [{ ...rule, severity: 'critical', files: ['docs/**'], flags: 'gi' }] },
    verdict: 'valid',
  },
  { name: 'absentPattern', value: { rules: [{ ...rule, type: 'absentPattern' }] }, verdict: 'valid' },
  { name: 'crossFileConflict', value: { rules: [{ ...rule, type: 'crossFileConflict', pattern: 'node (\\d+)' }] }, verdict: 'valid' },
  { name: 'requiredSection', value: { rules: [section] }, verdict: 'valid' },

  { name: 'a top-level string', value: 'rules', verdict: 'invalid' },
  { name: 'an object without rules', value: {}, verdict: 'invalid' },
  { name: 'rules as an object', value: { rules: {} }, verdict: 'invalid' },
  { name: 'a rule that is a string', value: { rules: ['no-todo'] }, verdict: 'invalid' },
  { name: 'a rule without id', value: { rules: [{ type: 'forbiddenPattern', pattern: 'x', message: 'm' }] }, verdict: 'invalid' },
  { name: 'a blank id', value: { rules: [{ ...rule, id: '  ' }] }, verdict: 'invalid' },
  { name: 'a rule without message', value: { rules: [{ id: 'a', type: 'forbiddenPattern', pattern: 'x' }] }, verdict: 'invalid' },
  { name: 'a rule without type', value: { rules: [{ id: 'a', pattern: 'x', message: 'm' }] }, verdict: 'invalid' },
  { name: 'a type that is not one', value: { rules: [{ ...rule, type: 'bannedPattern' }] }, verdict: 'invalid' },
  { name: 'a severity that is not one', value: { rules: [{ ...rule, severity: 'error' }] }, verdict: 'invalid' },
  { name: 'files as a string', value: { rules: [{ ...rule, files: 'docs/**' }] }, verdict: 'invalid' },
  { name: 'flags as a number', value: { rules: [{ ...rule, flags: 1 }] }, verdict: 'invalid' },
  { name: 'a flag that is not a regex flag', value: { rules: [{ ...rule, flags: 'x' }] }, verdict: 'invalid' },
  { name: 'a pattern rule without pattern', value: { rules: [{ id: 'a', type: 'absentPattern', message: 'm' }] }, verdict: 'invalid' },
  { name: 'an empty pattern', value: { rules: [{ ...rule, pattern: '' }] }, verdict: 'invalid' },
  { name: 'requiredSection without heading', value: { rules: [{ id: 'a', type: 'requiredSection', message: 'm' }] }, verdict: 'invalid' },
  { name: 'requiredSection with only a pattern', value: { rules: [{ ...rule, type: 'requiredSection' }] }, verdict: 'invalid' },

  // Compiles the pattern, and compares rules with each other.
  { name: 'a pattern that does not compile', value: { rules: [{ ...rule, pattern: '(' }] }, verdict: 'validator-only' },
  { name: 'a flag given twice', value: { rules: [{ ...rule, flags: 'gg' }] }, verdict: 'validator-only' },
  { name: 'two rules with one id', value: { rules: [rule, rule] }, verdict: 'validator-only' },

  // The validator ignores a key it does not read; the schema flags it as a likely typo.
  { name: 'a misspelt rule key', value: { rules: [{ ...rule, serverity: 'high' }] }, verdict: 'schema-only' },
  { name: 'a key beside rules', value: { rules: [rule], version: 1 }, verdict: 'schema-only' },
  // requiredSection does not read `pattern`, so the validator never looks at its value.
  { name: 'requiredSection with a pattern of the wrong type', value: { rules: [{ ...section, pattern: 5 }] }, verdict: 'schema-only' },
];

const expected = (verdict: Verdict) => ({
  validator: verdict === 'valid' || verdict === 'schema-only',
  schema: verdict === 'valid' || verdict === 'validator-only',
});

describe('config.json: the loader and the schema give the same verdict', () => {
  it.each(CONFIG_CASES)('$name ($verdict)', async ({ value, verdict }) => {
    expect({ validator: await loaderAccepts(value), schema: validateConfig(value) }).toEqual(expected(verdict));
  });

  it('every check id, at every setting the loader accepts and none it refuses', async () => {
    // One check at a time, so a disagreement names the check.
    const settings = ['off', ...['info', 'warning', 'high', 'critical'].map((severity) => ({ severity }))];
    const refused: string[] = [];
    for (const rule of RULE_REGISTRY) {
      for (const setting of settings) {
        const value = { checks: { [rule.id]: setting } };
        const validator = await loaderAccepts(value);
        expect({ id: rule.id, setting, schema: validateConfig(value) }).toEqual({ id: rule.id, setting, schema: validator });
        if (!validator) refused.push(rule.id);
      }
    }
    // #491: only security checks refuse anything, and each of them refuses "off".
    const security = RULE_REGISTRY.filter(isSecurityCheck).map((rule) => rule.id);
    expect(security.length).toBeGreaterThan(5);
    expect([...new Set(refused)]).toEqual(security);
  });

  it('every check id takes a deferral, alone and with its highest severity', async () => {
    for (const setting of [{ defer: nearDeferral }, { severity: 'critical', defer: nearDeferral }]) {
      const value = { checks: Object.fromEntries(RULE_REGISTRY.map((rule) => [rule.id, setting])) };
      expect(validateConfig(value), errorsOf(validateConfig)).toBe(true);
      expect(await loaderAccepts(value)).toBe(true);
    }
  });

  it('every key rejects a value of the wrong type, in both', async () => {
    for (const key of Object.keys(configSchema.properties as JsonSchema)) {
      if (key === '$schema') continue; // the loader does not read it, so it has no type to the loader
      const value = { [key]: null };
      expect({ key, validator: await loaderAccepts(value), schema: validateConfig(value) }).toEqual({
        key,
        validator: false,
        schema: false,
      });
    }
  });

  it('every listed value of every enum is accepted by the loader', async () => {
    const properties = configSchema.properties as Record<string, JsonSchema>;
    for (const [key, schema] of Object.entries(properties)) {
      for (const value of (schema.enum as string[] | undefined) ?? []) {
        expect({ key, value, validator: await loaderAccepts({ [key]: value }) }).toEqual({ key, value, validator: true });
      }
    }
  });
});

describe('custom-rules.json: the validator and the schema give the same verdict', () => {
  it.each(CUSTOM_RULES_CASES)('$name ($verdict)', ({ value, verdict }) => {
    expect({ validator: customRulesAccepts(value), schema: validateCustomRules(value) }).toEqual(expected(verdict));
  });
});
