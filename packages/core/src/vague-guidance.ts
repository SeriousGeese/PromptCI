/**
 * Vague-guidance detector for PromptCI.
 *
 * Flags sections that contain non-actionable, vague guidance.
 * Emits at most one issue per section regardless of how many vague phrases
 * appear in it.
 *
 * Heuristic detector. By default every finding is an unscored info hint (#372):
 * the detector precision audit (#368) found none of six findings on ten real
 * repositories was a real problem. A phrase list cannot tell "follow best
 * practices" from a "Best practices:" label over concrete bullets, a forum
 * described as a place to discuss best practices, or "idiomatic Rust: prefer
 * iterators". Confidence still reflects the phrase tier (FEAT-004): high-signal
 * platitudes 0.80, softer style/UX/paradigm phrases 0.75.
 *
 * A team that wants vague guidance enforced sets the `severityOverride` option
 * (the `vagueGuidanceSeverity` config key) to `warning`: every finding is then a
 * scored warning. `info` keeps the default, an unscored info hint, so a config
 * that set `info` to quiet the check stays quiet.
 */

import * as crypto from 'node:crypto';
import type { InstructionFile, InstructionSection, IssueSeverity, PromptCiIssue } from './types.js';
import { isOnDemandFileType } from './types.js';
import { legacyFingerprint } from './baseline.js';
import { stripCodeBlocks } from './markdown-fences.js';
import { inSpans } from './sentences.js';
import { isRule, sentenceRoles, type RoleLayer, type RoledSentence } from './sentence-roles.js';
import { sectionIdPath } from './finding-id.js';
import { UNSCORED_TAG } from './health-score.js';
import { VAGUE_PHRASES_TABLE } from './data-tables.js';
import type { VaguePhraseEntry } from './data-tables.js';
import { userTableSource } from './data-table-extensions.js';

/** The vague-phrases table (data/vague-phrases.json), in table order. */
const VAGUE_PHRASES = VAGUE_PHRASES_TABLE.entries.map((entry) => entry.phrase);

/**
 * Minimum surrounding context required to flag a vague phrase.
 * If the line containing the phrase is longer than this, it likely has
 * enough additional specifics to be actionable — skip it.
 */
const MAX_LINE_LENGTH_TO_FLAG = 120;

/**
 * V2: Auto-derive a no-hyphen twin for every hyphenated phrase instead of
 * hand-enumerating each one. Several phrases already had both forms listed
 * explicitly ("production ready" / "production-ready"), but others didn't
 * (e.g. "user-friendly" had no "user friendly" twin) — this closes that gap
 * for every current and future hyphenated entry in one place.
 */
function expandHyphenVariants(phrases: string[]): string[] {
  const expanded = new Set<string>();
  for (const phrase of phrases) {
    expanded.add(phrase);
    if (phrase.includes('-')) {
      expanded.add(phrase.replace(/-/g, ' '));
    }
  }
  return [...expanded];
}

const ALL_VAGUE_PHRASES = expandHyphenVariants(VAGUE_PHRASES);

/**
 * FEAT-004: High-signal platitudes. These are the phrases that most reliably
 * mark instruction rot — broad quality/effort exhortations that give an agent
 * no constraint at all. A section containing any of them is emitted at
 * `warning` (0.80); sections whose only matches are softer style/UX/paradigm
 * phrases stay `info` (0.75). Listed in the post-hyphen-expansion form so the
 * no-hyphen twins ("production ready" ↔ "production-ready") both qualify.
 */
const HIGH_SIGNAL_PHRASES = new Set<string>(
  VAGUE_PHRASES_TABLE.entries.filter((entry) => entry.signal === 'high').map((entry) => entry.phrase),
);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * V3: Word-boundary-anchored phrase matcher. A naive substring match lets
 * 'be careful' match "must be carefully reviewed by QA" and 'write clean'
 * match "write cleanup scripts for temp files". Compiled once per phrase and
 * reused across every section/file.
 */
const PHRASE_PATTERNS = new Map<string, RegExp>(
  ALL_VAGUE_PHRASES.map((phrase) => [phrase, new RegExp(`\\b${escapeRegExp(phrase)}\\b`)]),
);


/**
 * Phrases that take a complement: "be careful not to index past the end" names the hazard, so the
 * phrase followed by a qualifying clause is concrete guidance, not a platitude.
 */
const QUALIFIABLE = new Set(['be careful']);
/**
 * A complement that names the hazard ("not to X", "about leaking X", "that X"). "When editing config"
 * names only the moment, so "be careful when ..." still does not say what to do.
 */
