/**
 * #460: per-check configuration. A check turned off reports nothing and costs no
 * score; a severity override changes the severity every consumer sees (the
 * baseline, the score, top fixes, each report format) and nothing else; a wrong
 * id is an error naming it; and a scan with no `checks` is unchanged.
 */
import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyCheckOverrides,
  dropUnrequestedOptInFindings,
  isActionPinEnabled,
  isOptInEnabled,
  parseCheckOverrides,
  resolveChecks,
  suggestCheckId,
  summarizeChecks,
  unreportedChecks,
} from '../src/check-overrides.js';
import { scan } from '../src/scan.js';
import { createBaseline } from '../src/baseline.js';
import { computeHealthScore, isScored } from '../src/health-score.js';
import { generateJsonReport, generateMarkdownReport } from '../src/report.js';
import { generateSarifReport } from '../src/sarif.js';
import { RULE_REGISTRY, findRule } from '../src/rule-registry.js';
import type { CheckOverrides, PromptCiIssue, ScanReport } from '../src/types.js';

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../examples');
const OVERRIDES = path.join(EXAMPLES, 'fixture-check-overrides');
const CLEAN = path.join(EXAMPLES, 'fixture-check-overrides-clean');
// The fixture the action-pinning tests use: it has workflows with unpinned `uses:` refs.
const ACTIONS = path.join(EXAMPLES, 'fixture-agent-formats');

/** The `checks` block of examples/fixture-check-overrides/.promptci/config.json. */
const FIXTURE_CHECKS: CheckOverrides = {
  'missing-context': 'off',
  vague: 'off',
  'dead-ref': { severity: 'high' },
  'security-pack': { severity: 'warning' },
};

const ruleIdOf = (issue: PromptCiIssue) => findRule(issue.id)?.id;
const withRule = (report: ScanReport, id: string) => report.issues.filter((issue) => ruleIdOf(issue) === id);
/** Everything but the one clock field. */
const stable = (report: ScanReport) => ({ ...report, generatedAt: '' });

function issue(id: string, severity: PromptCiIssue['severity'], tags?: string[]): PromptCiIssue {
  return {
    id,
    severity,
    category: 'structure',
    title: 't',
    summary: 's',
    filePaths: [],
    locations: [],
    evidence: [],
    recommendation: 'r',
    confidence: 1,
    ...(tags ? { tags } : {}),
  };
}

describe('parseCheckOverrides', () => {
  it('accepts "off" and a severity for registry ids', () => {
    const raw = { vague: 'off', 'dead-ref': { severity: 'high' }, 'context-bloat-total': { severity: 'info' } };
    expect(parseCheckOverrides(raw)).toEqual(raw);
    expect(parseCheckOverrides({})).toEqual({});
  });

  it('accepts every registry id', () => {
    // #491: a security check cannot be "off"; raising it is always allowed.
    const all = Object.fromEntries(
      RULE_REGISTRY.map((rule) => [rule.id, rule.categories.includes('security') ? { severity: 'critical' } : 'off']),
    );
    expect(Object.keys(parseCheckOverrides(all))).toHaveLength(RULE_REGISTRY.length);
  });

  it.each([
    ['a non-object', 'off', /^checks must be an object keyed by check id$/],
    ['an array', ['vague'], /^checks must be an object keyed by check id$/],
    ['a typo, naming it and the close id', { vauge: 'off' }, /^checks has an unknown check id "vauge" \(did you mean "vague"\?\)$/],
    ['an id nothing is close to', { 'no-such-check-at-all': 'off' }, /^checks has an unknown check id "no-such-check-at-all"$/],
    ['a finding id, naming its check id', { 'vague-0123456789ab': 'off' }, /unknown check id "vague-0123456789ab": that is a finding id, and its check id is "vague"/],
    ['a detector id that is not a check id', { 'vague-guidance': 'off' }, /unknown check id "vague-guidance"/],
    ['a category', { vague_guidance: 'off' }, /unknown check id "vague_guidance"/],
    ['an inherited object key', JSON.parse('{"__proto__": "off"}'), /unknown check id "__proto__"/],
    ['"on"', { vague: 'on' }, /^checks\["vague"\] must be "off", \{ "severity": "info\|warning\|high\|critical" \} or \{ "defer": \{ "until": "YYYY-MM-DD", "reason": "\.\.\." \} \}$/],
    ['a bare severity string', { vague: 'warning' }, /^checks\["vague"\] must be "off", /],
    ['false', { vague: false }, /^checks\["vague"\] must be "off", /],
    ['an unknown severity', { vague: { severity: 'error' } }, /^checks\["vague"\]\.severity must be one of: info, warning, high, critical$/],
    ['a missing severity', { vague: {} }, /^checks\["vague"\]\.severity must be one of/],
    ['an unknown inner key', { vague: { severity: 'info', scored: true } }, /^checks\["vague"\] has an unknown key "scored" \(allowed: severity, defer\)$/],
  ])('rejects %s', (_label, raw, message) => {
    expect(() => parseCheckOverrides(raw)).toThrow(message);
  });

  it('starts every message with the label it is given', () => {
    expect(() => parseCheckOverrides({ nope: 'off' }, '.promptci/config.json: checks')).toThrow(
      /^\.promptci\/config\.json: checks has an unknown check id "nope"/,
    );
  });
});

