/**
 * Inline suppression annotations for PromptCI.
 *
 * Annotation formats supported in any instruction file:
 *
 *   Section-scoped (suppresses the section containing or immediately following):
 *     <!-- promptci-ignore: <category>
 *          reason: <required explanation> -->
 *
 *   Range-scoped (suppresses everything between start and end markers):
 *     <!-- promptci-ignore-start: <category>
 *          reason: <required explanation> -->
 *     ...content...
 *     <!-- promptci-ignore-end -->
 *
 *   Exact finding (pcic-dj8y; suppresses ONE finding by id, wherever it is located, nothing else):
 *     <!-- promptci-ignore: finding/<finding-id> reason: <required explanation> -->
 *
 *   End date (#493; any of the three forms): `until=YYYY-MM-DD` in the comment, before or after
 *   the reason, is the last day the annotation hides anything:
 *     <!-- promptci-ignore: security until=2027-01-31
 *          reason: <required explanation> -->
 *     <!-- promptci-ignore: finding/<finding-id> until=2027-01-31 reason: <required explanation> -->
 *
 * Rules:
 *   - `until`, when given, must be a real calendar date. A malformed one → warning issue, and the
 *     annotation does not suppress anything. It is judged against the scan date the caller passes
 *     (`asOf`): after it, more than 90 days before it, or with no scan date, the annotation
 *     suppresses nothing and `ReportIgnores.notApplied` says why. Hiding a finding of a security
 *     check takes one: without it the finding is reported and `ReportIgnores.undatedSecurity`
 *     lists the annotation.
 *   - `reason` is required. Missing reason → warning issue, issue is NOT suppressed.
 *   - `category` must be a valid IssueCategory value or the special token `all`.
 *   - Invalid category → warning issue, annotation does not suppress anything.
 *   - An unpaired `promptci-ignore-start` (no matching end) → warning issue.
 *   - `finding/<id>` matches only a finding with that id and the annotated file in its
 *     file paths, whether or not the finding has locations or a located line. It is not accepted on `promptci-ignore-start`.
 */

import * as crypto from 'node:crypto';
import type { IssueCategory, InstructionFile, InstructionSection, PromptCiIssue, ReportIgnores } from './types.js';
import { DEFERRAL_NOTICE_DAYS, MAX_DEFERRAL_DAYS, daysUntil, formatDaysLeft, isScanDate, isSecurityCheck } from './check-overrides.js';
import { findRule } from './rule-registry.js';
import { blankCodeBlockLines, scanFencedLines } from './markdown-fences.js';
import { lineNumberIndex } from './linear-text.js';
import { reasonText } from './linear-readers.js';

// ── Constants ─────────────────────────────────────────────────────────────────

/** All valid IssueCategory values plus the catch-all 'all' token. */
const VALID_ISSUE_CATEGORIES = [
  'duplicate',
  'conflict',
  'context_bloat',
  'missing_context',
  'stale_instruction',
  'vague_guidance',
  'structure',
  'command_validity',
  'agent_practices',
  'ai_config',
  'security',
  'custom',
] as const;


const VALID_SUPPRESSION_CATEGORIES = new Set<string>([
  ...VALID_ISSUE_CATEGORIES,
  'all',
]);

// ── Types ─────────────────────────────────────────────────────────────────────

export type SuppressionAnnotation = {
  filePath: string;
  /** Repo-relative `filePath` (forward slashes), when the file came from the scanner. */
  relativePath?: string;
  /**
   * `'finding'` marks an exact-finding annotation (`promptci-ignore: finding/<id>`). It equals no
   * issue category, so a matcher comparing categories alone never treats it as a category marker.
   */
  category: IssueCategory | 'all' | 'finding';
  /** The exact finding id, set only on a VALID `finding/<id>` annotation. */
  findingId?: string;
  reason: string;
  /**
   * #493: the `until=YYYY-MM-DD` end date, set only on a VALID annotation that carries one. The
   * last day the annotation hides anything; see {@link resolveSuppressions}.
   */
  until?: string;
  startLine: number;
  /** Last line (inclusive) within the suppression scope. */
  endLine: number;
  /** false = malformed annotation; still tracked so we can emit a warning issue. */
  valid: boolean;
  validationMessage?: string;
};

