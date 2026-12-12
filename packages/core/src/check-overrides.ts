/**
 * Per-check configuration (#460): turn a check off, or change the severity of
 * its findings, by rule-registry id.
 *
 * The `checks` key of `.promptci/config.json`, and `ScanInput.checks` for a core
 * API caller, is an object keyed by registry id (`RULE_REGISTRY[n].id`):
 *
 *   { "vague": "off", "dead-ref": { "severity": "high" } }
 *
 * An id that stands for several checks (`missing-context`, `ci-align`,
 * `security-pack`; see `RuleEntry.covers`) is configured as a group. Finding ids
 * do not change, so baselines and `promptci-ignore` lines keep working.
 *
 * Everything here is a pure function of its arguments: no filesystem, clock or
 * randomness. With no overrides, {@link applyCheckOverrides} returns the array
 * it was given, so a scan with no `checks` reports exactly what it did before.
 */

import { closestUniqueMatch } from './close-match.js';
import type { AgentId } from './load-model.js';
import { AGENT_IDS } from './load-model.js';
import { RULE_REGISTRY, findRule } from './rule-registry.js';
import type { RuleEntry } from './rule-registry.js';
import type { CheckOverrides, CheckSetting, IssueSeverity, PromptCiIssue, ReportChecks } from './types.js';

export const SEVERITIES: readonly IssueSeverity[] = ['info', 'warning', 'high', 'critical'];

/** The one check that is off unless asked for (`actionPinning: true`, or a severity for it in `checks`). */
const OPT_IN_CHECK_ID = 'action-pin';
/** The check the older `vagueGuidanceSeverity` key configures. */
const VAGUE_CHECK_ID = 'vague';

const RULE_IDS: ReadonlySet<string> = new Set(RULE_REGISTRY.map((rule) => rule.id));

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownIdMessage(label: string, key: string): string {
  // A finding id pasted from a report (`vague-0123456789ab`) is the likeliest slip.
  const rule = findRule(key);
  if (rule) return `${label} has an unknown check id "${key}": that is a finding id, and its check id is "${rule.id}"`;
  const close = closestUniqueMatch(key, RULE_IDS);
  return `${label} has an unknown check id "${key}"${close ? ` (did you mean "${close}"?)` : ''}`;
}

/**
 * Validate a `checks` value and return it as {@link CheckOverrides}. Strict, so a
 * typo is never silently ignored: throws an `Error` naming the key when a key is
 * not a registry id, or its value is neither `"off"` nor `{ "severity": ... }`.
 * `label` starts every message (the CLI passes `.promptci/config.json: checks`).
 */
export function parseCheckOverrides(raw: unknown, label = 'checks'): CheckOverrides {
  if (!isPlainObject(raw)) throw new Error(`${label} must be an object keyed by check id`);
  const overrides: Record<string, CheckSetting> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!RULE_IDS.has(key)) throw new Error(unknownIdMessage(label, key));
    const where = `${label}["${key}"]`;
    const shape = `"off" or { "severity": "${SEVERITIES.join('|')}" }`;
    if (value === 'off') {
      overrides[key] = 'off';
      continue;
    }
    if (!isPlainObject(value)) throw new Error(`${where} must be ${shape}`);
    for (const inner of Object.keys(value)) {
      if (inner !== 'severity') throw new Error(`${where} has an unknown key "${inner}" (allowed: severity)`);
    }
    const severity = value.severity;
    if (typeof severity !== 'string' || !(SEVERITIES as readonly string[]).includes(severity))
      throw new Error(`${where}.severity must be one of: ${SEVERITIES.join(', ')}`);
    overrides[key] = { severity: severity as IssueSeverity };
  }
  return overrides;
}

/**
 * Whether the opt-in `action-pin` check runs: `"off"` in `checks` always wins;
 * otherwise it runs when `actionPinning` is true or `checks` gives it a severity.
 */
export function isActionPinEnabled(input: { checks?: CheckOverrides; actionPinning?: boolean }): boolean {
  const setting = input.checks?.[OPT_IN_CHECK_ID];
  if (setting === 'off') return false;
  return input.actionPinning === true || setting !== undefined;
}

/**
 * Drop the findings of every check turned off, and set the severity of every
 * check given one. A finding is matched to its check by `findRule(issue.id)`; one
 * whose id no registry entry covers is left alone. Only `severity` changes: a
 * finding's id, tags (so whether it is scored) and wording stay as the check
 * wrote them. Order is kept. With no overrides the input array itself is returned.
 */
