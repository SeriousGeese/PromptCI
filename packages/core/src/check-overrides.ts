/**
 * Per-check configuration (#460): turn a check off, or change the severity of
 * its findings, by rule-registry id. #491 adds a time-boxed deferral, and stops
 * a security check from being turned off or lowered.
 *
 * The `checks` key of `.promptci/config.json`, and `ScanInput.checks` for a core
 * API caller, is an object keyed by registry id (`RULE_REGISTRY[n].id`):
 *
 *   {
 *     "vague": "off",
 *     "dead-ref": { "severity": "high" },
 *     "inline-secret": { "defer": { "until": "2027-01-31", "reason": "Rotating the key, see OPS-12" } }
 *   }
 *
 * An id that stands for several checks (`missing-context`, `ci-align`,
 * `security-pack`; see `RuleEntry.covers`) is configured as a group. Finding ids
 * do not change, so baselines and `promptci-ignore` lines keep working.
 *
 * Everything here is a pure function of its arguments: no filesystem, clock or
 * randomness. A deferral is judged against a scan date the caller passes
 * (`asOf`), and the date arithmetic is integer arithmetic on the calendar: this
 * module never constructs or reads a clock value. With no overrides,
 * {@link applyCheckOverrides} returns the array it was given, so a scan with no
 * `checks` reports exactly what it did before.
 */

import { closestUniqueMatch } from './close-match.js';
import type { AgentId } from './load-model.js';
import { AGENT_IDS } from './load-model.js';
import { RULE_REGISTRY, findRule } from './rule-registry.js';
import type { RuleEntry } from './rule-registry.js';
import type { CheckDeferral, CheckOverrides, CheckSetting, IssueSeverity, PromptCiIssue, ReportChecks } from './types.js';

export const SEVERITIES: readonly IssueSeverity[] = ['info', 'warning', 'high', 'critical'];

/**
 * The checks that are off unless asked for (`RuleEntry.optIn`): a severity for one
 * in `checks` turns it on, and so does `actionPinning: true` for `action-pin`.
 *
 * - `action-pin` (#370) reads CI configuration, not the instruction files an agent loads.
 * - `dead-ref` and `ai-config-skill-dead-ref` read a path in the prose as a claim that the
 *   file is in this checkout, which the text rarely says: the path may be a run-time
 *   output, a file in another repository, a placeholder or shorthand. Four rounds of
 *   rules (#544, #564, #579, #592) took them from 27% to 42% and 7% to 17% right on the
 *   precision benchmark's train sets, while the holdout set stayed at 0 of 47 and 1 of
 *   111. They are the highest-volume findings, so a default scan leaves them out until
 *   one is about 80% right on a holdout set, the bar for scoring (#395). A pull
 *   request's broken references (`pr-broken-references.ts`) are a separate check with
 *   the change as evidence, and stay on.
 */
const OPT_IN_CHECK_IDS: ReadonlySet<string> = new Set(RULE_REGISTRY.filter((rule) => rule.optIn === true).map((rule) => rule.id));
/** The opt-in check the older `actionPinning` key also turns on. */
const ACTION_PIN_CHECK_ID = 'action-pin';
/** The check the older `vagueGuidanceSeverity` key configures. */
const VAGUE_CHECK_ID = 'vague';

const RULE_IDS: ReadonlySet<string> = new Set(RULE_REGISTRY.map((rule) => rule.id));

/**
 * Check ids that once existed and were removed. A config that still names one (most likely to
 * turn it "off") keeps working: the key is accepted and ignored, since the check reports nothing.
 * `auto-gen-header` was removed in 0.5.7: every labelled finding was wrong.
 */
export const RETIRED_CHECK_IDS: ReadonlySet<string> = new Set(['auto-gen-header']);

/** #491: the longest a deferral may run, in days after the scan date. */
export const MAX_DEFERRAL_DAYS = 90;
/** #491: from this many days before a deferral ends, the reports say how many days are left. */
export const DEFERRAL_NOTICE_DAYS = 14;

