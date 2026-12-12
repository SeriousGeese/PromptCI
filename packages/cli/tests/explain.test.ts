import { describe, expect, it } from 'vitest';
import { RULE_REGISTRY } from '@promptci/core';
import { explainCheck, formatExplanation } from '../src/commands/explain.js';
import weights from '../../../benchmarks/precision/weights-v0.5.1.json' with { type: 'json' };
import { PRECISION_SOURCE, TRAIN_PRECISION } from '../src/commands/explain.js';

describe('explainCheck', () => {
  it('explains every registry entry', () => {
    for (const rule of RULE_REGISTRY) {
      expect(explainCheck(rule.id).checkId, rule.id).toBe(rule.id);
    }
  });

  it('resolves finding ids to their check and includes the supplied id for suppression', () => {
    const hashed = explainCheck('vague-0123456789ab');
    expect(hashed.checkId).toBe('vague');
    expect(hashed.findingId).toBe('vague-0123456789ab');
    expect(hashed.configuration.inlineSuppression).toContain('finding/vague-0123456789ab');

    const custom = explainCheck('custom:require-license');
    expect(custom.checkId).toBe('custom');
    expect(custom.findingId).toBe('custom:require-license');
  });

  it('suggests the closest check for an unknown id, including a finding-shaped typo', () => {
    expect(() => explainCheck('vauge')).toThrow('did you mean "vague"');
    expect(() => explainCheck('vauge-0123456789ab')).toThrow('did you mean "vague"');
  });

  it('includes only committed train precision with at least five judged findings', () => {
    expect(explainCheck('vague').precision).toEqual({
      right: 1,
      judged: 19,
      percent: 5.3,
      source: 'v0.5.1 (4ff1632), train sets',
    });
    expect(explainCheck('skill-supply-chain-remote-eval')).not.toHaveProperty('precision');
  });

  it('keeps its embedded precision table aligned with the committed train weights', () => {
    const expected = Object.fromEntries(
      Object.entries(weights.checks)
        .filter(([, [, judged]]) => judged >= weights.minJudged)
        .map(([id, [right, judged]]) => [id, { right, judged }]),
    );
    expect(TRAIN_PRECISION).toEqual(expected);
    expect(PRECISION_SOURCE).toBe(weights.source);
  });

  it('uses deferral guidance for security checks and off for other checks', () => {
    const security = explainCheck('action-pin').configuration;
    expect(security.checks['action-pin']).toEqual({
      defer: { until: 'YYYY-MM-DD', reason: 'Explain why this exception is needed.' },
    });
    expect(security.securityNote).toContain('cannot be switched off');
    expect(explainCheck('vague').configuration.checks.vague).toBe('off');
  });

  it('formats the same stable JSON data consistently', () => {
    const explanation = explainCheck('vague');
    expect(JSON.stringify(explanation, null, 2)).toBe(JSON.stringify(explainCheck('vague'), null, 2));
    expect(formatExplanation(explanation)).toContain(
      'Measured precision: 5.3% (1/19 judged; v0.5.1 (4ff1632), train sets)',
    );
  });
});
