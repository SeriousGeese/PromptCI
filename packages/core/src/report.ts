/**
 * Markdown and JSON report generation for PromptCI scan results.
 */

import * as fs from 'node:fs/promises';
import * as nodePath from 'node:path';
import type { IssueSeverity, PromptCiIssue, ReportDirectiveComparison, ScanReport, ScanReportJson, ScanTrend } from './types.js';
import { computeFingerprint, earlierFingerprints } from './baseline.js';
import type { FingerprintableIssue } from './baseline.js';
import { writeTargetWithinRoot } from './path-containment.js';
import { snippet, visibleText } from './evidence.js';
import { roundSig2 } from './model-pricing.js';
import { deferralNotes, formatDaysLeft, isSecurityCheck } from './check-overrides.js';
import { ignoreNotes } from './suppression.js';
import { RULE_REGISTRY } from './rule-registry.js';
import type { AgentCostEstimate, CostEstimate } from './model-pricing.js';
import { PER_REQUEST_NOTE } from './token-calibration.js';
import type { TokenEstimatorInfo } from './token-calibration.js';

export type WriteReportOptions = {
  /** Override path for the markdown report (default: <repoPath>/.promptci/latest.md) */
  mdPath?: string;
  /** Override path for the JSON report (default: <repoPath>/.promptci/report.json) */
  jsonPath?: string;
  /**
   * If false, skip archiving the previous report before overwriting.
   * Defaults to true. Set to false when writing to custom paths.
   */
  archive?: boolean;
};

/**
 * One entry in the history index — a compact summary of a single past scan.
 * Stored in .promptci/history/index.json as an append-only array.
 */
export type HistoryEntry = {
  /** ISO-8601 timestamp of when the scan was run. */
  generatedAt: string;
  /** Health score at time of scan (0–100). */
  healthScore: number;
  /** Issue counts by severity. */
  issueCount: {
    critical: number;
    high: number;
    warning: number;
    info: number;
  };
  /** Path to the archived markdown report, relative to the repo root. */
  archiveMdPath: string;
  /** Path to the archived JSON report, relative to the repo root. */
  archiveJsonPath: string;
};

const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  critical: 'CRITICAL',
  high: 'HIGH',
  warning: 'WARNING',
  info: 'INFO',
};

const SEVERITY_EMOJI: Record<IssueSeverity, string> = {
  critical: '🔴',
  high: '🟠',
  warning: '🟡',
  info: '🔵',
};

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  critical: 0,
  high: 1,
  warning: 2,
  info: 3,
};

// Title-case severity names for group headings (SEVERITY_LABEL is SHOUTING).
const SEVERITY_TITLE: Record<IssueSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  warning: 'Warning',
  info: 'Info',
};

const SEVERITY_ANCHOR: Record<IssueSeverity, string> = {
  critical: 'issues-critical',
  high: 'issues-high',
  warning: 'issues-warning',
  info: 'issues-info',
};

// Cap the "Files Scanned" enumeration so a large repo does not bury the report
// under an unbounded list. The header still reports the true total; overflow is
// summarised as "…and N more".
const FILES_SCANNED_CAP = 50;

/**
 * One rendered issue group: a stable anchor, a display heading (with its own
 * count), and the issues that belong to it, already sorted.
 */
type IssueGroup = {
  anchor: string;
  heading: string;
  issues: PromptCiIssue[];
};

/**
 * Partition issues into one group per severity, so each heading's count is the
 * summary line's count for that severity. Every category, `ai_config` included,
 * sits in its severity's group (a separate "AI Setup" group listed above the
 * severities made the Warning count disagree with the summary line). Groups
 * with no issues are omitted so the TOC only lists real sections. Ordering
 * within each group reuses `sortedIssues` for stability.
 */
function buildIssueGroups(issues: PromptCiIssue[]): IssueGroup[] {
  const groups: IssueGroup[] = [];

  const bySeverity = groupIssuesBySeverity(issues);
  for (const sev of ['critical', 'high', 'warning', 'info'] as IssueSeverity[]) {
    const list = sortedIssues(bySeverity.get(sev)!);
    if (list.length === 0) continue;
    groups.push({
      anchor: SEVERITY_ANCHOR[sev],
      heading: `${SEVERITY_EMOJI[sev]} ${SEVERITY_TITLE[sev]} (${list.length})`,
      issues: list,
    });
  }

  return groups;
}

/**
 * Return a path relative to repoPath for display in reports.
 * Falls back to the absolute path if the relative form escapes the repo root.
 */
function relPath(absPath: string, repoPath: string): string {
  const rel = nodePath.relative(repoPath, absPath);
  if (!rel || rel.startsWith('..')) return absPath;
  return rel;
}

type TrendIssueLike = {
  id?: string;
  category?: string;
  severity?: string;
  title?: string;
  filePaths?: string[];
  evidence?: string[];
  /** A grouped finding's stable identity (see `PromptCiIssue.fingerprintKey`). */
  fingerprintKey?: string;
  /** See `PromptCiIssue.fingerprintKeySupersedesContent`. */
  fingerprintKeySupersedesContent?: unknown;
  /** A reworded finding's earlier wording (see `PromptCiIssue.fingerprintBasis`). */
  fingerprintBasis?: { title?: unknown; evidence?: unknown; filePaths?: unknown };
};

/**
 * Issue identity for the trend, delegated to the baseline's fingerprint so
 * both answer "is this the same issue?" the same way.
 *
 * The trend used to hash severity into its own key and leave evidence out.
 * A finding that merely got worse therefore vanished from one side and
 * appeared on the other — reported as one resolved plus one new issue, while
 * the baseline, reading the same two scans, correctly reported a single
 * issue whose severity had risen.
 */
function trendIssueKey(issue: TrendIssueLike, repoPath?: string): string {
  return computeFingerprint(trendFingerprintable(issue), repoPath);
}

