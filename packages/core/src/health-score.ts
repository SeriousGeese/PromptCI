/**
 * Health score computation and top-fix selection for PromptCI.
 *
 * Both functions are pure and deterministic — no randomness, same output
 * for the same input regardless of call order.
 */

import type { IssueCategory, IssueSeverity, PromptCiIssue, TopFix } from './types.js';

const SEVERITY_WEIGHT: Record<IssueSeverity, number> = {
  critical: 18,
  high: 10,
  warning: 4,
  info: 1,
};

/**
 * BUG-D1: Per-category maximum deduction caps.
 *
 * Without these, a repo with 30+ dead-reference warnings (structure category)
 * accumulates >100 points of penalty and bottoms out at 0 even when all other
 * detectors are clean. Caps prevent a single noisy category from dominating the
 * score while still penalising repos that genuinely have many issues. (Dead
 * references are unscored since PromptCI#395; the cap still bounds the rest of
 * the category.)
 */
const CATEGORY_DEDUCTION_CAP: Partial<Record<IssueCategory, number>> = {
  structure: 30,          // dead references before #395; now other structure findings
  stale_instruction: 15,
  duplicate: 20,
  vague_guidance: 10,
  ai_config: 25,          // skills/subagents/hooks/mcp/cursor config checks
};

/**
 * Tag on every possible-lost-rule finding (#624): a rule the base of a directive comparison had
 * and no agent can reach now. They share one deduction bucket, capped at 40 points: an edit that
 * drops every rule of an otherwise clean repository scores 60, and the comparison, which matches
 * by wording, cannot take a score to zero on its own.
 */
export const LOST_DIRECTIVE_TAG = 'lost-directive';
/** Tag on a possible-lost-rule finding whose rule named a command to run. It costs twice the points. */
export const LOST_COMMAND_TAG = 'lost-command';
/** Tag on a possible-lost-rule finding whose rule was a prohibition. It costs twice the points. */
export const LOST_PROHIBITION_TAG = 'lost-prohibition';

/**
 * Deduction caps for groups that cut across a category. Each tagged group
 * gets its own bucket; the rest of the `security` category stays uncapped.
 *
 * - `supply-chain` (8): unpinned GitHub Actions are `security` findings, but
 *   they describe CI configuration, not instruction health: uncapped, one
 *   finding per unpinned action took ~25 points off an otherwise healthy repo
 *   that simply uses tag-pinned third-party actions. Since pcic-1ik0.3 they are
 *   unscored as well; the cap still bounds an action-pin finding from an
 *   earlier release that a consumer re-scores (it carries no unscored tag).
 * - `skill-supply-chain` (15): findings about installed third-party skills,
 *   not the repo's own instruction health: uncapped, one noisy skill could
 *   zero an otherwise healthy score.
 *
 * - `lost-directive` (40): see {@link LOST_DIRECTIVE_TAG}.
 *
 * Capped, they stay visible (and still sort into top fixes by severity, and
 * `--fail-on high` still gates CI on them) without dominating the score.
 */
const TAG_DEDUCTION_CAP: Record<string, number> = {
  'supply-chain': 8,
  'skill-supply-chain': 15,
  [LOST_DIRECTIVE_TAG]: 40,
};

/**
 * Tags that multiply a finding's points (#624). A lost command or prohibition is harder to make
 * up for than an ordinary rule: nothing else in the files says what to run or what never to do. A
 * finding with several of these tags takes the largest factor once.
 */
const TAG_POINT_FACTOR: Record<string, number> = {
  [LOST_COMMAND_TAG]: 2,
  [LOST_PROHIBITION_TAG]: 2,
};

