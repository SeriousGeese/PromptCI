import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { IssueSeverity, PromptCiIssue, BaselineEntry, Baseline, FingerprintBasis } from './types.js';

/**
 * Baseline & Ratchet Support
 *
 * Provides stable fingerprinting of issues and filtering logic so CI can fail
 * only on new or worsened issues — not pre-existing noise.
 *
 * Baseline file: `.promptci/baseline.json`
 * Format: `BaselineEntry[]`
 *
 * Fingerprint stability contract:
 *  - Based on category + title + sorted file paths + sorted evidence, or on
 *    category + `fingerprintKey` for a finding that carries one (grouped
 *    findings, and findings whose evidence states a measurement).
 *  - Line numbers are excluded so minor file edits do not break the baseline:
 *    `locations` never count, and a finding whose evidence states a line number
 *    carries a `fingerprintKey` built from the matched text (#504).
 *  - Severity is stored separately and checked for worsening.
 */

// ── Severity ordering ─────────────────────────────────────────────────────────

const SEVERITY_ORDER: Record<IssueSeverity, number> = {
  info: 0,
  warning: 1,
  high: 2,
  critical: 3,
};

function severityValue(s: string): number {
  return Object.hasOwn(SEVERITY_ORDER, s) ? SEVERITY_ORDER[s as IssueSeverity] : -1;
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function normalizePathForRoot(filePath: string, repoRoot?: string): string {
  if (!repoRoot) return filePath;

  try {
    const relative = path.relative(repoRoot, filePath);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      return normalizeSlashes(relative);
    }
  } catch {
    // Fall through to string normalization for unusual path formats.
  }

  const normalizedPath = normalizeSlashes(filePath);
  const rootCandidates = [
    normalizeSlashes(repoRoot).replace(/\/+$/, ''),
    normalizeSlashes(path.resolve(repoRoot)).replace(/\/+$/, ''),
  ];
  for (const normalizedRoot of rootCandidates) {
    if (normalizedPath === normalizedRoot) return '.';
    if (normalizedPath.startsWith(`${normalizedRoot}/`)) {
      return normalizedPath.slice(normalizedRoot.length + 1);
    }
  }
  return normalizedPath;
}

function normalizeEvidenceForRoot(evidence: string, repoRoot?: string): string {
  if (!repoRoot) return evidence;

  const normalizedEvidence = normalizeSlashes(evidence);
  const rootCandidates = [
    normalizeSlashes(repoRoot).replace(/\/+$/, ''),
    normalizeSlashes(path.resolve(repoRoot)).replace(/\/+$/, ''),
  ];
  return rootCandidates.reduce(
    (current, normalizedRoot) => current.replaceAll(normalizedRoot, '<repo>'),
    normalizedEvidence,
  );
}

// ── Fingerprinting ────────────────────────────────────────────────────────────

/**
 * The fields identity is computed from. Structural rather than
 * `PromptCiIssue`, so an issue rehydrated from a report's JSON — where
 * `category` is a plain string — fingerprints identically to the live one.
 */
export type FingerprintableIssue = {
  category: string;
  title: string;
  filePaths: string[];
  evidence: string[];
  fingerprintKey?: string;
  fingerprintBasis?: FingerprintBasis;
  fingerprintKeySupersedesContent?: boolean;
};

/**
 * The `fingerprintBasis` field for a finding shown with `title` and `evidence` whose
 * fingerprint keeps an earlier release's wording (`legacyTitle`, `legacyEvidence`).
 * Empty when the two agree, so a finding whose wording did not change carries nothing.
 */
export function legacyFingerprint(
  title: string,
  evidence: string[],
  legacyTitle: string,
  legacyEvidence: string[],
): { fingerprintBasis?: FingerprintBasis } {
  if (title === legacyTitle && evidence.length === legacyEvidence.length && evidence.every((e, i) => e === legacyEvidence[i])) {
    return {};
  }
  return { fingerprintBasis: { title: legacyTitle, evidence: legacyEvidence } };
}

/**
 * The fingerprint fields for a finding whose evidence states a measurement (#492): `key`
 * names what the finding is about (the file and the threshold it is past), never the
 * measured value, and the fingerprint releases up to 0.5.2 wrote stays accepted
 * (`earlierFingerprints`).
 */
export function measurementFingerprint(key: string): { fingerprintKey: string; fingerprintKeySupersedesContent: true } {
  return { fingerprintKey: key, fingerprintKeySupersedesContent: true };
}