/** The fields of a live or rehydrated issue that its fingerprint is computed from. */
function trendFingerprintable(issue: TrendIssueLike): FingerprintableIssue {
  return {
    category: issue.category ?? '',
    title: issue.title ?? '',
    filePaths: issue.filePaths ?? [],
    evidence: issue.evidence ?? [],
    // Carried through so a grouped finding whose list changed is the same
    // issue in the trend too, as it is in the baseline and SARIF.
    ...(typeof issue.fingerprintKey === 'string' ? { fingerprintKey: issue.fingerprintKey } : {}),
    ...(issue.fingerprintKeySupersedesContent === true ? { fingerprintKeySupersedesContent: true } : {}),
    // A previous report.json carries it too, so a reworded finding is the same issue in the trend.
    ...(typeof issue.fingerprintBasis?.title === 'string' && Array.isArray(issue.fingerprintBasis.evidence)
      ? {
          fingerprintBasis: {
            title: issue.fingerprintBasis.title,
            evidence: issue.fingerprintBasis.evidence as string[],
            ...(Array.isArray(issue.fingerprintBasis.filePaths)
              ? { filePaths: issue.fingerprintBasis.filePaths as string[] }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * No pre-dedup by raw id here. That guard (R2) belonged to the old
 * severity+idFamily key; with content-based fingerprints, exact duplicates
 * already collapse in the callers' Sets, and skipping on a repeated id would
 * silently drop a DISTINCT finding that happens to share an id — the very
 * detector-bug class R2 existed to keep out of the counts. The baseline
 * (createBaseline/filterNewIssues) keeps both findings in that case, and after
 * issue-identity unification the trend must agree with it.
 */
function trendIssueKeys(issues: TrendIssueLike[], repoPath?: string): string[] {
  return issues.map((issue) => trendIssueKey(issue, repoPath));
}

/**
 * `~$0.012`, `~$1.0`, `~$25`: a cost already rounded to 2 significant figures,
 * always shown with exactly 2 (trailing zero kept), never in exponent form.
 */
function fmtUsd(n: number): string {
  if (n === 0) return '~$0';
  return `~$${n.toLocaleString('en-US', { minimumSignificantDigits: 2, maximumSignificantDigits: 2 })}`;
}

const MODEL_SOURCE_LABEL: Record<AgentCostEstimate['modelSource'], string> = {
  cli: '--model',
  'pricing.defaultModel': 'pricing.defaultModel',
  targetModel: 'targetModel',
  'agent-default': 'agent default',
};

/**
 * #349: the "Estimated cost" section. API-equivalent list or configured prices
 * for each agent's always-loaded context; informational only.
 */
function renderCostSection(cost: CostEstimate, estimator?: TokenEstimatorInfo): string[] {
  const lines: string[] = [];
  // #625: with a fitted factor the token counts are no longer plain characters ÷ 4.
  const scaled = (estimator?.factors ?? []).some((f) => f.fitted);
  const counted = scaled
    ? `tokens are counted as characters ÷ 4 times a per-agent factor (factor version ${estimator!.factorVersion})`
    : 'tokens are counted as characters ÷ 4';
  const monthly = cost.sessionsPerMonth !== undefined;
  lines.push('## Estimated cost (API-equivalent)');
  lines.push('');
  lines.push(
    'API-equivalent cost: what the always-loaded instruction context would cost at per-token API prices, ' +
      'each time an agent sends it. Users on a flat-rate subscription pay no per-token cost. ' +
      `All figures are estimates: ${counted}, and every figure is rounded to 2 significant figures. ` +
      'This is informational and never fails a build.',
  );
  lines.push('');
  if (cost.contexts.length > 0) {
    const head = ['Agent', 'Model', 'Tokens', 'Per session, uncached', 'Per session, cache read'];
    if (monthly) {
      const n = cost.sessionsPerMonth!;
      head.push(`Per month (${n.toLocaleString('en-US')} ${n === 1 ? 'session' : 'sessions'}), uncached / cache read`);
    }
    lines.push(`| ${head.join(' | ')} |`);
    lines.push(`|${head.map(() => '---').join('|')}|`);
    for (const c of cost.contexts) {
      const where = c.cwd ? ` (${c.cwd}/)` : '';
      const row = [
        `${c.agent}${where}`,
        `\`${c.model}\` (${MODEL_SOURCE_LABEL[c.modelSource]})`,
        `~${fmt(roundSig2(c.estimatedTokens))}`,
        fmtUsd(c.perSession.uncached),
        fmtUsd(c.perSession.cacheRead),
      ];
      if (monthly) row.push(c.perMonth ? `${fmtUsd(c.perMonth.uncached)} / ${fmtUsd(c.perMonth.cacheRead)}` : '');
      lines.push(`| ${row.join(' | ')} |`);
    }
    lines.push('');
    // The cache-read column assumes a warm cache on every load; the load that
    // writes the cache costs the cache-write price instead. Say so, with the figure.
    const writes = cost.contexts.filter((c) => c.perSession.cacheWrite !== undefined);
    if (writes.length > 0) {
      lines.push(
        '**Cache reads assume a warm cache:** the cache-read column assumes every load hits a warm prompt cache. ' +
          'The load that first writes the cache costs ' +
          writes.map((c) => `${fmtUsd(c.perSession.cacheWrite!)} for ${c.agent}${c.cwd ? ` (${c.cwd}/)` : ''}`).join(', ') +
          ' instead, at the cache-write price.',
      );
      lines.push('');
    }
    for (const c of cost.contexts) {
      if (!c.addressable) continue;
      const a = c.addressable;
      if (a.estimatedTokens === 0) {
        lines.push(`**Addressable savings:** none estimated: no findings flag removable text in ${c.agent}'s context.`);
        lines.push('');
        continue;
      }
      let text =
        `**Addressable savings:** the flagged sections of ${c.agent}'s context (~${fmt(roundSig2(a.estimatedTokens))} instruction tokens per request) ` +
        `come to ${fmtUsd(a.perSession.uncached)} per session uncached, ${fmtUsd(a.perSession.cacheRead)} with cache reads`;
      if (a.perMonth) text += `, or ${fmtUsd(a.perMonth.uncached)} / ${fmtUsd(a.perMonth.cacheRead)} a month`;
      lines.push(`${text}.`);
      lines.push('');
    }
    lines.push('**Prices (USD per million tokens):**');
    lines.push('');
    const seen = new Set<string>();
    for (const c of cost.contexts) {
      const key = `${c.model}|${c.priceSource}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rates =
        `input $${c.inputPerMTok}, cache read $${c.cacheReadPerMTok}` +
        (c.cacheWritePerMTok !== undefined ? `, cache write $${c.cacheWritePerMTok}` : '');
      if (c.priceSource === 'config') {
        lines.push(`- \`${c.model}\`: ${rates}. Source: your configured rates (\`pricing.models\` in .promptci/config.json).`);
      } else {
        const write = c.cacheWritePriceUrl ? `; cache write: <${c.cacheWritePriceUrl}>` : '';
        const note = c.priceNote ? ` (${c.priceNote})` : '';
        lines.push(`- \`${c.model}\`: ${rates}${note}. Source: list price as of ${c.pricesAsOf}, <${c.priceUrl}>${write}.`);
      }
    }
    lines.push('');
  }
  for (const u of cost.unpriced ?? []) {
    lines.push(`- Not priced: ${u.agent}: ${u.reason}.`);
  }
  for (const n of cost.notes ?? []) lines.push(`- ${n}`);
  if ((cost.unpriced?.length ?? 0) + (cost.notes?.length ?? 0) > 0) lines.push('');
  return lines;
}

/** A count written for a reader, with a fixed locale so the report is the same on every machine. */
function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * An ISO-8601 UTC timestamp written for a reader ("2026-12-02 14:03 UTC"). Read from the
 * string itself, never through the local clock or time zone, so the report is deterministic.
 * Anything else is printed as given.
 */
export function readableTimestamp(iso: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z$/.exec(iso);
  return match ? `${match[1]} ${match[2]} UTC` : iso;
}

/** A line range: `L82` for one line, `L1–L10` for several. */
function lineRange(startLine: number, endLine: number | undefined): string {
  return endLine !== undefined && endLine !== startLine ? `L${startLine}–L${endLine}` : `L${startLine}`;
}

/** Evidence lines shown for one entry; past this, the rest are counted. */
const EVIDENCE_CAP = 10;

/**
 * Findings that say the same thing about different files, collapsed into one entry
 * that lists every file, location, evidence line and id. Two findings collapse only
 * when everything the entry prints once from its first finding agrees: severity,
 * category, title, summary, recommendation, tags (the first decides how evidence is
 * shown) and the fix (text, whether it is applied automatically). Order is the order
 * of first appearance.
 */
function collapseRepeats(issues: PromptCiIssue[]): PromptCiIssue[][] {
  const entries = new Map<string, PromptCiIssue[]>();
  for (const issue of issues) {
    const key = JSON.stringify([
      issue.severity,
      issue.category,
      issue.title,
      issue.summary,
      issue.recommendation,
      issue.tags ?? [],
      issue.fixRecipe ?? null,
      issue.autoApplySafe ?? null,
      // Edits differ per file by nature; whether a finding has them changes what is printed.
      issue.fixEdits !== undefined,
    ]);
    const entry = entries.get(key);
    if (entry) entry.push(issue);
    else entries.set(key, [issue]);
  }
  return [...entries.values()];
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function scoreBar(score: number): string {
  const filled = Math.round(score / 10);
  const empty = 10 - filled;
  return '█'.repeat(filled) + '░'.repeat(empty);
}

// Exported so consumers that band the score (e.g. scripts/health-badge.mjs via
// its test) stay locked to the same thresholds used in the rendered report.
/** #624: what the health score measures, in one sentence, for the report and the documentation. */
export const SCORE_SCOPE =
  'The score measures the hygiene of the instruction files (conflicts, duplicates, size, broken configuration), not how well agents follow them.';

/** One number with its noun: "1 rule", "3 rules". */
function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** How many of the lost rules the score counts, as the end of the sentence that gives their number. */
function lostRulesScored({ lost, scored }: Pick<ReportDirectiveComparison, 'lost' | 'scored'>): string {
  if (lost === 0) return '.';
  if (scored >= lost) return ', each a finding that lowers the score unless it is suppressed with a reason.';
  const why = '(suppressed with a reason, turned off or deferred in `checks`, or the same rule as another)';
  if (scored === 0) return `. None is a finding that lowers the score ${why}.`;
  const rest = lost - scored;
  return `. ${scored} ${scored === 1 ? 'is a finding that lowers' : 'are findings that lower'} the score; ${rest} ${rest === 1 ? 'is' : 'are'} not ${why}.`;
}

/**
 * #624: what the score does and does not count, under the score of the Markdown report. With a
 * directive comparison: what it found. Without one: that a removed rule is not counted.
 */
export function scoreScopeLines(report: Pick<ScanReport, 'directiveComparison'>): string[] {
  const comparison = report.directiveComparison;
  if (!comparison) {
    return [`${SCORE_SCOPE} This scan had no base to compare with, so a rule removed since an earlier revision does not lower it; \`promptci scan --base <ref>\` counts those.`];
  }
  const lines = [
    SCORE_SCOPE,
    '',
    `Compared with ${inlineCode(comparison.base)}: ${counted(comparison.lost, 'possible lost rule')}` +
      lostRulesScored(comparison) +
      ` Not scored: ${comparison.weakened} weakened, ${comparison.moved} moved, ${comparison.reworded} reworded; \`promptci diff\` lists them.`,
  ];
  for (const note of comparison.incomplete ?? []) {
    lines.push('', `The comparison is incomplete, so a rule it did not reach is not known to be kept: ${note.replace(/\s+/g, ' ').trim()}`);
  }
  return lines;
}

export function scoreLabel(score: number): string {
  if (score >= 90) return 'Healthy';
  if (score >= 70) return 'Fair';
  if (score >= 50) return 'Needs attention';
  // Not "Critical ...": that word is a severity, and a score under 50 can come with no critical issue.
  return 'Unhealthy';
}

function groupIssuesBySeverity(issues: PromptCiIssue[]): Map<IssueSeverity, PromptCiIssue[]> {
  const map = new Map<IssueSeverity, PromptCiIssue[]>();
  for (const sev of ['critical', 'high', 'warning', 'info'] as IssueSeverity[]) {
    map.set(sev, []);
  }
  for (const issue of issues) {
    map.get(issue.severity)!.push(issue);
  }
  return map;
}

function sortedIssues(issues: PromptCiIssue[]): PromptCiIssue[] {
  return [...issues].sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const confDiff = b.confidence - a.confidence;
    if (confDiff !== 0) return confDiff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Render `text` as a markdown inline code span that cannot be broken out of: the
 * fence is one backtick longer than the longest backtick run inside, and every
 * invisible/control/format character is shown as `<U+XXXX>` (visibleText).
 * Plain paths render exactly as a single-backtick span.
 */
export function inlineCode(text: string): string {
  const safe = visibleText(text);
  const longestRun = Math.max(0, ...(safe.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const pad = safe.startsWith('`') || safe.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${safe}${pad}${fence}`;
}

/**
 * Render one entry: a finding, or several findings that say the same thing about
 * different files (collapseRepeats), listed once with every file, location and id.
 */
function renderIssue(entry: PromptCiIssue[], idx: number, rel: (p: string) => string): string {
  const issue = entry[0]!;
  const emoji = SEVERITY_EMOJI[issue.severity];
  const label = SEVERITY_LABEL[issue.severity];
  const lines: string[] = [];

  const repeat = entry.length > 1 ? ` (${entry.length} findings)` : '';
  lines.push(`#### ${idx}. ${emoji} [${label}] ${issue.title}${repeat}`);
  lines.push('');
  // Render the stable issue id so suppression / baseline workflows can copy it
  // straight out of the markdown report (it previously lived only in report.json).
  lines.push(
    entry.length === 1
      ? `**ID:** \`${issue.id}\``
      : `**IDs:** ${entry.map((i) => `\`${i.id}\``).join(', ')}`,
  );
  lines.push('');
  lines.push(`${issue.summary}`);
  lines.push('');

  // Always show affected files (canonical list)
  const filePaths = unique(entry.flatMap((i) => i.filePaths));
  if (filePaths.length > 0) {
    for (const fp of filePaths) {
      lines.push(`**File:** ${inlineCode(rel(fp))}`);
    }
    lines.push('');
  }

  // Show line-number locations when available
  const locations = unique(
    entry
      .flatMap((i) => i.locations)
      .filter((l) => l.startLine !== undefined)
      .map((loc) => `**Location:** ${inlineCode(rel(loc.filePath))} ${lineRange(loc.startLine!, loc.endLine)}`),
  );
  if (locations.length > 0) {
    lines.push(...locations);
    lines.push('');
  }

  // Skill supply-chain evidence quotes third-party content verbatim; render
  // it as inert inline code so its markdown/HTML never renders in the report.
  const untrusted = issue.tags?.[0] === 'skill-supply-chain';
  const evidence = unique(
    entry.flatMap((i) =>
      i.evidence.map((ev) => {
        // Evidence items are often normalised section blobs — 100 chars is enough.
        const text = untrusted ? inlineCode(snippet(ev, 160)) : snippet(ev, 100);
        // In a collapsed entry each line says which finding's file it came from.
        const from = entry.length > 1 && i.filePaths[0] !== undefined ? `${inlineCode(rel(i.filePaths[0]))}: ` : '';
        return `- ${from}${text}`;
      }),
    ),
  );
  if (evidence.length > 0) {
    lines.push('**Evidence:**');
    lines.push(...evidence.slice(0, EVIDENCE_CAP));
    if (evidence.length > EVIDENCE_CAP) lines.push(`- …and ${evidence.length - EVIDENCE_CAP} more`);
    lines.push('');
  }

  lines.push(`**Recommendation:** ${issue.recommendation}`);

  // What `promptci fix` would change, when the finding has a mechanical edit (its fixRecipe
  // then describes that edit and is not shown); otherwise the fix text is text to paste.
  const edits = unique(
    entry
      .flatMap((i) => i.fixEdits ?? [])
      .map((e) => `- ${inlineCode(rel(e.filePath))} L${e.line}: ${inlineCode(e.find)} → ${inlineCode(e.replace)}`),
  );
  if (edits.length > 0) {
    lines.push('');
    lines.push('**What `promptci fix` changes:**');
    lines.push(...edits);
  } else if (issue.fixRecipe) {
    lines.push('');
    lines.push('**Suggested text to add:**');
    lines.push('```markdown');
    lines.push(issue.fixRecipe);
    lines.push('```');
  }

  return lines.join('\n');
}

/**
 * Generate a Markdown-formatted scan report.
 */
export function generateMarkdownReport(report: ScanReport): string {
  const lines: string[] = [];
  const { healthScore, topFixes, issues, projectType, repoPath, generatedAt, filesScanned } =
    report;
  const rel = (absPath: string) => relPath(absPath, repoPath);

  // Header
  lines.push('# PromptCI Health Report');
  lines.push('');
  // One field per line: markdown joins consecutive lines into one paragraph, so every field but
  // the last ends in a backslash hard break (CommonMark; GitHub renders it as a line break).
  const header: string[] = [];
  header.push(`**Generated:** ${readableTimestamp(generatedAt)}`);
  header.push(`**Repo:** \`${repoPath}\``);
  header.push(`**Project type:** ${projectType}`);
  // Symlink aliases are listed below but are not separate files: count the real ones.
  header.push(`**Files scanned:** ${fmt(filesScanned.filter((f) => f.aliasOf === undefined).length)}`);
  if (report.metrics) {
    // #270: the headline is one agent's context, named, never every tool's files summed.
    const agent = report.metrics.largestContextAgent;
    const where = report.metrics.largestContextCwd ? ` in ${report.metrics.largestContextCwd}/` : '';
    header.push(
      `**Estimated instruction tokens per request:** ${fmt(report.metrics.estimatedInstructionTokens)} ` +
        (agent ? `(always-loaded by ${agent}${where}, the largest per-agent context)` : '(always-loaded)'),
    );
    const others = (report.metrics.agentContexts ?? []).filter((c) => c.agent !== agent || c.cwd !== report.metrics?.largestContextCwd);
    if (agent && others.length > 0) {
      header.push(
        `**Other agents:** ${others.map((c) => `${c.agent} ${fmt(c.estimatedTokens)}`).join(', ')} tokens ` +
          "each, not added together: each agent loads only its own files",
      );
    }
    if (report.metrics.estimatedAddressableTokens !== undefined) {
      header.push(
        `**In flagged sections:** up to ${fmt(report.metrics.estimatedAddressableTokens)} tokens ` +
          (agent ? `(of ${agent}'s context, overlaps counted once)` : '(always-loaded, overlaps counted once)'),
      );
    }
    // #625: the estimator, its factor version and how far to trust the figures above.
    if (report.metrics.tokenEstimator) {
      const estimator = report.metrics.tokenEstimator;
      header.push(`**Token estimate:** estimator \`${estimator.name}\`, factor version \`${estimator.factorVersion}\`. ${estimator.accuracy} ${PER_REQUEST_NOTE}`);
    }
    if (report.metrics.estimatedReferenceDocTokens) {
      header.push(
        `**Reference docs:** ${fmt(report.metrics.estimatedReferenceDocTokens)} tokens ` +
          `across ${report.metrics.referenceDocFileCount} file(s) (README, CONTRIBUTING and similar) — scanned, but no agent loads them on its own unless a CLAUDE.md imports them`,
      );
    }
    if (report.metrics.estimatedOnDemandTokens) {
      header.push(
        `**On-demand skill/agent/command tokens:** ${fmt(report.metrics.estimatedOnDemandTokens)} ` +
          `across ${report.metrics.onDemandFileCount} file(s) — loaded only when invoked, not counted above`,
      );
    }
  }
  header.forEach((field, i) => lines.push(i < header.length - 1 ? `${field}\\` : field));
  lines.push('');

  // Health score
  lines.push('## Health Score');
  lines.push('');
  lines.push('```');
  lines.push(`${scoreBar(healthScore)}  ${healthScore}/100  ${scoreLabel(healthScore)}`);
  lines.push('```');
  lines.push('');
  for (const line of scoreScopeLines(report)) lines.push(line);
  lines.push('');

  // Issue summary counts
  const grouped = groupIssuesBySeverity(issues);
  if (issues.length > 0) {
    const countParts: string[] = [];
    for (const sev of ['critical', 'high', 'warning', 'info'] as IssueSeverity[]) {
      const n = grouped.get(sev)!.length;
      if (n > 0) countParts.push(`${SEVERITY_EMOJI[sev]} ${fmt(n)} ${sev}`);
    }
    lines.push(countParts.join(' · '));
    lines.push('');
  }

  // Trend
  lines.push('## Trend');
  lines.push('');
  if (report.trend) {
    const t = report.trend;
    if (t.previousScanDate) {
      lines.push(`- **Previous scan:** ${readableTimestamp(t.previousScanDate)}`);
    }
    const scoreSign = t.scoreDelta > 0 ? `+${t.scoreDelta}` : `${t.scoreDelta}`;
    lines.push(`- **Score change:** ${scoreSign}`);
    lines.push(`- **New issues:** ${t.newIssuesCount}`);
    lines.push(`- **Resolved issues:** ${t.resolvedIssuesCount}`);

    const cats = Object.keys(t.categoryDeltas);
    if (cats.length > 0) {
      lines.push('- **Category changes:**');
      for (const cat of cats) {
        const deltaVal = t.categoryDeltas[cat]!;
        const deltaSign = deltaVal > 0 ? `+${deltaVal}` : `${deltaVal}`;
        lines.push(`  - ${cat}: ${deltaSign}`);
      }
    }

    if (t.streak > 0) {
      lines.push(`- **Streak:** ${t.streak} scan(s) without high/critical issues`);
    }
  } else {
    lines.push('First scan — no trend data available yet.');
  }
  lines.push('');

  if (report.estimatedCost) lines.push(...renderCostSection(report.estimatedCost, report.metrics?.tokenEstimator));

  // Top fixes
  if (topFixes.length > 0) {
    lines.push('## Top Fixes');
    lines.push('');
    topFixes.forEach((fix, i) => {
      lines.push(`**${i + 1}. ${fix.title}**`);
      lines.push('');
      lines.push(`${fix.reason}`);
      lines.push('');
      lines.push(`*Action:* ${fix.suggestedAction}`);
      lines.push('');
    });
  }

  // Issues
  lines.push('## Issues');
  lines.push('');
  if (issues.length === 0) {
    lines.push('No issues found. Instruction files look good!');
    lines.push('');
  } else {
    lines.push('For details about any check, run `promptci explain <finding-id>`.');
    lines.push('');
    const groups = buildIssueGroups(issues);

    // Mini table of contents — jump links to each non-empty group.
    lines.push(`**Jump to:** ${groups.map((g) => `[${g.heading}](#${g.anchor})`).join(' · ')}`);
    lines.push('');

    for (const group of groups) {
      // Explicit anchor so the TOC links resolve regardless of how a given
      // markdown renderer slugifies emoji/parenthesised headings.
      lines.push(`<a id="${group.anchor}"></a>`);
      lines.push('');
      lines.push(`### ${group.heading}`);
      lines.push('');
      collapseRepeats(group.issues).forEach((entry, i) => {
        lines.push(renderIssue(entry, i + 1, rel));
        lines.push('');
        lines.push('---');
        lines.push('');
      });
    }
  }

  // Cross-reference hints the scan set aside (ScanInput.hideCrossReferenceHints).
  const hidden = report.hiddenHints?.length ?? 0;
  if (hidden > 0) {
    const one = hidden === 1;
    lines.push(`## Hidden hints (${hidden})`);
    lines.push('');
    lines.push(
      `${hidden} ${one ? 'hint is' : 'hints are'} not shown. ${one ? 'It compares' : 'They compare'} a path, command, version or tool ` +
      `named in the instructions with the repository, and may misread an example or a mention. ` +
      `${one ? 'It does' : 'They do'} not affect the health score. ` +
      'Run `promptci scan --cross-reference-hints` to list ' + `${one ? 'it' : 'them'}; ` +
      'the JSON report has ' + `${one ? 'it' : 'them'}` + ' under `hiddenHints`.',
    );
    lines.push('');
  }

  // Suppressed issues
  const suppressed = report.suppressedIssues;
  if (suppressed && suppressed.length > 0) {
    lines.push(`## Suppressed (${suppressed.length})`);
    lines.push('');
    lines.push(
      `The following ${suppressed.length === 1 ? 'issue was' : 'issues were'} silenced by ` +
      `inline \`promptci-ignore\` annotations and do not affect the health score.`,
    );
    lines.push('');
    for (const s of suppressed) {
      const primaryFile = s.filePaths[0] ? rel(s.filePaths[0]) : '(unknown)';
      const loc = s.locations.find((l) => l.startLine !== undefined);
      const lineRef = loc
        ? ` L${loc.startLine}${loc.endLine && loc.endLine !== loc.startLine ? `–${loc.endLine}` : ''}`
        : '';
      lines.push(`- **${s.category}** in \`${primaryFile}\`${lineRef}`);
    }
    lines.push('');
  }

  // #493: the end dates of inline ignores: which hold, which do not and why, and
  // which security findings are reported because one has no end date. Nothing is printed when
  // no annotation has `until` and none covers a reported security finding without one.
  const ignores = report.ignores;
  if (ignores) {
    lines.push('## Ignore end dates');
    lines.push('');
    lines.push(
      'An inline `promptci-ignore` can carry `until=YYYY-MM-DD`, the last day it hides anything, at most 90 days after the scan date' +
        `${ignores.asOf ? ` (${ignores.asOf} for this scan)` : ''}. One that hides a finding of a security check needs it.`,
    );
    lines.push('');
    const notes = ignoreNotes(ignores);
    if (notes.length > 0) {
      for (const note of notes) lines.push(`> **Note:** ${visibleText(note)}.`);
      lines.push('');
    }
    const ids = (findings: string[]) => (findings.length > 0 ? findings.map((id) => `\`${id}\``).join(', ') : 'no finding in this scan');
    for (const entry of ignores.dated ?? [])
      lines.push(`- \`${entry.file}\` L${entry.line}: until ${entry.until} (${formatDaysLeft(entry.daysLeft)}), hides ${ids(entry.findings)}`);
    for (const entry of ignores.notApplied ?? []) {
      const why = entry.why === 'lapsed' ? 'lapsed' : entry.why === 'too-far' ? 'more than 90 days ahead' : 'no scan date';
      lines.push(`- \`${entry.file}\` L${entry.line}: until ${entry.until}, not applied (${why}); would hide ${ids(entry.findings)}`);
    }
    for (const entry of ignores.undatedSecurity ?? [])
      lines.push(`- \`${entry.file}\` L${entry.line}: no end date, does not hide ${ids(entry.findings)}`);
    lines.push('');
  }

  // #491: checks set aside until a date, with what they found, and the deferrals
  // that have lapsed. Nothing is printed when no check is deferred.
  const checks = report.checks;
  const deferredChecks = checks?.deferred ?? [];
  const lapsedChecks = checks?.lapsed ?? [];
  if (deferredChecks.length > 0 || lapsedChecks.length > 0) {
    const deferredCount = deferredChecks.reduce((sum, entry) => sum + entry.findings.length, 0);
    lines.push(`## Deferred checks (${deferredCount} ${deferredCount === 1 ? 'finding' : 'findings'} set aside)`);
    lines.push('');
    lines.push(
      `Judged against the scan date ${checks?.asOf ?? '(not recorded)'}. A deferred check's findings are listed here and do not ` +
        'affect the health score, the baseline or a `--fail-on` gate until the deferral ends; after that they are reported as usual.',
    );
    lines.push('');
    const notes = deferralNotes(checks);
    if (notes.length > 0) {
      for (const note of notes) lines.push(`> **Note:** ${note}.`);
      lines.push('');
    }
    for (const entry of deferredChecks) {
      lines.push(`- \`${entry.id}\`: deferred until ${entry.until} (${formatDaysLeft(entry.daysLeft)}). Reason: ${visibleText(entry.reason)}`);
      for (const finding of entry.findings) {
        const primaryFile = finding.filePaths[0] ? ` in \`${rel(finding.filePaths[0])}\`` : '';
        lines.push(`  - **${finding.severity}** ${finding.title}${primaryFile} (\`${finding.id}\`)`);
      }
    }
    for (const entry of lapsedChecks) {
      lines.push(`- \`${entry.id}\`: deferral lapsed on ${entry.until}. Reason given: ${visibleText(entry.reason)}`);
    }
    lines.push('');
  }

  // #460: checks turned off or re-severitied by configuration. Nothing is printed
  // for the common case of no such configuration.
  if (checks && (checks.disabled.length > 0 || checks.overridden.length > 0)) {
    lines.push('## Check configuration');
    lines.push('');
    lines.push(
      `${fmt(checks.applicable)} ${checks.applicable === 1 ? 'check' : 'checks'} applied to this repository. ` +
        'Configuration changed the checks below; a check that is off reports nothing and costs no health-score points.',
    );
    lines.push('');
    for (const id of checks.disabled) lines.push(`- \`${id}\`: off`);
    for (const o of checks.overridden) {
      // #491: for a security check the configured severity is a floor.
      const floor = RULE_REGISTRY.some((rule) => rule.id === o.id && isSecurityCheck(rule)) ? 'at least ' : '';
      lines.push(`- \`${o.id}\`: severity ${floor}\`${o.severity}\` (default: ${o.defaultSeverity === 'varies' ? 'varies by finding' : `\`${o.defaultSeverity}\``})`);
    }
    lines.push('');
  }

  // Files scanned — capped so a large repo doesn't bury the report; the header
  // already carries the true total.
  if (filesScanned.length > 0) {
    lines.push('## Files Scanned');
    lines.push('');
    const shown = filesScanned.slice(0, FILES_SCANNED_CAP);
    for (const f of shown) {
      lines.push(
        f.aliasOf !== undefined
          ? `- \`${rel(f.path)}\` (symlink to \`${f.aliasOf}\`)`
          : `- \`${rel(f.path)}\` (${f.fileType}, ${fmt(f.lineCount)} lines, ~${fmt(f.estimatedTokens)} tokens)`,
      );
    }
    const overflow = filesScanned.length - shown.length;
    if (overflow > 0) {
      lines.push(`- …and ${overflow} more`);
    }
    lines.push('');
  }

  // Footer
  lines.push('---');
  lines.push(
    '> Findings are heuristic. Review each item before acting. ' +
      'Some can be applied automatically with `promptci fix`; others are advisory ' +
      'and must be edited by hand.',
  );
  lines.push('');
  lines.push('*Generated by [PromptCI](https://github.com/SeriousGeese/PromptCI)*');

  return lines.join('\n');
}

/**
 * Serialize a ScanReport to JSON (schema v0.1).
 *
 * All file paths are repo-relative so reports are portable — the absolute
 * repo root is preserved as `repoPath` so callers can reconstruct full paths.
 * Verbose section content is excluded from filesScanned to keep output compact.
 */
export function generateJsonReport(report: ScanReport, pretty = true): string {
  const rel = (absPath: string) => relPath(absPath, report.repoPath);

  // R1: typed as ScanReportJson (the COMPACT shape actually written to disk),
  // not ScanReport — filesScanned below intentionally omits `content` and
  // `sections` to keep report.json from duplicating every scanned file's
  // full text. Typing the payload accurately here means a consumer that
  // imports ScanReportJson (instead of misusing ScanReport) gets a type that
  // matches reality.
  const payload: ScanReportJson = {
    schemaVersion: report.schemaVersion,
    generatedAt: report.generatedAt,
    repoPath: report.repoPath,
    projectType: report.projectType,
    healthScore: report.healthScore,
    topFixes: report.topFixes,
    ...(report.metrics ? { metrics: report.metrics } : {}),
    ...(report.trend ? { trend: report.trend } : {}),
    ...(report.effectiveContext ? { effectiveContext: report.effectiveContext } : {}),
    ...(report.estimatedCost ? { estimatedCost: report.estimatedCost } : {}),
    // #493: annotation paths are repo-relative already.
    ...(report.ignores ? { ignores: report.ignores } : {}),
    ...(report.directiveComparison ? { directiveComparison: report.directiveComparison } : {}),
    ...(report.checks
      ? {
          checks: {
            ...report.checks,
            // #491: deferred findings carry repo-relative paths, like `issues`.
            ...(report.checks.deferred
              ? {
                  deferred: report.checks.deferred.map((entry) => ({
                    ...entry,
                    findings: entry.findings.map((issue) => ({
                      ...issue,
                      filePaths: issue.filePaths.map(rel),
                      locations: issue.locations.map((loc) => ({ ...loc, filePath: rel(loc.filePath) })),
                    })),
                  })),
                }
              : {}),
          },
        }
      : {}),
    issues: report.issues.map((issue) => ({
      ...issue,
      filePaths: issue.filePaths.map(rel),
      locations: issue.locations.map((loc) => ({
        ...loc,
        filePath: rel(loc.filePath),
      })),
    })),
    filesScanned: report.filesScanned.map((f) => ({
      // Forward slashes, like `aliasOf` (a repo-relative POSIX path), on every OS.
      path: rel(f.path).replace(/\\/g, '/'),
      fileType: f.fileType,
      lineCount: f.lineCount,
      charCount: f.charCount,
      estimatedTokens: f.estimatedTokens,
      ...(f.aliasOf !== undefined ? { aliasOf: f.aliasOf } : {}),
    })),
    ...(report.hiddenHints && report.hiddenHints.length > 0
      ? {
          hiddenHints: report.hiddenHints.map((issue) => ({
            ...issue,
            filePaths: issue.filePaths.map(rel),
            locations: issue.locations.map((loc) => ({ ...loc, filePath: rel(loc.filePath) })),
          })),
        }
      : {}),
    ...(report.suppressedIssues && report.suppressedIssues.length > 0
      ? {
          suppressedIssues: report.suppressedIssues.map((issue) => ({
            ...issue,
            filePaths: issue.filePaths.map(rel),
            locations: issue.locations.map((loc) => ({ ...loc, filePath: rel(loc.filePath) })),
          })),
        }
      : {}),
  };
  return pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload);
}

// ── History helpers ───────────────────────────────────────────────────────────

/** Path to the history index file for a given repo. */
export function historyIndexPath(repoPath: string): string {
  return nodePath.join(repoPath, '.promptci', 'history', 'index.json');
}

/**
 * Read the history index for a repo, returning an empty array if it doesn't
 * exist yet or cannot be parsed.
 */
export async function readHistoryIndex(repoPath: string): Promise<HistoryEntry[]> {
  const indexPath = historyIndexPath(repoPath);
  try {
    const raw = await fs.readFile(indexPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed as HistoryEntry[];
  } catch {
    // File missing or corrupt — start fresh
  }
  return [];
}

/**
 * Archive the current latest.md and report.json (if they exist) into
 * .promptci/history/<slug>/ and append a compact entry to the history index.
 *
 * The slug is derived from the report's generatedAt timestamp so archives are
 * human-readable on disk. Returns the new HistoryEntry, or null if there was
 * nothing to archive.
 */
export async function archiveExistingReport(
  repoPath: string,
  latestMdPath: string,
  latestJsonPath: string,
): Promise<HistoryEntry | null> {
  // Check whether there is an existing JSON report to archive
  let existingJson: string;
  try {
    existingJson = await fs.readFile(latestJsonPath, 'utf8');
  } catch {
    return null; // Nothing to archive yet
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(existingJson) as Record<string, unknown>;
  } catch {
    return null; // Corrupt report — skip archiving
  }

  const generatedAt = typeof parsed.generatedAt === 'string' ? parsed.generatedAt : new Date().toISOString();

  // Build a filesystem-safe slug from the timestamp (replace colons and dots)
  const slug = generatedAt.replace(/[:.]/g, '-').replace(/Z$/, 'Z');
  const archiveDir = nodePath.join(repoPath, '.promptci', 'history', slug);
  await fs.mkdir(archiveDir, { recursive: true });

  const archiveMdRel = nodePath.join('.promptci', 'history', slug, 'report.md');
  const archiveJsonRel = nodePath.join('.promptci', 'history', slug, 'report.json');
  const archiveMdAbs = nodePath.join(repoPath, archiveMdRel);
  const archiveJsonAbs = nodePath.join(repoPath, archiveJsonRel);

  // Copy existing md (best-effort — may not exist on first run)
  try {
    await fs.copyFile(latestMdPath, archiveMdAbs);
  } catch {
    // latest.md didn't exist; write a placeholder
    await fs.writeFile(archiveMdAbs, existingJson, 'utf8');
  }
  await fs.copyFile(latestJsonPath, archiveJsonAbs);

  // Build the compact history entry from the parsed JSON
  const issues = Array.isArray(parsed.issues) ? (parsed.issues as Array<{ severity: string }>) : [];
  const issueCount = { critical: 0, high: 0, warning: 0, info: 0 };
  for (const issue of issues) {
    const sev = issue.severity as keyof typeof issueCount;
    if (sev in issueCount) issueCount[sev]++;
  }

  const entry: HistoryEntry = {
    generatedAt,
    healthScore: typeof parsed.healthScore === 'number' ? parsed.healthScore : 0,
    issueCount,
    archiveMdPath: archiveMdRel,
    archiveJsonPath: archiveJsonRel,
  };

  // BUG-005: Append to the index LAST — after the archived md/json are copied
  // into place — and write it atomically. A plain writeFile can be interrupted
  // mid-write, leaving a truncated index.json that then fails to parse and loses
  // the entire history. Write to a sibling temp file and rename over the target;
  // rename is atomic on the same filesystem, so a reader sees either the old,
  // complete index or the new, complete one — never a half-written file.
  const existing = await readHistoryIndex(repoPath);
  existing.push(entry);
  const indexPath = historyIndexPath(repoPath);
  await fs.mkdir(nodePath.dirname(indexPath), { recursive: true });
  const tmpIndexPath = `${indexPath}.tmp`;
  await fs.writeFile(tmpIndexPath, JSON.stringify(existing, null, 2), 'utf8');
  await fs.rename(tmpIndexPath, indexPath);

  return entry;
}

// ── writeReport ───────────────────────────────────────────────────────────────

/**
 * Write markdown and JSON reports to disk.
 *
 * Default output paths (relative to the repo root):
 *   .promptci/latest.md
 *   .promptci/report.json
 *
 * Before overwriting, the previous reports are archived to:
 *   .promptci/history/<timestamp>/report.md
 *   .promptci/history/<timestamp>/report.json
 *
 * A compact history index is maintained at:
 *   .promptci/history/index.json
 *
 * The .promptci/ directory is created if it does not exist.
 */
export async function writeReport(
  report: ScanReport,
  options: WriteReportOptions = {},
): Promise<{ mdPath: string; jsonPath: string; archivedEntry: HistoryEntry | null }> {
  const outputDir = nodePath.join(report.repoPath, '.promptci');
  const resolvedMd = options.mdPath ?? nodePath.join(outputDir, 'latest.md');
  const resolvedJson = options.jsonPath ?? nodePath.join(outputDir, 'report.json');

  // A `.promptci` (or `latest.md`) committed as a link that leaves the repo must not
  // redirect these writes: mirror of the read policy. An explicit path outside the repo is allowed.
  // #355: with both paths overridden nothing is written under `.promptci`, so only the two
  // report paths are checked; a scan of a checkout the caller does not own must not fail on it.
  const writesOutputDir = options.mdPath === undefined || options.jsonPath === undefined;
  const targets = writesOutputDir
    ? [outputDir, resolvedMd, resolvedJson, nodePath.join(outputDir, 'history')]
    : [resolvedMd, resolvedJson];
  for (const target of targets) {
    if (!writeTargetWithinRoot(report.repoPath, target)) {
      throw new Error(
        `Refusing to write the report: ${target} resolves outside the repository through a symlink.`,
      );
    }
  }

  await fs.mkdir(nodePath.dirname(resolvedMd), { recursive: true });
  await fs.mkdir(nodePath.dirname(resolvedJson), { recursive: true });

  // Load previous report and history index to compute trend
  const previousReport = await loadPreviousReport(resolvedJson);
  const history = await readHistoryIndex(report.repoPath);
  const trend = await computeTrend(report, previousReport, history);
  if (trend) {
    report.trend = trend;
  }

  // Archive the previous report before overwriting (only for default paths)
  const shouldArchive = options.archive !== false && !options.mdPath && !options.jsonPath;
  const archivedEntry = shouldArchive
    ? await archiveExistingReport(report.repoPath, resolvedMd, resolvedJson)
    : null;

  const md = generateMarkdownReport(report);
  const json = generateJsonReport(report);

  await Promise.all([fs.writeFile(resolvedMd, md, 'utf8'), fs.writeFile(resolvedJson, json, 'utf8')]);

  return { mdPath: resolvedMd, jsonPath: resolvedJson, archivedEntry };
}

async function loadPreviousReport(path: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(path, 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function computeTrend(
  report: ScanReport,
  previousReport: Record<string, unknown> | null,
  history: HistoryEntry[],
): Promise<ScanTrend | null> {
  if (!previousReport) return null;
  try {
    const currentIssues = report.issues || [];
    const previousIssues = Array.isArray(previousReport.issues)
      ? (previousReport.issues as TrendIssueLike[])
      : [];

    // Both sides are keyed against the same repo root. The previous report's
    // paths are already repo-relative and pass through untouched, but its
    // EVIDENCE was serialized raw — absolute paths and all — so it needs the
    // same `<repo>` substitution the current side gets, or identical findings
    // fingerprint differently across the two scans.
    const currentIds = new Set(trendIssueKeys(currentIssues, report.repoPath));
    const previousIds = new Set(trendIssueKeys(previousIssues, report.repoPath));
    // #492: a finding that now has a stable key is the one a previous report, written
    // before it had the key, holds under its earlier fingerprint: neither new nor resolved.
    for (const issue of currentIssues) {
      const key = trendIssueKey(issue, report.repoPath);
      if (previousIds.has(key)) continue;
      const earlier = earlierFingerprints(trendFingerprintable(issue), report.repoPath).find((fp) => previousIds.has(fp));
      if (earlier === undefined) continue;
      previousIds.delete(earlier);
      previousIds.add(key);
    }

    // R2: derive new/resolved ids from the DEDUPLICATED id sets, not by
    // filtering the raw (possibly duplicated) issues arrays. The old code
    // assumed every issue in `currentIssues`/`previousIssues` had a unique
    // id — if a detector bug ever emits the same id for two different
    // findings (the exact BUG-B class of bug, now fixed at the source, but
    // this function shouldn't silently corrupt counts if it recurs), both
    // duplicates got counted/listed, inflating newIssuesCount/
    // resolvedIssuesCount and putting the same id twice in
    // newIssueIds/resolvedIssueIds.
    const newIssueIds = [...currentIds].filter((id) => !previousIds.has(id));
    const resolvedIssueIds = [...previousIds].filter((id) => !currentIds.has(id));

    const categories = new Set<string>([
      ...currentIssues.map((i) => i.category),
      ...previousIssues.map((i) => i.category),
    ].filter((category): category is string => typeof category === 'string'));
    const categoryDeltas: Record<string, number> = {};
    for (const cat of categories) {
      if (!cat) continue;
      const currentCount = currentIssues.filter((i) => i.category === cat).length;
      const previousCount = previousIssues.filter((i) => i.category === cat).length;
      categoryDeltas[cat] = currentCount - previousCount;
    }

    const severities: IssueSeverity[] = ['critical', 'high', 'warning', 'info'];
    const severityDeltas: Record<string, number> = {};
    for (const sev of severities) {
      const currentCount = currentIssues.filter((i) => i.severity === sev).length;
      const previousCount = previousIssues.filter((i) => i.severity === sev).length;
      severityDeltas[sev] = currentCount - previousCount;
    }

    const currentHighOrCriticalCount = currentIssues.filter(
      (i) => i.severity === 'high' || i.severity === 'critical',
    ).length;

    let streak = 0;
    if (currentHighOrCriticalCount === 0) {
      streak = 1;
      const prevHighOrCriticalCount = previousIssues.filter(
        (i) => i.severity === 'high' || i.severity === 'critical',
      ).length;

      if (prevHighOrCriticalCount === 0) {
        streak++;
        // Go backwards through history
        for (let i = history.length - 1; i >= 0; i--) {
          const h = history[i];
          if (h && (h.issueCount.high ?? 0) === 0 && (h.issueCount.critical ?? 0) === 0) {
            streak++;
          } else {
            break;
          }
        }
      }
    }

    const prevDate = typeof previousReport.generatedAt === 'string' ? previousReport.generatedAt : undefined;
    const prevScore = typeof previousReport.healthScore === 'number' ? previousReport.healthScore : 0;

    return {
      previousScanDate: prevDate,
      scoreDelta: report.healthScore - prevScore,
      newIssuesCount: newIssueIds.length,
      resolvedIssuesCount: resolvedIssueIds.length,
      severityDeltas,
      categoryDeltas,
      newIssueIds,
      resolvedIssueIds,
      streak,
    };
  } catch {
    return null;
  }
}