/**
 * Tag on a finding that is reported but costs no health-score points
 * (pcic-1ik0.3, PromptCI#158). Used for checks that fire on nearly every
 * repository and so say little about any one of them: the repository-level
 * "agent-practice guidance not found" finding and the per-workflow unpinned
 * GitHub Actions finding. They still appear in the report, the JSON and SARIF,
 * the baseline and `--fail-on`; they rank after every scored finding in top
 * fixes.
 *
 * Since PromptCI#395 it also marks checks not yet accurate enough to score:
 * dead references (instruction files and skills), command validity and the
 * stale-content check. They were right on 4%, 3%, 22% and 0% of findings on
 * repositories nobody tuned them on; a check counts toward the score once it is
 * about 80% right there. Their findings stay at `warning` or below.
 *
 * Since PromptCI#561 it also marks a size finding that restates another one:
 * when one oversized file alone is the cause of more than one of the per-file
 * size finding, the Codex chain limit and the always-loaded total, the
 * strongest is scored and the others carry this tag and name it. Those keep
 * their severity.
 */
export const UNSCORED_TAG = 'unscored';

/**
 * Tag on a finding whose recommendation is that no change is needed: it is
 * reported for information (an eval found the suggested sentence made no
 * difference, or a size note about a file no agent loads on its own). A
 * consumer can read the tag instead of the recommendation's wording, for
 * example to offer no fix for it. Such a finding carries no `fixRecipe` and no
 * `fixEdits`. Always appended after any tag a consumer reads by position.
 */
export const NO_CHANGE_TAG = 'no-change-needed';

/** False for a finding tagged {@link UNSCORED_TAG}, which the health score skips. */
export function isScored(issue: PromptCiIssue): boolean {
  return !(issue.tags ?? []).includes(UNSCORED_TAG);
}

/**
 * The points a scored finding takes off the health score before any cap: its
 * severity weight times its confidence, times the factor of a tag in
 * `TAG_POINT_FACTOR` when it carries one. Also how "the strongest" of several
 * findings about one cause is chosen (see `scoreSharedCauseOnce` in context-bloat.ts).
 */
export function scorePoints(issue: Pick<PromptCiIssue, 'severity' | 'confidence' | 'tags'>): number {
  let factor = 1;
  for (const tag of issue.tags ?? []) {
    if (Object.hasOwn(TAG_POINT_FACTOR, tag)) factor = Math.max(factor, TAG_POINT_FACTOR[tag]!);
  }
  return (SEVERITY_WEIGHT[issue.severity] ?? 0) * issue.confidence * factor;
}

/** The cap bucket an issue's deduction counts against, if any. */
function deductionBucket(issue: PromptCiIssue): { key: string; cap: number } | undefined {
  for (const tag of issue.tags ?? []) {
    const cap = Object.hasOwn(TAG_DEDUCTION_CAP, tag) ? TAG_DEDUCTION_CAP[tag] : undefined;
    if (cap !== undefined) return { key: `tag:${tag}`, cap };
  }
  const cap = CATEGORY_DEDUCTION_CAP[issue.category];
  return cap !== undefined ? { key: issue.category, cap } : undefined;
}

/**
 * Compute a health score from 0–100 based on issue severity and confidence.
 *
 * Starts at 100. Each issue subtracts its {@link scorePoints}, subject to
 * per-category caps so a single noisy detector cannot drive the score to zero on
 * its own. A finding tagged {@link UNSCORED_TAG} subtracts nothing.
 *
 * Result is clamped to [0, 100] and rounded to the nearest integer.
 */
export function computeHealthScore(issues: PromptCiIssue[]): number {
  let score = 100;
  const categoryDeductions = new Map<string, number>();

  for (const issue of issues) {
    if (!isScored(issue)) continue;
    const deduction = scorePoints(issue);
    const bucket = deductionBucket(issue);

    if (bucket !== undefined) {
      const soFar = categoryDeductions.get(bucket.key) ?? 0;
      const allowed = Math.max(0, bucket.cap - soFar);
      const actual = Math.min(deduction, allowed);
      categoryDeductions.set(bucket.key, soFar + actual);
      score -= actual;
    } else {
      score -= deduction;
    }
  }

  return Math.round(Math.max(0, Math.min(100, score)));
}

const IMPACT_WEIGHT: Record<'high' | 'medium' | 'low', number> = {
  high: 3,
  medium: 2,
  low: 1,
};