// ── Regex patterns ────────────────────────────────────────────────────────────

/**
 * Matches: <!-- promptci-ignore: <category> [optional body] -->
 * Body may contain `reason: ...` on same line or a following line.
 */
const SINGLE_RE = /<!--\s*promptci-ignore:\s*(\S+)([\s\S]*?)-->/g;

/** Matches: <!-- promptci-ignore-start: <category> [optional body] --> */
const RANGE_START_RE = /<!--\s*promptci-ignore-start:\s*(\S+)([\s\S]*?)-->/g;

/** Matches: <!-- promptci-ignore-end --> */
const RANGE_END_RE = /<!--\s*promptci-ignore-end\s*-->/g;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Section-scope lookups for one file, built once (pcic-1ik0.25): splitting the file and walking its
 * sections per annotation was quadratic, 10 s for a file of 10,000 annotations.
 */
type SectionScope = {
  lines: string[];
  /** `nonBlankFrom[i]`: the first line index at or after `i` that is not blank (`lines.length` if none). */
  nonBlankFrom: Int32Array;
  /** Whether `sections` are in line order without overlap, so a containing section can be found by halving. */
  ordered: boolean;
};

function sectionScope(sections: InstructionSection[], content: string): SectionScope {
  const lines = content.split(/\r?\n/);
  const nonBlankFrom = new Int32Array(lines.length + 1);
  nonBlankFrom[lines.length] = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) nonBlankFrom[i] = lines[i]!.trim() === '' ? nonBlankFrom[i + 1]! : i;
  const ordered = sections.every((s, i) => i === 0 || sections[i - 1]!.endLine < s.startLine);
  return { lines, nonBlankFrom, ordered };
}

/**
 * Find the end line for a section-scoped annotation.
 * Uses the already-parsed sections: the scope is the end of whichever section
 * contains the annotation line, or the first section that starts after it.
 */
function getSectionEndLine(
  annotationLine: number,
  annotationEndLine: number,
  sections: InstructionSection[],
  fileLineCount: number,
  scope: SectionScope,
): number {
  const { lines, nonBlankFrom } = scope;
  // Find the section that contains this line: the first one, which in line order is the last
  // section starting at or before it.
  let first = 0;
  let last = sections.length;
  if (scope.ordered) {
    let lo = 0;
    let hi = sections.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sections[mid]!.startLine <= annotationLine) lo = mid + 1;
      else hi = mid;
    }
    // Only the last section starting at or before the line can hold it; the one after it is the
    // first that starts below it.
    first = Math.max(0, lo - 1);
    last = Math.min(sections.length, lo + 1);
  }
  for (let i = first; i < last; i++) {
    const section = sections[i]!;
    if (section.startLine <= annotationLine && section.endLine >= annotationLine) {
      // SU2: an annotation on the LAST line of a section, immediately
      // followed by another section's heading, is almost always meant to
      // scope that NEXT section — writing a suppression comment right above
      // the heading it applies to is the natural placement. Since sections
      // are contiguous, such an annotation is always *contained* by the
      // PREVIOUS section under a naive "which section contains this line"
      // lookup, so it silently suppressed zero lines of the intended target.
      const next = sections[i + 1];
      const gapEnd = Math.min(lines.length, Math.max(annotationEndLine, next?.startLine ? next.startLine - 1 : annotationEndLine));
      const gapIsBlank = annotationEndLine >= gapEnd || nonBlankFrom[annotationEndLine]! >= gapEnd;
      if (next && next.startLine > annotationEndLine && gapIsBlank) {
        return next.endLine;
      }
      return section.endLine;
    }
  }
  // Annotation falls between sections — use the next section's end
  for (let i = first; i < last; i++) {
    const section = sections[i]!;
    if (section.startLine > annotationLine) {
      return section.endLine;
    }
  }
  return fileLineCount;
}

/** Extract the `reason:` value from the comment body, or null if absent. */
function extractReason(body: string): string | null {
  // The terminator must accept a CRLF (`\r\n`) line ending, not just `\n`.
  // `.` never matches a line terminator (including `\r`), so on a CRLF
  // checkout `/reason:\s*(.+?)(?:\n|$)/` finds no `\n` immediately after the
  // captured reason (a `\r` sits between) and returns null — invalidating
  // every otherwise-correct annotation. `\r?\n` closes on both endings; the
  // trailing `.trim()` also strips any stray `\r` from the capture.
  const reason = reasonText(body);
  return reason === undefined ? null : reason.trim();
}