export function applyCheckOverrides(issues: PromptCiIssue[], checks: CheckOverrides | undefined): PromptCiIssue[] {
  if (checks === undefined || Object.keys(checks).length === 0) return issues;
  const out: PromptCiIssue[] = [];
  for (const issue of issues) {
    const rule = findRule(issue.id);
    const setting = rule === undefined ? undefined : checks[rule.id];
    if (setting === undefined) out.push(issue);
    else if (setting !== 'off') out.push(setting.severity === issue.severity ? issue : { ...issue, severity: setting.severity });
  }
  return out;
}

/**
 * Where one check stands for one repository:
 *
 * - `on`: it applies. Its agents are `all`, or one of them was detected, or it
 *   reported a finding in this scan. These are the applicable checks.
 * - `off`: turned off in `checks`.
 * - `off-by-default`: the opt-in check (`action-pin`), not asked for.
 * - `no-agent`: it reads one tool's files, that tool was not detected here, and
 *   it reported nothing.
 */
export type CheckState = 'on' | 'off' | 'off-by-default' | 'no-agent';

export type ResolvedCheck = {
  rule: RuleEntry;
  state: CheckState;
  /** The severity every finding of this check is given, when one is configured and the check is not `off`. */
  severity?: IssueSeverity;
  /**
   * Which config key set `severity`. `vagueGuidanceSeverity` (the older key) also
   * makes the `vague` check scored, which a `checks` severity never does.
   */
  severitySource?: 'checks' | 'vagueGuidanceSeverity';
};

export type ResolveChecksInput = {
  checks?: CheckOverrides;
  /** The older `actionPinning` key: true turns the `action-pin` check on. */
  actionPinning?: boolean;
  /** The older `vagueGuidanceSeverity` key: `warning` is reported as a severity for `vague`. */
  vagueGuidanceSeverity?: 'info' | 'warning';
  /** The agents detected for the repository (`report.checks.detectedAgents`, or `LoadModel.agents`). */
  agents: readonly AgentId[];
  /**
   * The ids of the findings the scan reported, suppressed ones included. A check
   * that reported a finding applied, whatever agents were detected: a skill's
   * checks run on a repository that has skills and no `CLAUDE.md`, where no
   * agent is detected. Leave unset to resolve from the agents alone.
   */
  findingIds?: Iterable<string>;
};

/**
 * The resolved setup: every registry entry, in registry order, with its state
 * and any severity in effect. The scan builds `report.checks` from it and
 * `promptci doctor --checks` prints it, so the two always agree.
 */
export function resolveChecks(input: ResolveChecksInput): ResolvedCheck[] {
  const checks = input.checks ?? {};
  const detected = new Set<AgentId>(input.agents);
  const reported = new Set<string>();
  for (const id of input.findingIds ?? []) {
    const rule = findRule(id);
    if (rule) reported.add(rule.id);
  }
  return RULE_REGISTRY.map((rule): ResolvedCheck => {
    const setting = checks[rule.id];
    if (setting === 'off') return { rule, state: 'off' };
    const severity: Pick<ResolvedCheck, 'severity' | 'severitySource'> =
      setting !== undefined
        ? { severity: setting.severity, severitySource: 'checks' }
        : rule.id === VAGUE_CHECK_ID && input.vagueGuidanceSeverity === 'warning'
          ? { severity: 'warning', severitySource: 'vagueGuidanceSeverity' }
          : {};
    if (rule.id === OPT_IN_CHECK_ID && !isActionPinEnabled(input)) return { rule, state: 'off-by-default', ...severity };
    const applies = rule.agents === 'all' || rule.agents.some((agent) => detected.has(agent)) || reported.has(rule.id);
    return { rule, state: applies ? 'on' : 'no-agent', ...severity };
  });
}

/** The `checks` block of a scan report, from the resolved setup. Ids are in registry order, agents in `AGENT_IDS` order. */
export function summarizeChecks(input: ResolveChecksInput): ReportChecks {
  const resolved = resolveChecks(input);
  return {
    detectedAgents: AGENT_IDS.filter((agent) => input.agents.includes(agent)),
    applicable: resolved.filter((check) => check.state === 'on').length,
    disabled: resolved.filter((check) => check.state === 'off').map((check) => check.rule.id),
    overridden: resolved.flatMap((check) =>
      check.severity === undefined
        ? []
        : [{ id: check.rule.id, severity: check.severity, defaultSeverity: check.rule.defaultSeverity }],
    ),
  };
}
