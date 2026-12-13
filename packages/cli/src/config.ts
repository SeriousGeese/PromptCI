import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  PROJECT_TYPES,
  PRICED_MODELS,
  TARGET_MODELS,
  isPriceableModel,
  resolveReadableWithinRoot,
  resolveTargetModel,
  parseCheckOverrides,
  hasDeferral,
  parseDataTableExtensions,
} from '@promptci/core';
import { resolveAsOf } from './lib/as-of.js';
import type { CheckOverrides, ConfiguredModelPrice, IssueSeverity, PricingInput, ProjectType, UserDataTables } from '@promptci/core';

export type CliConfig = {
  include?: string[];
  exclude?: string[];
  severityThreshold?: IssueSeverity;
  projectType?: ProjectType;
  contextBudget?: number;
  fileContextBudget?: number;
  targetModel?: string;
  vagueGuidanceSeverity?: 'info' | 'warning';
  actionPinning?: boolean;
  /** true lists cross-reference hints; by default `scan` and `review-diff` set them aside. */
  crossReferenceHints?: boolean;
  /** #460: per-check settings keyed by rule-registry id: `"off"`, `{ "severity": ... }` or `{ "defer": ... }` (#491). */
  checks?: CheckOverrides;
  /**
   * #491: the scan date (`YYYY-MM-DD`, UTC) the deferrals in `checks` are judged
   * against. Not a config key: `loadConfig` sets it, from `PROMPTCI_AS_OF` or
   * today's UTC date, only when `checks` defers a check. Every scan a command
   * runs is passed this one value.
   */
  asOf?: string;
  /** #464: entries added to the built-in data tables, by table name. Add-only. */
  dataTables?: UserDataTables;
  pricing?: PricingInput;
};

const CONFIG_FILE = path.join('.promptci', 'config.json');

const VALID_SEVERITIES: IssueSeverity[] = ['info', 'warning', 'high', 'critical'];
// Derived from core so `promptci init` can never write a projectType that
// `loadConfig` then rejects.
const VALID_PROJECT_TYPES: readonly ProjectType[] = PROJECT_TYPES;

function isIssueSeverity(v: unknown): v is IssueSeverity {
  return typeof v === 'string' && (VALID_SEVERITIES as string[]).includes(v);
}