/**
 * #493: the value of an `until=` token in the comment body, or null when there is none. The
 * token stands on its own (after whitespace), anywhere in the body: before `reason:`, on its own
 * line, or at the end of the reason. The value is whatever follows up to the next whitespace, so
 * a malformed date is returned as written for {@link untilProblem} to report.
 */
function extractUntil(body: string): string | null {
  const m = /(?:^|\s)until=(\S*)/i.exec(body);
  return m ? m[1]! : null;
}

/** #493: why an `until` value is not usable, or undefined when it is absent or a real date. */
function untilProblem(until: string | null): string | undefined {
  // Held as a boolean: `isScanDate` is a type guard, and its false branch would narrow a string away.
  const isDate: boolean = isScanDate(until);
  if (until === null || isDate) return undefined;
  const shown = until.length > 40 ? `${until.slice(0, 40)}...` : until;
  return (
    `promptci-ignore has until="${shown}", which is not a calendar date written YYYY-MM-DD (UTC). ` +
    'The annotation hides nothing until the date is corrected.'
  );
}

function validate(
  rawCategory: string,
  reason: string | null,
  until: string | null = null,
): { valid: boolean; message?: string } {
  if (!VALID_SUPPRESSION_CATEGORIES.has(rawCategory)) {
    return {
      valid: false,
      message:
        `Unknown suppression category "${rawCategory}". ` +
        `Valid values: ${[...VALID_SUPPRESSION_CATEGORIES].join(', ')}.`,
    };
  }
  if (!reason || !reason.trim()) {
    return {
      valid: false,
      message:
        'promptci-ignore annotation is missing a required "reason:" field. ' +
        'Add: reason: <explanation of why this is intentional>.',
    };
  }
  const badUntil = untilProblem(until);
  if (badUntil !== undefined) return { valid: false, message: badUntil };
  return { valid: true };
}

// ── Exact-finding selector (pcic-dj8y) ───────────────────────────────────────

/** Selector prefix that switches a single annotation from a category to one finding id. */
const FINDING_SELECTOR_PREFIX = 'finding/';

/** Longest finding id a `finding/` selector accepts. Core ids are well under this. */
const MAX_FINDING_ID_LENGTH = 128;

/**
 * Core finding ids: lowercase ASCII letters and digits in hyphen-separated runs
 * (`negative-overload-0123456789ab`). No `/`, `:`, `,`, `.`, whitespace or uppercase, so a
 * selector can never name a path, a list, or a pattern. Unambiguous, so it runs in linear time.
 */
const FINDING_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Format an exact-finding suppression, or return `null` for an invalid id or reason.
 */
export function formatFileFindingSuppression(id: string, reason: string): string | null {
  if (id !== id.trim() || id.length > MAX_FINDING_ID_LENGTH || !FINDING_ID_RE.test(id)) return null;
  const trimmed = reason.trim();
  // Keep the comment on one line and prevent a reason from injecting markup.
  if (!trimmed || trimmed.length > 200 || /[<>\r\n\u2028\u2029]|--/.test(reason)) return null;
  return `<!-- promptci-ignore: ${FINDING_SELECTOR_PREFIX}${id} reason: ${trimmed} -->`;
}

/** Blank standalone exact suppression metadata without moving source offsets. */
export function blankFileFindingSuppressions(file: InstructionFile): string {
  const { content } = file;
  if (!content.includes(FINDING_SELECTOR_PREFIX)) return content;
  const exactByLine = new Map(parseFileSuppressions(file)
    .filter((annotation) => annotation.valid && annotation.findingId)
    .map((annotation) => [annotation.startLine, annotation]));
  if (!exactByLine.size) return content;
  // #493: an `until=` token may sit between the selector and the reason.
  const pattern = /^(\uFEFF?) {0,3}<!--[ \t]*promptci-ignore:[ \t]*finding\/(\S+)[ \t]+(?:[Uu][Nn][Tt][Ii][Ll]=\S+[ \t]+)?[Rr][Ee][Aa][Ss][Oo][Nn]:([^<>\r\n]*?)-->[ \t]*(\r?)$/;
  return scanFencedLines(content).map(({ inFence, text, lineNumber }) => {
    const annotation = exactByLine.get(lineNumber);
    const match = inFence || !annotation ? null : pattern.exec(text);
    if (!match || match[2] !== annotation?.findingId || match[3]?.trim() !== annotation.reason) return text;
    const bom = match[1]!;
    const cr = match[4]!;
    return bom + ' '.repeat(text.length - bom.length - cr.length) + cr;
  }).join('\n');
}

