/**
 * Duplicate section detector for PromptCI.
 *
 * Compares sections across all instruction files and flags groups that are
 * exact matches or near-duplicates (Jaccard ≥ 0.8).
 *
 * When the same section appears in N files, ONE issue is emitted listing
 * all N files — not N*(N-1)/2 pairwise issues. When whole files mirror each
 * other (most sections match), ONE warning is emitted for the group of files
 * in place of the per-section findings between them (pcic-1ik0.5).
 *
 * Wording is intentionally cautious — all findings are heuristic.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { InstructionFile, InstructionSection, PromptCiIssue } from './types.js';
import { snippet } from './evidence.js';
import { fileIdPath, sectionIdPath } from './finding-id.js';
import { sameSectionText } from './same-text.js';

export { sameSectionText } from './same-text.js';
import { importRecipeTarget, isImportOnlySection } from './mirror-import.js';
import { agentList, agentsReading, alwaysLoadedFiles, buildLoadModel, coLoaded, scopedApart } from './load-model.js';
import type { LoadModel } from './load-model.js';
import type { RepoTree } from './repo-tree.js';
import { indexTemplates, renderedFromTemplate, withoutFrontMatter } from './template-sources.js';
import type { TemplateIndex } from './template-sources.js';
import { isOnDemandFileType } from './types.js';
import { UNSCORED_TAG } from './health-score.js';
import { lineStableFingerprints } from './baseline.js';
import { BOILERPLATE_HEADINGS_TABLE } from './data-tables.js';

/** Tag on the mirrored-instruction-files finding; the fix engine's import recipe keys on it. */
export const MIRRORED_FILES_TAG = 'mirrored-files';

/**
 * The pointer sentence the pre-0.4.1 consolidation recipe wrote under each
 * heading. A section holding only that (or only an `@` import) is a pointer,
 * not content, and is never duplicate-eligible: otherwise one fix PR's own
 * pointers read as new duplicates of each other on the next scan.
 */
const LEGACY_POINTER_RE = /^see canonical instructions in \[[^\]]+\]\([^)]+\) for details\.$/i;

function isPointerOnlySection(section: InstructionSection): boolean {
  if (isImportOnlySection(section)) return true;
  const body = section.text.split(/\r?\n/).slice(section.heading !== undefined ? 1 : 0).map((l) => l.trim()).filter(Boolean);
  return body.length > 0 && body.every((l) => LEGACY_POINTER_RE.test(l));
}

/**
 * Cross-file: sections shorter than this (normalised chars) are too noisy to flag.
 * Within-file: we use a lower bar so short but verbatim-repeated bash blocks are caught.
 */
const MIN_SECTION_LENGTH = 150;       // cross-file minimum
const WITHIN_FILE_MIN_SECTION_LENGTH = 80;  // BUG-001: within-file exact/near-dups need less content
const MIN_TOKEN_COUNT = 10;            // lowered from 20 — short blocks can have fewer tokens

/**
 * Jaccard similarity threshold for near-duplicate detection.
 * Within the same file a lower threshold is appropriate because a repeated
 * section (e.g. condensed bullet-list restatement of a prose section) is
 * almost always an accidental duplicate rather than intentional.
 *
 * BUG-003: A second, lower cross-file threshold catches borderline near-duplicates
 * (e.g. "Getting Started" vs "Environment Setup" with ~60% overlap) at info severity.
 * These are worth flagging but with lower confidence than clear duplicates.
 */
const CROSS_FILE_JACCARD_THRESHOLD = 0.8;
const CROSS_FILE_JACCARD_THRESHOLD_INFO = 0.60; // BUG-003: info-level borderline duplicates
const WITHIN_FILE_JACCARD_THRESHOLD = 0.6; // BUG-001

/**
 * Generic boilerplate headings that commonly appear in every instruction file
 * but don't represent actionable duplicate content.
 * BUG-010: Added summary/description terms so short project-preamble sections
 * in multiple instruction files are not flagged as duplicates.
 */
const BOILERPLATE_HEADINGS = new Set(BOILERPLATE_HEADINGS_TABLE.entries);

/** Normalise text for comparison: lowercase, collapse whitespace, strip markdown syntax. */
export function normalizeSection(text: string): string {
  return text
    .toLowerCase()
    .replace(/^#{1,6}\s+/gm, '')
    // pcic-1ik0.25: the indent before a list marker stays on its own line. `^[\s]*` also ran across the
    // blank lines above it, from every line start in a run of them: 86 s for 150,000 blank lines.
    // The blank lines it removed are whitespace next to a kept line break, which the collapse below
    // folds the same way, so the result is unchanged.
    .replace(/^[^\S\n\r\u2028\u2029]*[-*+]\s+/gm, '')
    .replace(/^[^\S\n\r\u2028\u2029]*\d+\.\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tokenise text into a Set of lowercase words for Jaccard calculation. */
function tokenize(text: string): Set<string> {
  const words = text.match(/\b\w+\b/g) ?? [];
  return new Set(words);
}

/** Jaccard similarity between two token sets. Returns 0–1. */
function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersectionSize = 0;
  for (const token of a) {
    if (b.has(token)) intersectionSize++;
  }
  return intersectionSize / (a.size + b.size - intersectionSize);
}

function isBoilerplateHeading(heading: string | undefined): boolean {
  if (!heading) return false;
  const lower = heading.toLowerCase().trim();
  if (BOILERPLATE_HEADINGS.has(lower)) return true;
  // BUG-010: also match headings that START WITH a boilerplate term (e.g.
  // "Project Summary / NovaSaaS — Claude Code Instructions" starts with "project summary").
  for (const term of BOILERPLATE_HEADINGS) {
    if (lower.startsWith(term)) return true;
  }
  return false;
}

const WHITESPACE_RE = /\s/;
const WORD_CHAR_RE = /\w/;

/**
 * The targets of the links in `text`, in order: the destination of each inline link
 * (`](target)`, `](<target>)`, `](target "title")`) and each bare `http(s)://` URL.
 *
 * A linear reader for what this pattern gave, one capture or whole match per link:
 *
 *     /\]\(\s*<?([^)\s>]+)(?:>|\s[^)]*)?\)|\bhttps?:\/\/[^\s)>\]]+/g
 *
 * The pattern rescans to the end of the text from every `](` that has no `)` after it, so a
 * line of `](!` repeated took time quadratic in its length (CodeQL js/polynomial-redos). Here
 * each forward search (the end of a destination, the next `)`) remembers how far it has looked,
 * and a later search that starts inside that stretch reuses the answer.
 */
export function linkTargets(text: string): string[] {
  const out: string[] = [];
  const n = text.length;
  /** A forward search for the first index at or after `from` where `stop` holds (`n` if none). */
  const searcher = (stop: (ch: string) => boolean) => {
    let from = -1;
    let to = -1;
    return (start: number): number => {
      if (from !== -1 && start >= from && start <= to) return to;
      let i = start;
      while (i < n && !stop(text[i]!)) i++;
      from = start;
      to = i;
      return i;
    };
  };
  /** Where a destination that starts at the index ends: at `)`, `>`, whitespace or the end. */
  const destinationEnd = searcher((ch) => ch === ')' || ch === '>' || WHITESPACE_RE.test(ch));
  const nextClose = searcher((ch) => ch === ')');
  /** A bare URL ends at whitespace, `)`, `>` or `]`. */
  const urlEnd = searcher((ch) => ch === ')' || ch === '>' || ch === ']' || WHITESPACE_RE.test(ch));

  /** An inline link's destination that starts at `start`: [target, index after the link], if any. */
  const destination = (start: number): [string, number] | undefined => {
    const end = destinationEnd(start);
    if (end === start || end >= n) return undefined;
    const target = text.slice(start, end);
    const ch = text[end]!;
    if (ch === ')') return [target, end + 1];
    if (ch === '>') return text[end + 1] === ')' ? [target, end + 2] : undefined;
    // Whitespace: a title, or anything else, up to the next `)`.
    const close = nextClose(end + 1);
    return close < n ? [target, close + 1] : undefined;
  };

  let i = 0;
  while (i < n) {
    const ch = text[i]!;
    if (ch === ']' && text[i + 1] === '(') {
      let start = i + 2;
      while (start < n && WHITESPACE_RE.test(text[start]!)) start++;
      // `<` opens an angle-bracket destination, or is the destination's first character.
      const found = (text[start] === '<' ? destination(start + 1) : undefined) ?? destination(start);
      if (found) {
        out.push(found[0]);
        i = found[1];
        continue;
      }
    } else if (ch === 'h' && (i === 0 || !WORD_CHAR_RE.test(text[i - 1]!))) {
      const scheme = text.startsWith('https://', i) ? 8 : text.startsWith('http://', i) ? 7 : 0;
      if (scheme > 0) {
        const end = urlEnd(i + scheme);
        if (end > i + scheme) {
          out.push(text.slice(i, end));
          i = end;
          continue;
        }
      }
    }
    i++;
  }
  return out;
}

/**
 * The link targets of a section whose every body line carries a link (a pointer section),
 * or undefined when some body line is plain text, or the body is empty.
 */
function pointerBody(section: InstructionSection): string[] {
  return section.text.split(/\r?\n/).slice(section.heading !== undefined ? 1 : 0).map((l) => l.trim()).filter(Boolean);
}

/** The text of a pointer body with every link (label and target) removed, lowercased. */
function proseWithoutLinks(body: string[]): string {
  return body
    .join(' ')
    .replace(/\[[^\]\n]{0,300}\]\([^)\n]{0,500}\)/g, ' ')
    .replace(/\bhttps?:\/\/[^\s)>\]]+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function pointerTargets(section: InstructionSection): Set<string> | undefined {
  const body = pointerBody(section);
  // Only short, link-dominated sections are pointers: at most two lines, each with a link.
  if (body.length === 0 || body.length > 2) return undefined;
  const targets = new Set<string>();
  for (const line of body) {
    const found = linkTargets(line).map((target) => target.toLowerCase());
    if (found.length === 0) return undefined;
    for (const target of found) targets.add(target);
  }
  return targets;
}