describe('suggestCheckId', () => {
  it('resolves findings and suggests close check ids', () => {
    expect(suggestCheckId('vague-0123456789ab')).toBe('vague');
    expect(suggestCheckId('vauge')).toBe('vague');
    expect(suggestCheckId('vauge-0123456789ab')).toBe('vague');
    expect(suggestCheckId('vauge:rule-id')).toBe('vague');
    expect(suggestCheckId('no-such-check-at-all')).toBeUndefined();
  });
});

describe('applyCheckOverrides', () => {
  const issues = [
    issue('vague-0123456789ab', 'info', ['unscored']),
    issue('dead-ref-0123456789ab', 'warning', ['unscored']),
    issue('context-bloat-total', 'warning'),
    issue('custom:team-rule', 'warning'),
    issue('not-in-the-registry', 'warning'),
  ];

  it('returns the same array when nothing is configured', () => {
    expect(applyCheckOverrides(issues, undefined)).toBe(issues);
    expect(applyCheckOverrides(issues, {})).toBe(issues);
  });

  it('drops the findings of a check that is off and keeps the order of the rest', () => {
    const out = applyCheckOverrides(issues, { vague: 'off', custom: 'off' });
    expect(out.map((i) => i.id)).toEqual(['dead-ref-0123456789ab', 'context-bloat-total', 'not-in-the-registry']);
  });

  it('changes severity only: id, tags and scoring stay as the check wrote them', () => {
    const out = applyCheckOverrides(issues, { 'dead-ref': { severity: 'high' }, 'context-bloat-total': { severity: 'info' } });
    expect(out.map((i) => i.severity)).toEqual(['info', 'high', 'info', 'warning', 'warning']);
    expect(out[1]).toEqual({ ...issues[1], severity: 'high' });
    expect(isScored(out[1]!)).toBe(false);
    expect(isScored(out[2]!)).toBe(true);
    // Untouched findings are the same objects, and the input is not mutated.
    expect(out[0]).toBe(issues[0]);
    expect(issues[1]!.severity).toBe('warning');
  });

  it('leaves a finding whose id no registry entry covers alone', () => {
    const all = Object.fromEntries(RULE_REGISTRY.map((rule) => [rule.id, 'off' as const]));
    expect(applyCheckOverrides(issues, all).map((i) => i.id)).toEqual(['not-in-the-registry']);
  });
});