const DEFER_SHAPE = '{ "defer": { "until": "YYYY-MM-DD", "reason": "..." } }';
const DEFER_HINT = `To set it aside for a limited time, defer it: ${DEFER_SHAPE}, with "until" at most ${MAX_DEFERRAL_DAYS} days ahead`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * #491: whether a check is a security check: its registry entry lists the
 * `security` category. Such a check cannot be `"off"`, and a severity for it is
 * a floor.
 */
export function isSecurityCheck(rule: RuleEntry): boolean {
  return rule.categories.includes('security');
}

const SCAN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * The number of days from 1970-01-01 to a `YYYY-MM-DD` date in the proleptic
 * Gregorian calendar, or `undefined` when the text is not such a date
 * (`2027-02-30`, `2027-2-3`, a timestamp). Integer arithmetic only.
 */
function dayNumber(date: string): number | undefined {
  const match = SCAN_DATE_RE.exec(date);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (month < 1 || month > 12 || day < 1 || day > MONTH_DAYS[month - 1]! + (month === 2 && leap ? 1 : 0)) return undefined;
  // Count from 1 March so the leap day is the last day of the counting year.
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
  return era * 146097 + dayOfEra - 719468;
}

/** #491: whether a value is a scan date: a real calendar date written `YYYY-MM-DD`. */
export function isScanDate(value: unknown): value is string {
  return typeof value === 'string' && dayNumber(value) !== undefined;
}

function unknownIdMessage(label: string, key: string): string {
  // A finding id pasted from a report (`vague-0123456789ab`) is the likeliest slip.
  const rule = findRule(key);
  if (rule) return `${label} has an unknown check id "${key}": that is a finding id, and its check id is "${rule.id}"`;
  const close = suggestCheckId(key);
  return `${label} has an unknown check id "${key}"${close ? ` (did you mean "${close}"?)` : ''}`;
}

function parseDeferral(raw: unknown, where: string, asOf: string | undefined): CheckDeferral {
  if (!isPlainObject(raw)) throw new Error(`${where} must be { "until": "YYYY-MM-DD", "reason": "..." }`);
  for (const inner of Object.keys(raw)) {
    if (inner === 'days')
      throw new Error(`${where} has no "days" key: a committed number of days has no start date. Give "until" as an absolute date`);
    if (inner !== 'until' && inner !== 'reason') throw new Error(`${where} has an unknown key "${inner}" (allowed: until, reason)`);
  }
  const { until, reason } = raw;
  if (!isScanDate(until)) throw new Error(`${where}.until must be a calendar date written YYYY-MM-DD (UTC)`);
  if (typeof reason !== 'string' || reason.trim() === '')
    throw new Error(`${where}.reason is required: say in a few words why the check is deferred`);
  if (asOf !== undefined) {
    const ahead = dayNumber(until)! - dayNumber(asOf)!;
    if (ahead > MAX_DEFERRAL_DAYS)
      throw new Error(
        `${where}.until "${until}" is ${ahead} days after the scan date ${asOf}: a deferral can run at most ${MAX_DEFERRAL_DAYS} days. ` +
          'Use a nearer date, and renew it by editing the date when it ends',
      );
  }
  return { until, reason };
}

/**
 * #493: the number of days from one `YYYY-MM-DD` date to another (`until` minus
 * `asOf`: 0 on the same day, negative when `until` is the earlier), or
 * `undefined` when either is not a real calendar date. The inline
 * `promptci-ignore` end date is judged with this, so it and a `defer` share one
 * calendar.
 */
export function daysUntil(until: string, asOf: string): number | undefined {
  const end = dayNumber(until);
  const start = dayNumber(asOf);
  return end === undefined || start === undefined ? undefined : end - start;
}