/**
 * #372: two pointer sections that link to different places. Sections like "To learn how the
 * parser works, see [its page](…/parser.md)" and the same sentence for the formatter score as
 * near-duplicates on shared words, but each points the reader somewhere else. Both must be
 * short (at most two lines, each carrying a link), link to disjoint targets, and differ in
 * their own words once the links are removed: the same paragraph pasted twice with only the
 * link swapped is still a copy. Exact copies are not affected: this is consulted only for
 * near-duplicates.
 */
function areParallelPointers(a: InstructionSection, b: InstructionSection): boolean {
  const targetsA = pointerTargets(a);
  const targetsB = pointerTargets(b);
  if (!targetsA || !targetsB) return false;
  for (const target of targetsA) if (targetsB.has(target)) return false;
  return proseWithoutLinks(pointerBody(a)) !== proseWithoutLinks(pointerBody(b));
}

/** True when every section in the list has the same text (see {@link sameSectionText}). */
function allSameText(sections: Array<Pick<InstructionSection, 'text'>>): boolean {
  return new Set(sections.map(sameSectionText)).size === 1;
}

function normalizedHeading(heading: string | undefined): string {
  return heading?.toLowerCase().replace(/\s+/g, ' ').trim() ?? '';
}

function isActionableShortExactDuplicate(a: InstructionSection, b: InstructionSection): boolean {
  const headingA = normalizedHeading(a.heading);
  const headingB = normalizedHeading(b.heading);
  return headingA.length > 0 && headingA === headingB;
}

// ── Union-Find ────────────────────────────────────────────────────────────────

function find(parent: Map<string, string>, key: string): string {
  if (!parent.has(key)) return key;
  const root = find(parent, parent.get(key)!);
  parent.set(key, root); // path compression
  return root;
}

function union(parent: Map<string, string>, a: string, b: string): void {
  const ra = find(parent, a);
  const rb = find(parent, b);
  if (ra !== rb) parent.set(ra, rb);
}

// ── ID helpers ────────────────────────────────────────────────────────────────

/** Deterministic ID for a cluster of section keys. */
function clusterIssueId(keys: string[]): string {
  const sorted = [...keys].sort().join('|');
  const hash = crypto.createHash('sha1').update(sorted).digest('hex').slice(0, 12);
  return `duplicate-${hash}`;
}

// ── Detector ─────────────────────────────────────────────────────────────────

/**
 * Detect duplicate or near-duplicate sections across all instruction files.
 *
 * Groups all N-way duplicates into a single issue instead of N*(N-1)/2 pairs.
 *
 * - Exact normalised match → severity "high", confidence 0.95
 * - Jaccard ≥ 0.80         → severity "warning", confidence 0.75
 */
export function detectDuplicates(files: InstructionFile[], model: LoadModel = buildLoadModel(files)): PromptCiIssue[] {
  return detectDuplicatesInTree(files, model, undefined);
}

/**
 * {@link detectDuplicates} with the scan's repository tree, which lets it tell per-tool copies
 * rendered from an in-repo template (see template-sources.ts). The scanner's entry point; not
 * part of the package's exports.
 */