describe('resolveChecks and summarizeChecks', () => {
  const stateOf = (input: Parameters<typeof resolveChecks>[0], id: string) =>
    resolveChecks(input).find((check) => check.rule.id === id)!;

  it('lists every registry entry once, in registry order', () => {
    expect(resolveChecks({ agents: [] }).map((check) => check.rule.id)).toEqual(RULE_REGISTRY.map((rule) => rule.id));
  });

  it('applies a check about every agent, and an agent-specific one only when that agent is detected', () => {
    expect(stateOf({ agents: [] }, 'vague').state).toBe('on');
    expect(stateOf({ agents: [] }, 'ai-config-cursor-dead-glob').state).toBe('no-agent');
    expect(stateOf({ agents: ['claude-code'] }, 'ai-config-cursor-dead-glob').state).toBe('no-agent');
    expect(stateOf({ agents: ['cursor'] }, 'ai-config-cursor-dead-glob').state).toBe('on');
    // One of several agents is enough.
    expect(stateOf({ agents: ['codex'] }, 'ai-config-skill-missing-name').state).toBe('on');
  });

  it('counts a check that reported a finding as applying, whatever agents were detected', () => {
    const input = { agents: [], findingIds: ['ai-config-skill-missing-name-0123456789ab', 'not-in-the-registry'] };
    expect(stateOf(input, 'ai-config-skill-missing-name').state).toBe('on');
    expect(stateOf(input, 'ai-config-skill-overlap').state).toBe('no-agent');
  });

  it('counts applicable checks as: about every agent or a detected one, less those turned off', () => {
    // `action-pin`, `dead-ref` and three noisy hints are about every agent but off unless asked for.
    const optIn = RULE_REGISTRY.filter((rule) => rule.optIn === true && rule.agents === 'all').map((rule) => rule.id);
    expect(optIn).toEqual(['duplicate-heading-prefix', 'dead-ref', 'per-file-behavior', 'auto-gen-header', 'action-pin']);
    const forAll = RULE_REGISTRY.filter((rule) => rule.agents === 'all').length - optIn.length;
    expect(summarizeChecks({ agents: [] }).applicable).toBe(forAll);
    expect(summarizeChecks({ agents: [], checks: { vague: 'off', stale: 'off' } }).applicable).toBe(forAll - 2);
    const cursor = RULE_REGISTRY.filter((rule) => rule.agents !== 'all' && rule.agents.includes('cursor')).length;
    expect(summarizeChecks({ agents: ['cursor'] }).applicable).toBe(forAll + cursor);
    // Asking for an opt-in check makes it apply.
    expect(summarizeChecks({ agents: [], checks: { 'dead-ref': { severity: 'warning' } } }).applicable).toBe(forAll + 1);
    // Turning off a check that did not apply anyway changes no count, and is still listed.
    const off = summarizeChecks({ agents: [], checks: { 'ai-config-cursor-dead-glob': 'off' } });
    expect(off.applicable).toBe(forAll);
    expect(off.disabled).toEqual(['ai-config-cursor-dead-glob']);
  });

  it('reports disabled and overridden checks in registry order, with the registry default', () => {
    const summary = summarizeChecks({
      agents: ['codex', 'claude-code'],
      checks: { stale: { severity: 'info' }, vague: 'off', duplicate: { severity: 'high' }, conflict: 'off' },
    });
    expect(summary.detectedAgents).toEqual(['claude-code', 'codex']);
    expect(summary.disabled).toEqual(['conflict', 'vague']);
    expect(summary.overridden).toEqual([
      { id: 'duplicate', severity: 'high', defaultSeverity: 'varies' },
      { id: 'stale', severity: 'info', defaultSeverity: 'warning' },
    ]);
  });

  it('keeps action-pin off unless asked for; a severity asks for it and "off" wins', () => {
    expect(stateOf({ agents: [] }, 'action-pin').state).toBe('off-by-default');
    expect(stateOf({ agents: [], actionPinning: true }, 'action-pin').state).toBe('on');
    expect(stateOf({ agents: [], checks: { 'action-pin': { severity: 'warning' } } }, 'action-pin')).toMatchObject({
      state: 'on',
      severity: 'warning',
      severitySource: 'checks',
    });
    expect(stateOf({ agents: [], actionPinning: true, checks: { 'action-pin': 'off' } }, 'action-pin').state).toBe('off');
    expect(isActionPinEnabled({})).toBe(false);
    expect(isActionPinEnabled({ actionPinning: true, checks: { 'action-pin': 'off' } })).toBe(false);
  });

  it('keeps both dead-reference checks off unless asked for; a severity asks, a defer alone does not, and "off" is allowed', () => {
    for (const id of ['dead-ref', 'ai-config-skill-dead-ref']) {
      expect(findRule(`${id}-0123456789ab`)?.optIn).toBe(true);
      expect(stateOf({ agents: ['claude-code'] }, id).state).toBe('off-by-default');
      expect(stateOf({ agents: ['claude-code'], actionPinning: true }, id).state).toBe('off-by-default');
      expect(stateOf({ agents: ['claude-code'], checks: { [id]: { severity: 'warning' } } }, id)).toMatchObject({ state: 'on', severity: 'warning' });
      expect(isOptInEnabled(id, {})).toBe(false);
      expect(isOptInEnabled(id, { checks: { [id]: { severity: 'info' } } })).toBe(true);
      expect(isOptInEnabled(id, { checks: { [id]: { defer: { until: '2027-01-31', reason: 'later' } } } })).toBe(false);
      // Not a security check, so "off" parses; it says what the default already does.
      expect(parseCheckOverrides({ [id]: 'off' })).toEqual({ [id]: 'off' });
      expect(stateOf({ agents: ['claude-code'], checks: { [id]: 'off' } }, id).state).toBe('off');
    }
    // A check that is not opt-in is always on as far as isOptInEnabled goes.
    expect(isOptInEnabled('vague', {})).toBe(true);
    expect(RULE_REGISTRY.filter((rule) => rule.optIn === true).map((rule) => rule.id)).toEqual(['duplicate-heading-prefix', 'dead-ref', 'per-file-behavior', 'auto-gen-header', 'action-pin', 'ai-config-skill-dead-ref']);
  });

  it('shows the older vagueGuidanceSeverity key as a severity for vague, unless checks sets one', () => {
    expect(stateOf({ agents: [], vagueGuidanceSeverity: 'warning' }, 'vague')).toMatchObject({
      severity: 'warning',
      severitySource: 'vagueGuidanceSeverity',
    });
    expect(stateOf({ agents: [], vagueGuidanceSeverity: 'info' }, 'vague').severity).toBeUndefined();
    expect(stateOf({ agents: [], vagueGuidanceSeverity: 'warning', checks: { vague: { severity: 'high' } } }, 'vague')).toMatchObject({
      severity: 'high',
      severitySource: 'checks',
    });
    expect(stateOf({ agents: [], vagueGuidanceSeverity: 'warning', checks: { vague: 'off' } }, 'vague')).toEqual({
      rule: findRule('vague-0123456789ab'),
      state: 'off',
    });
  });
});

