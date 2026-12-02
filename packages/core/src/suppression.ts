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
 *   Exact finding (pcic-dj8y; suppresses ONE file-wide finding by id, nothing else):
 *     <!-- promptci-ignore: finding/<finding-id> reason: <required explanation> -->
 *
 * Rules:
 *   - `reason` is required. Missing reason → warning issue, issue is NOT suppressed.
 *   - `category` must be a valid IssueCategory value or the special token `all`.
 *   - Invalid category → warning issue, annotation does not suppress anything.
 *   - An unpaired `promptci-ignore-start` (no matching end) → warning issue.
 *   - `finding/<id>` matches only a finding with that id, no locations, and the
 *     annotated file in its file paths. It is not accepted on `promptci-ignore-start`.
 */

import * as crypto from 'node:crypto';
import type { IssueCategory, InstructionFile, InstructionSection, PromptCiIssue } from './types.js';
import { blankCodeBlockLines, scanFencedLines } from './markdown-fences.js';
import { lineNumberIndex } from './linear-text.js';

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
   * issue category, so a matcher comparing categories alone never treats it as file-wide.
   */
  category: IssueCategory | 'all' | 'finding';
  /** The exact finding id, set only on a VALID `finding/<id>` annotation. */
  findingId?: string;
  reason: string;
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
  const m = /reason:\s*(.+?)(?:\r?\n|$)/i.exec(body);
  return m ? m[1].trim() : null;
}

function validate(
  rawCategory: string,
  reason: string | null,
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
 * Format an exact file-wide suppression, or return `null` for an invalid id or reason.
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
  const pattern = /^(\uFEFF?) {0,3}<!--[ \t]*promptci-ignore:[ \t]*finding\/(\S+)[ \t]+[Rr][Ee][Aa][Ss][Oo][Nn]:([^<>\r\n]*?)-->[ \t]*(\r?)$/;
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
      const reason = /^\s+reason:([^\r\n]*)$/i.exec(body)?.[1]?.trim() ?? '';
      const valid = formatFileFindingSuppression(findingId, reason) !== null;
      annotations.push({
        filePath,
        category: 'finding',
        ...(valid ? { findingId } : {}),
        reason,
        startLine,
        endLine: lineCount,
        valid,
        validationMessage: valid ? undefined : 'Invalid promptci-ignore finding selector. Use finding/<id> with a non-empty, single-line reason.',
      });
      continue;
    }

    const annotationEndLine = charToLine(contentForParsing, m.index + m[0].length);
    scope ??= sectionScope(sections, content);
    const endLine = getSectionEndLine(startLine, annotationEndLine, sections, lineCount, scope);
    const reason = extractReason(body);
    const { valid, message } = validate(rawCategory, reason);
    annotations.push({
      filePath,
      category: valid ? (rawCategory as IssueCategory | 'all') : 'all',
      reason: reason ?? '',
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
    const { valid, message } = validate(openStart.category ?? '', openStart.reason ?? null);
    annotations.push({
      filePath,
      category: valid ? (openStart.category as IssueCategory | 'all') : 'all',
      reason: openStart.reason ?? '',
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
      recommendation:
        'Ensure the annotation has a valid category and a non-empty reason field. ' +
        'Example: <!-- promptci-ignore: vague_guidance\n     reason: This section documents examples. -->',
      confidence: 1.0,
    }));
}

/**
 * Partition a flat issues array into active and suppressed based on the
 * provided annotations.
 *
 * Matching rules:
 *   - Exact finding (`category === 'finding'`): issue.id === annotation.findingId, the issue has
 *     no located line (locations empty, or every location names a file but no `startLine`), and
 *     issue.filePaths includes annotation.filePath. A finding with any located line does not match.
 *     No other rule applies.
 *   - Category match: annotation.category === 'all' OR === issue.category
 *   - Location match (issue HAS locations): at least one location's filePath +
 *     line range overlaps with the annotation's scope
 *   - Location match (issue has EMPTY locations, e.g. agent_practices): match
 *     by filePath alone (any of issue.filePaths matches annotation.filePath)
 *
 * Only valid annotations are used for matching; invalid ones emit warning issues
 * that are never themselves suppressed.
 */
export function applySuppressions(
  issues: PromptCiIssue[],
  annotations: SuppressionAnnotation[],
): { active: PromptCiIssue[]; suppressed: PromptCiIssue[] } {
  const validAnnotations = annotations.filter((a) => a.valid);

  const active: PromptCiIssue[] = [];
  const suppressed: PromptCiIssue[] = [];

  for (const issue of issues) {
    const isSuppressed = validAnnotations.some((ann) => {
      // pcic-dj8y: an exact-finding annotation matches one file-wide finding by id and nothing
      // else; it never falls through to the category or line-range rules below.
      if (ann.category === 'finding') {
        return (
          ann.findingId !== undefined &&
          issue.id === ann.findingId &&
          issue.locations.every((loc) => loc.startLine === undefined) &&
          issue.filePaths.includes(ann.filePath)
        );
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
    });

    if (isSuppressed) {
      suppressed.push(issue);
    } else {
      active.push(issue);
    }
  }

  return { active, suppressed };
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

