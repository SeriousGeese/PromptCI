/**
 * #468: GitHub Actions output for `scan` and `review-diff`: inline annotations
 * (workflow commands) and a Markdown job summary.
 *
 * Both are opt-in by flag (`--github-annotations`, `--github-summary`) and never
 * switched on by `GITHUB_ACTIONS` alone, so a workflow that already calls the CLI
 * sees no change. Neither affects the exit code, the stdout report or any file
 * the commands write today.
 *
 * Finding text and file names come from the scanned repository and are untrusted
 * here. Annotation lines are escaped by the workflow-command rules, so a finding
 * cannot start a second command; the summary escapes or code-quotes the same
 * text, so it cannot add Markdown or HTML of its own.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { InstructionChangeFinding, IssueSeverity, PromptCiIssue, TopFix } from '@promptci/core';
import { severityRank } from './summary.js';

export type AnnotationLevel = 'error' | 'warning' | 'notice';

type Env = Record<string, string | undefined>;

/**
 * How many annotations of each level GitHub keeps for one step; more are dropped
 * without notice. GitHub's Actions limits page does not list this. The figure is
 * from GitHub community discussion 26680 (2020): "10 warning annotations and 10
 * error annotations per step" and "50 annotations per job". Notices came later
 * and are capped here at the same figure.
 */
export const ANNOTATIONS_PER_LEVEL_PER_STEP = 10;

/** The per-job figure from the same source. One step emits at most three levels' worth. */
export const ANNOTATIONS_PER_JOB = 50;

/** Rows a summary table lists before it says how many more there are (a step's summary is limited to 1 MiB). */
export const SUMMARY_MAX_ROWS = 50;

const LEVELS: AnnotationLevel[] = ['error', 'warning', 'notice'];

const LEVEL_BY_SEVERITY: Record<IssueSeverity, AnnotationLevel> = {
  critical: 'error',
  high: 'error',
  warning: 'warning',
  info: 'notice',
};

/** One finding, reduced to what an annotation and a summary row need. */
export type GithubFinding = {
  id: string;
  severity: IssueSeverity;
  title: string;
  /** The annotation body; may hold several lines. */
  message: string;
  /** Relative to the repository root GitHub sees, with forward slashes. Absent when the finding names no file inside it. */
  file?: string;
  line?: number;
  endLine?: number;
  /** A label for the summary in place of the severity (the broken-reference findings of `review-diff`). */
  label?: string;
};

/** Message data: the escapes of `escapeData` in actions/toolkit. */
export function escapeData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** A property value: the escapes of `escapeProperty` in actions/toolkit. */
export function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/**
 * The repository root annotations are relative to: `GITHUB_WORKSPACE` when set,
 * which is what GitHub resolves an annotation's `file` against, else the scan
 * path. The two differ when `--path` names a subdirectory.
 */
export function annotationRoot(scanRoot: string, env: Env = process.env): string {
  const workspace = env.GITHUB_WORKSPACE;
  return workspace ? path.resolve(workspace) : scanRoot;
}

/**
 * `filePath` (absolute, or relative to `baseDir` as some detectors report it)
 * as a forward-slash path under `root`; `undefined` when it lies outside `root`.
 */