/**
 * The fingerprint fields for findings whose evidence states a line number (#504): the key
 * names the check, the files and the text the finding matched, never where the text sits,
 * so an edit that moves the line keeps the fingerprint. Call once per detector run and use
 * the returned function for every finding: a second finding with the same check, files and
 * text (two identical lines in one file) gets `#2` appended, a third `#3`, so they stay
 * separate findings. The fingerprint releases up to 0.5.3 wrote, which hashed the line
 * number, stays accepted (`earlierFingerprints`) until the line next moves.
 *
 * `files` are repo-relative (`fileIdPath`); `matched` is source text, not the worded
 * evidence, so rewording a finding later does not change its key.
 */
export function lineStableFingerprints(): (
  check: string,
  files: readonly string[],
  matched: readonly string[],
) => { fingerprintKey: string; fingerprintKeySupersedesContent: true } {
  const seen = new Map<string, number>();
  return (check, files, matched) => {
    // JSON keeps the two lists apart whatever characters a path or a matched line holds.
    const hash = crypto.createHash('sha256').update(JSON.stringify([files, matched])).digest('hex').slice(0, 32);
    const base = `${check}:${hash}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { fingerprintKey: count === 1 ? base : `${base}#${count}`, fingerprintKeySupersedesContent: true };
  };
}

/**
 * Computes a stable fingerprint for an issue.
 *
 * This is the ONE answer to "are these two findings the same issue?" — the
 * report's trend section used to carry a second, incompatible one that keyed
 * on severity, so a severity bump read as "resolved + new" in the trend while
 * the baseline correctly reported one issue that had worsened.
 *
 * Excluded from fingerprint:
 *  - `id` (may change between versions)
 *  - `severity` (tracked separately for worsening detection)
 *  - `locations` / line numbers (unstable across minor file edits)
 *  - `confidence` (heuristic, may fluctuate)
 *
 * Included:
 *  - `category`, `title`, sorted `filePaths`, sorted `evidence`
 *  - with `fingerprintBasis` set, its `title` and `evidence` (and `filePaths`, when
 *    set) instead of the shown ones: a finding reworded after a release keeps the
 *    fingerprint it had, so a committed baseline still matches it (0.4.18 rewording
 *    of 0.4.17 findings; #270's per-agent total)
 *
 * A grouped finding that carries `fingerprintKey` (pcic-1ik0.3) hashes only
 * `category` and that key: its evidence lists members that come and go (the
 * unpinned actions of one workflow, the practices still missing), and a
 * change to the list is the same finding getting better or worse, not a new
 * one. So such a finding that grows does not count as new for `--fail-on-new`
 * or `review-diff --fail-on-regression`; both are info and unscored.
 *
 * A finding whose evidence states a measurement (#492: a file's size, a count,
 * a similarity) carries `fingerprintKey` for the same reason: the file growing
 * or shrinking past the same threshold is the same finding. Releases up to
 * 0.5.2 hashed the measurement, so such a finding also sets
 * `fingerprintKeySupersedesContent`, and `earlierFingerprints` gives the
 * fingerprint those releases wrote.
 *
 * A finding whose evidence states a line number (#504) carries one too, built
 * by `lineStableFingerprints` from the check, the files and the matched text:
 * the line moving is the same finding. Releases up to 0.5.3 hashed the line
 * number; the same flag keeps their fingerprint accepted.
 */
export function computeFingerprint(issue: FingerprintableIssue, repoRoot?: string): string {
  if (issue.fingerprintKey !== undefined) {
    // NUL-separated with a domain prefix: the `|`-joined content below can
    // never produce this input, whatever a title or evidence line contains.
    return crypto
      .createHash('sha256')
      .update(['promptci-fingerprint-key/v1', issue.category, issue.fingerprintKey].join('\u0000'))
      .digest('hex');
  }
  return contentFingerprint(issue, repoRoot);
}

/**
 * The fingerprints earlier releases gave this same finding, besides
 * `computeFingerprint`'s: a baseline entry or a previous report carrying one of
 * them is this finding (#492). Only a finding that sets
 * `fingerprintKeySupersedesContent` has one: the title, files and evidence
 * fingerprint that earlier releases wrote for it (up to 0.5.2 for a measurement,
 * up to 0.5.3 for a line number, #504). That hashes the measurement or line
 * number as it is now, so it matches an entry written while that was the same;
 * `--update-baseline` writes the stable fingerprint.
 */
