/**
 * JSON Schemas for `.promptci/config.json` and `.promptci/custom-rules.json` (#461).
 *
 * Built from the values the validators themselves read: check ids from
 * `RULE_REGISTRY`, the severity, project-type, model and rule-type lists the
 * validators check against, and the data-table shapes (`dataTables`, #464).
 * `scripts/report-schema.mjs` writes the result to `packages/cli/schema/` and
 * fails `--check` when the committed copy is stale.
 *
 * The validators stay the authority at scan time: `loadConfig` (packages/cli/src/config.ts),
 * `parseCheckOverrides`, `parseDataTableExtensions` and `parseCustomRules`. The schemas describe the same
 * shapes for an editor. `packages/cli/tests/config-schema.test.ts` feeds one set of
 * good and bad files to both and fails when they disagree, and lists the few
 * places where they differ on purpose.
 *
 * To add a config key: add it to {@link configProperties}. To add a shape a
 * `checks` value may take: add it to {@link checkSettingShapes}.
 *
 * Pure functions of the registry and the lists above: no filesystem, clock or
 * randomness, so the same source always gives the same schema.
 */

import { MAX_DEFERRAL_DAYS, SEVERITIES, isSecurityCheck } from './check-overrides.js';
import { CUSTOM_RULE_TYPES, VALID_REGEX_FLAGS } from './custom-rules.js';
import { dataTablesConfigSchema } from './data-table-extensions.js';
import { TARGET_MODELS, TARGET_MODEL_ALIASES } from './model-budgets.js';
import { PRICED_MODELS } from './model-pricing.js';
import { RULE_REGISTRY } from './rule-registry.js';
import type { RuleEntry } from './rule-registry.js';
import { PROJECT_TYPES } from './types.js';
import type { IssueSeverity } from './types.js';

export type JsonSchema = { [key: string]: unknown };

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

/** The keyword an editor reads to find the schema; both files may carry it and both loaders ignore it. */
const SCHEMA_KEY: JsonSchema = {
  description: 'The JSON Schema for this file, for editor completion and validation. PromptCI ignores it.',
  type: 'string',
};

const severity = (description: string): JsonSchema => ({ description, type: 'string', enum: [...SEVERITIES] });

/** A string the validators accept: they refuse an empty or all-whitespace one. */
const nonBlankString = (description: string): JsonSchema => ({ description, type: 'string', pattern: '\\S' });

const stringArray = (description: string): JsonSchema => ({ description, type: 'array', items: { type: 'string' } });

const rate = (description: string): JsonSchema => ({ description, type: 'number', minimum: 0 });

// ── config.json: `checks` ───────────────────────────────────────────────────

/** `until` as the validator reads it: four digits, a month and a day. Whether the day exists is left to the scan. */
const DEFER_UNTIL_PATTERN = '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$';

const floorShapeName = (floor: IssueSeverity): string => `checkSeverityFrom${floor[0]!.toUpperCase()}${floor.slice(1)}`;

/** `{ severity }`, `{ defer }` or both, with `severity` limited to `allowed`. */
function checkObjectShape(description: string, severityDescription: string, allowed: readonly IssueSeverity[]): JsonSchema {
  return {
    description,
    type: 'object',
    properties: {
      severity: { description: severityDescription, type: 'string', enum: [...allowed] },
      defer: { $ref: '#/$defs/checkDeferral' },
    },
    anyOf: [{ required: ['severity'] }, { required: ['defer'] }],
    additionalProperties: false,
  };
}

/**
 * The lowest severity a security check with a fixed default accepts (#491), or
 * undefined when the check takes any severity: it is not a security check, its
 * default is already the lowest, or its severity is set per finding.
 */
function severityFloor(rule: RuleEntry): IssueSeverity | undefined {
  if (!isSecurityCheck(rule) || rule.defaultSeverity === 'varies' || rule.defaultSeverity === SEVERITIES[0]) return undefined;
  return rule.defaultSeverity;
}

/**
 * The shapes a `checks` value may take, by `$defs` name. `parseCheckOverrides`
 * accepts exactly these. A new shape is one more entry here, and one more name in
 * {@link checkSettingShapesFor} for the checks that take it.
 *
 * There is one `checkSeverityFrom…` shape per floor a security check has in the
 * registry today, so a floor nothing uses is not in the schema.
 */