/** The check id for a finding id, or a close registry id for a likely typo. */
export function suggestCheckId(input: string): string | undefined {
  const rule = findRule(input);
  if (rule) return rule.id;
  const close = closestUniqueMatch(input, RULE_IDS);
  if (close) return close;
  const base = input.includes(':') ? input.slice(0, input.indexOf(':')) : input.replace(/-[0-9a-f]{12}$/i, '');
  return base === input ? undefined : closestUniqueMatch(base, RULE_IDS);
}

/**
 * Validate a `checks` value and return it as {@link CheckOverrides}. Strict, so a
 * typo is never silently ignored: throws an `Error` naming the key when a key is
 * not a registry id, or its value is not `"off"`, `{ "severity": ... }`,
 * `{ "defer": ... }` or both of the last two. `label` starts every message (the
 * CLI passes `.promptci/config.json: checks`).
 *
 * #491: a security check ({@link isSecurityCheck}) rejects `"off"` and a severity
 * below its fixed registry default. A `defer` needs a real `until` date and a
 * non-blank `reason`. With `asOf` (the scan date), an `until` more than
 * {@link MAX_DEFERRAL_DAYS} days after it is rejected too; without it that one
 * rule is not checked, since there is no date to measure from. An `until`
 * before `asOf` is not an error: the deferral has lapsed.
 */
export function parseCheckOverrides(raw: unknown, label = 'checks', asOf?: string): CheckOverrides {
  if (!isPlainObject(raw)) throw new Error(`${label} must be an object keyed by check id`);
  if (asOf !== undefined && !isScanDate(asOf)) throw new Error(`asOf must be a calendar date written YYYY-MM-DD (UTC), not ${JSON.stringify(asOf)}`);
  const overrides: Record<string, CheckSetting> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (RETIRED_CHECK_IDS.has(key)) continue;
    if (!RULE_IDS.has(key)) throw new Error(unknownIdMessage(label, key));
    const rule = RULE_REGISTRY.find((entry) => entry.id === key)!;
    const security = isSecurityCheck(rule);
    const where = `${label}["${key}"]`;
    const shape = `${security ? '' : '"off", '}{ "severity": "${SEVERITIES.join('|')}" } or ${DEFER_SHAPE}`;
    if (value === 'off') {
      if (security) {
        const optIn = OPT_IN_CHECK_IDS.has(key) ? ' It is off unless asked for, so removing this key leaves it off.' : '';
        throw new Error(`${where} cannot be "off": "${key}" is a security check.${optIn} ${DEFER_HINT}`);
      }
      overrides[key] = 'off';
      continue;
    }
    if (!isPlainObject(value)) throw new Error(`${where} must be ${shape}`);
    for (const inner of Object.keys(value)) {
      if (inner !== 'severity' && inner !== 'defer')
        throw new Error(`${where} has an unknown key "${inner}" (allowed: severity, defer)`);
    }
    const defer = 'defer' in value ? parseDeferral(value.defer, `${where}.defer`, asOf) : undefined;
    const severity = value.severity;
    if (severity === undefined && defer !== undefined) {
      overrides[key] = { defer };
      continue;
    }
    if (typeof severity !== 'string' || !(SEVERITIES as readonly string[]).includes(severity))
      throw new Error(`${where}.severity must be one of: ${SEVERITIES.join(', ')}`);
    const fixed = rule.defaultSeverity;
    if (security && fixed !== 'varies' && SEVERITIES.indexOf(severity as IssueSeverity) < SEVERITIES.indexOf(fixed))
      throw new Error(
        `${where}.severity "${severity}" is lower than the default "${fixed}": "${key}" is a security check, ` +
          `and its severity can be raised but not lowered. ${DEFER_HINT}`,
      );
    overrides[key] = { severity: severity as IssueSeverity, ...(defer ? { defer } : {}) };
  }
  return overrides;
}

/**
 * Whether the opt-in `action-pin` check runs: when `actionPinning` is true or
 * `checks` gives it a severity. A `defer` alone does not turn it on. (`"off"`
 * still wins here for a caller that skips {@link parseCheckOverrides}, which has
 * rejected it for this security check since #491.)
 */
