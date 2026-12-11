// Measured-weight scoring, evaluated in the benchmark only (#409).
//
// Weighted scoring would multiply each finding's health-score deduction by how
// often its check is right, instead of counting it fully or not at all (the
// `unscored` tag). It is NOT a scanner option: measured on v0.5.1, every variant
// below lowered the share of points that come from right findings on the
// holdout set (see README "Scoring variants"). The benchmark keeps the
// measurement so a future variant can be tested against binary.
//
// A check's weight is the Wilson lower bound (95%) of right / judged on the
// TRAIN sets (judged = right + wrong + off-topic), so holdout sets stay a fair
// test. Checks judged on fewer than MIN_JUDGED findings keep binary scoring.

/** Deduction per severity, as in packages/core/src/health-score.ts. */
export const SEVERITY_POINTS = { critical: 18, high: 10, warning: 4, info: 1 };

export const MIN_JUDGED = 5;

/** binary: as the scanner scores. weighted: every finding at its check's weight. weighted-scored: scored findings only. */
export const SCORING_VARIANTS = ['binary', 'weighted', 'weighted-scored'];

/** The `--scoring` value: `all`, or a comma list of variants, in the order given, without repeats. */
export function parseScoring(value) {
  if (value === 'all') return [...SCORING_VARIANTS];
  const out = [...new Set(value.split(',').map((v) => v.trim()).filter(Boolean))];
  if (!out.length) throw new Error('--scoring needs at least one variant');
  for (const v of out) if (!SCORING_VARIANTS.includes(v)) throw new Error(`unknown --scoring variant ${v}`);
  return out;
}

/** Wilson score interval lower bound for `right` successes in `n` trials. */
export function wilsonLowerBound(right, n, z = 1.96) {
  if (n <= 0) return 0;
  const p = right / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return Math.max(0, (centre - margin) / (1 + z2 / n));
}

/**
 * Per-check [right, judged] over every finding (scored and unscored) of a
 * summary's train sets.
 */
export function trainCounts(summary) {
  const out = {};
  for (const set of Object.values(summary.sets)) {
    if (set.role !== 'train') continue;
    for (const [check, c] of Object.entries(set.checks)) {
      const [right, judged] = out[check] ?? [0, 0];
      out[check] = [right + c.all.right, judged + c.all.right + c.all.wrong + c.all.off_topic];
    }
  }
  return Object.fromEntries(Object.keys(out).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, out[k]]));
}

/** The weights file `--write-weights` writes and `--weights` reads. */
export function weightsDocument(counts, source) {
  return { schemaVersion: 1, source, minJudged: MIN_JUDGED, checks: counts };
}

/** The measured weight of a check, or undefined below the sample floor. */
export function checkWeight(weights, check) {
  const c = weights.checks[check];
  if (!c) return undefined;
  const [right, judged] = c;
  return judged >= (weights.minJudged ?? MIN_JUDGED) ? wilsonLowerBound(right, judged) : undefined;
}

/** The multiplier on a finding's deduction under a variant. */
export function variantWeight(variant, row, weights) {
  const binary = row.scored ? 1 : 0;
  if (variant === 'binary') return binary;
  const w = checkWeight(weights, row.check);
  if (variant === 'weighted') return w ?? binary;
  if (variant === 'weighted-scored') return row.scored ? (w ?? 1) : 0;
  throw new Error(`unknown scoring variant ${variant}`);
}

/**
 * Points (deductions before category caps) per bucket under each variant, for
 * a list of matched rows carrying `points` (severity x confidence).
 */
export function variantPoints(rows, variants, weights) {
  const out = {};
  for (const v of variants) {
    const p = { right: 0, wrong: 0, off_topic: 0, unclear: 0, unlabelled: 0, total: 0 };
    for (const r of rows) {
      const d = r.points * variantWeight(v, r, weights);
      p[r.bucket] += d;
      p.total += d;
    }
    out[v] = p;
  }
  return out;
}

function share(p) {
  const r = (x) => Math.round(x * 100) / 100;
  return p.total ? `${Math.round((100 * p.right) / p.total)}% (${r(p.right)} of ${r(p.total)})` : 'n/a';
}

/**
 * The `--scoring` report: per set, the share of health-score points (before
 * category caps) that come from findings labelled right, under each variant.
 * Higher means the score is driven more by real problems.
 */
export function renderScoring(bySet, variants, weightsFile) {
  const lines = [
    '',
    '## Scoring variants',
    '',
    `Share of health-score points (before category caps) from findings labelled right. Weights: ${weightsFile}, train sets only.`,
    '',
    `| Set | Role | ${variants.join(' | ')} |`,
    `|---|---|${variants.map(() => '---').join('|')}|`,
  ];
  for (const [set, { role, points }] of Object.entries(bySet)) {
    lines.push(`| ${set} | ${role} | ${variants.map((v) => share(points[v])).join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}

/** The weights file as written: one line per check. */
export function serializeWeights(doc) {
  return JSON.stringify(doc, null, 2).replace(/\[\s+(\d+),\s+(\d+)\s+\]/g, '[$1, $2]') + '\n';
}