/**
 * Classify the likely blast-radius impact of an issue.
 */
export function getIssueImpact(issue: PromptCiIssue): 'high' | 'medium' | 'low' {
  if (issue.impact) return issue.impact;

  const cat = issue.category;
  const title = issue.title.toLowerCase();

  // 1. Security & Privacy -> High
  if (
    cat === 'security' ||
    title.includes('secret') ||
    title.includes('auth') ||
    title.includes('supabase') ||
    title.includes('service role') ||
    title.includes('upload')
  ) {
    return 'high';
  }

  // 2. Build Validation & Commands -> High
  if (
    cat === 'command_validity' ||
    title.includes('build') ||
    title.includes('test') ||
    title.includes('lint') ||
    title.includes('run script') ||
    title.includes('package manager') ||
    title.includes('workflow')
  ) {
    return 'high';
  }

  // 3. Deployment -> High
  if (title.includes('deploy') || title.includes('vercel') || title.includes('ci/cd') || title.includes('release')) {
    return 'high';
  }

  // 4. Architecture & Framework choices -> High
  if (
    title.includes('framework') ||
    title.includes('router') ||
    title.includes('database') ||
    title.includes('version conflict') ||
    title.includes('package manager mismatch')
  ) {
    return 'high';
  }

  // 5. Tool Behavior / Agent Practices -> High
  if (
    cat === 'agent_practices' ||
    title.includes('verification') ||
    title.includes('scope') ||
    title.includes('read-before-edit') ||
    title.includes('honesty') ||
    title.includes('plan-first')
  ) {
    return 'high';
  }

  // 6. Style & Low-Risk Duplication -> Low
  if (cat === 'vague_guidance' || cat === 'duplicate' || title.includes('duplicate') || title.includes('vague')) {
    return 'low';
  }

  return 'medium';
}

/**
 * Select up to 3 top fixes from the issue list.
 *
 * Priority order (descending):
 *   0. Scored before unscored (an unscored finding is a top fix only when
 *      fewer than three categories have a scored one)
 *   1. Severity weight (critical → high → warning → info)
 *   2. Confidence (higher first)
 *   3. Blast-radius impact (high → medium → low)
 *   4. Number of files affected (more files = higher priority)
 *   5. Category string (alphabetical, for stable tie-breaking)
 *   6. Issue id (alphabetical, final stable tie-breaker)
 *
 * At most one fix per category is included to keep top-fixes diverse and
 * actionable — the highest-priority issue per category wins.
 */
export function selectTopFixes(issues: PromptCiIssue[]): TopFix[] {
  const sorted = [...issues].sort((a, b) => {
    const scoredDiff = Number(isScored(b)) - Number(isScored(a));
    if (scoredDiff !== 0) return scoredDiff;

    const weightDiff =
      (SEVERITY_WEIGHT[b.severity] ?? 0) - (SEVERITY_WEIGHT[a.severity] ?? 0);
    if (weightDiff !== 0) return weightDiff;

    const confDiff = b.confidence - a.confidence;
    if (confDiff !== 0) return confDiff;

    const impactDiff =
      IMPACT_WEIGHT[getIssueImpact(b)] - IMPACT_WEIGHT[getIssueImpact(a)];
    if (impactDiff !== 0) return impactDiff;

    const filesDiff = b.filePaths.length - a.filePaths.length;
    if (filesDiff !== 0) return filesDiff;

    const catDiff = a.category.localeCompare(b.category);
    if (catDiff !== 0) return catDiff;

    return a.id.localeCompare(b.id);
  });

  const fixes: TopFix[] = [];
  const seenCategories = new Set<string>();

  for (const issue of sorted) {
    if (fixes.length >= 3) break;
    // One fix per category — avoids flooding top-fixes with e.g. 3 duplicate issues
    if (seenCategories.has(issue.category)) continue;
    seenCategories.add(issue.category);

    fixes.push({
      title: issue.title,
      reason: issue.summary,
      suggestedAction: issue.recommendation,
    });
  }

  return fixes;
}