describe('the registry says what a grouped id covers', () => {
  it.each([
    ['missing-context', 7],
    ['ci-align', 4],
    ['security-pack', 4],
  ])('%s covers %i checks', (id, count) => {
    const rule = RULE_REGISTRY.find((entry) => entry.id === id)!;
    expect(rule.covers).toHaveLength(count);
    expect(Object.isFrozen(rule.covers)).toBe(true);
  });
});

describe('scan with checks (examples/fixture-check-overrides)', () => {
  it('the clean twin reports the findings the overrides act on, at their defaults', async () => {
    const clean = await scan({ repoPath: CLEAN });
    expect(withRule(clean, 'missing-context')).toHaveLength(1);
    expect(withRule(clean, 'vague')).toHaveLength(1);
    // dead-ref is off unless asked for; asked for at its default severity, it reports at that severity.
    expect(withRule(clean, 'dead-ref')).toEqual([]);
    const askedFor = await scan({ repoPath: CLEAN, checks: { 'dead-ref': { severity: 'warning' } } });
    expect(withRule(askedFor, 'dead-ref').map((i) => i.severity)).toEqual(['warning']);
    expect(withRule(clean, 'security-pack').map((i) => i.severity)).toEqual(['info']);
    expect(clean.checks).toMatchObject({ disabled: [], overridden: [] });
  });

  it('a disabled check produces no findings and costs no score', async () => {
    const offIds = ['missing-context', 'vague']; // registry order
    const clean = await scan({ repoPath: OVERRIDES });
    const off = await scan({ repoPath: OVERRIDES, checks: { 'missing-context': 'off', vague: 'off' } });
    for (const id of offIds) expect(withRule(off, id)).toEqual([]);
    // Every other finding is reported exactly as before.
    const kept = clean.issues.filter((i) => !offIds.includes(ruleIdOf(i)!));
    expect(off.issues).toEqual(kept);
    // The score is the score of what is left. (Before #491 this test also turned
    // off security-pack, the other scored check here, and saw 100.)
    expect(clean.healthScore).toBeLessThan(100);
    expect(off.healthScore).toBe(computeHealthScore(kept));
    const droppedTitles = clean.issues.filter((i) => !kept.includes(i)).map((i) => i.title);
    expect(droppedTitles).toHaveLength(2);
    expect(off.topFixes.some((fix) => droppedTitles.includes(fix.title))).toBe(false);
    expect(off.checks!.applicable).toBe(clean.checks!.applicable - 2);
    expect(off.checks!.disabled).toEqual(offIds);
    // #491: the security check in this fixture cannot be turned off this way.
    await expect(scan({ repoPath: OVERRIDES, checks: { 'security-pack': 'off' } })).rejects.toThrow(
      'checks["security-pack"] cannot be "off": "security-pack" is a security check.',
    );
  });

  it('a severity override changes the severity, the score and the baseline, and not the scoring status', async () => {
    const clean = await scan({ repoPath: OVERRIDES });
    const report = await scan({ repoPath: OVERRIDES, checks: FIXTURE_CHECKS });
    const deadRef = withRule(report, 'dead-ref');
    expect(deadRef.map((i) => i.severity)).toEqual(['high']);
    // dead-ref is a hint in the registry and stays one: louder, still free.
    expect(deadRef.every((i) => !isScored(i))).toBe(true);
    const pack = withRule(report, 'security-pack');
    expect(pack.map((i) => i.severity)).toEqual(['warning']);
    expect(pack.every(isScored)).toBe(true);
    // A scored check at a higher severity costs more.
    const onlyPack = await scan({ repoPath: OVERRIDES, checks: { 'security-pack': { severity: 'warning' } } });
    expect(onlyPack.healthScore).toBeLessThan(clean.healthScore);
    expect(report.healthScore).toBe(computeHealthScore(report.issues));
    // Ids are unchanged, so a baseline or a promptci-ignore written before the override still matches.
    const atDefault = await scan({ repoPath: OVERRIDES, checks: { 'dead-ref': { severity: 'warning' } } });
    expect(deadRef.map((i) => i.id)).toEqual(withRule(atDefault, 'dead-ref').map((i) => i.id));
    // The baseline records, and compares, the overridden severity.
    const baseline = createBaseline(clean.issues, OVERRIDES);
    const against = await scan({ repoPath: OVERRIDES, checks: FIXTURE_CHECKS, baseline });
    expect(against.newIssues!.map(ruleIdOf).sort()).toEqual(['dead-ref', 'security-pack']);
    const same = await scan({ repoPath: OVERRIDES, checks: FIXTURE_CHECKS, baseline: createBaseline(report.issues, OVERRIDES) });
    expect(same.newIssues).toEqual([]);
  });

  it('records the setup in the report, in every format', async () => {
    const report = await scan({ repoPath: OVERRIDES, checks: FIXTURE_CHECKS });
    const expected = {
      detectedAgents: ['claude-code', 'codex'],
      // Two checks turned off, and the opt-in dead-ref turned on by its severity.
      applicable: (await scan({ repoPath: OVERRIDES })).checks!.applicable - 1,
      disabled: ['missing-context', 'vague'],
      overridden: [
        { id: 'dead-ref', severity: 'high', defaultSeverity: 'warning' },
        { id: 'security-pack', severity: 'warning', defaultSeverity: 'varies' },
      ],
    };
    expect(report.checks).toEqual(expected);
    expect(JSON.parse(generateJsonReport(report)).checks).toEqual(expected);
    expect(JSON.parse(generateSarifReport(report, '0.0.0')).runs[0].properties).toEqual({ checks: expected });
    const md = generateMarkdownReport(report);
    expect(md).toContain('## Check configuration');
    expect(md).toContain(`${expected.applicable} checks applied to this repository.`);
    expect(md).toContain('- `missing-context`: off');
    expect(md).toContain('- `dead-ref`: severity `high` (default: `warning`)');
    // #491: a security check's severity is a floor.
    expect(md).toContain('- `security-pack`: severity at least `warning` (default: varies by finding)');
  });

  it('reports no dead-reference finding unless asked for, not even as a hidden hint', async () => {
    const quiet = await scan({ repoPath: OVERRIDES, hideCrossReferenceHints: true });
    expect(withRule(quiet, 'dead-ref')).toEqual([]);
    expect((quiet.hiddenHints ?? []).filter((i) => ruleIdOf(i) === 'dead-ref')).toEqual([]);
    expect(quiet.checks!.disabled).toEqual([]);
    // Asked for, it is reported; with hideCrossReferenceHints a check given a severity is not hidden.
    const asked = await scan({ repoPath: OVERRIDES, hideCrossReferenceHints: true, checks: { 'dead-ref': { severity: 'warning' } } });
    expect(withRule(asked, 'dead-ref')).toHaveLength(1);
    // Nothing else changes: the other findings are the same.
    expect(asked.issues.filter((i) => ruleIdOf(i) !== 'dead-ref')).toEqual(quiet.issues);
  });

  it('lists the checks a scan will drop, so a detector can skip them', () => {
    expect([...unreportedChecks({})].sort()).toEqual(['action-pin', 'ai-config-skill-dead-ref', 'auto-gen-header', 'dead-ref', 'duplicate-heading-prefix', 'per-file-behavior']);
    expect([...unreportedChecks({ actionPinning: true, checks: { vague: 'off', 'dead-ref': { severity: 'info' } } })].sort()).toEqual([
      'ai-config-skill-dead-ref',
      'auto-gen-header',
      'duplicate-heading-prefix',
      'per-file-behavior',
      'vague',
    ]);
    const kept = issue('vague-0123456789ab', 'info');
    const issues = [issue('dead-ref-0123456789ab', 'warning'), kept, issue('ai-config-skill-dead-ref-0123456789ab', 'warning'), issue('not-a-check', 'info')];
    expect(dropUnrequestedOptInFindings(issues, {}).map((i) => i.id)).toEqual(['vague-0123456789ab', 'not-a-check']);
    const all = dropUnrequestedOptInFindings(issues, {
      actionPinning: true,
      checks: { 'dead-ref': { severity: 'warning' }, 'ai-config-skill-dead-ref': { severity: 'warning' } },
    });
    expect(all).toBe(issues);
  });

  it('rejects an id that is not a check, naming it, before scanning', async () => {
    await expect(scan({ repoPath: OVERRIDES, checks: { 'dead-refs': 'off' } })).rejects.toThrow(
      'checks has an unknown check id "dead-refs" (did you mean "dead-ref"?)',
    );
    await expect(scan({ repoPath: path.join(EXAMPLES, 'does-not-exist'), checks: { nope: 'off' } })).rejects.toThrow(
      'unknown check id "nope"',
    );
  });
});