function isProjectType(v: unknown): v is ProjectType {
  return typeof v === 'string' && (VALID_PROJECT_TYPES as readonly string[]).includes(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** How pricing errors name the file, so a CI log says which file to fix. */
const CONFIG_FILE_LABEL = '.promptci/config.json';

const PRICING_KEYS = ['currency', 'defaultModel', 'models', 'sessionsPerMonth'];
const RATE_KEYS = ['inputPerMTok', 'cacheReadPerMTok', 'cacheWritePerMTok'];

function isRate(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** #349: validate the `pricing` block. Strict about its own keys so a typo is not silently ignored. */
export function parsePricing(raw: unknown): PricingInput {
  if (!isPlainObject(raw)) throw new Error(`${CONFIG_FILE_LABEL}: pricing must be an object`);
  for (const key of Object.keys(raw)) {
    if (!PRICING_KEYS.includes(key))
      throw new Error(`${CONFIG_FILE_LABEL}: pricing has an unknown key "${key}" (allowed: ${PRICING_KEYS.join(', ')})`);
  }
  const pricing: PricingInput = {};
  if ('currency' in raw) {
    if (raw.currency !== 'USD') throw new Error(`${CONFIG_FILE_LABEL}: pricing.currency must be "USD" (the only supported currency)`);
    pricing.currency = 'USD';
  }
  if ('models' in raw) {
    if (!isPlainObject(raw.models)) throw new Error(`${CONFIG_FILE_LABEL}: pricing.models must be an object keyed by model id`);
    const models: Record<string, ConfiguredModelPrice> = {};
    for (const [id, entry] of Object.entries(raw.models)) {
      const where = `${CONFIG_FILE_LABEL}: pricing.models["${id}"]`;
      if (id.trim() === '') throw new Error(`${CONFIG_FILE_LABEL}: pricing.models keys must be non-empty model ids`);
      if (!isPlainObject(entry)) throw new Error(`${where} must be an object`);
      for (const key of Object.keys(entry)) {
        if (!RATE_KEYS.includes(key))
          throw new Error(`${where} has an unknown key "${key}" (allowed: ${RATE_KEYS.join(', ')})`);
      }
      if (!isRate(entry.inputPerMTok) || !isRate(entry.cacheReadPerMTok))
        throw new Error(`${where} needs inputPerMTok and cacheReadPerMTok as non-negative numbers (USD per million tokens)`);
      if ('cacheWritePerMTok' in entry && !isRate(entry.cacheWritePerMTok))
        throw new Error(`${where}.cacheWritePerMTok must be a non-negative number (USD per million tokens)`);
      models[id] = {
        inputPerMTok: entry.inputPerMTok,
        cacheReadPerMTok: entry.cacheReadPerMTok,
        ...(isRate(entry.cacheWritePerMTok) ? { cacheWritePerMTok: entry.cacheWritePerMTok } : {}),
      };
    }
    pricing.models = models;
  }
  if ('defaultModel' in raw) {
    if (typeof raw.defaultModel !== 'string' || !isPriceableModel(raw.defaultModel, pricing.models))
      throw new Error(
        `${CONFIG_FILE_LABEL}: pricing.defaultModel must be a model in pricing.models or one of: ${PRICED_MODELS.join(', ')}`,
      );
    pricing.defaultModel = raw.defaultModel;
  }
  if ('sessionsPerMonth' in raw) {
    const n = raw.sessionsPerMonth;
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0)
      throw new Error(`${CONFIG_FILE_LABEL}: pricing.sessionsPerMonth must be a positive whole number`);
    pricing.sessionsPerMonth = n;
  }
  return pricing;
}

export async function loadConfig(scanPath: string): Promise<CliConfig> {
  // A config committed as a symlink to a file outside the scan path is not read
  // (treated as absent), like every other file the scanner opens by name.
  const configPath = resolveReadableWithinRoot(path.resolve(scanPath), CONFIG_FILE);
  if (configPath === null) {
    // Only say so when something is actually there: no config at all is the normal case.
    const lexical = path.join(path.resolve(scanPath), CONFIG_FILE);
    let present = false;
    try {
      await fs.lstat(lexical);
      present = true;
    } catch {
      // absent
    }
    if (present) {
      process.stderr.write(
        `Warning: ignoring ${lexical}: it resolves outside the scan path through a symlink, so its settings were not applied.\n`,
      );
    }
    return {};
  }
  let raw: string;
  try {
    raw = await fs.readFile(configPath, 'utf-8');
  } catch {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Failed to parse .promptci/config.json: invalid JSON`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`.promptci/config.json must be a JSON object`);
  }

  const obj = parsed as Record<string, unknown>;
  const config: CliConfig = {};

  if ('include' in obj) {
    if (!isStringArray(obj.include)) throw new Error(`config.include must be an array of strings`);
    config.include = obj.include;
  }
  if ('exclude' in obj) {
    if (!isStringArray(obj.exclude)) throw new Error(`config.exclude must be an array of strings`);
    config.exclude = obj.exclude;
  }
  if ('severityThreshold' in obj) {
    if (!isIssueSeverity(obj.severityThreshold))
      throw new Error(`config.severityThreshold must be one of: ${VALID_SEVERITIES.join(', ')}`);
    config.severityThreshold = obj.severityThreshold;
  }
  if ('projectType' in obj) {
    if (!isProjectType(obj.projectType))
      throw new Error(`config.projectType must be one of: ${VALID_PROJECT_TYPES.join(', ')}`);
    config.projectType = obj.projectType;
  }
  if ('contextBudget' in obj) {
    if (typeof obj.contextBudget !== 'number' || obj.contextBudget <= 0)
      throw new Error(`config.contextBudget must be a positive number`);
    config.contextBudget = obj.contextBudget;
  }
  if ('fileContextBudget' in obj) {
    if (typeof obj.fileContextBudget !== 'number' || obj.fileContextBudget <= 0)
      throw new Error(`config.fileContextBudget must be a positive number`);
    config.fileContextBudget = obj.fileContextBudget;
  }
  if ('targetModel' in obj) {
    if (typeof obj.targetModel !== 'string' || resolveTargetModel(obj.targetModel) === undefined)
      throw new Error(
        `config.targetModel must be one of: ${TARGET_MODELS.join(', ')} ` +
          `(or a family alias like "claude"/"gpt"/"gemini")`,
      );
    config.targetModel = obj.targetModel;
  }
  if ('vagueGuidanceSeverity' in obj) {
    if (obj.vagueGuidanceSeverity !== 'info' && obj.vagueGuidanceSeverity !== 'warning')
      throw new Error(`config.vagueGuidanceSeverity must be one of: info, warning`);
    config.vagueGuidanceSeverity = obj.vagueGuidanceSeverity;
  }
  if ('actionPinning' in obj) {
    if (typeof obj.actionPinning !== 'boolean') throw new Error(`config.actionPinning must be true or false`);
    config.actionPinning = obj.actionPinning;
  }
  if ('crossReferenceHints' in obj) {
    if (typeof obj.crossReferenceHints !== 'boolean') throw new Error(`config.crossReferenceHints must be true or false`);
    config.crossReferenceHints = obj.crossReferenceHints;
  }
  // #460: strict like `pricing`: an id that is not a check is an error naming it.
  if ('checks' in obj) {
    config.checks = parseCheckOverrides(obj.checks, `${CONFIG_FILE_LABEL}: checks`);
    // #491: a deferral is measured from the scan date, so its 90-day limit is
    // checked once the date is known. The clock is read only in that case.
    if (hasDeferral(config.checks)) {
      config.asOf = resolveAsOf();
      config.checks = parseCheckOverrides(obj.checks, `${CONFIG_FILE_LABEL}: checks`, config.asOf);
    }
  }
  // #464: strict like `checks`: an unknown table, a malformed entry or a built-in key is an error naming it.
  if ('dataTables' in obj) config.dataTables = parseDataTableExtensions(obj.dataTables, `${CONFIG_FILE_LABEL}: dataTables`);
  if ('pricing' in obj) config.pricing = parsePricing(obj.pricing);

  return config;
}
