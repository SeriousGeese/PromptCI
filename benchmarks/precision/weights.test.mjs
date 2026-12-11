import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeHealthScore } from '@promptci/core';
import {
  MIN_JUDGED,
  SEVERITY_POINTS,
  checkWeight,
  parseScoring,
  renderScoring,
  serializeWeights,
  trainCounts,
  variantPoints,
  variantWeight,
  weightsDocument,
  wilsonLowerBound,
} from './weights.mjs';
import { matchFindings } from './lib.mjs';

const BENCH = path.dirname(fileURLToPath(import.meta.url));

describe('precision benchmark scoring variants', () => {
  it('mirrors the scanner severity deductions', () => {
    for (const [severity, points] of Object.entries(SEVERITY_POINTS)) {
      const issue = { id: `x-${severity}`, severity, confidence: 1, category: 'instruction', title: 'x', tags: [] };
      expect(100 - computeHealthScore([issue])).toBe(points);
    }
  });

  it('carries severity x confidence on matched rows', () => {
    const [row] = matchFindings([{ id: 'a', severity: 'high', confidence: 0.5, tags: [] }], []);
    expect(row.points).toBe(5);
  });

  it('parses --scoring', () => {
    expect(parseScoring('all')).toEqual(['binary', 'weighted', 'weighted-scored']);
    expect(parseScoring('weighted,binary,weighted')).toEqual(['weighted', 'binary']);
    expect(() => parseScoring('binary,squared')).toThrow(/unknown --scoring variant squared/);
    expect(() => parseScoring(',')).toThrow(/at least one/);
  });

  it('computes the Wilson lower bound', () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(10, 10)).toBeCloseTo(0.722, 3);
    expect(wilsonLowerBound(5, 10)).toBeCloseTo(0.237, 3);
  });

  it('falls back to binary below the sample floor', () => {
    const w = weightsDocument({ few: [4, MIN_JUDGED - 1], many: [10, 10] }, 'test');
    expect(checkWeight(w, 'few')).toBeUndefined();
    expect(checkWeight(w, 'unknown')).toBeUndefined();
    const row = (check, scored) => ({ check, scored, points: 4, bucket: 'right' });
    expect(variantWeight('binary', row('many', false), w)).toBe(0);
    expect(variantWeight('weighted', row('many', false), w)).toBeCloseTo(0.722, 3);
    expect(variantWeight('weighted', row('few', true), w)).toBe(1);
    expect(variantWeight('weighted', row('few', false), w)).toBe(0);
    expect(variantWeight('weighted-scored', row('many', false), w)).toBe(0);
    expect(variantWeight('weighted-scored', row('few', true), w)).toBe(1);
    expect(() => variantWeight('squared', row('many', true), w)).toThrow(/unknown scoring variant/);
  });

  it('splits points by bucket per variant', () => {
    const w = weightsDocument({ c: [0, 10] }, 'test');
    const rows = [
      { check: 'c', scored: true, points: 10, bucket: 'wrong' },
      { check: 'd', scored: true, points: 4, bucket: 'right' },
      { check: 'd', scored: false, points: 4, bucket: 'right' },
    ];
    const p = variantPoints(rows, ['binary', 'weighted'], w);
    expect(p.binary).toMatchObject({ right: 4, wrong: 10, total: 14 });
    expect(p.weighted).toMatchObject({ right: 4, wrong: 0, total: 4 });
    const md = renderScoring({ s: { role: 'train', points: p } }, ['binary', 'weighted'], 'w.json');
    expect(md).toContain('| s | train | 29% (4 of 14) | 100% (4 of 4) |');
  });

  it('counts train sets only', () => {
    const counts = (right, wrong) => ({ all: { right, wrong, off_topic: 1, unclear: 5, unlabelled: 5 } });
    const summary = {
      sets: {
        a: { role: 'train', checks: { c: counts(2, 1) } },
        b: { role: 'train', checks: { c: counts(1, 0), d: counts(0, 2) } },
        h: { role: 'holdout', checks: { c: counts(50, 50) } },
      },
    };
    expect(trainCounts(summary)).toEqual({ c: [3, 6], d: [0, 3] });
  });

  it('matches the committed weights file to the committed baseline', () => {
    const baseline = JSON.parse(fs.readFileSync(path.join(BENCH, 'baseline-v0.5.1.json'), 'utf8'));
    const committed = fs.readFileSync(path.join(BENCH, 'weights-v0.5.1.json'), 'utf8');
    const doc = JSON.parse(committed);
    expect(serializeWeights(weightsDocument(trainCounts(baseline), doc.source))).toBe(committed);
  });
});