describe('scan without checks is unchanged', () => {
  it('an empty checks object reports exactly what no checks key does', async () => {
    for (const repoPath of [OVERRIDES, CLEAN, path.join(EXAMPLES, 'fixture-basic')]) {
      const bare = await scan({ repoPath });
      const empty = await scan({ repoPath, checks: {} });
      expect(stable(empty)).toEqual(stable(bare));
      // Two runs agree with each other too.
      expect(stable(await scan({ repoPath, checks: FIXTURE_CHECKS }))).toEqual(stable(await scan({ repoPath, checks: FIXTURE_CHECKS })));
    }
  });

  it('adds only the checks block to the JSON report, and nothing to the Markdown one', async () => {
    const report = await scan({ repoPath: CLEAN });
    const { checks, ...before } = report;
    expect(checks).toMatchObject({ disabled: [], overridden: [] });
    expect(generateMarkdownReport(report)).toBe(generateMarkdownReport(before));
    const json = JSON.parse(generateJsonReport(report));
    delete json.checks;
    expect(json).toEqual(JSON.parse(generateJsonReport(before)));
    // A report with no block (hand-built, or from an older core) still renders.
    expect(JSON.parse(generateSarifReport(before, '0.0.0')).runs[0].properties).toBeUndefined();
  });
});