function checkSettingShapes(): Record<string, JsonSchema> {
  const shapes: Record<string, JsonSchema> = {
    checkOff: {
      description: 'Turn the check off: it reports nothing. Not accepted by a security check, which can be deferred instead.',
      const: 'off',
    },
    checkSeverity: checkObjectShape(
      'Report every finding of the check at this severity, set the check aside until a date, or both.',
      'The severity every finding of this check is given. For a security check it is a floor: a finding the check rates higher keeps its own severity.',
      SEVERITIES,
    ),
    checkDeferral: {
      description:
        `Set the check aside until a date: its findings are listed as deferred and are out of the score, the baseline and the gates. ` +
        `After the date they are reported again. The scan refuses a date more than ${MAX_DEFERRAL_DAYS} days after the scan date.`,
      type: 'object',
      properties: {
        until: {
          description: `The last day the deferral holds, as a UTC date written YYYY-MM-DD. At most ${MAX_DEFERRAL_DAYS} days after the scan date.`,
          type: 'string',
          pattern: DEFER_UNTIL_PATTERN,
        },
        reason: nonBlankString('Why the check is deferred, in a few words. It is shown in the report.'),
      },
      required: ['until', 'reason'],
      additionalProperties: false,
    },
  };
  for (const floor of SEVERITIES) {
    if (!RULE_REGISTRY.some((rule) => severityFloor(rule) === floor)) continue;
    shapes[floorShapeName(floor)] = checkObjectShape(
      `For a security check whose default severity is ${floor}: raise its severity, set the check aside until a date, or both. ` +
        'It cannot be turned off or lowered.',
      `A floor of ${floor} or higher: a finding the check rates higher keeps its own severity.`,
      SEVERITIES.slice(SEVERITIES.indexOf(floor)),
    );
  }
  return shapes;
}

/**
 * Which of {@link checkSettingShapes} one check accepts. A security check does
 * not take `"off"`, and takes no severity below its fixed default (#491).
 */
function checkSettingShapesFor(rule: RuleEntry): string[] {
  if (!isSecurityCheck(rule)) return ['checkOff', 'checkSeverity'];
  const floor = severityFloor(rule);
  return [floor === undefined ? 'checkSeverity' : floorShapeName(floor)];
}

function checkDescription(rule: RuleEntry): string {
  const covers = rule.covers && rule.covers.length > 0 ? ` Covers: ${rule.covers.join('; ')}.` : '';
  const severityNote = rule.defaultSeverity === 'varies' ? 'set per finding' : rule.defaultSeverity;
  const security = isSecurityCheck(rule) ? ' A security check: it cannot be turned off or lowered, only deferred.' : '';
  const optIn = rule.optIn ? ' Off by default: give it a severity to run it.' : '';
  return `${rule.title}.${covers} Default severity: ${severityNote}.${security}${optIn}`;
}

/** One property per registry id, so an editor completes the ids and flags one that is not a check. */
function checksSchema(): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  for (const rule of RULE_REGISTRY) {
    properties[rule.id] = {
      description: checkDescription(rule),
      anyOf: checkSettingShapesFor(rule).map((name) => ({ $ref: `#/$defs/${name}` })),
    };
  }
  return {
    description:
      'Per-check settings, keyed by check id (the "Finding id" column of the detector catalog, without its hash or key). ' +
      'A check not named keeps its defaults.',
    type: 'object',
    properties,
    additionalProperties: false,
  };
}

// ── config.json: `pricing` ──────────────────────────────────────────────────

function pricingSchema(): JsonSchema {
  return {
    description: 'Rates and usage for the estimated-cost section of the report.',
    type: 'object',
    properties: {
      currency: { description: 'The currency of the rates. Only USD is supported.', const: 'USD' },
      defaultModel: {
        description:
          `The model every agent is priced at unless --model is given: a key of pricing.models, or one of ${PRICED_MODELS.join(', ')}.`,
        type: 'string',
      },
      models: {
        description: 'Your own rates, keyed by model id. They win over the bundled price for the same model.',
        type: 'object',
        propertyNames: { type: 'string', pattern: '\\S' },
        additionalProperties: {
          type: 'object',
          properties: {
            inputPerMTok: rate('USD per million input tokens.'),
            cacheReadPerMTok: rate('USD per million cached input tokens read.'),
            cacheWritePerMTok: rate('USD per million tokens written to the cache.'),
          },
          required: ['inputPerMTok', 'cacheReadPerMTok'],
          additionalProperties: false,
        },
      },
      sessionsPerMonth: {
        description: 'Sessions per month, for a monthly figure. A positive whole number.',
        type: 'integer',
        minimum: 1,
      },
    },
    additionalProperties: false,
  };
}

// ── config.json ─────────────────────────────────────────────────────────────

/**
 * Every key `loadConfig` reads, in the order it reads them. A key added to the
 * loader goes here too: the test compares this list with the loader's source.
 */
