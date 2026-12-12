/**
 * #491: a security check cannot be turned off or lowered; any check can be
 * deferred until a date at most 90 days after the scan date. The scan date is an
 * input (`asOf`), so the same files and the same date give the same report, and
 * core never reads the clock.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFERRAL_NOTICE_DAYS,
  MAX_DEFERRAL_DAYS,
  applyCheckOverrides,
  deferralNotes,
  hasDeferral,
  isActionPinEnabled,
  isScanDate,
  isSecurityCheck,
  parseCheckOverrides,
  resolveChecks,
  splitDeferredFindings,
  summarizeChecks,
} from '../src/check-overrides.js';
import { scan } from '../src/scan.js';
import { createBaseline } from '../src/baseline.js';
import { computeHealthScore } from '../src/health-score.js';
import { generateJsonReport, generateMarkdownReport } from '../src/report.js';
import { generateSarifReport } from '../src/sarif.js';
import { RULE_REGISTRY, findRule } from '../src/rule-registry.js';
import type { CheckOverrides, PromptCiIssue, ScanReport } from '../src/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(HERE, '../../../examples');
const DEFERRED = path.join(EXAMPLES, 'fixture-security-defer');
const LAPSED = path.join(EXAMPLES, 'fixture-security-defer-lapsed');
const CLEAN = path.join(EXAMPLES, 'fixture-security-defer-clean');

const BYPASS = 'agent-permissions-claude-bypass-mode';
const checksOf = (fixture: string): CheckOverrides =>
  (JSON.parse(fs.readFileSync(path.join(fixture, '.promptci', 'config.json'), 'utf-8')) as { checks: CheckOverrides }).checks;
const DEFERRED_CHECKS = checksOf(DEFERRED); // until 2027-03-01
const LAPSED_CHECKS = checksOf(LAPSED); // until 2026-06-30

const ruleIdOf = (issue: PromptCiIssue) => findRule(issue.id)?.id;
const withRule = (report: ScanReport, id: string) => report.issues.filter((issue) => ruleIdOf(issue) === id);
const defer = (until: string, reason = 'Tracked in OPS-12') => ({ defer: { until, reason } });

function issue(id: string, severity: PromptCiIssue['severity']): PromptCiIssue {
  return { id, severity, category: 'security', title: 't', summary: 's', filePaths: [], locations: [], evidence: [], recommendation: 'r', confidence: 1 };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('security checks are the registry entries in the security category', () => {
  it('names them', () => {
    const security = RULE_REGISTRY.filter(isSecurityCheck).map((rule) => rule.id);
    expect(security).toContain('inline-secret');
    expect(security).toContain('security-pack');
    expect(security).toContain('action-pin');
    expect(security).toContain(BYPASS);
    expect(security).toContain('skill-supply-chain-remote-exec');
    // A check that sits in the security-pack detector under another category is not one.
    expect(security).not.toContain('security-pack-unignored-dirs');
    expect(security).not.toContain('skill-supply-chain-missing-script');
    expect(security).not.toContain('vague');
  });
});

describe('parseCheckOverrides: a security check cannot be turned off or lowered', () => {
  it.each(RULE_REGISTRY.filter(isSecurityCheck).map((rule) => rule.id))('%s rejects "off", naming the key and pointing to defer', (id) => {
    expect(() => parseCheckOverrides({ [id]: 'off' }, '.promptci/config.json: checks')).toThrow(
      new RegExp(`^\\.promptci/config\\.json: checks\\["${id}"\\] cannot be "off": "${id}" is a security check\\..* defer it: \\{ "defer": \\{ "until": "YYYY-MM-DD", "reason": "\\.\\.\\." \\} \\}, with "until" at most 90 days ahead$`),
    );
  });

  it('rejects a severity below a fixed default, naming the key and pointing to defer', () => {
    expect(() => parseCheckOverrides({ 'inline-secret': { severity: 'warning' } })).toThrow(
      /^checks\["inline-secret"\]\.severity "warning" is lower than the default "high": "inline-secret" is a security check, and its severity can be raised but not lowered\. To set it aside for a limited time, defer it: \{ "defer": /,
    );
    expect(() => parseCheckOverrides({ [BYPASS]: { severity: 'info' } })).toThrow(`checks["${BYPASS}"].severity "info" is lower than the default "warning"`);
    // Lowering is rejected with a defer beside it too.
    expect(() => parseCheckOverrides({ [BYPASS]: { severity: 'info', ...defer('2027-01-31') } })).toThrow('is lower than the default');
  });

  it('accepts the default and anything above it', () => {
    for (const severity of ['high', 'critical'] as const) {
      expect(parseCheckOverrides({ 'inline-secret': { severity } })).toEqual({ 'inline-secret': { severity } });
    }
    expect(parseCheckOverrides({ 'action-pin': { severity: 'info' } })).toEqual({ 'action-pin': { severity: 'info' } });
  });

  it('accepts any severity for a check whose default varies: it is a floor, so it lowers nothing', () => {
    expect(parseCheckOverrides({ 'security-pack': { severity: 'info' } })).toEqual({ 'security-pack': { severity: 'info' } });
  });

  it('leaves a non-security check as it was: "off" and a lower severity are fine', () => {
    const raw = { stale: { severity: 'info' }, 'dead-ref': 'off' };
    expect(parseCheckOverrides(raw)).toEqual(raw);
  });

  it('says what a security check accepts when the value is malformed', () => {
    expect(() => parseCheckOverrides({ 'inline-secret': true })).toThrow(
      /^checks\["inline-secret"\] must be \{ "severity": "info\|warning\|high\|critical" \} or \{ "defer": /,
    );
  });
});

describe('parseCheckOverrides: defer', () => {
  it('accepts a deferral, alone or with a severity, on a security check and on any other', () => {
    const raw = {
      'inline-secret': defer('2027-01-31'),
      vague: defer('2027-02-01', 'Rewriting the style section'),
      'security-pack': { severity: 'high', ...defer('2027-01-20') },
    };
    expect(parseCheckOverrides(raw)).toEqual(raw);
    expect(parseCheckOverrides(raw, 'checks', '2027-01-15')).toEqual(raw);
    expect(hasDeferral(parseCheckOverrides(raw))).toBe(true);
    expect(hasDeferral({ vague: 'off', stale: { severity: 'info' } })).toBe(false);
    expect(hasDeferral(undefined)).toBe(false);
  });

  it.each([
    ['a missing reason', { until: '2027-01-31' }, /^checks\["inline-secret"\]\.defer\.reason is required: /],
    ['an empty reason', { until: '2027-01-31', reason: '' }, /^checks\["inline-secret"\]\.defer\.reason is required: /],
    ['a blank reason', { until: '2027-01-31', reason: '  \t' }, /^checks\["inline-secret"\]\.defer\.reason is required: /],
    ['a reason that is not text', { until: '2027-01-31', reason: 7 }, /^checks\["inline-secret"\]\.defer\.reason is required: /],
    ['a missing date', { reason: 'r' }, /^checks\["inline-secret"\]\.defer\.until must be a calendar date written YYYY-MM-DD \(UTC\)$/],
    ['a date with no leading zeros', { until: '2027-1-31', reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['a timestamp', { until: '2027-01-31T00:00:00Z', reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['a day that does not exist', { until: '2027-02-30', reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['29 February in a common year', { until: '2027-02-29', reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['month 13', { until: '2027-13-01', reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['a number', { until: 20270131, reason: 'r' }, /\.defer\.until must be a calendar date/],
    ['days in place of a date', { days: 30, reason: 'r' }, /^checks\["inline-secret"\]\.defer has no "days" key: .* Give "until" as an absolute date$/],
    ['an unknown key', { until: '2027-01-31', reason: 'r', owner: 'me' }, /^checks\["inline-secret"\]\.defer has an unknown key "owner" \(allowed: until, reason\)$/],
    ['a string', '2027-01-31', /^checks\["inline-secret"\]\.defer must be \{ "until": "YYYY-MM-DD", "reason": "\.\.\." \}$/],
  ])('rejects %s with an error naming the key', (_label, value, message) => {
    expect(() => parseCheckOverrides({ 'inline-secret': { defer: value } })).toThrow(message);
    // The same rules hold for a check that is not a security check.
    expect(() => parseCheckOverrides({ vague: { defer: value } })).toThrow();
  });

  it('accepts 29 February in a leap year', () => {
    expect(isScanDate('2028-02-29')).toBe(true);
    expect(isScanDate('2100-02-29')).toBe(false);
    expect(isScanDate('2000-02-29')).toBe(true);
    expect(isScanDate(undefined)).toBe(false);
  });

  it('with a scan date, allows until up to 90 days ahead and rejects one day more', () => {
    expect(MAX_DEFERRAL_DAYS).toBe(90);
    // 2027-01-15 + 90 days = 2027-04-15.
    expect(() => parseCheckOverrides({ 'inline-secret': defer('2027-04-15') }, 'checks', '2027-01-15')).not.toThrow();
    expect(() => parseCheckOverrides({ 'inline-secret': defer('2027-04-16') }, '.promptci/config.json: checks', '2027-01-15')).toThrow(
      '.promptci/config.json: checks["inline-secret"].defer.until "2027-04-16" is 91 days after the scan date 2027-01-15: a deferral can run at most 90 days.',
    );
    // Across a leap day and a year boundary: 2027-12-01 + 90 days = 2028-02-29.
    expect(() => parseCheckOverrides({ vague: defer('2028-02-29') }, 'checks', '2027-12-01')).not.toThrow();
    expect(() => parseCheckOverrides({ vague: defer('2028-03-01') }, 'checks', '2027-12-01')).toThrow('is 91 days after the scan date');
  });

  it('does not reject a date that has passed: the deferral has lapsed', () => {
    expect(() => parseCheckOverrides({ 'inline-secret': defer('2020-01-01') }, 'checks', '2027-01-15')).not.toThrow();
  });

  it('rejects a malformed scan date', () => {
    expect(() => parseCheckOverrides({}, 'checks', 'today')).toThrow('asOf must be a calendar date written YYYY-MM-DD (UTC), not "today"');
  });
});

describe('a severity for a security check is a floor', () => {
  const issues = [
    issue('security-pack-0123456789ab', 'info'),
    issue('security-pack-0123456789ac', 'high'),
    { ...issue('dead-ref-0123456789ab', 'high'), category: 'structure' as const },
  ];

  it('raises a finding below it and leaves one above it alone', () => {
    const out = applyCheckOverrides(issues, { 'security-pack': { severity: 'warning' } });
    expect(out.map((i) => i.severity)).toEqual(['warning', 'high', 'high']);
    expect(out[1]).toBe(issues[1]);
  });

  it('sets the severity outright for a check that is not a security check', () => {
    expect(applyCheckOverrides(issues, { 'dead-ref': { severity: 'info' } }).map((i) => i.severity)).toEqual(['info', 'high', 'info']);
  });

  it('leaves the findings of a check that is only deferred as they are', () => {
    expect(applyCheckOverrides(issues, { 'security-pack': defer('2027-01-31') })).toEqual(issues);
  });
});

describe('splitDeferredFindings and resolveChecks', () => {
  const issues = [issue('inline-secret-0123456789ab', 'high'), issue('security-pack-0123456789ab', 'info'), issue('not-in-the-registry', 'info')];
  const checks: CheckOverrides = { 'inline-secret': defer('2027-01-31') };

  it('takes the findings of a deferred check out while the deferral holds, its last day included', () => {
    for (const asOf of ['2026-12-01', '2027-01-30', '2027-01-31']) {
      const split = splitDeferredFindings(issues, checks, asOf);
      expect(split.deferred.map((i) => i.id)).toEqual(['inline-secret-0123456789ab']);
      expect(split.issues.map((i) => i.id)).toEqual(['security-pack-0123456789ab', 'not-in-the-registry']);
    }
  });

  it('takes nothing once until has passed, and returns the array it was given', () => {
    expect(splitDeferredFindings(issues, checks, '2027-02-01')).toEqual({ issues, deferred: [] });
    expect(splitDeferredFindings(issues, checks, '2027-02-01').issues).toBe(issues);
    expect(splitDeferredFindings(issues, { vague: 'off' }, undefined).issues).toBe(issues);
    expect(splitDeferredFindings(issues, undefined, undefined).issues).toBe(issues);
  });

  it('needs the scan date when a check is deferred, and says so', () => {
    expect(() => splitDeferredFindings(issues, checks, undefined)).toThrow(
      'checks["inline-secret"] has a "defer", so the scan needs its date: pass asOf as a YYYY-MM-DD UTC date.',
    );
    expect(() => resolveChecks({ agents: [], checks })).toThrow('pass asOf as a YYYY-MM-DD UTC date');
    expect(() => splitDeferredFindings(issues, checks, '15/01/2027')).toThrow('asOf must be a calendar date written YYYY-MM-DD (UTC), not "15/01/2027"');
  });

  it('resolves a deferral with its days left, and marks a lapsed one', () => {
    const at = (asOf: string) => resolveChecks({ agents: [], checks, asOf }).find((check) => check.rule.id === 'inline-secret')!;
    expect(at('2027-01-15')).toMatchObject({ state: 'on', deferral: { until: '2027-01-31', reason: 'Tracked in OPS-12', daysLeft: 16, active: true } });
    expect(at('2027-01-31').deferral).toMatchObject({ daysLeft: 0, active: true });
    expect(at('2027-02-01').deferral).toMatchObject({ daysLeft: -1, active: false });
    expect(at('2028-01-31').deferral).toMatchObject({ daysLeft: -365, active: false });
    expect(resolveChecks({ agents: [], asOf: '2027-01-15' }).every((check) => check.deferral === undefined)).toBe(true);
  });

  it('summarizes deferred and lapsed checks in registry order, with the date used', () => {
    const summary = summarizeChecks({
      agents: [],
      asOf: '2027-01-15',
      checks: { vague: defer('2027-01-10', 'Old'), 'inline-secret': defer('2027-01-31'), 'security-pack': defer('2027-02-01', 'Later') },
      deferredFindings: issues,
    });
    expect(summary.asOf).toBe('2027-01-15');
    expect(summary.deferred).toEqual([
      { id: 'security-pack', until: '2027-02-01', reason: 'Later', daysLeft: 17, findings: [issues[1]] },
      { id: 'inline-secret', until: '2027-01-31', reason: 'Tracked in OPS-12', daysLeft: 16, findings: [issues[0]] },
    ]);
    expect(summary.lapsed).toEqual([{ id: 'vague', until: '2027-01-10', reason: 'Old' }]);
    // A deferred check still applies, and is neither disabled nor overridden.
    expect(summary.disabled).toEqual([]);
    expect(summary.overridden).toEqual([]);
    expect(summary.applicable).toBe(summarizeChecks({ agents: [] }).applicable);
  });

  it('adds nothing to the block when no check is deferred', () => {
    const summary = summarizeChecks({ agents: [], asOf: '2027-01-15', checks: { vague: 'off' } });
    expect(Object.keys(summary)).toEqual(['detectedAgents', 'applicable', 'disabled', 'overridden']);
  });

  it('a deferral alone does not turn the opt-in action-pin check on', () => {
    expect(isActionPinEnabled({ checks: { 'action-pin': defer('2027-01-31') } })).toBe(false);
    expect(isActionPinEnabled({ checks: { 'action-pin': { severity: 'info', ...defer('2027-01-31') } } })).toBe(true);
    const row = resolveChecks({ agents: [], asOf: '2027-01-15', checks: { 'action-pin': defer('2027-01-31') } }).find((c) => c.rule.id === 'action-pin')!;
    expect(row.state).toBe('off-by-default');
  });
});

describe('deferralNotes', () => {
  it('reports each lapsed deferral, and the days left in the last 14 days', () => {
    expect(DEFERRAL_NOTICE_DAYS).toBe(14);
    const at = (asOf: string) =>
      deferralNotes(summarizeChecks({ agents: [], asOf, checks: { 'inline-secret': defer('2027-01-31'), vague: defer('2027-01-10') } }));
    // 21 and 42 days left: nothing to say yet.
    expect(at('2026-12-20')).toEqual([]);
    // vague (5 days) is in the notice window; inline-secret (26 days) is not.
    expect(at('2027-01-05')).toEqual(['deferral of vague ends on 2027-01-10 (5 days left)']);
    expect(at('2027-01-17')).toEqual([
      'deferral of vague lapsed on 2027-01-10: its findings are reported and gated on again',
      'deferral of inline-secret ends on 2027-01-31 (14 days left)',
    ]);
    expect(at('2027-01-16')).toEqual(['deferral of vague lapsed on 2027-01-10: its findings are reported and gated on again']);
    expect(at('2027-01-30')[1]).toBe('deferral of inline-secret ends on 2027-01-31 (1 day left)');
    expect(at('2027-01-31')[1]).toBe('deferral of inline-secret ends on 2027-01-31 (ends today)');
    expect(deferralNotes(undefined)).toEqual([]);
  });
});

describe('scan with a deferral (examples/fixture-security-defer*)', () => {
  it('the clean twin reports the security finding, and it costs score', async () => {
    const clean = await scan({ repoPath: CLEAN });
    expect(withRule(clean, BYPASS).map((i) => i.severity)).toEqual(['warning']);
    expect(clean.healthScore).toBeLessThan(100);
    expect(Object.keys(clean.checks!)).toEqual(['detectedAgents', 'applicable', 'disabled', 'overridden']);
  });

  it('a deferral that holds keeps the findings out of the score, top fixes and baseline, and lists them', async () => {
    const clean = await scan({ repoPath: CLEAN });
    const report = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-01-15' });
    expect(withRule(report, BYPASS)).toEqual([]);
    const title = withRule(clean, BYPASS)[0]!.title;
    expect(report.topFixes.some((fix) => fix.title === title)).toBe(false);
    expect(report.healthScore).toBe(computeHealthScore(report.issues));
    expect(report.healthScore).toBeGreaterThan(clean.healthScore);
    // Not silently dropped: listed with the date and the reason.
    expect(report.checks!.asOf).toBe('2027-01-15');
    expect(report.checks!.deferred).toHaveLength(1);
    const entry = report.checks!.deferred![0]!;
    expect(entry).toMatchObject({ id: BYPASS, until: '2027-03-01', reason: DEFERRED_CHECKS[BYPASS] === 'off' ? '' : DEFERRED_CHECKS[BYPASS]!.defer!.reason, daysLeft: 45 });
    expect(entry.findings.map((i) => [ruleIdOf(i), i.severity])).toEqual([[BYPASS, 'warning']]);
    expect(report.checks!.lapsed).toBeUndefined();
    // Every other finding is what the clean twin reports.
    expect(report.issues.map((i) => i.id)).toEqual(clean.issues.filter((i) => ruleIdOf(i) !== BYPASS).map((i) => i.id));
    // A baseline written now does not hold the deferred finding, so it is new when the deferral ends.
    const baseline = createBaseline(report.issues, DEFERRED);
    const held = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-03-01', baseline });
    expect(held.newIssues).toEqual([]);
    const after = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-03-02', baseline });
    expect(after.newIssues!.map(ruleIdOf)).toEqual([BYPASS]);
  });

  it('the same config after until reports the findings normally and notes the lapse', async () => {
    const clean = await scan({ repoPath: CLEAN });
    const report = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-03-02' });
    expect(withRule(report, BYPASS).map((i) => i.severity)).toEqual(['warning']);
    expect(report.healthScore).toBe(clean.healthScore);
    expect(report.checks).toMatchObject({ asOf: '2027-03-02', lapsed: [{ id: BYPASS, until: '2027-03-01' }] });
    expect(report.checks!.deferred).toBeUndefined();
    expect(deferralNotes(report.checks)).toEqual([`deferral of ${BYPASS} lapsed on 2027-03-01: its findings are reported and gated on again`]);
    expect(generateMarkdownReport(report)).toContain(`> **Note:** deferral of ${BYPASS} lapsed on 2027-03-01: its findings are reported and gated on again.`);
  });

  it('the lapsed fixture reports its findings at full severity', async () => {
    const report = await scan({ repoPath: LAPSED, checks: LAPSED_CHECKS, asOf: '2026-12-12' });
    expect(withRule(report, BYPASS).map((i) => i.severity)).toEqual(['warning']);
    expect(report.checks!.lapsed).toEqual([{ id: BYPASS, until: '2026-06-30', reason: expect.stringContaining('spring platform release') }]);
    expect(report.checks!.deferred).toBeUndefined();
    // On its last day it still held.
    const lastDay = await scan({ repoPath: LAPSED, checks: LAPSED_CHECKS, asOf: '2026-06-30' });
    expect(withRule(lastDay, BYPASS)).toEqual([]);
    expect(lastDay.checks!.deferred![0]).toMatchObject({ daysLeft: 0 });
  });

  it('a severity beside a defer applies once the deferral has lapsed', async () => {
    const checks: CheckOverrides = { [BYPASS]: { severity: 'critical', defer: { until: '2027-01-31', reason: 'r' } } };
    const during = await scan({ repoPath: CLEAN, checks, asOf: '2027-01-15' });
    expect(during.checks!.deferred![0]!.findings.map((i) => i.severity)).toEqual(['critical']);
    const after = await scan({ repoPath: CLEAN, checks, asOf: '2027-02-01' });
    expect(withRule(after, BYPASS).map((i) => i.severity)).toEqual(['critical']);
  });

  it('a non-security check can be deferred the same way', async () => {
    const clean = await scan({ repoPath: CLEAN });
    const id = ruleIdOf(clean.issues.find((i) => i.category !== 'security')!)!;
    const report = await scan({ repoPath: CLEAN, checks: { [id]: defer('2027-01-31') }, asOf: '2027-01-15' });
    expect(withRule(report, id)).toEqual([]);
    expect(report.checks!.deferred!.map((entry) => entry.id)).toEqual([id]);
  });

  it('rejects, before scanning, a deferral with no scan date, one too far ahead, and a bad date', async () => {
    const missing = path.join(EXAMPLES, 'does-not-exist');
    await expect(scan({ repoPath: missing, checks: DEFERRED_CHECKS })).rejects.toThrow(
      `checks["${BYPASS}"] has a "defer", so the scan needs its date: pass asOf as a YYYY-MM-DD UTC date.`,
    );
    await expect(scan({ repoPath: missing, checks: DEFERRED_CHECKS, asOf: '2026-11-30' })).rejects.toThrow(
      `checks["${BYPASS}"].defer.until "2027-03-01" is 91 days after the scan date 2026-11-30: a deferral can run at most 90 days.`,
    );
    await expect(scan({ repoPath: missing, checks: { [BYPASS]: { defer: { until: '2027-02-30', reason: 'r' } } }, asOf: '2027-01-15' })).rejects.toThrow(
      `checks["${BYPASS}"].defer.until must be a calendar date written YYYY-MM-DD (UTC)`,
    );
    await expect(scan({ repoPath: missing, checks: { [BYPASS]: { defer: { until: '2027-02-01', reason: ' ' } } }, asOf: '2027-01-15' })).rejects.toThrow(
      `checks["${BYPASS}"].defer.reason is required`,
    );
    await expect(scan({ repoPath: missing, asOf: '2027-1-15' })).rejects.toThrow('asOf must be a calendar date written YYYY-MM-DD (UTC), not "2027-1-15"');
  });

  it('lists deferred findings in the JSON, Markdown and SARIF reports', async () => {
    const report = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-02-20' });
    const json = JSON.parse(generateJsonReport(report));
    expect(json.checks.asOf).toBe('2027-02-20');
    expect(json.checks.deferred).toHaveLength(1);
    expect(json.checks.deferred[0]).toMatchObject({ id: BYPASS, until: '2027-03-01', daysLeft: 9 });
    // Repo-relative paths, like `issues`.
    expect(json.checks.deferred[0].findings[0].filePaths).toEqual([path.join('.claude', 'settings.json')]);
    expect(json.issues.some((i: PromptCiIssue) => i.id.startsWith(BYPASS))).toBe(false);

    const md = generateMarkdownReport(report);
    expect(md).toContain('## Deferred checks (1 finding set aside)');
    expect(md).toContain('Judged against the scan date 2027-02-20.');
    expect(md).toContain(`- \`${BYPASS}\`: deferred until 2027-03-01 (9 days left). Reason: The sandbox image`);
    expect(md).toContain(`> **Note:** deferral of ${BYPASS} ends on 2027-03-01 (9 days left).`);
    // More than 14 days out there is no note.
    const early = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-01-15' });
    expect(generateMarkdownReport(early)).not.toContain('**Note:**');

    const run = JSON.parse(generateSarifReport(report, '0.0.0')).runs[0];
    const deferredResults = run.results.filter((r: { suppressions?: unknown[] }) => r.suppressions);
    expect(deferredResults).toHaveLength(1);
    expect(deferredResults[0].suppressions).toEqual([
      { kind: 'external', justification: expect.stringMatching(/^Deferred until 2027-03-01 by `checks` in the scan configuration\. Reason: The sandbox image/) },
    ]);
    expect(run.properties.checks.deferred).toEqual([
      { id: BYPASS, until: '2027-03-01', reason: expect.any(String), daysLeft: 9, findingCount: 1 },
    ]);
  });

  it('a scan with no deferral is unchanged by asOf', async () => {
    const stable = (r: ScanReport) => ({ ...r, generatedAt: '' });
    expect(stable(await scan({ repoPath: CLEAN, asOf: '2027-01-15' }))).toEqual(stable(await scan({ repoPath: CLEAN })));
  });
});

describe('determinism: the scan date is an input', () => {
  it('the same files and the same asOf give a byte-identical report, whatever the clock says', async () => {
    const reports: string[] = [];
    for (const now of ['2026-12-12T10:00:00Z', '2031-07-04T23:59:59Z', '1999-01-01T00:00:00Z']) {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      const report = await scan({ repoPath: DEFERRED, checks: DEFERRED_CHECKS, asOf: '2027-01-15' });
      vi.useRealTimers();
      // The deferral holds on asOf although the clock is years past `until`, or before it was written.
      expect(report.checks!.deferred![0]).toMatchObject({ daysLeft: 45 });
      // `generatedAt` is the report's own timestamp, the one field that is not a function of the input.
      reports.push(generateJsonReport({ ...report, generatedAt: '' }) + generateMarkdownReport({ ...report, generatedAt: '2027-01-15T00:00:00.000Z' }));
    }
    expect(reports[1]).toBe(reports[0]);
    expect(reports[2]).toBe(reports[0]);
  });

  it('the check-configuration module never touches Date', () => {
    const source = fs.readFileSync(path.join(HERE, '..', 'src', 'check-overrides.ts'), 'utf-8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/\bDate\b/);
    expect(code).not.toMatch(/performance\.now|process\.hrtime|Math\.random/);
  });

  it('resolving a deferral does not read the clock', () => {
    const spy = vi.spyOn(Date, 'now');
    const RealDate = Date;
    let constructed = 0;
    vi.stubGlobal(
      'Date',
      class extends RealDate {
        constructor(...args: ConstructorParameters<typeof Date>) {
          super(...args);
          constructed += 1;
        }
      },
    );
    try {
      const checks = parseCheckOverrides({ 'inline-secret': defer('2027-01-31') }, 'checks', '2027-01-15');
      splitDeferredFindings([issue('inline-secret-0123456789ab', 'high')], checks, '2027-01-15');
      deferralNotes(summarizeChecks({ agents: [], checks, asOf: '2027-01-15' }));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(constructed).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