describe('the older keys keep working alongside checks', () => {
  it('vagueGuidanceSeverity: "warning" still makes vague a scored warning; a checks severity leaves it a hint', async () => {
    const legacy = await scan({ repoPath: CLEAN, vagueGuidanceSeverity: 'warning' });
    expect(withRule(legacy, 'vague').map((i) => [i.severity, isScored(i)])).toEqual([['warning', true]]);
    expect(legacy.checks!.overridden).toEqual([{ id: 'vague', severity: 'warning', defaultSeverity: 'info' }]);

    const viaChecks = await scan({ repoPath: CLEAN, checks: { vague: { severity: 'warning' } } });
    expect(withRule(viaChecks, 'vague').map((i) => [i.severity, isScored(i)])).toEqual([['warning', false]]);
    expect(viaChecks.healthScore).toBeGreaterThan(legacy.healthScore);

    // Both set: checks decides the severity, and "off" wins outright.
    const both = await scan({ repoPath: CLEAN, vagueGuidanceSeverity: 'warning', checks: { vague: { severity: 'high' } } });
    expect(withRule(both, 'vague').map((i) => [i.severity, isScored(i)])).toEqual([['high', true]]);
    const off = await scan({ repoPath: CLEAN, vagueGuidanceSeverity: 'warning', checks: { vague: 'off' } });
    expect(withRule(off, 'vague')).toEqual([]);
  });

  it('actionPinning: true still turns action-pin on; checks can turn it on or raise it, and cannot turn it off', async () => {
    const pins = (report: ScanReport) => withRule(report, 'action-pin').map((i) => i.severity);
    const base = await scan({ repoPath: ACTIONS });
    const legacy = await scan({ repoPath: ACTIONS, actionPinning: true });
    expect(pins(base)).toEqual([]);
    expect(pins(legacy).length).toBeGreaterThan(0);
    expect(legacy.checks!.applicable).toBe(base.checks!.applicable + 1);
    expect(legacy.checks).toMatchObject({ disabled: [], overridden: [] });

    const viaChecks = await scan({ repoPath: ACTIONS, checks: { 'action-pin': { severity: 'info' } } });
    expect(viaChecks.issues).toEqual(legacy.issues);
    const louder = await scan({ repoPath: ACTIONS, checks: { 'action-pin': { severity: 'warning' } } });
    expect(pins(louder)).toEqual(pins(legacy).map(() => 'warning'));
    // #491: action-pin is a security check, so "off" is rejected; leaving both keys out keeps it off.
    await expect(scan({ repoPath: ACTIONS, actionPinning: true, checks: { 'action-pin': 'off' } })).rejects.toThrow(
      'checks["action-pin"] cannot be "off": "action-pin" is a security check. It is off unless asked for, so removing this key leaves it off.',
    );
  });
});