function configProperties(): Record<string, JsonSchema> {
  return {
    $schema: SCHEMA_KEY,
    include: stringArray('Globs of instruction files to scan in addition to the ones found by default.'),
    exclude: stringArray('Globs of files to leave out of the scan.'),
    severityThreshold: severity(
      'The lowest severity that makes `promptci scan` exit non-zero when --fail-on is not given. It does not hide findings.',
    ),
    projectType: {
      description: 'The kind of project, which selects the stack-specific checks. `auto` detects it.',
      type: 'string',
      enum: [...PROJECT_TYPES],
    },
    contextBudget: {
      description: 'Character budget for all always-loaded instructions together. Overrides the targetModel preset.',
      type: 'number',
      exclusiveMinimum: 0,
    },
    fileContextBudget: {
      description: 'Character budget for one instruction file. Overrides the targetModel preset.',
      type: 'number',
      exclusiveMinimum: 0,
    },
    targetModel: {
      description: 'Scale the context-size thresholds to this model: a model id, or a family alias such as "claude".',
      type: 'string',
      enum: [...TARGET_MODELS, ...TARGET_MODEL_ALIASES],
    },
    vagueGuidanceSeverity: {
      description: 'The older key for the `vague` check: `warning` reports vague guidance as a scored warning.',
      type: 'string',
      enum: ['info', 'warning'],
    },
    actionPinning: {
      description: 'The older key for the opt-in `action-pin` check: true runs it.',
      type: 'boolean',
    },
    crossReferenceHints: {
      description:
        'true lists the hints that compare a path, command, version or tool named in the instructions with the repository. ' +
        'By default `promptci scan` and `promptci review-diff` set them aside and report only their count.',
      type: 'boolean',
    },
    checks: checksSchema(),
    // #464: built from the table shapes `parseDataTableExtensions` checks entries against.
    dataTables: dataTablesConfigSchema(),
    pricing: pricingSchema(),
  };
}

/** The schema for `.promptci/config.json`. `id` is the `$id` to carry. */
export function buildConfigSchema(id: string): JsonSchema {
  return {
    $schema: DRAFT,
    $id: id,
    title: 'PromptCI configuration',
    description:
      'Settings for `promptci scan` and the other commands, read from .promptci/config.json. ' +
      'Every key is optional: name only what you change. ' +
      'Generated from the rule registry and the lists the config loader checks against.',
    type: 'object',
    properties: configProperties(),
    additionalProperties: false,
    $defs: checkSettingShapes(),
  };
}

// ── custom-rules.json ───────────────────────────────────────────────────────

const PATTERN_TYPES = CUSTOM_RULE_TYPES.filter((type) => type !== 'requiredSection');

function customRuleSchema(): JsonSchema {
  return {
    description: 'One custom rule. Its findings have the id `custom:<id>`.',
    type: 'object',
    properties: {
      id: nonBlankString('Unique within the file. Becomes the finding id `custom:<id>`.'),
      type: {
        description:
          'forbiddenPattern flags each file that matches; absentPattern flags when no file matches; ' +
          'requiredSection flags when no file has the heading; crossFileConflict flags when the matched value differs between files.',
        type: 'string',
        enum: [...CUSTOM_RULE_TYPES],
      },
      message: nonBlankString('The finding title shown in the report.'),
      severity: severity('The severity of the finding. Default: warning.'),
      files: stringArray('Globs of repository-relative paths the rule checks. Default: every scanned instruction file.'),
      pattern: nonBlankString('A JavaScript regular expression source. Needed by every type but requiredSection.'),
      flags: { description: 'Regular expression flags for `pattern`.', type: 'string' },
      heading: nonBlankString('The section heading that must be present. Needed by requiredSection.'),
    },
    required: ['id', 'type', 'message'],
    additionalProperties: false,
    // What else a rule needs depends on its type, as in `parseCustomRules`.
    allOf: [
      {
        if: { properties: { type: { const: 'requiredSection' } }, required: ['type'] },
        then: { required: ['heading'] },
      },
      {
        if: { properties: { type: { enum: [...PATTERN_TYPES] } }, required: ['type'] },
        then: { required: ['pattern'], properties: { flags: { type: 'string', pattern: VALID_REGEX_FLAGS.source } } },
      },
    ],
  };
}

/** The schema for `.promptci/custom-rules.json`. `id` is the `$id` to carry. */
export function buildCustomRulesSchema(id: string): JsonSchema {
  return {
    $schema: DRAFT,
    $id: id,
    title: 'PromptCI custom rules',
    description:
      'Repository-specific checks, read from .promptci/custom-rules.json: an object with a `rules` array, or a bare array of rules. ' +
      'Generated from the lists the custom-rules validator checks against.',
    anyOf: [
      {
        type: 'object',
        properties: {
          $schema: SCHEMA_KEY,
          rules: { description: 'The rules, run in order.', type: 'array', items: { $ref: '#/$defs/rule' } },
        },
        required: ['rules'],
        additionalProperties: false,
      },
      { type: 'array', items: { $ref: '#/$defs/rule' } },
    ],
    $defs: { rule: customRuleSchema() },
  };
}