export function earlierFingerprints(issue: FingerprintableIssue, repoRoot?: string): string[] {
  if (issue.fingerprintKey === undefined || issue.fingerprintKeySupersedesContent !== true) return [];
  return [contentFingerprint(issue, repoRoot)];
}

/** Category, title, files and evidence (or `fingerprintBasis` in their place), hashed. */
function contentFingerprint(issue: FingerprintableIssue, repoRoot?: string): string {
  const normalizedFilePaths = (issue.fingerprintBasis?.filePaths ?? issue.filePaths)
    .map((filePath) => normalizePathForRoot(filePath, repoRoot))
    .sort();
  const basis = issue.fingerprintBasis;
  const normalizedEvidence = (basis?.evidence ?? issue.evidence)
    .map((evidence) => normalizeEvidenceForRoot(evidence, repoRoot))
    .sort();

  const content = [
    issue.category,
    basis?.title ?? issue.title,
    ...normalizedFilePaths,
    ...normalizedEvidence,
  ].join('|');

  return crypto.createHash('sha256').update(content).digest('hex');
}

// ── Baseline creation ─────────────────────────────────────────────────────────

/**
 * Creates a baseline from a list of active issues.
 * Produces deterministic JSON when sorted by fingerprint.
 */
export function createBaseline(issues: PromptCiIssue[], repoRoot?: string): Baseline {
  return issues
    .map((issue): BaselineEntry => ({
      id: issue.id,
      category: issue.category,
      title: issue.title,
      filePaths: issue.filePaths.map((filePath) => normalizePathForRoot(filePath, repoRoot)).sort(),
      severity: issue.severity,
      fingerprint: computeFingerprint(issue, repoRoot),
    }))
    .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
}

// ── Baseline validation ───────────────────────────────────────────────────────

/**
 * Type-guard that asserts a parsed JSON value is a valid Baseline array.
 * Throws a descriptive error if the shape is unexpected.
 */
export function assertValidBaseline(value: unknown): asserts value is Baseline {
  if (!Array.isArray(value)) {
    throw new Error('Baseline file must contain a JSON array.');
  }
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`Baseline entry at index ${i} is not an object.`);
    }
    const e = entry as Record<string, unknown>;
    if (typeof e['fingerprint'] !== 'string') {
      throw new Error(`Baseline entry at index ${i} is missing a "fingerprint" string field.`);
    }
    if (typeof e['category'] !== 'string') {
      throw new Error(`Baseline entry at index ${i} is missing a "category" string field.`);
    }
  }
}

// ── Filtering ─────────────────────────────────────────────────────────────────

/**
 * Partitions a list of active issues into new and baselined issues.
 *
 * An issue is considered NEW (not baselined) if:
 *  - Neither its fingerprint nor one an earlier release gave it
 *    (`earlierFingerprints`) is in the baseline, OR
 *  - Its fingerprint IS in the baseline but its severity has worsened
 *    (e.g. was `warning`, now `high`).
 *
 * Issues with the same fingerprint and equal-or-lesser severity are
 * considered baselined (pre-existing) and do not fail `--fail-on-new` CI.
 */
export function filterNewIssues(
  issues: PromptCiIssue[],
  baseline: Baseline,
  repoRoot?: string,
): { newIssues: PromptCiIssue[]; baselinedIssues: PromptCiIssue[] } {
  // Build a map from fingerprint → baseline severity for worsening checks
  const baselineMap = new Map<string, string>();
  for (const entry of baseline) {
    baselineMap.set(entry.fingerprint, entry.severity ?? 'info');
  }

  const newIssues: PromptCiIssue[] = [];
  const baselinedIssues: PromptCiIssue[] = [];

  for (const issue of issues) {
    const fp = computeFingerprint(issue, repoRoot);
    // #492: an entry written before the finding had a stable key still matches it.
    const baselinedSeverity =
      baselineMap.get(fp) ?? earlierFingerprints(issue, repoRoot).map((earlier) => baselineMap.get(earlier)).find((s) => s !== undefined);

    if (baselinedSeverity === undefined) {
      // Not in baseline at all → new
      newIssues.push(issue);
    } else if (severityValue(issue.severity) > severityValue(baselinedSeverity)) {
      // Severity worsened → treat as new/worsened
      newIssues.push(issue);
    } else {
      // Same or reduced severity → pre-existing
      baselinedIssues.push(issue);
    }
  }

  return { newIssues, baselinedIssues };
}