export function detectDuplicatesInTree(files: InstructionFile[], model: LoadModel, tree: RepoTree | undefined): PromptCiIssue[] {
  const fileByPath = new Map(files.map((f) => [f.path, f] as const));
  const rendered = renderedCopies(fileByPath, model, tree);
  const alwaysLoaded = alwaysLoadedFiles(model);
  // Flatten eligible sections.
  // Use the lower within-file threshold here; the cross-file threshold is
  // enforced per-pair in the comparison loop below.
  const eligible: InstructionSection[] = [];
  for (const file of files) {
    for (const section of file.sections) {
      const norm = normalizeSection(section.text);
      if (norm.length < WITHIN_FILE_MIN_SECTION_LENGTH) continue;  // BUG-001: lower global floor
      if (isPointerOnlySection(section)) continue;  // pcic-1ik0.10: a pointer is not content
      if (tokenize(norm).size < MIN_TOKEN_COUNT) continue;
      eligible.push({ ...section, normalizedText: norm });
    }
  }

  // Union-Find parent map and per-section metadata
  const parent = new Map<string, string>();
  // sectionByKey: key → section, for the sections a reported pair links
  const sectionByKey = new Map<string, InstructionSection>();
  // Every section some pair matched on, reported or not: mirrors are found on all of them.
  const matchedByKey = new Map<string, InstructionSection>();

  /**
   * DU1: every matching pair's severity/confidence, recorded WITHOUT trying to
   * attribute it to a cluster root yet. Union-find roots can change after a
   * pair is processed — e.g. A==B (root becomes keyB) unions with A~C later,
   * which re-roots the WHOLE {A,B} cluster onto keyC. The old code recorded
   * severity keyed by "the root at the moment this pair was unioned"
   * (`clusterSeverity.set(find(parent, keyA), severity)`), so a later
   * re-rooting orphaned that entry — the final lookup by the NEW root missed
   * it entirely and silently fell back to the pair processed last, even if
   * an earlier pair in the same cluster had a stronger severity.
   * Deferring root attribution to a second pass (after ALL unions are done,
   * see below) makes this immune to re-rooting.
   */
  const edges: Array<{
    keyA: string;
    keyB: string;
    severity: PromptCiIssue['severity'];
    confidence: number;
  }> = [];

  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      const a = eligible[i];
      const b = eligible[j];

      if (a.filePath === b.filePath && a.startLine === b.startLine) continue;

      const keyA = `${sectionIdPath(a)}:${a.startLine}`;
      const keyB = `${sectionIdPath(b)}:${b.startLine}`;

      const normA = a.normalizedText;
      const normB = b.normalizedText;

      let severity: PromptCiIssue['severity'] | null = null;
      let confidence = 0;

      // BUG-010: Apply boilerplate heading filter to ALL comparisons, including exact
      // matches. "Project Summary" and similar sections are intentionally duplicated
      // across instruction files and should never be flagged.
      if (isBoilerplateHeading(a.heading) || isBoilerplateHeading(b.heading)) continue;

      const sameFile = a.filePath === b.filePath;

      if (normA === normB) {
        if (
          !sameFile &&
          (normA.length < MIN_SECTION_LENGTH || normB.length < MIN_SECTION_LENGTH) &&
          !isActionableShortExactDuplicate(a, b)
        ) {
          continue;
        }
        severity = 'high';
        confidence = 0.95;
      } else {
        // BUG-001: apply a stricter length floor for cross-file near-duplicate
        // comparisons so short same-file repeated blocks are caught while
        // cross-file noise is kept low. Short exact duplicates are handled
        // above only when their matching headings make them actionable.
        if (!sameFile && (normA.length < MIN_SECTION_LENGTH || normB.length < MIN_SECTION_LENGTH)) {
          continue;
        }

        // BUG-001: within-file near-duplicates use a lower Jaccard threshold because
        // a repeated (possibly condensed) section in the same file is almost certainly
        // an accidental duplicate, not intentional.
        const jaccardThreshold = sameFile
          ? WITHIN_FILE_JACCARD_THRESHOLD
          : CROSS_FILE_JACCARD_THRESHOLD;
        const sim = jaccardSimilarity(tokenize(normA), tokenize(normB));
        if (sim >= jaccardThreshold) {
          severity = 'warning';
          confidence = sameFile ? 0.8 : 0.75;
        } else if (!sameFile && sim >= CROSS_FILE_JACCARD_THRESHOLD_INFO) {
          // BUG-003: Borderline near-duplicate — same topic, moderate text overlap (65–79%).
          // Flag at info severity with lower confidence rather than silently ignoring.
          severity = 'info';
          confidence = 0.5;
        }
        // #372: parallel pointers ("for the parser, see <its page>"; "for the formatter, see
        // <its page>") share their sentence frame, not their content.
        if (severity !== null && areParallelPointers(a, b)) continue;
      }

      if (severity === null) continue;

      matchedByKey.set(keyA, a);
      matchedByKey.set(keyB, b);
      edges.push({ keyA, keyB, severity, confidence });
    }
  }

  // pcic-1ik0.5: whole-file mirrors are found on every matching pair, before any scoping:
  // a mirror is reported whether or not one agent reads both copies (its risk is drift).
  const mirrors = findMirrorGroups(files, edges, matchedByKey);

  // #440: one template filled in for two directories is not a duplicate. Only the pairs
  // that are kept are unioned, in the order they were found, so a cluster's sections (and
  // with them its id) are those a kept pair links.
  // Likewise (#440): sections written side by side in one file, and a section that sends the
  // reader to the file below it, are not copies of each other.
  const sideBySide = sideBySideRuns(files, edges, matchedByKey);
  const kept: typeof edges = [];
  for (const edge of edges) {
    const a = matchedByKey.get(edge.keyA)!;
    const b = matchedByKey.get(edge.keyB)!;
    if (edge.severity !== 'high') {
      if (isPerDirectoryTemplate(model, fileByPath, mirrors, a, b)) continue;
      if (isSharedOutlineOnly(model, fileByPath, mirrors, a, b)) continue;
      if (sideBySide.sameRun(edge.keyA, edge.keyB)) continue;
      if (isPointerToFileBelow(mirrors, a, b)) continue;
    }
    sectionByKey.set(edge.keyA, a);
    sectionByKey.set(edge.keyB, b);
    union(parent, edge.keyA, edge.keyB);
    kept.push(edge);
  }

  // Group section keys by cluster root — all unions are complete by this
  // point, so every `find()` call here returns the TRUE final root.
  const clusters = new Map<string, string[]>();
  for (const key of sectionByKey.keys()) {
    const root = find(parent, key);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root)!.push(key);
  }

  // DU1: attribute each recorded edge's severity to its FINAL root (re-computed
  // now, after every union has already happened) and keep the highest-ranked
  // one per cluster. This is what makes the fix immune to re-rooting — an
  // edge processed early (e.g. the exact-duplicate A==B pair) is looked up
  // under the SAME final root as a later edge that merged its cluster into a
  // bigger one (e.g. A~C), so the strongest severity in the whole cluster
  // always wins regardless of processing order.
  const SEVERITY_RANK: Record<PromptCiIssue['severity'], number> = {
    info: 0, warning: 1, high: 2, critical: 3,
  };
  const clusterSeverity = new Map<string, PromptCiIssue['severity']>();
  const clusterConfidence = new Map<string, number>();
  for (const edge of kept) {
    const root = find(parent, edge.keyA); // same final root as edge.keyB
    const prev = clusterSeverity.get(root);
    if (!prev || SEVERITY_RANK[edge.severity] > SEVERITY_RANK[prev]) {
      clusterSeverity.set(root, edge.severity);
      clusterConfidence.set(root, edge.confidence);
    }
  }

  // pcic-1ik0.5: clusters entirely inside a group of mirrored files are
  // reported once for the group (below), not once per section.
  const absorbed = new Map<number, string[][]>(); // mirror group index → its clusters
  for (const [, keys] of clusters) {
    if (keys.length < 2) continue;
    const group = mirrorGroupOf(keys.map((k) => sectionByKey.get(k)!.filePath), mirrors);
    if (group === undefined) continue;
    const list = absorbed.get(group) ?? [];
    list.push(keys);
    absorbed.set(group, list);
  }
  const absorbedKeys = new Set([...absorbed.values()].flat(2));

  // Emit one issue per cluster
  const issues: PromptCiIssue[] = [];

  for (const [root, keys] of clusters) {
    if (keys.length < 2) continue;
    if (absorbedKeys.has(keys[0]!)) continue;

    const sections = keys.map((k) => sectionByKey.get(k)!);
    if (rendered(sections)) continue;
    const severity = clusterSeverity.get(root) ?? 'warning';
    const confidence = clusterConfidence.get(root) ?? 0.75;

    // Deduplicate file paths while preserving order
    const filePaths = [...new Set(sections.map((s) => s.filePath))];

    // Build a concise heading label
    const uniqueHeadings = [...new Set(sections.map((s) => s.heading ?? '(untitled)'))];
    const headingLabel = uniqueHeadings.length === 1
      ? uniqueHeadings[0]
      : uniqueHeadings.slice(0, 2).join(' / ');

    const fileCount = filePaths.length;
    const title = fileCount > 2
      ? `Possible duplicate: ${headingLabel} (${fileCount} files)`
      : `Possible duplicate: ${headingLabel}`;

    const duplicateTokens = sections.slice(1).reduce((sum, s) => sum + Math.round(s.text.length / 4), 0);
    // Copies that are similar but not the same text (near-duplicates) must not
    // be consolidated unattended: the pointer would replace the text that
    // differs, and with it the evidence of a conflict. Same text = byte-identical
    // after the normalisation in same-text.ts (line endings, trailing
    // whitespace, a leading BOM, edge blank lines only; pcic-1ik0.5, PromptCI#160).
    const identical = allSameText(sections);
    const summary =
      (fileCount > 2
        ? `This section appears highly similar in ${fileCount} files. Consider consolidating into one canonical location.`
        : 'These sections appear highly similar. Consider consolidating them into one canonical location.') +
      (identical ? '' : ' The copies are not identical: they differ in places, so compare them before consolidating.');

    // #270: what the copies cost depends on who loads them. Only copies one agent
    // loads together cost tokens per session; commands and prompts load when invoked,
    // and two tools' own files are each read by a different agent.
    const clusterFiles = filePaths.map((p) => fileByPath.get(p)).filter((f): f is InstructionFile => f !== undefined);
    const onDemand = clusterFiles.filter((f) => isOnDemandFileType(f.fileType));
    const allOnDemand = clusterFiles.length > 0 && onDemand.length === clusterFiles.length;
    const someOnDemand = onDemand.length > 0 && !allOnDemand;
    const apartAcrossTools =
      onDemand.length === 0 &&
      clusterFiles.length === filePaths.length &&
      clusterFiles.length > 1 &&
      clusterFiles.every((f) => alwaysLoaded.has(f)) &&
      !clusterFiles.some((a, i) => clusterFiles.slice(i + 1).some((b) => coLoaded(model, a, b)));
    const sameText = identical ? '' : 'The copies differ: decide which text is right before consolidating, since dropping a copy would discard the other. Then ';
    let recommendation =
      sameText +
      `${identical ? 'Consolidate' : 'consolidate'} these sections into one canonical location (e.g. AGENTS.md) to save ~${duplicateTokens} tokens per session. ` +
      'A repository-root CLAUDE.md can load AGENTS.md with an `@AGENTS.md` line, but only a session started at the ' +
      'repository root loads it without asking (from a subdirectory it is an external import that needs a one-time ' +
      'approval); when the whole file would be the same, a symlink to AGENTS.md also works. A sentence telling the ' +
      'agent to read AGENTS.md works only if it decides to open the file, and a markdown link is not loaded at all. ' +
      'If both copies are intentional, add a comment clarifying the distinction.';
    let clusterSummary = summary;
    if (allOnDemand) {
      clusterSummary +=
        ' Every copy is in a command or prompt, loaded only when it is invoked, so this costs no tokens on ordinary turns; ' +
        'the risk is that the copies drift apart.';
      recommendation =
        'If the copies should stay the same, keep one and have the others say where it is (or accept the repetition: ' +
        'each command loads alone). Do not move the text into AGENTS.md, CLAUDE.md or another always-loaded file: that ' +
        'would load it on every turn instead of only when a command runs.';
    } else if (someOnDemand) {
      clusterSummary +=
        ' Some copies are in a command or prompt, which the agent loads on top of its always-loaded instructions when it is invoked.';
      recommendation =
        sameText +
        `the copy in ${onDemand.map((f) => path.basename(f.path)).join(', ')} repeats text the agent already has on every turn, ` +
        `about ${duplicateTokens} tokens each time the command runs: drop it from the command, or keep it there only if the ` +
        'command deliberately words it differently. Do not move command text into an always-loaded file.';
      if (sameText === '') recommendation = recommendation.charAt(0).toUpperCase() + recommendation.slice(1);
    } else if (apartAcrossTools) {
      const sides = clusterFiles.map((f) => `${path.basename(f.path)} (${agentList(agentsReading(model, f))})`);
      clusterSummary += ` No single agent loads these copies together: ${sides.join(', ')}.`;
      recommendation =
        sameText +
        `${identical ? 'Keep' : 'keep'} one canonical copy so the tools cannot drift apart. No agent loads both copies, so this ` +
        'saves no tokens per session. A CLAUDE.md or GEMINI.md reads another file only through an @ import (`@AGENTS.md`); ' +
        'tools that read AGENTS.md need no copy at all. A markdown link is not loaded. If both copies are intentional, ' +
        'add a comment clarifying the distinction.';
    }

    issues.push({
      id: clusterIssueId(keys),
      severity: allOnDemand ? 'info' : severity,
      ...(allOnDemand ? { tags: [UNSCORED_TAG] } : {}),
      category: 'duplicate',
      title,
      summary: clusterSummary,
      filePaths,
      locations: sections.map((s) => ({
        filePath: s.filePath,
        startLine: s.startLine,
        endLine: s.endLine,
      })),
      evidence: [
        // normalizedText is already whitespace-collapsed; keep the prior
        // 200-char clip (the shared snippet defaults to 120).
        snippet(sections[0]!.normalizedText, 200),
        `Duplicated size: ~${duplicateTokens} tokens`,
      ],
      recommendation,
      // pcic-1ik0.10: advisory. Replacing ONE section of a file with a pointer
      // drops it from the agent's context (no tool loads a markdown link), and
      // an import would load the whole canonical file, not just this section.
      // The only edit for duplicates is the mirrored-files finding's opt-in
      // CLAUDE.md import (see mirrorIssue and mirror-import.ts).
      autoApplySafe: false,
      // pcic-1ik0.10: an exact duplicate's identity is the repeated text, not
      // the list of files that repeat it, so a copy being removed (the import
      // fix on a mirror) or added keeps the finding in the baseline, the trend
      // and SARIF. Near-duplicates keep the default fingerprint.
      ...(identical
        ? { fingerprintKey: `duplicate-section:${crypto.createHash('sha1').update(sameSectionText(sections[0]!)).digest('hex')}` }
        : {}),
      confidence,
    });
  }

  for (const [group, groupClusters] of [...absorbed].sort((a, b) => a[0] - b[0])) {
    if (rendered(groupClusters.flat().map((k) => sectionByKey.get(k)!))) continue;
    issues.push(mirrorIssue(mirrors.groups[group]!, groupClusters, sectionByKey, mirrors, model, fileByPath));
  }

  return issues;
}

