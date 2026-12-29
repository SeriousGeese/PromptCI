import * as nodePath from 'node:path';
import { buildEstimateLink } from './estimate-link.js';
import { deferralNotes, describeTokenEstimator, ignoreNotes } from '@promptci/core';
import type { IssueSeverity, PromptCiIssue, ScanReport, TopFix, HistoryEntry } from '@promptci/core';

export type SummaryOptions = {
  mdPath?: string;
  jsonPath?: string;
  /** The archived entry from the previous scan, used to show a score delta. */
  previousEntry?: HistoryEntry | null;
};

const SEVERITY_EMOJI: Record<IssueSeverity, string> = {
  critical: '🔴',
  high: '🟠',
  warning: '🟡',
  info: '🔵',
};

const SEVERITIES: IssueSeverity[] = ['critical', 'high', 'warning', 'info'];

const SEVERITY_RANK: Record<IssueSeverity, number> = {
  critical: 3,
  high: 2,
  warning: 1,
  info: 0,
};

export function severityRank(s: IssueSeverity): number {
  return SEVERITY_RANK[s];
}

export function meetsThreshold(severity: IssueSeverity, threshold: IssueSeverity): boolean {
  return severityRank(severity) >= severityRank(threshold);
}

export function anyIssuesMeetThreshold(report: ScanReport, threshold: IssueSeverity): boolean {
  return report.issues.some((i: PromptCiIssue) => meetsThreshold(i.severity, threshold));
}

function formatDelta(current: number, previous: number): string {
  const diff = current - previous;
  if (diff > 0) return `  \x1b[32m(↑${diff} vs last run)\x1b[0m`;
  if (diff < 0) return `  \x1b[31m(↓${Math.abs(diff)} vs last run)\x1b[0m`;
  return `  \x1b[90m(= no change vs last run)\x1b[0m`;
}

/** A base label or a note on one terminal line: control characters would otherwise reach the terminal as written. */
function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
}

/** How many of the lost rules the score counts: not the ones suppressed, turned off or deferred, or that repeat another. */
function lostRulesScored({ lost, scored }: { lost: number; scored: number }): string {
  if (scored >= lost) return ' (scored)';
  const why = 'suppressed, off, deferred or a repeat';
  return scored === 0 ? ` (none scored: ${why})` : ` (${scored} scored; ${lost - scored} not: ${why})`;
}