export function isActionPinEnabled(input: { checks?: CheckOverrides; actionPinning?: boolean }): boolean {
  return isOptInEnabled(ACTION_PIN_CHECK_ID, input);
}

/**
 * Whether an opt-in check (`RuleEntry.optIn`) runs: when `checks` gives it a
 * severity, or, for `action-pin`, when `actionPinning` is true. A `defer` alone
 * does not turn one on, and `"off"` wins. A check that is not opt-in is always
 * on as far as this function goes (`"off"` in `checks` is applied elsewhere).
 */
export function isOptInEnabled(checkId: string, input: { checks?: CheckOverrides; actionPinning?: boolean }): boolean {
  if (!OPT_IN_CHECK_IDS.has(checkId)) return true;
  const setting = input.checks?.[checkId];
  if (setting === 'off') return false;
  return setting?.severity !== undefined || (checkId === ACTION_PIN_CHECK_ID && input.actionPinning === true);
}

/**
 * The registry ids whose findings a scan with this configuration does not report:
 * each check `checks` turns `"off"`, and each opt-in check not asked for. A
 * detector whose every check is in it can skip its work.
 */
export function unreportedChecks(input: { checks?: CheckOverrides; actionPinning?: boolean }): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [id, setting] of Object.entries(input.checks ?? {})) if (setting === 'off') ids.add(id);
  for (const id of OPT_IN_CHECK_IDS) if (!isOptInEnabled(id, input)) ids.add(id);
  return ids;
}

/**
 * Drop the findings of the opt-in checks not asked for (see
 * {@link isOptInEnabled}). Order is kept, and the input array itself is returned
 * when nothing is dropped.
 */
export function dropUnrequestedOptInFindings(
  issues: PromptCiIssue[],
  input: { checks?: CheckOverrides; actionPinning?: boolean },
): PromptCiIssue[] {
  const off = [...OPT_IN_CHECK_IDS].filter((id) => !isOptInEnabled(id, input));
  if (off.length === 0) return issues;
  const kept = issues.filter((issue) => {
    const rule = findRule(issue.id);
    return rule === undefined || !off.includes(rule.id);
  });
  return kept.length === issues.length ? issues : kept;
}

/**
 * Drop the findings of every check turned off, and set the severity of every
 * check given one. A finding is matched to its check by `findRule(issue.id)`; one
 * whose id no registry entry covers is left alone. Only `severity` changes: a
 * finding's id, tags (so whether it is scored) and wording stay as the check
 * wrote them. Order is kept. With no overrides the input array itself is returned.
 *
 * #491: for a security check the severity is a floor: a finding is reported at
 * the higher of the configured severity and the one the check computed, so a
 * setting can raise a finding and never lower it. Deferrals are not applied
 * here; see {@link splitDeferredFindings}.
 */
export function applyCheckOverrides(issues: PromptCiIssue[], checks: CheckOverrides | undefined): PromptCiIssue[] {
  if (checks === undefined || Object.keys(checks).length === 0) return issues;
  const out: PromptCiIssue[] = [];
  for (const issue of issues) {
    const rule = findRule(issue.id);
    const setting = rule === undefined ? undefined : checks[rule.id];
    if (setting === 'off') continue;
    const configured = setting?.severity;
    const severity =
      configured === undefined || (isSecurityCheck(rule!) && SEVERITIES.indexOf(configured) < SEVERITIES.indexOf(issue.severity))
        ? issue.severity
        : configured;
    out.push(severity === issue.severity ? issue : { ...issue, severity });
  }
  return out;
}

/** #491: one deferral judged against a scan date. */
export type DeferralState = CheckDeferral & {
  /** `until` minus the scan date, in days: 0 on the last day the deferral holds, negative once it has lapsed. */
  daysLeft: number;
  /** Whether the deferral holds on the scan date (`daysLeft >= 0`). */
  active: boolean;
};