const QUALIFIER_RE = /^\s*(?:not\s+to|never\s+to|to|about|that|of)\s+\S+(?:\s+\S+){1,}/i;
/**
 * "With X" and "around X" name only the topic: "be careful with the database" says no more than "be
 * careful". They qualify when the rest of the clause says what goes wrong or which part ("with
 * operations like indexing which may panic", "with the cache: it is shared").
 */
const TOPIC_RE = /^\s*(?:with|around)\s+([^.!?;]*)/i;
const TOPIC_DETAIL_RE =
  /:\s+\S|\s[—–-]{1,2}\s|[(`]|\b(?:which|that|who|because|since|so|can|cannot|may|might|must|will)\b/i;

/** Whether `after`, the text after "be careful", says what to be careful about. */
function namesHazard(after: string): boolean {
  if (QUALIFIER_RE.test(after)) return true;
  const topic = TOPIC_RE.exec(after);
  return topic !== null && TOPIC_DETAIL_RE.test(topic[1]!);
}

/**
 * #412: the vague phrases a section uses as guidance. A phrase counts only inside a sentence the
 * sentence-role layer reads as a rule (a directive, or the directive part of a conditional), and
 * not inside that rule's leading label ("Best practices: one file per segment" labels concrete
 * guidance), a code span, a quotation or link text. Headings, table cells, descriptions ("a forum
 * to discuss best practices"), link titles and examples are not guidance an agent is asked to
 * follow. A rule over the length budget carries enough specifics to act on, as before.
 */
const GLOBAL_PATTERNS = new WeakMap<RegExp, RegExp>();
function globalPattern(re: RegExp): RegExp {
  let g = GLOBAL_PATTERNS.get(re);
  if (!g) {
    g = new RegExp(re.source, 'g');
    GLOBAL_PATTERNS.set(re, g);
  }
  g.lastIndex = 0;
  return g;
}

/**
 * Whether `sentence` (a guidance sentence, `lower` its lowercased text) uses `phrase` as guidance:
 * outside a topic label, code span, quotation or link text, and, for "be careful", without a
 * complement naming the hazard.
 */
function usesPhrase(sentence: RoledSentence, lower: string, labelEnd: number, phrase: string, phraseRe: RegExp): boolean {
  const re = globalPattern(phraseRe);
  for (let m = re.exec(lower); m; m = re.exec(lower)) {
    const start = m.index;
    const end = start + m[0].length;
    if (start < labelEnd) continue;
    if (inSpans(sentence.codeSpans, start, end) || inSpans(sentence.quoteSpans, start, end) || inSpans(sentence.linkSpans, start, end)) continue;
    if (QUALIFIABLE.has(phrase) && namesHazard(sentence.text.slice(end))) continue;
    return true;
  }
  return false;
}

/**
 * Where a leading topic label ends in `sentence`, or 0. "Ensure Quality: Write tests." labels a
 * concrete rule with a vague topic; "Always write clean code: no unused variables." is a vague rule
 * with an example, so only a short Title Case label (or one the role layer read past) counts.
 */
function labelEndOf(sentence: RoledSentence): number {
  const colon = sentence.text.indexOf(': ');
  if (colon === -1) return 0;
  if (sentence.label) return colon + 1;
  if (!/\(colon list\)$/.test(sentence.reason)) return 0;
  const words = sentence.text.slice(0, colon).trim().split(/\s+/);
  return words.length <= 3 && words.every((w) => /^[A-Z0-9]/.test(w)) ? colon + 1 : 0;
}

/** "Check the contributing guide for best practices": a pointer names what another document covers. */
const POINTER_RE =
  /^(?:please\s+)?(?:check|see|read|consult|visit|refer\s+to|review|browse)\s+(?:[\w'’.-]+\s+){0,4}?(?:guide|guidelines|docs?|documentation|readme|contributing(?:\.md)?|handbook|wiki|style\s?guide|[\w-]+\.md)\b/i;

/**
 * Guidance a reader is asked to meet: a rule, or a list item that is a bare noun phrase in a list
 * introduced by a colon ("meets the standards:" / "- delightful developer experience"). A values
 * list states its rules as fragments, with the verb in the lead-in.
 */
function isGuidance(sentence: RoledSentence, layer: RoleLayer): boolean {
  if (isRule(sentence)) return true;
  if (sentence.role !== 'description' || sentence.reason !== 'no directive') return false;
  const blocks = layer.layer.blocks;
  const block = blocks[sentence.block]!;
  if (block.kind !== 'list-item' || block.sentenceCount !== 1) return false;
  if (sentence.text.split(/\s+/).length > 8) return false;
  return listLeadEndsWithColon(layer)[sentence.block] === 1;
}

const NORM_LEAD_RE =
  /\b(?:must|should|shall|meets?|follow|ensur(?:e|ing)|expect(?:ed)?|requir(?:e|ed|es)|aim|strive|standards?|rules|principles|values|guidelines|conventions|bar)\b/i;
const LEAD_MEMO = new WeakMap<RoleLayer, Uint8Array>();
/**
 * For each list-item block, 1 when its list follows a paragraph that ends in a colon and sets a
 * norm ("must meet these standards:", "our principles:"). "Key features:" or "Sections covered:"
 * introduce a description, not guidance. One pass.
 */
function listLeadEndsWithColon(layer: RoleLayer): Uint8Array {
  let flags = LEAD_MEMO.get(layer);
  if (flags) return flags;
  const blocks = layer.layer.blocks;
  flags = new Uint8Array(blocks.length);
  let lead = 0;
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k]!;
    if (b.kind === 'list-item') flags[k] = lead;
    else lead = b.kind === 'paragraph' && b.text.trimEnd().endsWith(':') && NORM_LEAD_RE.test(b.text) ? 1 : 0;
  }
  LEAD_MEMO.set(layer, flags);
  return flags;
}

/** The guidance sentences of `file` that start inside `section`'s lines (sentences come in line order). */
function sentencesOfSection(file: InstructionFile, section: InstructionSection): { layer: RoleLayer; sentences: RoledSentence[] } {
  const layer = sentenceRoles(file.content);
  const all = layer.sentences;
  let lo = 0;
  let hi = all.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (all[mid]!.startLine < section.startLine) lo = mid + 1;
    else hi = mid;
  }
  const out: RoledSentence[] = [];
  for (let k = lo; k < all.length && all[k]!.startLine <= section.endLine; k++) if (isGuidance(all[k]!, layer)) out.push(all[k]!);
  return { layer, sentences: out };
}

/**
 * The evidence 0.5.1 and earlier showed for `section`: each line, and each pair of adjacent lines,
 * within the length budget that holds a phrase, in phrase order. #412 reads sentences instead, so the
 * shown evidence changed; a finding 0.5.1 also reported keeps its fingerprint through
 * `fingerprintBasis`, and a committed baseline still matches it. Empty when 0.5.1 reported nothing.
 */
function legacyEvidence(section: InstructionSection): string[] {
  const lines = stripCodeBlocks(section.text, { stripInlineCode: true })
    .split('\n')
    .map((l) => l.trim());
  const candidates: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (!line) continue;
    if (line.length <= MAX_LINE_LENGTH_TO_FLAG) candidates.push(line);
    if (next && line.length + 1 + next.length <= MAX_LINE_LENGTH_TO_FLAG) candidates.push(`${line} ${next}`);
  }
  const found = new Set<string>();
  for (const phrase of ALL_VAGUE_PHRASES) {
    const phraseRe = PHRASE_PATTERNS.get(phrase)!;
    for (const text of candidates) if (phraseRe.test(text.toLowerCase())) found.add(text);
  }
  return [...found].slice(0, 3).map((l) => `Line: "${l}"`);
}

function issueId(section: InstructionSection): string {
  const key = `${sectionIdPath(section)}:${section.startLine}:vague`;
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `vague-${hash}`;
}

/** The phrases one scan looks for: every phrase in match order, the high-signal ones, and a matcher per phrase. */
type PhraseSet = {
  all: readonly string[];
  highSignal: ReadonlySet<string>;
  patterns: ReadonlyMap<string, RegExp>;
  /** The phrases, hyphen twins included, that only a user-added entry supplies. */
  userAdded: ReadonlySet<string>;
};

const BUILT_IN_PHRASES: PhraseSet = {
  all: ALL_VAGUE_PHRASES,
  highSignal: HIGH_SIGNAL_PHRASES,
  patterns: PHRASE_PATTERNS,
  userAdded: new Set(),
};

/**
 * #464: the built-in phrases followed by a scan's added ones, built the way the
 * built-in set is. With nothing added it is the built-in set itself.
 */
function phraseSetWith(extra: readonly VaguePhraseEntry[]): PhraseSet {
  if (extra.length === 0) return BUILT_IN_PHRASES;
  const all = expandHyphenVariants([...VAGUE_PHRASES, ...extra.map((entry) => entry.phrase)]);
  const builtIn = new Set(ALL_VAGUE_PHRASES);
  return {
    all,
    highSignal: new Set([...HIGH_SIGNAL_PHRASES, ...extra.filter((entry) => entry.signal === 'high').map((entry) => entry.phrase)]),
    patterns: new Map(all.map((phrase) => [phrase, PHRASE_PATTERNS.get(phrase) ?? new RegExp(`\\b${escapeRegExp(phrase)}\\b`)])),
    userAdded: new Set(all.filter((phrase) => !builtIn.has(phrase))),
  };
}

export type VagueGuidanceOptions = {
  /**
   * FEAT-004: wired to the `vagueGuidanceSeverity` config key. `warning` reports
   * every vague-guidance finding as a scored warning; unset or `info`, findings are
   * unscored info hints (#372). Confidence still reflects the matched tier.
   */
  severityOverride?: 'info' | 'warning';
  /** #464: entries this scan adds to the vague-phrases table (`dataTables` config key), already validated. */
  extraPhrases?: readonly VaguePhraseEntry[];
};

export function detectVagueGuidance(
  files: InstructionFile[],
  options: VagueGuidanceOptions = {},
): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  // One issue per section — collect all matching phrases and lines first
  const seen = new Set<string>();
  const phrases = phraseSetWith(options.extraPhrases ?? []);

  // #270: a command, output style or prompt is the task at hand when it runs,
  // not a standing rule, so "be careful" there is not vague rulebook guidance.
  for (const file of files.filter((f) => !isOnDemandFileType(f.fileType))) {
    for (const section of file.sections) {
      const sectionKey = `${file.path}:${section.startLine}`;
      if (seen.has(sectionKey)) continue;

      const { sentences: guidance } = sentencesOfSection(file, section);
      const found = new Set<string>();
      const matchedLines: string[] = [];

      for (const sentence of guidance) {
        // A rule over the length budget carries enough specifics to act on.
        if (sentence.text.length > MAX_LINE_LENGTH_TO_FLAG) continue;
        if (POINTER_RE.test(sentence.text)) continue;
        const lower = sentence.text.toLowerCase();
        const labelEnd = labelEndOf(sentence);
        let hit = false;
        for (const phrase of phrases.all) {
          if (found.has(phrase) && hit) continue;
          if (!usesPhrase(sentence, lower, labelEnd, phrase, phrases.patterns.get(phrase)!)) continue;
          found.add(phrase);
          hit = true;
        }
        if (hit && matchedLines.length < 3) matchedLines.push(sentence.text.replace(/^\[[ xX]\]\s*/, ''));
      }
      const matchedPhrases = phrases.all.filter((p) => found.has(p));

      if (matchedPhrases.length === 0) continue;
      seen.add(sectionKey);

      const phraseList = matchedPhrases.map((p) => `"${p}"`).join(', ');

      // FEAT-004: confidence follows the strongest phrase in the section. #372: the
      // severity is info and unscored unless the config override asks for enforcement.
      const isHighSignal = matchedPhrases.some((p) => phrases.highSignal.has(p));
      const userPhrases = matchedPhrases.filter((p) => phrases.userAdded.has(p));
      const severity: IssueSeverity = options.severityOverride ?? 'info';
      const confidence = isHighSignal ? 0.8 : 0.75;

      const title = 'Vague guidance detected';
      const evidence = [
        ...matchedLines.map((l) => `Line: "${l}"`),
        // #464: say which matched phrases came from the config, not the built-in table.
        ...(userPhrases.length > 0
          ? [`${userPhrases.map((p) => `"${p}"`).join(', ')} ${userPhrases.length === 1 ? 'is' : 'are'} ${userTableSource('vague-phrases')}`]
          : []),
      ];
      const legacy = legacyEvidence(section);

      issues.push({
        id: issueId(section),
        severity,
        ...(options.severityOverride === 'warning' ? {} : { tags: [UNSCORED_TAG] }),
        category: 'vague_guidance',
        title,
        summary: `This section contains guidance that may be too vague to be actionable: ${phraseList}.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: section.startLine, endLine: section.endLine }],
        evidence,
        ...(legacy.length > 0 ? legacyFingerprint(title, evidence, title, legacy) : {}),
        recommendation:
          'Replace vague guidance with concrete constraints — specific commands, forbidden ' +
          'patterns, or measurable criteria. For example, replace "write clean code" with ' +
          '"functions must be ≤ 50 lines; no unused variables".',
        confidence,
      });
    }
  }

  return issues;
}