// ── Copies rendered from an in-repo template ─────────────────────────────────

/**
 * A judge for clusters of copies that the repository's own generator wrote (see
 * template-sources.ts): at least two files, no agent loads two of them together, and each
 * copy is rendered: a template file with the copy's stem holds most of its sections. Such copies are not
 * reported: the text is kept in one place already, the template, and each tool reads one copy.
 * Without a tree (a hand-built call) nothing is judged rendered.
 */
function renderedCopies(
  fileByPath: ReadonlyMap<string, InstructionFile>,
  model: LoadModel,
  tree: RepoTree | undefined,
): (sections: readonly InstructionSection[]) => boolean {
  if (tree === undefined) return () => false;
  let templates: TemplateIndex | undefined;
  const cache = new Map<string, string | null>();
  const fileRendered = new Map<string, boolean>();
  const isRendered = (file: InstructionFile): boolean => {
    let known = fileRendered.get(file.path);
    if (known === undefined) {
      templates ??= indexTemplates(tree);
      const texts = file.sections.map((s) => normalizeSection(withoutFrontMatter(s.text))).filter((t) => t.length >= WITHIN_FILE_MIN_SECTION_LENGTH);
      known = templates.size > 0 && renderedFromTemplate(tree, templates, fileIdPath(file), texts, normalizeSection, cache);
      fileRendered.set(file.path, known);
    }
    return known;
  };
  return (sections) => {
    const paths = [...new Set(sections.map((s) => s.filePath))];
    if (paths.length < 2) return false;
    const members = paths.map((p) => fileByPath.get(p));
    if (members.some((f) => f === undefined)) return false;
    const known = members as InstructionFile[];
    if (known.some((a, i) => known.slice(i + 1).some((b) => coLoaded(model, a, b)))) return false;
    return known.every(isRendered);
  };
}

// ── Mirrored instruction files (pcic-1ik0.5) ─────────────────────────────────

/**
 * Two files mirror each other when their matching sections (exact, or at the
 * near-duplicate threshold) make up at least MIRROR_SHARE of BOTH files'
 * comparable sections, or at least MIRROR_COPY_SHARE of EITHER file's (one
 * file is mostly a copy of parts of the other, e.g. an AGENTS.md cut down
 * from a longer CLAUDE.md). Below both, the shared sections stay ordinary
 * per-section findings: two files that merely repeat a few sections are not
 * copies of each other.
 */
const MIRROR_SHARE = 0.5;
const MIRROR_COPY_SHARE = 0.8;
/**
 * A pair needs at least this many matching sections, unless each file is a
 * single section and the two match (a whole one-section file copied).
 */
const MIRROR_MIN_SHARED = 2;

type MirrorGroups = {
  /** Each group's file paths, sorted with the canonical file first. */
  groups: string[][];
  groupOfFile: Map<string, number>;
  /** Per file: its comparable section count (the share's denominator). */
  comparable: Map<string, number>;
};

/**
 * Id of a mirror-group finding: sha1 of `mirror:` plus the group's
 * repo-relative file paths in canonical order, joined by `|`. It depends only
 * on which files form the group, so it is the same in every checkout and does
 * not change when the copied sections inside the files do.
 */
function mirrorIssueId(relativePaths: string[]): string {
  const hash = crypto.createHash('sha1').update(`mirror:${relativePaths.join('|')}`).digest('hex').slice(0, 12);
  return `duplicate-${hash}`;
}

/** The canonical file of a group: AGENTS.md when present, else the first path. */
function canonicalFirst(files: string[]): string[] {
  const sorted = [...files].sort();
  const agents = sorted.find((f) => path.basename(f).toLowerCase() === 'agents.md');
  return agents ? [agents, ...sorted.filter((f) => f !== agents)] : sorted;
}

/**
 * Groups of instruction files that mirror one another: every pair linked in a
 * group shares at least MIRROR_SHARE of each file's comparable sections.
 * Repositories keep AGENTS.md, CLAUDE.md and GEMINI.md (or per-tool rule
 * files) identical on purpose, or generate them; reported per section, one
 * mirror was dozens of high-severity findings.
 */