/** #491: whether any check in `checks` is deferred, so the scan needs a date. */
export function hasDeferral(checks: CheckOverrides | undefined): boolean {
  return Object.values(checks ?? {}).some((setting) => setting !== 'off' && setting.defer !== undefined);
}

/** The scan date as a day number, or an `Error` saying what is missing. Only called when a check is deferred. */
function scanDay(checks: CheckOverrides, asOf: string | undefined): number {
  const day = asOf === undefined ? undefined : dayNumber(asOf);
  if (day !== undefined) return day;
  const id = Object.keys(checks).find((key) => checks[key] !== 'off' && (checks[key] as Exclude<CheckSetting, 'off'>).defer !== undefined);
  throw new Error(
    asOf === undefined
      ? `checks["${id}"] has a "defer", so the scan needs its date: pass asOf as a YYYY-MM-DD UTC date. ` +
        'PromptCI core does not read the clock, so that the same input always gives the same report'
      : `asOf must be a calendar date written YYYY-MM-DD (UTC), not ${JSON.stringify(asOf)}`,
  );
}

function deferralState(setting: CheckSetting | undefined, today: number): DeferralState | undefined {
  if (setting === undefined || setting === 'off' || setting.defer === undefined) return undefined;
  const daysLeft = dayNumber(setting.defer.until)! - today;
  return { until: setting.defer.until, reason: setting.defer.reason, daysLeft, active: daysLeft >= 0 };
}

/**
 * #491: take the findings of every check whose deferral holds on `asOf` out of a
 * list. `issues` is what is left, in order, and `deferred` is what was taken, in
 * order. A lapsed deferral takes nothing. With no deferral configured the input
 * array itself is returned and `asOf` is not needed; with one, a missing or
 * malformed `asOf` throws.
 */
export function splitDeferredFindings(
  issues: PromptCiIssue[],
  checks: CheckOverrides | undefined,
  asOf: string | undefined,
): { issues: PromptCiIssue[]; deferred: PromptCiIssue[] } {
  if (checks === undefined || !hasDeferral(checks)) return { issues, deferred: [] };
  const today = scanDay(checks, asOf);
  const kept: PromptCiIssue[] = [];
  const deferred: PromptCiIssue[] = [];
  for (const issue of issues) {
    const rule = findRule(issue.id);
    const state = rule === undefined ? undefined : deferralState(checks[rule.id], today);
    (state?.active ? deferred : kept).push(issue);
  }
  return deferred.length === 0 ? { issues, deferred } : { issues: kept, deferred };
}

/**
 * Where one check stands for one repository:
 *
 * - `on`: it applies. Its agents are `all`, or one of them was detected, or it
 *   reported a finding in this scan. These are the applicable checks.
 * - `off`: turned off in `checks`.
 * - `off-by-default`: an opt-in check (`RuleEntry.optIn`: `action-pin`, `dead-ref`,
 *   `ai-config-skill-dead-ref`), not asked for.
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
  /** #491: the check's deferral, judged against the scan date, when `checks` defers it. Lapsed ones are included, with `active: false`. */
  deferral?: DeferralState;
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
   * agent is detected. Include the deferred ones (`report.checks.deferred`).
   * Leave unset to resolve from the agents alone.
   */
  findingIds?: Iterable<string>;
  /** #491: the scan date (`YYYY-MM-DD`, UTC) deferrals are judged against. Required when `checks` defers a check. */
  asOf?: string;
  /** #491: the findings the deferrals set aside (see {@link splitDeferredFindings}), for {@link summarizeChecks} to list. */
  deferredFindings?: readonly PromptCiIssue[];
};

/**
 * The resolved setup: every registry entry, in registry order, with its state
 * and any severity in effect. The scan builds `report.checks` from it and
 * `promptci doctor --checks` prints it, so the two always agree.
 */