function annotationIssueId(filePath: string, startLine: number, tag: string): string {
  const key = `suppression-invalid:${filePath}:${startLine}:${tag}`;
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `suppression-invalid-${hash}`;
}


// ── Main parser ───────────────────────────────────────────────────────────────

function parseFileSuppressions(file: InstructionFile): SuppressionAnnotation[] {
  const { content, path: filePath, sections, lineCount } = file;
  const annotations: SuppressionAnnotation[] = [];

  // Strip fenced code blocks before parsing so examples of the annotation
  // syntax (e.g. in README.md) don't get interpreted as real suppressions.
  // Preserve line count so offsets still map to the original file's lines.
  const contentForParsing = blankCodeBlockLines(content);
  const lineOf = lineNumberIndex(contentForParsing);
  const charToLine = (_content: string, offset: number): number => lineOf(offset);
  let scope: SectionScope | undefined;
  // pcic-1ik0.25: past the last "-->" no annotation can close, so the lazy body is not tried there.
  const lastClose = contentForParsing.lastIndexOf('-->');

  // ── Single annotations ────────────────────────────────────────────────────
  const singleRe = new RegExp(SINGLE_RE.source, SINGLE_RE.flags);
  let m: RegExpExecArray | null;

  while (singleRe.lastIndex <= lastClose && (m = singleRe.exec(contentForParsing)) !== null) {
    const rawCategory = m[1]?.trim() ?? '';
    const body = m[2] ?? '';
    const startLine = charToLine(contentForParsing, m.index);
    if (rawCategory.startsWith(FINDING_SELECTOR_PREFIX)) {
      const findingId = rawCategory.slice(FINDING_SELECTOR_PREFIX.length);
      const reason = /^\s+(?:until=\S*\s+)?reason:([^\r\n]*)$/i.exec(body)?.[1]?.trim() ?? '';
      const until = extractUntil(body);
      const selectorValid = formatFileFindingSuppression(findingId, reason) !== null;
      const badUntil = untilProblem(until);
      const valid = selectorValid && badUntil === undefined;
      annotations.push({
        filePath,
        category: 'finding',
        ...(valid ? { findingId } : {}),
        reason,
        ...(valid && until !== null ? { until } : {}),
        startLine,
        endLine: lineCount,
        valid,
        validationMessage: valid
          ? undefined
          : selectorValid
            ? badUntil
            : 'Invalid promptci-ignore finding selector. Use finding/<id> with a non-empty, single-line reason.',
      });
      continue;
    }

    const annotationEndLine = charToLine(contentForParsing, m.index + m[0].length);
    scope ??= sectionScope(sections, content);
    const endLine = getSectionEndLine(startLine, annotationEndLine, sections, lineCount, scope);
    const reason = extractReason(body);
    const until = extractUntil(body);
    const { valid, message } = validate(rawCategory, reason, until);
    annotations.push({
      filePath,
      category: valid ? (rawCategory as IssueCategory | 'all') : 'all',
      reason: reason ?? '',
      ...(valid && until !== null ? { until } : {}),
      startLine,
      endLine,
      valid,
      validationMessage: message,
    });
  }

  // ── Range annotations ─────────────────────────────────────────────────────
  // SU1: pair start/end markers by DOCUMENT POSITION, not array index. The
  // old code zipped `starts[i]` with `endOffsets[i]` — a stray
  // `promptci-ignore-end` appearing BEFORE the first real start shifted
  // every subsequent pairing by one: start(line 10) would pair with
  // end(line 3) (an inverted [10, 3] range that overlaps nothing, so the
  // REAL suppression silently never applied), and the real end marker would
  // pair with nothing. Walking all markers in ascending offset order and
  // tracking "the currently open start" makes mismatched pairing
  // structurally impossible — an end can only close the start that most
  // recently opened before it, and an end with no open start is a stray
  // marker that's simply ignored rather than corrupting a later pairing.
  interface RangeMarker {
    kind: 'start' | 'end';
    offset: number;
    endOffset: number;
    category?: string;
    reason?: string | null;
    until?: string | null;
  }

  const markers: RangeMarker[] = [];
  const startRe = new RegExp(RANGE_START_RE.source, RANGE_START_RE.flags);
  while (startRe.lastIndex <= lastClose && (m = startRe.exec(contentForParsing)) !== null) {
    markers.push({
      kind: 'start',
      offset: m.index,
      endOffset: m.index + m[0].length,
      category: m[1]?.trim() ?? '',
      reason: extractReason(m[2] ?? ''),
      until: extractUntil(m[2] ?? ''),
    });
  }
  const endRe = new RegExp(RANGE_END_RE.source, RANGE_END_RE.flags);
  while ((m = endRe.exec(contentForParsing)) !== null) {
    markers.push({ kind: 'end', offset: m.index, endOffset: m.index + m[0].length });
  }
  markers.sort((a, b) => a.offset - b.offset);

  const pushUnpairedStart = (start: RangeMarker) => {
    annotations.push({
      filePath,
      category: 'all',
      reason: '',
      startLine: charToLine(contentForParsing, start.offset),
      endLine: lineCount,
      valid: false,
      validationMessage:
        'promptci-ignore-start has no matching promptci-ignore-end marker.',
    });
  };

  let openStart: RangeMarker | null = null;
  for (const marker of markers) {
    if (marker.kind === 'start') {
      // A new start before the previous one was ever closed — the previous
      // one is unpaired.
      if (openStart) pushUnpairedStart(openStart);
      openStart = marker;
      continue;
    }
    // end marker
    if (!openStart) continue; // stray end with nothing open — ignore

    const startLine = charToLine(contentForParsing, openStart.offset);
    const endLine = charToLine(contentForParsing, marker.endOffset);
    const { valid, message } = validate(openStart.category ?? '', openStart.reason ?? null, openStart.until ?? null);
    annotations.push({
      filePath,
      category: valid ? (openStart.category as IssueCategory | 'all') : 'all',
      reason: openStart.reason ?? '',
      ...(valid && openStart.until != null ? { until: openStart.until } : {}),
      startLine,
      endLine,
      valid,
      validationMessage: message,
    });
    openStart = null;
  }
  if (openStart) pushUnpairedStart(openStart);

  // Carried only for the invalid-annotation finding id (pcic-whm): matching
  // against issues still uses the absolute `filePath`.
  const { relativePath } = file;
  return relativePath === undefined ? annotations : annotations.map((a) => ({ ...a, relativePath }));
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Parse all suppression annotations from a set of instruction files.
 * Returns both valid and invalid annotations; call `buildValidationIssues`
 * to surface invalid ones as actual scan issues.
 */
export function parseSuppressions(files: InstructionFile[]): SuppressionAnnotation[] {
  return files.flatMap(parseFileSuppressions);
}

/**
 * Convert invalid suppression annotations into PromptCiIssue warning objects
 * so they appear in the scan report and count against the health score.
 * This ensures bad suppressions are visible rather than silently ignored.
 */
export function buildValidationIssues(
  annotations: SuppressionAnnotation[],
): PromptCiIssue[] {
  return annotations
    .filter((ann) => !ann.valid)
    .map((ann) => ({
      id: annotationIssueId(ann.relativePath ?? ann.filePath, ann.startLine, ann.validationMessage ?? ''),
      severity: 'warning' as const,
      category: 'structure' as const,
      title: 'Invalid promptci-ignore annotation',
      summary: ann.validationMessage ?? 'This promptci-ignore annotation is malformed.',
      filePaths: [ann.filePath],
      locations: [{ filePath: ann.filePath, startLine: ann.startLine }],
      evidence: [],
      recommendation: ann.validationMessage?.includes('until="')
        ? 'Write the end date as until=YYYY-MM-DD, a real calendar date at most 90 days ahead. ' +
          'Example: <!-- promptci-ignore: security until=2027-01-31\n     reason: Rotating the key, see OPS-12. -->'
        : 'Ensure the annotation has a valid category and a non-empty reason field. ' +
          'Example: <!-- promptci-ignore: vague_guidance\n     reason: This section documents examples. -->',
      confidence: 1.0,
    }));
}

/** Whether one valid annotation covers one issue. See {@link applySuppressions} for the rules. */
function annotationMatches(ann: SuppressionAnnotation, issue: PromptCiIssue): boolean {
  // pcic-dj8y: an exact-finding annotation matches one finding by id and nothing
  // else; it never falls through to the category or line-range rules below.
  if (ann.category === 'finding') {
    return ann.findingId !== undefined && issue.id === ann.findingId && issue.filePaths.includes(ann.filePath);
  }

  // Category check
  if (ann.category !== 'all' && ann.category !== issue.category) return false;

  // Issues with explicit locations: require line overlap in the same file.
  // If a location has no startLine (e.g. dead-ref detector found a file but
  // not the exact line), fall back to file-path-only matching so that an
  // annotation anywhere in the file can suppress it.
  if (issue.locations.length > 0) {
    const locationMatches = issue.locations.some((loc) => {
      if (loc.filePath !== ann.filePath) return false;
      if (loc.startLine === undefined) return true;
      const issueEnd = loc.endLine ?? loc.startLine;
      return loc.startLine <= ann.endLine && issueEnd >= ann.startLine;
    });
    if (locationMatches) return true;

    const issueFilePaths = new Set(issue.filePaths);
    const hasLocationInIssueFile = issue.locations.some((loc) => issueFilePaths.has(loc.filePath));
    if (!hasLocationInIssueFile && issue.filePaths.includes(ann.filePath)) return true;

    return false;
  }

  // Issues with no locations (e.g. agent_practices, missing_context):
  // match if any of the issue's filePaths is the annotated file
  return issue.filePaths.includes(ann.filePath);
}

/** #493: how {@link resolveSuppressions} judges end dates, and which annotations may hide which finding. */
export type SuppressionOptions = {
  /**
   * The scan date (`YYYY-MM-DD`, UTC) every `until=` is judged against. Without it an annotation
   * with `until` hides nothing. This module never reads the clock.
   */
  asOf?: string;
  /** Return false to keep an annotation from hiding a finding it would otherwise match. */
  allows?: (issue: PromptCiIssue, annotation: SuppressionAnnotation) => boolean;
};

/** #493: whether a finding belongs to a security check: its registry entry lists the `security` category. */
function isSecurityFinding(issue: PromptCiIssue): boolean {
  const rule = findRule(issue.id);
  return rule !== undefined && isSecurityCheck(rule);
}

/**
 * Partition a flat issues array into active and suppressed based on the
 * provided annotations, and say what the annotations' end dates did (#493).
 *
 * Matching rules:
 *   - Exact finding (`category === 'finding'`): issue.id === annotation.findingId and
 *     issue.filePaths includes annotation.filePath, regardless of the issue's locations. It
 *     suppresses that one finding only. No other rule applies.
 *   - Category match: annotation.category === 'all' OR === issue.category
 *   - Location match (issue HAS locations): at least one location's filePath +
 *     line range overlaps with the annotation's scope
 *   - Location match (issue has EMPTY locations, e.g. agent_practices): match
 *     by filePath alone (any of issue.filePaths matches annotation.filePath)
 *
 * Only valid annotations are used for matching; invalid ones emit warning issues
 * that are never themselves suppressed.
 *
 * End dates (#493):
 *   - An annotation with `until` hides findings while `asOf` is on or before `until` and `until`
 *     is at most {@link MAX_DEFERRAL_DAYS} days after `asOf`. Lapsed, too far ahead, or judged
 *     with no `asOf`, it hides nothing and is listed in `ignores.notApplied` with the reason.
 *   - An annotation with no `until` hides findings, except those of a security check. Such a
 *     finding stays active unless an annotation whose `until` holds covers it too, and the
 *     annotation is listed in `ignores.undatedSecurity`.
 *
 * `ignores` is undefined when there is nothing to say: no annotation has `until`, and none covers
 * a reported security finding without one. A malformed `asOf` throws.
 */
export function resolveSuppressions(
  issues: PromptCiIssue[],
  annotations: SuppressionAnnotation[],
  options: SuppressionOptions = {},
): { active: PromptCiIssue[]; suppressed: PromptCiIssue[]; ignores?: ReportIgnores } {
  const { asOf, allows } = options;
  if (asOf !== undefined && !isScanDate(asOf))
    throw new Error(`asOf must be a calendar date written YYYY-MM-DD (UTC), not ${JSON.stringify(asOf)}`);

  // Judge every end date once. `usable` keeps the annotations that may hide something.
  type NotApplied = NonNullable<ReportIgnores['notApplied']>[number];
  const usable: SuppressionAnnotation[] = [];
  const daysLeftOf = new Map<SuppressionAnnotation, number>();
  const unused: Array<{ annotation: SuppressionAnnotation; why: NotApplied['why']; daysAhead?: number }> = [];
  for (const annotation of annotations) {
    if (!annotation.valid) continue;
    if (annotation.until === undefined) {
      usable.push(annotation);
      continue;
    }
    const ahead = asOf === undefined ? undefined : daysUntil(annotation.until, asOf);
    if (ahead === undefined) unused.push({ annotation, why: 'no-scan-date' });
    else if (ahead < 0) unused.push({ annotation, why: 'lapsed' });
    else if (ahead > MAX_DEFERRAL_DAYS) unused.push({ annotation, why: 'too-far', daysAhead: ahead });
    else {
      usable.push(annotation);
      daysLeftOf.set(annotation, ahead);
    }
  }

  const active: PromptCiIssue[] = [];
  const suppressed: PromptCiIssue[] = [];
  // Finding ids by the dated annotation that hides them.
  const hidden = new Map<SuppressionAnnotation, string[]>();
  // Reported security finding ids by each undated annotation that covers them.
  const undated = new Map<SuppressionAnnotation, string[]>();
  const credit = (to: Map<SuppressionAnnotation, string[]>, annotation: SuppressionAnnotation, issue: PromptCiIssue) => {
    const ids = to.get(annotation);
    if (ids) ids.push(issue.id);
    else to.set(annotation, [issue.id]);
  };

  for (const issue of issues) {
    const covers = (ann: SuppressionAnnotation) => annotationMatches(ann, issue) && (allows === undefined || allows(issue, ann));
    const needsDate = isSecurityFinding(issue);
    const first = usable.find((ann) => (!needsDate || ann.until !== undefined) && covers(ann));
    if (first !== undefined) {
      suppressed.push(issue);
      if (first.until !== undefined) credit(hidden, first, issue);
      continue;
    }
    active.push(issue);
    // What is left in `usable` that covers a security finding here has no end date.
    if (needsDate) for (const ann of usable) if (covers(ann)) credit(undated, ann, issue);
  }

  // Report order: files as given, then lines. Annotations arrive single-line ones first per file.
  const fileOrder = new Map<string, number>();
  for (const annotation of annotations) if (!fileOrder.has(annotation.filePath)) fileOrder.set(annotation.filePath, fileOrder.size);
  const inOrder = <T extends { annotation: SuppressionAnnotation }>(entries: T[]): T[] =>
    [...entries].sort(
      (a, b) =>
        fileOrder.get(a.annotation.filePath)! - fileOrder.get(b.annotation.filePath)! || a.annotation.startLine - b.annotation.startLine,
    );
  const ref = (annotation: SuppressionAnnotation) => ({ file: annotation.relativePath ?? annotation.filePath, line: annotation.startLine });

  const dated = inOrder(usable.filter((annotation) => annotation.until !== undefined).map((annotation) => ({ annotation }))).map(
    ({ annotation }) => ({
      ...ref(annotation),
      until: annotation.until!,
      daysLeft: daysLeftOf.get(annotation)!,
      findings: hidden.get(annotation) ?? [],
    }),
  );
  const notApplied = inOrder(unused).map(({ annotation, why, daysAhead }) => ({
    ...ref(annotation),
    until: annotation.until!,
    why,
    ...(daysAhead === undefined ? {} : { daysAhead }),
    findings: active
      .filter((issue) => annotationMatches(annotation, issue) && (allows === undefined || allows(issue, annotation)))
      .map((issue) => issue.id),
  }));
  const undatedSecurity = inOrder([...undated.keys()].map((annotation) => ({ annotation }))).map(({ annotation }) => ({
    ...ref(annotation),
    findings: undated.get(annotation)!,
  }));

  if (dated.length === 0 && notApplied.length === 0 && undatedSecurity.length === 0) return { active, suppressed };
  return {
    active,
    suppressed,
    ignores: {
      ...(asOf !== undefined && dated.length + notApplied.length > 0 ? { asOf } : {}),
      ...(dated.length > 0 ? { dated } : {}),
      ...(notApplied.length > 0 ? { notApplied } : {}),
      ...(undatedSecurity.length > 0 ? { undatedSecurity } : {}),
    },
  };
}

/**
 * {@link resolveSuppressions} without the end-date report: the active and the suppressed
 * findings. `asOf` is the scan date an annotation's `until=` is judged against (#493); without
 * it an annotation that has `until` suppresses nothing.
 */
export function applySuppressions(
  issues: PromptCiIssue[],
  annotations: SuppressionAnnotation[],
  asOf?: string,
): { active: PromptCiIssue[]; suppressed: PromptCiIssue[] } {
  const { active, suppressed } = resolveSuppressions(issues, annotations, { asOf });
  return { active, suppressed };
}

/** The version from which an inline ignore with no `until` does not hide a security finding (#493). */
export const UNDATED_SECURITY_IGNORE_CUTOVER = '0.6.0';

const findingCount = (n: number) => `${n} ${n === 1 ? 'finding' : 'findings'}`;

/**
 * #493: what a reader should be told about the end dates of inline `promptci-ignore`
 * annotations, one plain sentence each: every annotation whose `until` does not hold, then every
 * undated one that covers a reported security finding, then every one within {@link DEFERRAL_NOTICE_DAYS}
 * days of its end. The Markdown report and the CLI summary both print these. Empty when there is
 * nothing to say.
 */
export function ignoreNotes(ignores: ReportIgnores | undefined): string[] {
  const notes: string[] = [];
  const at = (entry: { file: string; line: number }) => `promptci-ignore at ${entry.file}:${entry.line}`;
  for (const entry of ignores?.notApplied ?? []) {
    const effect = entry.findings.length > 0 ? `${findingCount(entry.findings.length)} it covered ${entry.findings.length === 1 ? 'is' : 'are'} reported` : 'it hides nothing';
    if (entry.why === 'lapsed') notes.push(`${at(entry)} lapsed on ${entry.until}: ${effect}`);
    else if (entry.why === 'too-far')
      notes.push(
        `${at(entry)} has until=${entry.until}, ${entry.daysAhead} days after the scan date ${ignores?.asOf}: ` +
          `an ignore can run at most ${MAX_DEFERRAL_DAYS} days, so ${effect}`,
      );
    else notes.push(`${at(entry)} has until=${entry.until}, and the scan was given no scan date (asOf) to judge it against, so ${effect}`);
  }
  for (const entry of ignores?.undatedSecurity ?? [])
    notes.push(
      `${at(entry)} has no end date, so ${findingCount(entry.findings.length).replace(' ', ' security ')} it covers ` +
        `${entry.findings.length === 1 ? 'is' : 'are'} reported: to hide ${entry.findings.length === 1 ? 'it' : 'them'}, add until=YYYY-MM-DD, ` +
        `at most ${MAX_DEFERRAL_DAYS} days ahead (required since ${UNDATED_SECURITY_IGNORE_CUTOVER})`,
    );
  for (const entry of ignores?.dated ?? []) {
    if (entry.daysLeft <= DEFERRAL_NOTICE_DAYS) notes.push(`${at(entry)} ends on ${entry.until} (${formatDaysLeft(entry.daysLeft)})`);
  }
  return notes;
}

/** @internal Compile-time type check to ensure VALID_ISSUE_CATEGORIES matches IssueCategory exactly */
type _CategoryListCheck = [
  ...typeof VALID_ISSUE_CATEGORIES
][number] extends IssueCategory
  ? IssueCategory extends [...typeof VALID_ISSUE_CATEGORIES][number]
    ? true
    : never
  : never;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _check: _CategoryListCheck = true;