export function toAnnotationPath(filePath: string, baseDir: string, root: string): string | undefined {
  if (filePath === '') return undefined;
  const rel = path.relative(root, path.resolve(baseDir, filePath));
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

function positiveLine(n: number | undefined): number | undefined {
  return n !== undefined && Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Scan findings. `baseDir` is what a relative finding path is relative to: the scan path. */
export function findingsFromIssues(issues: PromptCiIssue[], baseDir: string, root: string): GithubFinding[] {
  return issues.map((issue) => {
    const loc = issue.locations[0];
    const rawPath = loc?.filePath ?? issue.filePaths[0];
    const file = rawPath !== undefined ? toAnnotationPath(rawPath, baseDir, root) : undefined;
    const line = file !== undefined ? positiveLine(loc?.startLine) : undefined;
    const endLine = line !== undefined ? positiveLine(loc?.endLine) : undefined;
    return {
      id: issue.id,
      severity: issue.severity,
      title: issue.title,
      message: issue.recommendation ? `${issue.summary}\n${issue.recommendation}` : issue.summary,
      ...(file !== undefined ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined && line !== undefined && endLine > line ? { endLine } : {}),
    };
  });
}

/** `review-diff`'s broken-reference findings, whose paths are relative to the git root. */
export function findingsFromBrokenReferences(
  findings: InstructionChangeFinding[],
  repoRoot: string,
  root: string,
): GithubFinding[] {
  return findings.map((f) => {
    const file = toAnnotationPath(f.path, repoRoot, root);
    const line = file !== undefined ? positiveLine(f.line) : undefined;
    return {
      id: f.id,
      // A blocking one fails --fail-on-regression, so it is never shown as less than an error.
      severity: f.blocking && severityRank(f.severity) < severityRank('high') ? 'high' : f.severity,
      title: f.title,
      message: f.detail,
      label: f.blocking ? 'blocking' : 'review',
      ...(file !== undefined ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
    };
  });
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Highest severity first; then file, line, title and id, so equal severities keep one order on every run. */
export function sortFindings(findings: GithubFinding[]): GithubFinding[] {
  return [...findings].sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      compareText(a.file ?? '', b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareText(a.title, b.title) ||
      compareText(a.id, b.id),
  );
}

/** One `::level file=…,line=…,title=…::message` line. */
export function formatAnnotation(finding: GithubFinding): string {
  const props: string[] = [];
  if (finding.file !== undefined) props.push(`file=${escapeProperty(finding.file)}`);
  if (finding.line !== undefined) props.push(`line=${finding.line}`);
  if (finding.endLine !== undefined) props.push(`endLine=${finding.endLine}`);
  props.push(`title=${escapeProperty(`PromptCI: ${finding.title}`)}`);
  return `::${LEVEL_BY_SEVERITY[finding.severity]} ${props.join(',')}::${escapeData(finding.message)}`;
}

export type AnnotationPlan = {
  /** The workflow-command lines to print, highest severity first. */
  lines: string[];
  annotated: number;
  /** Findings past the cap for their level, which got no annotation. */
  omitted: number;
  omittedByLevel: Record<AnnotationLevel, number>;
};

/** The annotations for `findings`, at most `perLevel` of each level, taking the highest severities first. */
export function planAnnotations(
  findings: GithubFinding[],
  perLevel: number = ANNOTATIONS_PER_LEVEL_PER_STEP,
): AnnotationPlan {
  const used: Record<AnnotationLevel, number> = { error: 0, warning: 0, notice: 0 };
  const omittedByLevel: Record<AnnotationLevel, number> = { error: 0, warning: 0, notice: 0 };
  const lines: string[] = [];
  for (const finding of sortFindings(findings)) {
    const level = LEVEL_BY_SEVERITY[finding.severity];
    if (used[level] >= perLevel) {
      omittedByLevel[level] += 1;
      continue;
    }
    used[level] += 1;
    lines.push(formatAnnotation(finding));
  }
  return {
    lines,
    annotated: lines.length,
    omitted: omittedByLevel.error + omittedByLevel.warning + omittedByLevel.notice,
    omittedByLevel,
  };
}

/** One line saying what the cap left out, or `undefined` when nothing was. Plain text built from counts only. */
export function omittedNote(plan: AnnotationPlan): string | undefined {
  if (plan.omitted === 0) return undefined;
  const parts = LEVELS.filter((l) => plan.omittedByLevel[l] > 0).map((l) => `${plan.omittedByLevel[l]} ${l}`);
  return (
    `${plan.annotated} of ${plan.annotated + plan.omitted} findings are annotated inline. ` +
    `${plan.omitted} more (${parts.join(', ')}) are not: GitHub keeps at most ` +
    `${ANNOTATIONS_PER_LEVEL_PER_STEP} annotations of each level per step.`
  );
}

// ---------------------------------------------------------------------------
// Summary Markdown
// ---------------------------------------------------------------------------

/**
 * Untrusted text as inline Markdown that renders as the text itself. Line breaks
 * and other control characters become spaces (a table row is one line), `&`, `<`
 * and `>` become entities, and the punctuation that opens Markdown syntax is
 * backslash-escaped.
 */
export function escapeMarkdown(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|~#!]/g, '\\$&');
}

/**
 * Untrusted text as a code span for a table cell. Text holding a backtick cannot
 * be quoted safely by a fixed fence, so it is escaped as plain text instead.
 */
export function codeSpan(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  if (flat === '' || flat.includes('`')) return escapeMarkdown(flat);
  // In a GFM table a pipe ends the cell even inside a code span, unless escaped.
  return `\`${flat.replace(/\|/g, '\\|')}\``;
}

function location(finding: GithubFinding): string {
  if (finding.file === undefined) return '';
  return codeSpan(finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file);
}

function findingsTable(findings: GithubFinding[]): string[] {
  const sorted = sortFindings(findings);
  const lines = ['| Severity | Finding | Location |', '| --- | --- | --- |'];
  for (const f of sorted.slice(0, SUMMARY_MAX_ROWS)) {
    lines.push(`| ${f.label ?? f.severity} | ${escapeMarkdown(f.title)} | ${location(f)} |`);
  }
  if (sorted.length > SUMMARY_MAX_ROWS) {
    lines.push('', `${sorted.length - SUMMARY_MAX_ROWS} more are not listed here; the scan report has all of them.`);
  }
  return lines;
}

function severityCounts(findings: GithubFinding[]): string {
  const order: IssueSeverity[] = ['critical', 'high', 'warning', 'info'];
  const parts = order
    .map((s) => ({ s, n: findings.filter((f) => f.severity === s).length }))
    .filter(({ n }) => n > 0)
    .map(({ s, n }) => `${n} ${s}`);
  return parts.length > 0 ? parts.join(' · ') : 'none';
}

function topFixesSection(topFixes: TopFix[]): string[] {
  if (topFixes.length === 0) return [];
  const lines = ['', '### Top fixes', ''];
  topFixes.forEach((fix, i) => {
    const action = fix.suggestedAction ? `: ${escapeMarkdown(fix.suggestedAction)}` : '';
    lines.push(`${i + 1}. **${escapeMarkdown(fix.title)}**${action}`);
  });
  return lines;
}

function annotationSection(plan: AnnotationPlan | undefined): string[] {
  const note = plan ? omittedNote(plan) : undefined;
  return note ? ['', note] : [];
}

export type ScanSummaryInput = {
  healthScore: number;
  /** The findings listed: every finding, or only the new ones when a baseline was loaded. */
  findings: GithubFinding[];
  /** Set when a baseline was loaded: how many findings it holds back from the list. */
  baselinedCount?: number;
  topFixes: TopFix[];
  /** Present when annotations were also emitted. */
  plan?: AnnotationPlan;
};

export function renderScanSummary(input: ScanSummaryInput): string {
  const lines = ['## PromptCI instruction health', '', `**Health score: ${input.healthScore}/100**`, ''];
  const heading = input.baselinedCount !== undefined ? 'New findings' : 'Findings';
  lines.push(`${heading}: ${severityCounts(input.findings)}`);
  if (input.baselinedCount !== undefined) {
    lines.push('', `${input.baselinedCount} finding(s) are in the baseline and not listed.`);
  }
  if (input.findings.length > 0) {
    lines.push('', `### ${heading}`, '', ...findingsTable(input.findings));
  }
  lines.push(...topFixesSection(input.topFixes), ...annotationSection(input.plan), '');
  return lines.join('\n');
}

export type ReviewDiffSummaryInput = {
  /** The `--base` value as the user gave it: untrusted. */
  baseRef: string;
  baseScore: number;
  currentScore: number;
  newFindings: GithubFinding[];
  resolvedCount: number;
  brokenReferences: GithubFinding[];
  topFixes: TopFix[];
  plan?: AnnotationPlan;
};

export function renderReviewDiffSummary(input: ReviewDiffSummaryInput): string {
  const delta = input.currentScore - input.baseScore;
  const lines = [
    '## PromptCI branch review',
    '',
    `**Health score: ${input.baseScore} → ${input.currentScore} (${delta >= 0 ? '+' : ''}${delta})** ` +
      `compared to ${codeSpan(input.baseRef)}`,
    '',
    `New findings: ${severityCounts(input.newFindings)} · Resolved: ${input.resolvedCount}`,
  ];
  if (input.newFindings.length > 0) {
    lines.push('', '### New findings', '', ...findingsTable(input.newFindings));
  }
  if (input.brokenReferences.length > 0) {
    lines.push('', '### References this change breaks', '', ...findingsTable(input.brokenReferences));
  }
  lines.push(...topFixesSection(input.topFixes), ...annotationSection(input.plan), '');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

export type GithubOutputOptions = {
  annotations: boolean;
  summary: boolean;
  /**
   * True when stdout carries a machine-readable report (`--json`, `--format`).
   * The annotation lines then go to stderr so stdout still parses.
   */
  stdoutIsReport: boolean;
  /** Everything to annotate, in any order. */
  findings: GithubFinding[];
  /** Builds the summary; given the annotation plan when annotations are on. */
  renderSummary: (plan: AnnotationPlan | undefined) => string;
  env?: Env;
};

/**
 * Prints the annotations and appends the summary. Never throws and never exits:
 * a summary file that cannot be written is a note on stderr, not a failed run.
 */
export async function emitGithubOutput(options: GithubOutputOptions): Promise<void> {
  if (!options.annotations && !options.summary) return;
  const env = options.env ?? process.env;

  let plan: AnnotationPlan | undefined;
  if (options.annotations) {
    plan = planAnnotations(options.findings);
    const note = omittedNote(plan);
    const text = [...plan.lines, ...(note ? [`PromptCI: ${note}`] : [])].map((l) => `${l}\n`).join('');
    if (text !== '') (options.stdoutIsReport ? process.stderr : process.stdout).write(text);
  }

  const summaryFile = env.GITHUB_STEP_SUMMARY;
  if (options.summary && summaryFile) {
    try {
      await fs.appendFile(summaryFile, `${options.renderSummary(plan)}\n`, 'utf8');
    } catch (err) {
      process.stderr.write(
        `PromptCI: could not write the job summary: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }
}