function findMirrorGroups(
  files: InstructionFile[],
  edges: Array<{ keyA: string; keyB: string; severity: PromptCiIssue['severity'] }>,
  sectionByKey: Map<string, InstructionSection>,
): MirrorGroups {
  // The share's denominator: EVERY section of the file that has body text,
  // short ones included. Counting only the sections long enough to compare
  // made two files whose one long section matched read as "1 of 1" mirrors
  // however many short sections each had of its own.
  const comparableKeys = new Map<string, Set<string>>();
  for (const file of files) {
    for (const s of file.sections) {
      if (!hasBody(s)) continue;
      const set = comparableKeys.get(s.filePath) ?? new Set<string>();
      set.add(`${sectionIdPath(s)}:${s.startLine}`);
      comparableKeys.set(s.filePath, set);
    }
  }

  // For each ordered file pair, the sections of the first that match the second.
  const matched = new Map<string, Map<string, Set<string>>>();
  const exactPairs = new Set<string>();
  const note = (from: string, to: string, key: string) => {
    const byTarget = matched.get(from) ?? new Map<string, Set<string>>();
    const keys = byTarget.get(to) ?? new Set<string>();
    keys.add(key);
    byTarget.set(to, keys);
    matched.set(from, byTarget);
  };
  for (const edge of edges) {
    if (edge.severity !== 'high' && edge.severity !== 'warning') continue; // borderline matches do not count
    const a = sectionByKey.get(edge.keyA)!.filePath;
    const b = sectionByKey.get(edge.keyB)!.filePath;
    if (a === b) continue;
    note(a, b, edge.keyA);
    note(b, a, edge.keyB);
    if (edge.severity === 'high') exactPairs.add([a, b].sort().join('\u0000'));
  }

  const denominator = (file: string, keys: Set<string>) =>
    new Set([...(comparableKeys.get(file) ?? []), ...keys]).size;

  const parent = new Map<string, string>();
  const mirrored = new Set<string>();
  const mirrorPairs = new Set<string>();
  for (const [a, byTarget] of matched) {
    for (const [b, aKeys] of byTarget) {
      if (a >= b) continue; // each unordered pair once
      const bKeys = matched.get(b)?.get(a) ?? new Set<string>();
      const aShare = aKeys.size / denominator(a, aKeys);
      const bShare = bKeys.size / denominator(b, bKeys);
      // A one-section file counts only as an EXACT copy: near-identical
      // single-section files (sibling slash commands sharing a template)
      // are separate files on purpose.
      const wholeFiles = aShare === 1 && bShare === 1 && exactPairs.has([a, b].sort().join('\u0000'));
      if (Math.min(aKeys.size, bKeys.size) < MIRROR_MIN_SHARED && !wholeFiles) continue;
      if (Math.min(aShare, bShare) < MIRROR_SHARE && Math.max(aShare, bShare) < MIRROR_COPY_SHARE) continue;
      union(parent, a, b);
      mirrored.add(a);
      mirrored.add(b);
      mirrorPairs.add(pairKey(a, b));
    }
  }

  const members = new Map<string, string[]>();
  for (const file of mirrored) {
    const root = find(parent, file);
    members.set(root, [...(members.get(root) ?? []), file]);
  }
  // Every pair in a group must itself be a mirror pair. Connected components
  // alone would chain A~B and B~C into one group although A and C share
  // nothing, and the consolidation fix would then point C's own text at A.
  const groups = [...members.values()]
    .flatMap((component) => splitIntoCliques(component, (x, y) => mirrorPairs.has(pairKey(x, y))))
    .map(canonicalFirst)
    .sort((x, y) => x[0]!.localeCompare(y[0]!));

  const comparable = new Map<string, number>();
  const groupOfFile = new Map<string, number>();
  groups.forEach((files, i) => {
    for (const file of files) {
      groupOfFile.set(file, i);
      comparable.set(file, comparableKeys.get(file)?.size ?? 0);
    }
  });
  return { groups, groupOfFile, comparable };
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * Split a connected set of files into groups in which every two files are
 * linked, deterministically: seed each group with the canonical remaining file
 * (AGENTS.md first, else the first path), add each other remaining file, in
 * path order, that is linked to every member so far, and repeat with what is
 * left. Groups of one file are dropped.
 */
function splitIntoCliques(files: string[], linked: (a: string, b: string) => boolean): string[][] {
  const groups: string[][] = [];
  let remaining = canonicalFirst(files);
  while (remaining.length > 1) {
    const group = [remaining[0]!];
    for (const file of remaining.slice(1)) {
      if (group.every((member) => linked(member, file))) group.push(file);
    }
    if (group.length > 1) groups.push(group);
    remaining = canonicalFirst(remaining.filter((f) => !group.includes(f)));
  }
  return groups;
}

// ── One template, filled in per directory (#440) ─────────────────────────────

/**
 * A repository path written in prose: two or more `/`-separated segments, with an optional
 * leading `./` or `/`. A path with a `..` segment is relative to the file that holds it and
 * is left out: it names a place by where the reader stands, not by what it is called.
 */
const PATH_MENTION_RE = /(?<![\w@.~/-])(?:\.?\/)?[\w@.-]+(?:\/[\w@.-]+)+\/?/g;

/** The repository-relative paths a section's text names, normalised (no `./`, no trailing `/`). */
function pathMentions(section: InstructionSection): string[] {
  const out: string[] = [];
  for (const match of section.text.matchAll(PATH_MENTION_RE)) {
    const segments = match[0].replace(/^\.?\//, '').replace(/\/$/, '').split('/');
    if (segments.some((s) => s === '..' || s === '.' || s === '')) continue;
    out.push(segments.join('/'));
  }
  return out;
}

/** True when `dir` is `other` or a directory above it. `dir` is never the repository root here. */
function atOrAbove(dir: string, other: string): boolean {
  return dir === other || other.startsWith(dir + '/');
}

/**
 * True when one of `mentions` is a path on `own`'s side of the tree and not on `other`'s: the
 * directory itself, something inside it, or a directory above it that `other` is not under.
 */
function namesDirectory(mentions: readonly string[], own: string, other: string): boolean {
  return mentions.some((p) => (atOrAbove(own, p) || atOrAbove(p, own)) && !atOrAbove(p, other));
}

/** A name short enough to be an ordinary word (`a`, `go`, `ui`) says nothing when a section uses it. */
const MIN_DIRECTORY_NAME_LENGTH = 3;

/** The words of a section as names: runs of letters, digits, `_`, `-` and inner dots, lowercased. */
function nameWords(section: InstructionSection): Set<string> {
  return new Set((section.text.toLowerCase().match(/[\w-]+(?:\.[\w-]+)*/g) ?? []));
}

/**
 * The names that tell `own` from `other`: the segments of `own`'s path that `other`'s path does
 * not have (`ateapi` for `cmd/ateapi/internal/validation` beside `cmd/atelet/internal/validation`).
 */
function ownNames(own: string, other: string): string[] {
  const theirs = new Set(other.toLowerCase().split('/'));
  return own
    .toLowerCase()
    .split('/')
    .filter((segment) => segment.length >= MIN_DIRECTORY_NAME_LENGTH && !theirs.has(segment));
}

/**
 * #440: true when two similar sections are one template filled in for two directories, which
 * is not reported as a duplicate.
 *
 * Every agent documents a nested instruction file as applying to its own directory and what
 * is below it (see `scopedApart`). When two such files are for separate directories and no
 * agent loads both in one context, a similar section costs no agent any tokens, so the only
 * question left is whether the two are copies that could drift. They are not when each one
 * says which directory it is about and says nothing of the other's. A section says so in one
 * of two ways:
 *
 * - it names a path on its own file's side of the tree (`pnpm --filter ./packages/billing test`
 *   beside `pnpm --filter ./packages/invoicing test`);
 * - it uses, as a word, a name its directory's path has and the other's does not (`ateapi` in
 *   `cmd/ateapi/internal/validation`, "React" in `packages/react`), which is how a file refers
 *   to its own package when it writes paths from where it sits (`src/index.ts`).
 *
 * That text is right only where it is, so there is no one canonical copy to keep, and the
 * wording the two share is the template's.
 *
 * Still reported: the same text in both files; a section that names no directory (one rule
 * pasted into two packages); a section that names the other file's directory, by path or by
 * name (two files that describe each other, as "keep in sync with `packages/b`" does); and any
 * two files a mirror group already holds, since a whole-file copy is reported as one finding
 * for the files.
 */
function isPerDirectoryTemplate(
  model: LoadModel,
  fileByPath: ReadonlyMap<string, InstructionFile>,
  mirrors: MirrorGroups,
  a: InstructionSection,
  b: InstructionSection,
): boolean {
  if (a.filePath === b.filePath) return false;
  const fileA = fileByPath.get(a.filePath);
  const fileB = fileByPath.get(b.filePath);
  if (!fileA || !fileB) return false;
  if (inOneMirrorGroup(mirrors, a, b)) return false;
  const apart = scopedApart(model, fileA, fileB);
  if (!apart) return false;
  const inA = pathMentions(a);
  const inB = pathMentions(b);
  const pathA = namesDirectory(inA, apart.dirA, apart.dirB);
  const pathB = namesDirectory(inB, apart.dirB, apart.dirA);
  if (namesDirectory(inA, apart.dirB, apart.dirA) || namesDirectory(inB, apart.dirA, apart.dirB)) return false;
  // Each names its own directory by path: a path says more than a word does, so the names are
  // not asked (a file may well use the other directory's name as an ordinary word).
  if (pathA && pathB) return true;
  const wordsA = nameWords(a);
  const wordsB = nameWords(b);
  const namesOfA = ownNames(apart.dirA, apart.dirB);
  const namesOfB = ownNames(apart.dirB, apart.dirA);
  const names = (words: Set<string>, list: readonly string[]) => list.some((name) => words.has(name));
  return (
    (pathA || names(wordsA, namesOfA)) &&
    (pathB || names(wordsB, namesOfB)) &&
    !names(wordsA, namesOfB) &&
    !names(wordsB, namesOfA)
  );
}

function inOneMirrorGroup(mirrors: MirrorGroups, a: InstructionSection, b: InstructionSection): boolean {
  const group = mirrors.groupOfFile.get(a.filePath);
  return group !== undefined && group === mirrors.groupOfFile.get(b.filePath);
}

// ── One outline, nothing said twice (#440) ───────────────────────────────────

/** A line or sentence with fewer words than this is a label, a fence or a bracket, not a statement. */
const MIN_STATEMENT_WORDS = 3;

/** A line that opens a list item: it starts a new run of text, as a blank line does. */
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;

/**
 * What a section says, piece by piece: each line of its body, and each sentence of each
 * paragraph or list item, normalised as sections are (case, list markers, whitespace). Lines
 * catch list items and code; sentences catch a paragraph that is wrapped at another column in
 * the other file. Left out: the heading line, code-fence delimiters, anything under
 * MIN_STATEMENT_WORDS words, and a piece that ends in a colon (it introduces what follows and
 * says nothing by itself: `Rules:`, `**Depended on by**:`).
 */
function statements(section: InstructionSection): Set<string> {
  const lines = section.text
    .split(/\r?\n/)
    .slice(section.heading !== undefined ? 1 : 0)
    .filter((line) => !/^\s*(?:```|~~~)/.test(line));
  const out = new Set<string>();
  const add = (piece: string) => {
    const text = piece.trim();
    if (text.endsWith(':') || (text.match(/\w+/g) ?? []).length < MIN_STATEMENT_WORDS) return;
    out.add(text);
  };
  let block: string[] = [];
  const endBlock = () => {
    for (const sentence of normalizeSection(block.join('\n')).split(/(?<=[.!?])\s+/)) add(sentence);
    block = [];
  };
  for (const line of lines) {
    add(normalizeSection(line));
    if (line.trim() === '' || LIST_ITEM_RE.test(line)) endBlock();
    block.push(line);
  }
  endBlock();
  return out;
}

/**
 * #440: true when two similar sections of files for separate directories have no line and no
 * sentence in common, which is not reported as a duplicate.
 *
 * Similarity is measured on the words two sections use, and two files written to one outline
 * use the same words for different facts: `**Depends on**:`, `**Depended on by**:` and a
 * section reference in each package's file, with each package's own answers. When the files
 * are `scopedApart` no agent loads both, so the copies cost nothing and the only harm a
 * duplicate could do is to drift; with no statement in common there is nothing that can.
 *
 * Still reported: sections that share even one line or sentence (a rule pasted into two
 * packages, whatever surrounds it); the same text in both files; files a mirror group holds;
 * and files for one directory or for a directory and one above it, which an agent may load
 * together.
 */
function isSharedOutlineOnly(
  model: LoadModel,
  fileByPath: ReadonlyMap<string, InstructionFile>,
  mirrors: MirrorGroups,
  a: InstructionSection,
  b: InstructionSection,
): boolean {
  if (a.filePath === b.filePath || inOneMirrorGroup(mirrors, a, b)) return false;
  const fileA = fileByPath.get(a.filePath);
  const fileB = fileByPath.get(b.filePath);
  if (!fileA || !fileB || !scopedApart(model, fileA, fileB)) return false;
  const inB = statements(b);
  for (const statement of statements(a)) if (inB.has(statement)) return false;
  return true;
}

// ── Sections written side by side in one file (#440) ─────────────────────────

/**
 * True when `b` is the section right after `a` in their file (`gap` is the difference of their
 * positions), at the same heading level and under a different heading: two entries of one list
 * of sections, as `### Adding an error code` followed by `### Adding a warning code` is.
 */
function writtenSideBySide(a: InstructionSection, b: InstructionSection, gap: number): boolean {
  if (gap !== 1 || a.heading === undefined || b.heading === undefined) return false;
  const level = headingLevel(a);
  return level > 0 && level === headingLevel(b) && normalizedHeading(a.heading) !== normalizedHeading(b.heading);
}

/** True when both sections link somewhere and to exactly the same places. */
function sameLinkTargets(a: InstructionSection, b: InstructionSection): boolean {
  const targets = (section: InstructionSection) =>
    new Set(linkTargets(pointerBody(section).join('\n')).map((target) => target.toLowerCase()));
  const inA = targets(a);
  const inB = targets(b);
  if (inA.size === 0 || inA.size !== inB.size) return false;
  for (const target of inA) if (!inB.has(target)) return false;
  return true;
}

/**
 * #440: the runs of similar sections that stand side by side in one file, which are not
 * reported as duplicates of each other.
 *
 * Markdown sections have an order, and two sections at one heading level that follow one
 * another directly, under different headings, were written together: one recipe per case
 * ("Adding an error code", then "Adding a warning code"), each with the steps for its own case.
 * What they share is the form of the list, and merging them would lose the case each is for.
 * A repeat that is a mistake sits somewhere else in the file, where its author did not have
 * the first copy in view. A run is two or more sections each similar to the one before it, so
 * the first and the third of three recipes are in one run too.
 *
 * Still reported: the same body under both headings, links aside (nothing differs but the title
 * and where a link goes); two sections that link to the same pages (#372: both send the reader
 * to one place); the same heading twice in a row; a parent section and its own subsection; and
 * any repeat with another section between the two. The heading hints of
 * `detectDuplicateHeadings` are not changed by this.
 */
function sideBySideRuns(
  files: readonly InstructionFile[],
  edges: ReadonlyArray<{ keyA: string; keyB: string; severity: PromptCiIssue['severity'] }>,
  sectionByKey: ReadonlyMap<string, InstructionSection>,
): { sameRun(keyA: string, keyB: string): boolean } {
  const position = new Map<string, Map<number, number>>();
  for (const file of files) {
    position.set(file.path, new Map(file.sections.map((s, i) => [s.startLine, i] as const)));
  }
  const run = new Map<string, string>();
  for (const edge of edges) {
    if (edge.severity === 'high') continue;
    const a = sectionByKey.get(edge.keyA)!;
    const b = sectionByKey.get(edge.keyB)!;
    if (a.filePath !== b.filePath) continue;
    const at = position.get(a.filePath);
    const ia = at?.get(a.startLine);
    const ib = at?.get(b.startLine);
    if (ia === undefined || ib === undefined) continue;
    const [first, second] = ia < ib ? [a, b] : [b, a];
    if (!writtenSideBySide(first, second, Math.abs(ia - ib))) continue;
    // #372: the same words under both headings, with at most a link swapped, are still a copy,
    // and so are two sections that send the reader to the same pages.
    if (proseWithoutLinks(pointerBody(a)) === proseWithoutLinks(pointerBody(b))) continue;
    if (sameLinkTargets(a, b)) continue;
    union(run, edge.keyA, edge.keyB);
  }
  return { sameRun: (keyA, keyB) => run.size > 0 && find(run, keyA) === find(run, keyB) };
}

// ── A section that sends the reader to the file below it (#440) ──────────────

/**
 * #440: true when one of two similar sections is in a file above the other's directory and
 * names that file by its path, which is not reported as a duplicate.
 *
 * Agents load a nested instruction file on top of the files above it, so a repository-root
 * file often keeps a short summary of an area and says where its rules are ("API types live in
 * `api/`; see `api/AGENTS.md`"). The summary and the opening of the file it names share their
 * subject, and so their words, but the parent's text is the route to the child's, not a second
 * copy of it: the author has already said which file is the canonical one.
 *
 * Still reported: the same text in both files; a parent and a child that repeat a rule without
 * the parent naming the child's file; a child that names its parent; two files in one
 * directory or in separate directories; and files a mirror group already holds.
 */
function isPointerToFileBelow(mirrors: MirrorGroups, a: InstructionSection, b: InstructionSection): boolean {
  if (a.filePath === b.filePath || inOneMirrorGroup(mirrors, a, b)) return false;
  return pointsToFileBelow(a, b) || pointsToFileBelow(b, a);
}

function pointsToFileBelow(above: InstructionSection, below: InstructionSection): boolean {
  const from = sectionIdPath(above);
  const to = sectionIdPath(below);
  const dir = path.posix.dirname(from) === '.' ? '' : path.posix.dirname(from);
  const dirBelow = path.posix.dirname(to) === '.' ? '' : path.posix.dirname(to);
  if (dirBelow === dir || (dir !== '' && !dirBelow.startsWith(dir + '/'))) return false;
  return pathMentions(above).some((p) => p === to || (dir !== '' && `${dir}/${p}` === to));
}

/** True when a section has text beyond its heading line. */
function hasBody(section: InstructionSection): boolean {
  const body = section.text.replace(/^\s*#{1,6}\s+[^\n]*\n?/, '');
  return normalizeSection(body).length > 0;
}

/** The mirror group holding every one of these files (at least two distinct), if any. */
function mirrorGroupOf(files: string[], mirrors: MirrorGroups): number | undefined {
  const distinct = [...new Set(files)];
  if (distinct.length < 2) return undefined;
  const group = mirrors.groupOfFile.get(distinct[0]!);
  if (group === undefined) return undefined;
  return distinct.every((f) => mirrors.groupOfFile.get(f) === group) ? group : undefined;
}

/** ONE warning for a group of mirrored files, replacing its per-section duplicate findings. */
function mirrorIssue(
  files: string[],
  groupClusters: string[][],
  sectionByKey: Map<string, InstructionSection>,
  mirrors: MirrorGroups,
  model: LoadModel,
  fileByPath: ReadonlyMap<string, InstructionFile>,
): PromptCiIssue {
  const canonical = files[0]!;
  // #270: copies only cost tokens when one agent loads two of them together.
  const members = files.map((f) => fileByPath.get(f)).filter((f): f is InstructionFile => f !== undefined);
  const noneTogether =
    members.length === files.length && !members.some((a, i) => members.slice(i + 1).some((b) => coLoaded(model, a, b)));
  const onDemandMembers = members.filter((f) => isOnDemandFileType(f.fileType));
  const costSentence = onDemandMembers.length > 0
    ? ` ${onDemandMembers.map((f) => path.basename(f.path)).join(', ')} ${onDemandMembers.length === 1 ? 'is a command or prompt' : 'are commands or prompts'}, ` +
      'loaded on top of the always-loaded files when invoked, so the repeated text costs about DUP_TOKENS tokens each time it runs: ' +
      'drop it from the command rather than moving command text into an always-loaded file.'
    : noneTogether
    ? ` No single agent loads more than one of them (${members
        .map((f) => `${path.basename(f.path)}: ${agentList(agentsReading(model, f)) || 'no agent on its own'}`)
        .join('; ')}), so the shared text (about DUP_TOKENS tokens) costs no extra tokens per session; the risk is that the copies drift apart.`
    : ` Every tool that loads more than one of them pays about DUP_TOKENS extra tokens per session, and copies tend ` +
      'to drift apart.';
  const sectionsOf = (keys: string[]) => keys.map((k) => sectionByKey.get(k)!);
  const all = groupClusters.flatMap(sectionsOf);
  const label = new Map<string, string>();
  const idPath = new Map<string, string>();
  for (const s of all) {
    label.set(s.filePath, s.relativePath ?? path.basename(s.filePath));
    // A section's id path is its FILE's repo-relative path (finding-id.ts).
    idPath.set(s.filePath, sectionIdPath(s));
  }
  const names = files.map((f) => label.get(f) ?? path.basename(f));
  const canonicalName = names[0]!;

  // Tokens a session pays for the copies: every section of a cluster but one
  // (the canonical file's, when it holds one).
  let duplicateTokens = 0;
  for (const keys of groupClusters) {
    const sections = sectionsOf(keys);
    const keep = sections.find((s) => s.filePath === canonical) ?? sections[0]!;
    duplicateTokens += sections.filter((s) => s !== keep).reduce((sum, s) => sum + Math.round(s.text.length / 4), 0);
  }

  const shared = (file: string) => new Set(all.filter((s) => s.filePath === file).map((s) => s.startLine)).size;
  const order = new Map(files.map((f, i) => [f, i]));
  const locations = [...all]
    .sort((a, b) => order.get(a.filePath)! - order.get(b.filePath)! || a.startLine - b.startLine)
    .map((s) => ({ filePath: s.filePath, startLine: s.startLine, endLine: s.endLine }));
  const heading = (keys: string[]) => sectionsOf(keys)[0]!.heading ?? '(untitled)';
  const headings = [...new Set(groupClusters.map(heading))];

  // Copies that have DRIFTED (near-duplicates, not the same text) must not be
  // replaced unattended: the pointer would delete the text that differs, and
  // with it the evidence of a conflict. Same rule as per-section findings.
  const drifted = groupClusters.filter((keys) => !allSameText(sectionsOf(keys))).map(heading);
  // pcic-1ik0.10: advisory. The suggested edit for a repo-root CLAUDE.md copy
  // of the repo-root AGENTS.md is one import line; it is applied only on an
  // explicit opt-in (`promptci fix --issue <id>`), because it changes what a
  // Claude Code session started in a subdirectory loads (see mirror-import.ts).
  const id = mirrorIssueId(files.map((f) => idPath.get(f) ?? f));
  const rels = files.map((f) => idPath.get(f) ?? f);
  const canonicalRel = rels[0]!;
  const claudeTargets = rels
    .slice(1)
    .map((r) => ({ rel: r, importPath: importRecipeTarget(r, canonicalRel) }))
    .filter((t): t is { rel: string; importPath: string } => t.importPath !== undefined);
  const hasGemini = rels.slice(1).some((r) => path.posix.basename(r) === 'GEMINI.md');
  const importAdvice =
    claudeTargets.length > 0
      ? `For ${claudeTargets.map((t) => t.rel).join(' and ')}: replace the sections it copies from ${canonicalName} with ` +
        `the line ${claudeTargets.map((t) => `\`@${t.importPath}\``).join(' / ')} and keep any section only that file ` +
        'has below it (`promptci fix --issue ' + id + '` makes this edit when every copied section is the same text ' +
        'and nothing would move). Claude Code loads such an import when the session starts at the repository root; ' +
        'started in a subdirectory, it treats the import as external, which needs a one-time approval, and a ' +
        'headless session there may not load it, while copied text loads either way. A markdown link is not loaded.'
      : `keeping one canonical file (here ${canonicalName}). A repository-root CLAUDE.md can import AGENTS.md with an ` +
        '`@AGENTS.md` line (loaded when the session starts at the repository root); Copilot, Cursor and Windsurf ' +
        'files load no import and need their own copy. If a generator writes these files, configure it accordingly.';
  const dotClaudeNote = rels.slice(1).includes('.claude/CLAUDE.md')
    ? ' .claude/CLAUDE.md is not edited by `promptci fix`: it is not in the same directory as AGENTS.md, so relative ' +
      '@ paths in the shared text would resolve from another directory after the edit.'
    : '';
  const geminiNote = hasGemini
    ? ' GEMINI.md: keep its text; Gemini CLI documents `@file.md` imports, but Antigravity CLI, which replaced it ' +
      'for many users, documents that `@filename` does not inline the file (its rules page lists AGENTS.md among the files it reads).'
    : '';
  const counts = files
    .map((f, i) => `${names[i]} ${shared(f)} of ${Math.max(shared(f), mirrors.comparable.get(f) ?? 0)}`)
    .join(', ');

  return {
    id,
    severity: 'warning',
    category: 'duplicate',
    title: `Possible mirrored instruction files: ${names.join(', ')}`,
    summary:
      `These ${files.length} instruction files appear to be copies of one another: ${groupClusters.length} ` +
      'section(s) have the same or nearly the same text in more than one of them, covering most of at least one ' +
      `file (shared sections per file: ${counts}). That is common when copies are kept in step for tools that ` +
      'read different files, or generated. Reported once for the group rather than once per section.' +
      costSentence.replace('DUP_TOKENS', String(duplicateTokens)) +
      (drifted.length > 0
        ? ` The copies already differ in ${drifted.length} section(s): ${snippet(drifted.join(', '), 200)}.`
        : ''),
    filePaths: files,
    locations,
    // The member files and shared headings. Counts and sizes live in the
    // summary; identity is `fingerprintKey`, so neither moves the fingerprint.
    evidence: [...names.map((n) => `Mirrored file: ${n}`), `Shared sections: ${snippet(headings.join(', '), 200)}`],
    recommendation:
      (drifted.length > 0
        ? `Reconcile the sections that differ (${snippet(drifted.join(', '), 120)}) first: decide which text is ` +
          'right, since dropping a copy would discard the other. Then '
        : '') +
      (claudeTargets.length > 0 ? importAdvice : `${drifted.length > 0 ? 'consider' : 'Consider'} ${importAdvice}`) +
      dotClaudeNote +
      geminiNote,
    // Advisory everywhere (pcic-1ik0.10): no autopilot PR and nothing in a
    // plain `promptci fix`. The CLAUDE.md import recipe is opt-in only.
    autoApplySafe: false,
    tags: [MIRRORED_FILES_TAG],
    // One identity per mirror group, keyed on its canonical file: editing a
    // copied section, or the group gaining or losing a member, is the same
    // finding (baseline, trend, SARIF), not "resolved + new".
    fingerprintKey: `duplicate-mirror:${idPath.get(canonical) ?? canonical}`,
    confidence: 0.8,
  };
}

// ── BUG-004: Same-heading duplicate within a single file ─────────────────────

/** Markdown level of a section's heading line (1 for `#`), or 0 for a section without one. */
function headingLevel(section: InstructionSection): number {
  const m = /^ {0,3}(#{1,6})\s/.exec(section.text);
  return m ? m[1]!.length : 0;
}

/**
 * Detect when the same section heading appears more than once in a single
 * instruction file. This is almost always a structural mistake — accidental
 * copy/paste, merged conflicts, or two incremental additions that were never
 * consolidated.
 *
 * Unlike the Jaccard-based detector above, this fires on heading identity alone
 * (case-insensitive, markdown stripped) regardless of content similarity.
 *
 * Severity: info, unscored (#372). A heading name says nothing about the text
 * under it: the detector precision audit (#368) found the same heading under
 * two different parents ("Testing" under Commands and again under Pitfalls)
 * was usually deliberate, and no rule on parents or word overlap separated
 * those from the genuine repeats. The finding stays as a hint; the
 * content-based duplicate checks above stay scored.
 */
export function detectDuplicateHeadings(files: InstructionFile[]): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  // #504: the evidence names the headings' lines; identity is the file, the heading text and
  // how many sections carry it.
  const stableKey = lineStableFingerprints();

  for (const file of files) {
    // heading (normalised) → sections that carry it
    const headingMap = new Map<string, InstructionSection[]>();

    for (const section of file.sections) {
      if (!section.heading) continue;
      if (isBoilerplateHeading(section.heading)) continue;

      const key = section.heading
        .toLowerCase()
        .replace(/^#+\s*/, '')
        .replace(/[^\w\s]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      if (key.length < 3) continue;

      if (!headingMap.has(key)) headingMap.set(key, []);
      headingMap.get(key)!.push(section);
    }

    for (const [, sections] of headingMap) {
      if (sections.length < 2) continue;

      // Don't flag headings that appear at different nesting levels (e.g. "## Troubleshooting"
      // and "### Troubleshooting" in the same file are in distinct structural contexts).
      const levels = new Set(sections.map(headingLevel));
      if (levels.size > 1) continue;

      const keys = sections.map((s) => `${fileIdPath(file)}:${s.startLine}`);
      const id = clusterIssueId(keys);

      const headingLabel = sections[0]!.heading ?? '(untitled)';
      issues.push({
        id,
        severity: 'info',
        tags: [UNSCORED_TAG],
        category: 'duplicate',
        title: `Duplicate section heading in one file: "${headingLabel}"`,
        summary:
          `The heading "${headingLabel}" appears ${sections.length} times in this file. ` +
          'This may be an accidental duplicate, or the same subsection name under different parents: ' +
          'check whether the sections say the same thing.',
        filePaths: [file.path],
        locations: sections.map((s) => ({ filePath: file.path, startLine: s.startLine, endLine: s.endLine })),
        evidence: [`Heading "${headingLabel}" found at lines: ${sections.map((s) => s.startLine).join(', ')}`],
        recommendation:
          'Merge the duplicate sections into one, or rename one if the distinction is intentional.',
        confidence: 0.85,
        ...stableKey('duplicate-heading', [fileIdPath(file)], [headingLabel, String(sections.length)]),
      });
    }

    // BUG-006: Also check for headings where one is a prefix of another within
    // the same file (e.g. "Accessibility" and "Accessibility Standards").
    // These are almost always overlapping sections that should be merged.
    const headingKeys = [...headingMap.keys()];
    const prefixReported = new Set<string>();

    // pcic-1ik0.25: a key is a prefix of another only where the longer one has a space, so each key's
    // prefixes are looked up at its spaces instead of comparing every pair of headings (quadratic: 7 s
    // on 20,000 headings). The pairs are then visited in the old (i, j) order.
    const keyIndex = new Map(headingKeys.map((key, index) => [key, index]));
    const prefixPairs: Array<[number, number]> = [];
    headingKeys.forEach((key, index) => {
      for (let at = key.indexOf(' '); at !== -1; at = key.indexOf(' ', at + 1)) {
        const other = keyIndex.get(key.slice(0, at));
        if (other !== undefined) prefixPairs.push(other < index ? [other, index] : [index, other]);
      }
    });
    prefixPairs.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

    for (const [i, j] of prefixPairs) {
      {
        const keyA = headingKeys[i]!;
        const keyB = headingKeys[j]!;

        // One must be a strict prefix of the other, and both must be meaningful
        const shorter = keyA.length <= keyB.length ? keyA : keyB;
        const longer  = keyA.length <= keyB.length ? keyB : keyA;
        if (shorter.length < 4) continue;
        if (!longer.startsWith(shorter)) continue;

        // DU2: the longer heading must have at least one extra WORD after the
        // prefix, not just a mid-word continuation. The old check called
        // `.trimStart()` before testing anything, which threw away the one
        // signal it needed — whether a space actually followed the shared
        // prefix — so "Lint" → "Linting" (extra = "ing", no space) passed the
        // same `/^\w/` test as "accessibility" → "accessibility standards"
        // (extra = " standards", a real space). Test the RAW (untrimmed)
        // remainder for a leading space first; only trim after that check.
        const extraRaw = longer.slice(shorter.length);
        if (!/^\s/.test(extraRaw)) continue; // mid-word continuation — skip
        const extra = extraRaw.trimStart();
        if (!extra) continue; // trailing whitespace only, nothing real followed

        const pairKey = [keyA, keyB].sort().join('|');
        if (prefixReported.has(pairKey)) continue;
        prefixReported.add(pairKey);

        const secA = headingMap.get(keyA)!;
        const secB = headingMap.get(keyB)!;
        // #372: as for identical headings above, a prefix at another heading level is a
        // different structural slot, such as a "# Name" title and its "## Name Overview".
        if (new Set([...secA, ...secB].map(headingLevel)).size > 1) continue;
        const allSections = [...secA, ...secB].sort((a, b) => a.startLine - b.startLine);
        const allKeys = allSections.map((s) => `${fileIdPath(file)}:${s.startLine}`);

        issues.push({
          // Its own check id, opt-in (train 3/19 right): `duplicate-heading-prefix-<hash>`.
          id: clusterIssueId(allKeys).replace(/^duplicate-/, 'duplicate-heading-prefix-'),
          severity: 'info',
          tags: [UNSCORED_TAG],
          category: 'duplicate',
          title: `Overlapping section headings in one file: "${secA[0]!.heading}" / "${secB[0]!.heading}"`,
          summary:
            'One of these section headings is a prefix of the other, so they may cover the same topic. ' +
            'The names alone do not show it: check whether the sections overlap before merging them.',
          filePaths: [file.path],
          locations: allSections.map((s) => ({ filePath: file.path, startLine: s.startLine, endLine: s.endLine })),
          evidence: [
            `"${secA[0]!.heading}" at line ${secA[0]!.startLine}`,
            `"${secB[0]!.heading}" at line ${secB[0]!.startLine}`,
          ],
          recommendation:
            'Consolidate these sections into one. If the distinction is intentional, rename one to make the difference clear.',
          confidence: 0.75,
          ...stableKey('duplicate-heading-prefix', [fileIdPath(file)], [secA[0]!.heading ?? '', secB[0]!.heading ?? '']),
        });
      }
    }
  }

  return issues;
}