export function resolveChecks(input: ResolveChecksInput): ResolvedCheck[] {
  const checks = input.checks ?? {};
  const today = hasDeferral(checks) ? scanDay(checks, input.asOf) : undefined;
  const detected = new Set<AgentId>(input.agents);
  const reported = new Set<string>();
  for (const id of input.findingIds ?? []) {
    const rule = findRule(id);
    if (rule) reported.add(rule.id);
  }
  return RULE_REGISTRY.map((rule): ResolvedCheck => {
    const setting = checks[rule.id];
    if (setting === 'off') return { rule, state: 'off' };
    const deferral = today === undefined ? undefined : deferralState(setting, today);
    const extras: Pick<ResolvedCheck, 'severity' | 'severitySource' | 'deferral'> = {
      ...(setting?.severity !== undefined
        ? { severity: setting.severity, severitySource: 'checks' }
        : rule.id === VAGUE_CHECK_ID && input.vagueGuidanceSeverity === 'warning'
          ? { severity: 'warning', severitySource: 'vagueGuidanceSeverity' }
          : {}),
      ...(deferral ? { deferral } : {}),
    };
    if (!isOptInEnabled(rule.id, input)) return { rule, state: 'off-by-default', ...extras };
    const applies = rule.agents === 'all' || rule.agents.some((agent) => detected.has(agent)) || reported.has(rule.id);
    return { rule, state: applies ? 'on' : 'no-agent', ...extras };
  });
}

/**
 * The `checks` block of a scan report, from the resolved setup. Ids are in
 * registry order, agents in `AGENT_IDS` order. `asOf`, `deferred` and `lapsed`
 * (#491) are set only when `checks` defers a check.
 */
export function summarizeChecks(input: ResolveChecksInput): ReportChecks {
  const resolved = resolveChecks(input);
  const deferrals = resolved.filter((check) => check.deferral !== undefined);
  const active = deferrals.filter((check) => check.deferral!.active);
  const lapsed = deferrals.filter((check) => !check.deferral!.active);
  return {
    detectedAgents: AGENT_IDS.filter((agent) => input.agents.includes(agent)),
    applicable: resolved.filter((check) => check.state === 'on').length,
    disabled: resolved.filter((check) => check.state === 'off').map((check) => check.rule.id),
    overridden: resolved.flatMap((check) =>
      check.severity === undefined
        ? []
        : [{ id: check.rule.id, severity: check.severity, defaultSeverity: check.rule.defaultSeverity }],
    ),
    ...(deferrals.length > 0 ? { asOf: input.asOf } : {}),
    ...(active.length > 0
      ? {
          deferred: active.map((check) => ({
            id: check.rule.id,
            until: check.deferral!.until,
            reason: check.deferral!.reason,
            daysLeft: check.deferral!.daysLeft,
            findings: (input.deferredFindings ?? []).filter((issue) => findRule(issue.id)?.id === check.rule.id),
          })),
        }
      : {}),
    ...(lapsed.length > 0
      ? { lapsed: lapsed.map((check) => ({ id: check.rule.id, until: check.deferral!.until, reason: check.deferral!.reason })) }
      : {}),
  };
}

/** `3 days left`, `1 day left`, or `ends today`. */
export function formatDaysLeft(daysLeft: number): string {
  return daysLeft <= 0 ? 'ends today' : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`;
}

/**
 * #491: what a reader should be told about the deferrals in a report, one plain
 * sentence each, in registry order: every lapsed deferral, then every deferral
 * within {@link DEFERRAL_NOTICE_DAYS} days of its end. The Markdown report and
 * the CLI summary both print these. Empty when there is nothing to say.
 */
export function deferralNotes(checks: ReportChecks | undefined): string[] {
  const notes: string[] = [];
  for (const entry of checks?.lapsed ?? [])
    notes.push(`deferral of ${entry.id} lapsed on ${entry.until}: its findings are reported and gated on again`);
  for (const entry of checks?.deferred ?? []) {
    if (entry.daysLeft <= DEFERRAL_NOTICE_DAYS)
      notes.push(`deferral of ${entry.id} ends on ${entry.until} (${formatDaysLeft(entry.daysLeft)})`);
  }
  return notes;
}