export function formatSummary(report: ScanReport, options: SummaryOptions = {}): string {
  const { healthScore, issues, topFixes } = report;

  const counts: Partial<Record<IssueSeverity, number>> = {};
  for (const issue of issues) {
    counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
  }

  const countParts = SEVERITIES.filter((s) => (counts[s] ?? 0) > 0)
    .map((s) => `${SEVERITY_EMOJI[s]} ${counts[s]!} ${s}`)
    .join(' · ');

  const delta =
    options.previousEntry != null ? formatDelta(healthScore, options.previousEntry.healthScore) : '';

  let healthScoreLine = `  Health score: ${healthScore}/100`;
  if (report.trend) {
    const t = report.trend;
    const diff = t.scoreDelta;
    let deltaStr: string;
    if (diff > 0) deltaStr = `\x1b[32m(+${diff} vs last scan)\x1b[0m`;
    else if (diff < 0) deltaStr = `\x1b[31m(${diff} vs last scan)\x1b[0m`;
    else deltaStr = `\x1b[90m(+0 vs last scan)\x1b[0m`;

    healthScoreLine += ` ${deltaStr}; new issues: ${t.newIssuesCount}; resolved: ${t.resolvedIssuesCount}`;
  } else if (options.previousEntry != null) {
    healthScoreLine += delta;
  }

  const lines: string[] = [];
  lines.push('');
  lines.push('✔ Scan complete');
  lines.push('');
  lines.push(healthScoreLine);
  lines.push(`  Issues: ${countParts || 'none'}`);

  if (report.trend && report.trend.streak > 0) {
    lines.push(`  Streak: ${report.trend.streak} scan(s) without high/critical issues`);
  }

  if (report.newIssues !== undefined && report.baselinedIssues !== undefined) {
    lines.push(
      `  Baseline: ${report.baselinedIssues.length} issues in baseline, ` +
        `${report.newIssues.length} new issues.`,
    );
  }

  // #624: what the comparison with a base found. Only a lost rule is a finding and is scored.
  const comparison = report.directiveComparison;
  if (comparison) {
    lines.push(
      `  Compared with ${oneLine(comparison.base)}: ${comparison.lost} possible lost rule${comparison.lost === 1 ? '' : 's'}${lostRulesScored(comparison)}; ` +
        `not scored: ${comparison.weakened} weakened, ${comparison.moved} moved, ${comparison.reworded} reworded (promptci diff lists them)`,
    );
    for (const note of comparison.incomplete ?? []) lines.push(`  Note: the comparison with the base is incomplete: ${oneLine(note)}`);
  }

  const hiddenCount = report.hiddenHints?.length ?? 0;
  if (hiddenCount > 0) {
    lines.push(`  Hidden: ${hiddenCount} cross-reference hint${hiddenCount === 1 ? '' : 's'} (--cross-reference-hints lists ${hiddenCount === 1 ? 'it' : 'them'})`);
  }

  const suppressedCount = report.suppressedIssues?.length ?? 0;
  if (suppressedCount > 0) {
    lines.push(`  Suppressed: ${suppressedCount} (see report for details)`);
  }

  // #491: findings set aside by a deferral, and what is about to end or has ended.
  const deferred = report.checks?.deferred ?? [];
  if (deferred.length > 0) {
    const findings = deferred.reduce((sum, entry) => sum + entry.findings.length, 0);
    lines.push(
      `  Deferred: ${findings} ${findings === 1 ? 'finding' : 'findings'} from ${deferred.length} ` +
        `${deferred.length === 1 ? 'check' : 'checks'}, not scored or gated on (see report for details)`,
    );
  }
  for (const note of deferralNotes(report.checks)) lines.push(`  Note: ${note}`);
  // #493: inline ignores whose end date does not hold, is missing on a security finding, or is near.
  for (const note of ignoreNotes(report.ignores)) lines.push(`  Note: ${note}`);

  if (report.metrics && report.metrics.instructionFileCount > 0) {
    const tokens = report.metrics.estimatedInstructionTokens;
    const addressable = Math.min(report.metrics.estimatedAddressableTokens ?? 0, tokens);
    lines.push('');
    // #270: one agent's context, named; other tools' files are not added to it.
    const agent = report.metrics.largestContextAgent;
    // #625: the measured quantity is the instruction tokens an agent sends with each request.
    lines.push(`  Instruction tokens per request: ${tokens}${agent ? ` (${agent}, the largest per-agent context)` : ''}`);
    lines.push(`  In flagged sections: up to ${addressable}`);
    const estimator = report.metrics.tokenEstimator;
    if (estimator) lines.push(`  Token estimate: ${describeTokenEstimator(estimator)}`);
    lines.push(`  Estimate savings: ${buildEstimateLink(tokens, addressable)}`);
  }

  // Shown on its own: a README-only repo has no always-loaded files at all.
  if (report.metrics?.estimatedReferenceDocTokens) {
    lines.push('');
    lines.push(
      `  Reference docs (README, CONTRIBUTING; not loaded unless imported): ${report.metrics.estimatedReferenceDocTokens}`,
    );
  }

  if (topFixes.length > 0) {
    lines.push('');
    lines.push('  Top fixes:');
    topFixes.forEach((fix: TopFix, i: number) => {
      lines.push(`    ${i + 1}. ${fix.title}`);
    });
  }

  const toRel = (p: string) => nodePath.relative(process.cwd(), p) || p;
  const outputLines: string[] = [];
  if (options.mdPath) outputLines.push(`    Markdown : ${toRel(options.mdPath)}`);
  if (options.jsonPath) outputLines.push(`    JSON     : ${toRel(options.jsonPath)}`);
  if (outputLines.length > 0) {
    lines.push('');
    lines.push('  Output:');
    lines.push(...outputLines);
  }

  lines.push('');
  return lines.join('\n');
}
