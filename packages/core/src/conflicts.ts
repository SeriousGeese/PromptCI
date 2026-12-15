/**
 * Conflict detector for PromptCI.
 *
 * Looks for contradictory directive pairs within or across instruction files:
 *   "use X"       vs "do not use X"
 *   "always X"    vs "never X"
 *   "must X"      vs "avoid X"
 *   "prefer X"    vs "avoid X"
 *
 * Only flags pairs where the extracted subject noun/phrase is the same or
 * highly similar — unrelated sentences that happen to contain "use" and
 * "avoid" on different topics are NOT flagged.
 *
 * Wording is intentionally cautious — all findings are heuristic.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { InstructionFile, InstructionSection, PromptCiIssue } from './types.js';
import { legacyFingerprint } from './baseline.js';
import { blankCodeBlockLines } from './markdown-fences.js';
import { sectionIdPath } from './finding-id.js';
import { neverLoadedTogether, ruleActivation } from './rule-activation.js';
import { agentList, agentsReading, buildLoadModel, coLoaded, shareLoadSet } from './load-model.js';
import type { CoLoadLevel, LoadModel } from './load-model.js';
import { isOnDemandFileType } from './types.js';
import { UNSCORED_TAG } from './health-score.js';
import { isMigrationSource, isReleaseFact, numberInSamePhrase } from './version-mention.js';
import { isImperativeVerb, isRule, sentenceRoles, type RoledSentence } from './sentence-roles.js';
import { COMPETING_TECHNOLOGIES_TABLE } from './data-tables.js';
import type { CompetingTechnologyEntry } from './data-tables.js';
import { userTableSource } from './data-table-extensions.js';

/**
 * #270: why two files that disagree are not a contradiction one agent sees, or
 * undefined when some agent loads both together. A command or prompt is the task
 * at hand when it is invoked; two tools' own files are drift between tools.
 */
function notCoLoadedReason(model: LoadModel, files: readonly InstructionFile[], known = false): string | undefined {
  for (let i = 0; i < files.length && !known; i++) {
    for (let j = i + 1; j < files.length; j++) {
      if (coLoaded(model, files[i]!, files[j]!)) return undefined;
    }
  }
  if (files.some((f) => isOnDemandFileType(f.fileType))) {
    return (
      'One side is a command or prompt, loaded only when it is invoked, so an agent reads it as the task at hand ' +
      'rather than as a standing rule beside the other.'
    );
  }
  const readers = files.map((f) => agentsReading(model, f));
  if (readers.every((r) => r.length > 0)) {
    const sides = files.map((f, i) => `${path.basename(f.path)} is read by ${agentList(readers[i]!)}`);
    return `No single agent loads these files together (${sides.join('; ')}), so this is drift between tools rather than a contradiction one agent sees.`;
  }
  return 'No single agent loads these files together, so no agent sees both statements at once.';
}

/**
 * Demote a conflict between files no agent loads together (#270) to an unscored
 * info finding: still worth knowing, as drift between tools or between a task
 * prompt and the rulebook, but not a contradiction in any agent's context.
 */
function demoteIfApart(issue: PromptCiIssue, model: LoadModel, files: readonly InstructionFile[], known = false): PromptCiIssue {
  const reason = notCoLoadedReason(model, files, known);
  if (reason === undefined) return issue;
  return {
    ...issue,
    severity: 'info',
    summary: `${issue.summary} ${reason}`,
    recommendation:
      'Decide which statement is correct and make each file say it, or say in the command that it deliberately ' +
      "overrides the rule for that task. Point a tool's file only at a file that tool reads (a CLAUDE.md or " +
      'GEMINI.md reads another file only through an @ import).',
    tags: [...(issue.tags ?? []), UNSCORED_TAG],
  };
}

/**
 * #412: how closely the two sentences share a load set decides what the finding is (#410's
 * shareLoadSet). Read together every turn (one file, or one context): as found. Held in one session
 * but one side loaded lazily (a scoped rule, a nested memory file): said so, since the
 * agent holds both only for part of the work, which the summary says. A README or CONTRIBUTING read on request: as found,
 * as before. Never together: demoted to unscored information, as #270 does.
 */
function scopeByLoadSet(
  issue: PromptCiIssue,
  model: LoadModel,
  pos: Placed,
  neg: Placed,
  pf: InstructionFile,
  nf: InstructionFile,
): PromptCiIssue {
  // Sentence lines count from the section's first line.
  const span = (file: InstructionFile, d: Placed) =>
    d.sentence
      ? { file, startLine: d.section.startLine + d.sentence.startLine - 1, endLine: d.section.startLine + d.sentence.endLine - 1 }
      : { file };
  const level: CoLoadLevel = shareLoadSet(model, span(pf, pos), span(nf, neg)).level;
  // A README or CONTRIBUTING the agent is pointed at counts as read with the rules, as before (#270).
  if (level === 'same-file' || level === 'same-context' || level === 'on-request') return issue;
  if (level === 'same-session') {
    return {
      ...issue,
      summary: `${issue.summary} One side is loaded only for part of the work (a scoped rule or a nested instruction file), so an agent holds both only there.`,
    };
  }
  return demoteIfApart(issue, model, [pf, nf], true);
}

/**
 * #412: a directive conflict is a hint, not a defect. No labelled corpus set holds a conflict
 * judged right (train 0 of 5, holdout 0 of 10 after the role gate), so it is reported at warning
 * at most and does not count toward the health score. #443 graded it again on all six train
 * sets (0 of 11 reported right, and the 2 real contradictions found by reading were missed) and
 * kept it a hint, with version conflicts (0 of 3 ever right) joining it.
 */
function asHint(issue: PromptCiIssue): PromptCiIssue {
  const tags = issue.tags ?? [];
  return {
    ...issue,
    severity: issue.severity === 'high' || issue.severity === 'critical' ? 'warning' : issue.severity,
    tags: tags.includes(UNSCORED_TAG) ? tags : [...tags, UNSCORED_TAG],
  };
}

/**
 * C2: previously a 50-char floor dropped every section shorter than that —
 * including terse, information-dense one-liner rule files like
 * "Never use Dapper." (18 chars), silently hiding them from cross-file
 * comparison. Directive-pattern matching plus the subject-length/generic
 * checks in extractDirectives already filter noise (a bare heading or empty
 * body simply produces zero matches), so the floor only needs to reject
 * genuinely-empty sections, not merely short ones.
 */
const MIN_SECTION_LENGTH = 1; // chars — effectively "non-empty", see comment above

// Stop-words that signal the subject noun phrase has ended.
const STOP_WORDS = new Set([
  'for', 'to', 'when', 'in', 'with', 'as', 'from', 'the', 'and', 'or',
  'but', 'if', 'are', 'is', 'has', 'have', 'had', 'will', 'was', 'were',
  'by', 'of', 'at', 'on', 'an', 'a', 'all', 'any', 'this', 'that',
  'these', 'those', 'our', 'your', 'their', 'its', 'so', 'than', 'be',
]);

/**
 * BUG-011: Scope-qualifier words — a subset of STOP_WORDS that, when they
 * terminate subject extraction on a NEGATIVE directive, indicate the prohibition
 * is scoped ("don't use X for Y" / "never use X when Y") rather than absolute.
 * Scoped prohibitions often complement a positive directive and should not be
 * flagged as hard conflicts.
 *
 * Deliberately narrow: "for", "when", "if", "unless", "except".
 * "in" is NOT included — "never use Jest in this project" is an absolute
 * prohibition ("in this project" = the whole scope, not a sub-context).
 * "to <verb>" after the verb "use" is a purpose ("don't use X to benchmark Y", #371), scoped
 * unless the positive names the same purpose; see scopedAgainst.
 */
const QUALIFIER_STOP_WORDS = new Set(['for', 'when', 'if', 'unless', 'except']);

/**
 * Generic verbs/adjectives that produce low-value conflict subjects.
 * A subject consisting entirely of these words is too vague to flag.
 */
const GENERIC_SUBJECTS = new Set([
  'it', 'them', 'they', 'we', 'code', 'sure', 'careful', 'good', 'clean',
  'simple', 'easy', 'proper', 'consistent', 'clear', 'correct', 'possible',
  'necessary', 'appropriate',
]);

/**
 * Common directive verbs that appear immediately after "always/never/must/prefer".
 * When extracting a subject for those pairs, we skip the first word if it's in
 * this set so that "always use pandas" → subject "pandas", not "use".
 * Without this, "always use X" and "always use Y" (for different X and Y)
 * both extract subject "use" and falsely look like a conflict.
 *
 * NOTE: This skip is NOT applied for the "use / do not use" pair because
 * there "use" is the directive keyword itself, not a trailing verb.
 */
const LEADING_DIRECTIVE_VERBS = new Set([
  'use', 'run', 'write', 'call', 'create', 'add', 'implement', 'put',
  'keep', 'follow', 'apply', 'make', 'define', 'ensure', 'check', 'test',
  'build', 'deploy', 'configure', 'handle', 'prefer', 'avoid', 'include',
  'return', 'pass', 'store', 'log', 'load', 'fetch', 'set', 'get', 'import',
]);

/**
 * pcic-1ik0.25: how far past (or before) its anchor a directive's subject is read. A subject is a few
 * words, so this changes nothing on ordinary text; it keeps a long logical line (one 300 KB line, or
 * thousands of lines with no terminal punctuation, which logicalLinesWithStarts joins) from being re-read
 * from every anchor on it, which was quadratic (seconds per 100 KB).
 */
const SUBJECT_WINDOW = 400;

/** The text after a directive's anchor that its subject is read from (see SUBJECT_WINDOW). */
function textAfterAnchor(line: string, anchorIndex: number): string {
  return line.slice(anchorIndex, anchorIndex + SUBJECT_WINDOW).replace(/^\s+/, '');
}

/**
 * Extract up to `maxWords` content words after an anchor position,
 * stopping at stop-words or non-word characters.
 *
 * @param skipLeadingVerb - when true, skip the first word if it is a common
 *   directive verb (e.g. "use" in "always use pandas" → subject "pandas").
 *   Should be true for always/never/must/prefer pairs but false for the
 *   "use / do not use" pair where "use" is already the anchor keyword.
 */
function extractSubjectWords(line: string, anchorIndex: number, maxWords = 3, skipLeadingVerb = false): string {
  // Consume the rest of the line after the anchor
  let rest = textAfterAnchor(line, anchorIndex);

  // Optionally skip a leading directive verb so "always use X" → subject "X"
  if (skipLeadingVerb) {
    const firstWordMatch = /^([a-zA-Z]+)\s+/.exec(rest);
    if (firstWordMatch && LEADING_DIRECTIVE_VERBS.has(firstWordMatch[1].toLowerCase())) {
      rest = rest.slice(firstWordMatch[0].length);
    }
  }

  const words: string[] = [];

  // Truncate at em/en dashes, commas, semicolons, colons, periods, and
  // parenthetical content ("Cobra (github.com/cobra)" → "Cobra").
  // Parentheticals often contain package paths or URLs that become noise tokens.
  const truncated = rest
    .replace(/[—–].*$/, '')
    .replace(/\s*\(.*$/, '')   // drop "(…)" commentary before further truncation
    .replace(/[,;:.].*$/, '')
    .trim();

  for (const raw of truncated.split(/\s+/)) {
    const word = raw.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '').toLowerCase();
    if (!word) continue;
    if (STOP_WORDS.has(word)) break;
    // C4: accept digit-LEADING tech names ("11ty", "7zip", "3proxy") — only
    // abort on a word that's letter-less entirely (a bare version number like
    // "16" or "2024"), not merely digit-first.
    if (!/^[a-z]/i.test(word) && !/^[0-9]+[a-z]/i.test(word)) break;
    words.push(word);
    if (words.length >= maxWords) break;
  }

  return words.join(' ');
}

/** The text after an anchor with a leading directive verb skipped, as extractSubjectWords reads it. */
function restAfterVerb(line: string, anchorIndex: number, skipLeadingVerb: boolean): string {
  let rest = textAfterAnchor(line, anchorIndex);
  if (skipLeadingVerb) {
    const firstWordMatch = /^([a-zA-Z]+)\s+/.exec(rest);
    if (firstWordMatch && LEADING_DIRECTIVE_VERBS.has(firstWordMatch[1].toLowerCase())) {
      rest = rest.slice(firstWordMatch[0].length);
    }
  }
  return rest;
}

/**
 * The subject as the instruction file writes it, for titles and summaries only: the
 * matching and the finding id keep the normalised subject. extractSubjectWords cuts at a
 * colon and drops punctuation inside a word, so `npm run db:migrate` became "npm run db"
 * and `drizzle-kit` "drizzlekit". This walks the same words in the original text, keeps
 * each word whole, and finishes a code span the subject stopped inside. Falls back to the
 * normalised subject when the walk does not line up.
 */
function subjectAsWritten(line: string, anchorIndex: number, skipLeadingVerb: boolean, subject: string): string {
  const wanted = subject.split(' ').filter(Boolean).length;
  if (wanted === 0) return subject;
  const raw = restAfterVerb(line, anchorIndex, skipLeadingVerb).split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  let words = 0;
  let next = 0;
  for (; next < raw.length && words < wanted; next++) {
    const piece = raw[next]!.replace(/[,;(\u2014\u2013].*$/, '');
    if (!piece.replace(/[^a-zA-Z0-9]/g, '')) continue;
    kept.push(piece);
    words++;
  }
  if (words < wanted) return subject;
  // Finish a code span the subject stopped inside (`npx drizzle-kit migrate`), a few words at most.
  for (let extra = 0; extra < 4 && next < raw.length && (kept.join(' ').match(/`/g) ?? []).length % 2 === 1; extra++, next++) {
    kept.push(raw[next]!);
  }
  const written = kept
    .join(' ')
    .replace(/`/g, '')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/[^a-zA-Z0-9)\]]+$/, '');
  return normalizeSubject(written).startsWith(subject.split(' ')[0]!) ? written : subject;
}

/**
 * The inline code span a directive's subject opens with, lower-cased (`npm run db:migrate`),
 * or undefined when the subject is prose. Two code spans that differ name two different
 * commands even when their normalised subjects agree ("npm run dev" from `npm run dev` and
 * from `npm run dev:authoring`).
 */
function leadingCodeSpan(line: string, anchorIndex: number, skipLeadingVerb: boolean): string | undefined {
  const rest = restAfterVerb(line, anchorIndex, skipLeadingVerb).replace(/^[*_\s]+/, '');
  const match = /^`([^`]+)`/.exec(rest);
  return match ? match[1]!.trim().replace(/\s+/g, ' ').toLowerCase() : undefined;
}

/**
 * True when a positive anchor sits under a negation: the "use" in "Never use X" or
 * "do not use X". Patterns are masked per pair, so a pair whose negative side does not
 * cover that phrase (use / avoid) read it as an endorsement of X.
 */
function negatedAnchor(line: string, anchorIndex: number): boolean {
  const before = line.slice(Math.max(0, anchorIndex - 24), anchorIndex);
  return /(?:\bnever|\bnot|\bno|n['\u2019]t|\bavoid|\bwithout)\s+$/i.test(before);
}

/**
 * True when two code spans name the same command: one is the other, word for word, with
 * arguments after it (`pnpm install` and `pnpm install --frozen-lockfile`). `npm run dev`
 * and `npm run dev:authoring`, or `npm run db:migrate` and `npm run dev`, are different
 * commands even though their normalised subjects overlap.
 */
function sameCommand(a: string, b: string): boolean {
  const aWords = a.split(' ');
  const bWords = b.split(' ');
  const [shorter, longer] = aWords.length <= bWords.length ? [aWords, bWords] : [bWords, aWords];
  return shorter.every((word, i) => word === longer[i]);
}

/**
 * Whether two directives can be about the same thing. Prose subjects are compared as
 * before (identical, or the Jaccard overlap below); this only vetoes a pair whose
 * subjects are both inline code naming different commands.
 */
function sameSubject(pos: DirectiveMatch, neg: DirectiveMatch): boolean {
  // #443: "Use Django 5" and "Do not use Django 4 APIs" name two versions of one thing; the
  // number is not part of the subject as it is read, so it is compared here.
  const posVersion = versionOf(pos);
  const negVersion = versionOf(neg);
  if (posVersion !== undefined && negVersion !== undefined && posVersion !== negVersion) return false;
  const posSpan = codeSpanOf(pos);
  const negSpan = codeSpanOf(neg);
  if (posSpan === undefined || negSpan === undefined) return true;
  // #412: a prohibition of a subcommand of the command endorsed ("we use `make`" / "avoid
  // `make test`") rules out one use of the tool, not the tool: narrower, not opposite. Extra flags
  // (`pnpm install --frozen-lockfile`) still run the endorsed command.
  const posWords = posSpan.split(' ');
  const negWords = negSpan.split(' ');
  if (negWords.length > posWords.length && !negWords[posWords.length]!.startsWith('-') && sameCommand(posSpan, negSpan)) return false;
  return sameCommand(posSpan, negSpan);
}

/**
 * The subject as written (subjectAsWritten), worked out only for a directive that is
 * compared or reported: a hostile line holds tens of thousands of directives, and reading
 * each one's text again was measurable (hostile-input-detectors.test.ts).
 */
function displayOf(d: DirectiveMatch): string {
  if (d.display === undefined) {
    d.display = d.anchorEnd === undefined ? d.subject : subjectAsWritten(d.matchedLine, d.anchorEnd, d.skip, d.subject);
  }
  return d.display;
}

/** The directive's leading code span (leadingCodeSpan), worked out once and only when compared. */
function codeSpanOf(d: DirectiveMatch): string | undefined {
  if (d.codeSpan === undefined) {
    d.codeSpan = d.anchorEnd === undefined ? null : (leadingCodeSpan(d.matchedLine, d.anchorEnd, d.skip) ?? null);
  }
  return d.codeSpan ?? undefined;
}

interface PairDef {
  /**
   * #443: the positive side is a practice stated with no directive word, "We squash commits before
   * merging": `positivePattern` finds "we", and the anchor counts only at the start of a sentence
   * and before a verb in base form (practiceAnchor).
   */
  practice?: boolean;
  label: string;
  positivePattern: RegExp;
  negativePattern: RegExp;
  /** Skip a leading verb when extracting the subject (e.g. "use" in "always use X"). */
  skipLeadingVerb?: boolean;
  /**
   * BUG-005: When true, extract the subject from BEFORE the matched keyword rather
   * than after it. Applies to BOTH polarities. Used for fully-symmetric copula
   * pairs where both positive and negative have the subject before the predicate
   * (e.g. "X are preferred" / "X are only acceptable").
   */
  extractSubjectBefore?: boolean;
  /**
   * BUG-002: Like extractSubjectBefore but only applies to the POSITIVE pattern.
   * Use this when the positive is a copula ("X is acceptable") but the negative
   * is a standard verb phrase ("Never use X") so subjects are extracted differently.
   */
  extractPositiveSubjectBefore?: boolean;
  /**
   * BUG-001: When true, allow the within-pair Jaccard match even when one side
   * has a single-token subject. Used for pairs where subject length asymmetry is
   * expected (e.g. "use Redux Toolkit" → "redux toolkit" vs "migrating away from
   * Redux" → "redux").
   */
  allowSingleTokenMatch?: boolean;
  /**
   * #412: which side's own wording states a stance, so a description there counts as one: "X is
   * acceptable", "CLI framework: Cobra", "— not Cobra", "X is preferred", "we are migrating away
   * from X". A plain "use"/"uses" is not such wording ("the importer uses Redis" describes code):
   * it counts as a description only when the sentence states the project's practice ("We use",
   * "This project uses"; STANCE_RE). Any other side needs a rule (a directive or a conditional).
   */
  stated?: 'positive' | 'negative' | 'both';
}

const DIRECTIVE_PAIRS: PairDef[] = [
  {
    label: 'use / do not use',
    // #443: "uses" too. A description ("the importer uses Redis") still pairs only with its mirror;
    // "This project uses Ktor" is a stated practice (STANCE_RE).
    positivePattern: /\buses?\s+/i,
    // BUG-003: extend to also catch em/en-dash "— not X" negation (e.g. "use urfave/cli — not Cobra")
    negativePattern: /\b(?:do\s+not|don['']t|never)\s+use\s+|[—–]\s*not\s+/i,
    // "use" IS the anchor keyword here — do not skip
    skipLeadingVerb: false,
  },
  {
    // BUG-001: "migrating away from X" / "moving away from X" is a clear negative
    // directive for X — even without explicit "do not use" language.
    // Positive side re-uses the "use" pattern so "We use Redux Toolkit" is the
    // counterpart to "We are migrating away from Redux".
    // allowSingleTokenMatch: the positive often has "redux toolkit" (2 words) while
    // the negative has "redux" (1 word, since the sentence ends after the library name).
    label: 'use / migrating away from',
    stated: 'negative',
    positivePattern: /\buse\s+/i,
    negativePattern: /\b(?:migrat(?:ing|e|ed)\s+(?:away\s+from|off\s+of)\s+|moving\s+away\s+from\s+|switch(?:ing|ed)?\s+(?:away\s+from|off\s+of)\s+|dropping\s+)/i,
    skipLeadingVerb: false,
    allowSingleTokenMatch: true,
  },
  {
    // BUG-002: "X is acceptable in tests" is a positive scoped permission that
    // can conflict with "Never use X" — e.g. unwrap() scoping between files.
    // extractPositiveSubjectBefore: positive "X is acceptable" extracts before the copula;
    // negative "Never use X" extracts AFTER the verb (handled by default).
    label: 'acceptable / never',
    stated: 'positive',
    positivePattern: /\b(?:is|are)\s+acceptable\b/i,
    negativePattern: /\bnever\s+use\s+|\b(?:do\s+not|don['']t)\s+use\s+/i,
    skipLeadingVerb: false,
    extractPositiveSubjectBefore: true,
  },
  {
    // BUG-003 (eval): "This project uses X" / "Use X" vs "Avoid X" catches imperative
    // contradictions like "Avoid Lombok" (CLAUDE.md) vs "This project uses Lombok extensively" (AGENTS.md).
    // Uses? matches both "use" and "uses".
    label: 'use / avoid',
    positivePattern: /\buses?\s+/i,
    negativePattern: /\bavoid\s+/i,
    skipLeadingVerb: false,
    allowSingleTokenMatch: true,
  },
  {
    // BUG-003: Catch declarative stack references like "CLI framework: Cobra" vs "not Cobra".
    // positivePattern matches "keyword: Value" tech-stack declarations.
    // Negative restricted to em/en-dash phrases ("— not X") and "not using X" to avoid
    // false positives from contrast clauses like "use Jinja there, not Python".
    label: 'declared stack / not',
    stated: 'both',
    positivePattern: /\b(?:framework|library|runtime|sdk|engine|package|tool|stack|lang(?:uage)?|cli)\b[^:\n]{0,20}:\s*/i,
    negativePattern: /[—–]\s*not\s+|\bnot\s+using\s+/i,
    skipLeadingVerb: false,
  },
  {
    label: 'always / never',
    positivePattern: /\balways\s+/i,
    negativePattern: /\bnever\s+/i,
    // "always use X" → skip "use" → subject "X"
    skipLeadingVerb: true,
  },
  {
    label: 'always / avoid',
    positivePattern: /\balways\s+/i,
    negativePattern: /\bavoid\s+/i,
    // catches "always use pandas" vs "avoid pandas for large datasets"
    skipLeadingVerb: true,
  },
  {
    label: 'must / avoid',
    positivePattern: /\bmust\s+/i,
    negativePattern: /\bavoid\s+/i,
    skipLeadingVerb: true,
  },
  {
    label: 'prefer / avoid',
    // #443: "prefers" too ("Our team prefers default exports"), read as "uses" is above.
    positivePattern: /\bprefers?\s+/i,
    negativePattern: /\bavoid\s+/i,
    skipLeadingVerb: true,
  },
  {
    // BUG-005: Copula pattern — "X are/is preferred" vs "X are/is only acceptable".
    // "preferred" is an endorsement; "only acceptable" restricts to an edge case.
    // The subject comes BEFORE the copula ("are/is"), so we use extractSubjectBefore.
    label: 'preferred / only acceptable',
    stated: 'both',
    positivePattern: /\b(?:is|are)\s+(?:generally\s+|usually\s+)?preferred\b/i,
    negativePattern: /\b(?:is|are)\s+only\s+acceptable\b|\b(?:acceptable|allowed)\s+only\b/i,
    skipLeadingVerb: false,
    extractSubjectBefore: true,
  },
  {
    // #443: a practice stated with no directive word, "We squash commits before merging.", against
    // "Never squash commits before merging." Read as "We always squash ...": the verb is skipped as
    // "always / never" skips it, so one pair of sentences that also matches an earlier pair is
    // reported once. Appended, so the earlier pairs keep their index and their finding ids.
    label: 'stated practice / never',
    practice: true,
    positivePattern: /\bwe\s+/i,
    negativePattern: /\bnever\s+/i,
    skipLeadingVerb: true,
  },
];

/** Verbs after "We" that do not state something the project does: "We avoid mocks" is a prohibition. */
const NOT_A_PRACTICE = new Set(['avoid', 'do', 'refrain', 'stop']);

/**
 * #443: whether the "we" ending at `anchorEnd` opens a stated practice: it starts a sentence (or a
 * list item) and a verb in base form follows it ("We squash commits", not "We used Mockito", "We
 * never rebase" or "what we use"). Reads a few characters either side of the anchor.
 */
function practiceAnchor(line: string, index: number): boolean {
  const before = line.slice(Math.max(0, index - 8), index);
  const opens = index <= 8 ? /^(?:[-*+>]\s+|\d{1,3}[.)]\s+)?$/.test(before) : false;
  if (!opens && !/[.!?:;]\s+$/.test(before)) return false;
  // Read from the line as written: the negative side's words are blanked in the line the anchor was
  // found in, and "We never squash" must not read as "We squash".
  const verb = /^we\s{1,4}([a-z]+)(?![\w'’-])/i.exec(line.slice(index, index + 32))?.[1]!.toLowerCase();
  return verb !== undefined && isImperativeVerb(verb) && !NOT_A_PRACTICE.has(verb);
}

/** What a finding is placed by in the load model: a section, and the sentence in it when known. */
type Placed = Pick<DirectiveMatch, 'section' | 'sentence'>;

interface DirectiveMatch {
  section: InstructionSection;
  /** #412: the sentence the directive's anchor sits in, read from the section's text (its lines count from the section's first). */
  sentence?: RoledSentence;
  /** #412: the sentence describes rather than directs; it pairs only with its mirror. */
  described?: boolean;
  pairIndex: number;
  polarity: 'positive' | 'negative';
  subject: string;
  /** Where the subject starts when it is read after the anchor; undefined when read before it. */
  anchorEnd?: number;
  /** Whether a leading directive verb was skipped when the subject was read. */
  skip: boolean;
  /** The subject as the file writes it, once displayOf has worked it out. */
  display?: string;
  /** The leading code span once codeSpanOf has worked it out; null when there is none. */
  codeSpan?: string | null;
  matchedLine: string;
  /** BUG-011: true when the negative directive is scoped ("don't use X for Y").
   *  Scoped prohibitions are complementary to positive directives, not contradictions. */
  hasQualifier?: boolean;
  /** #371: the "to <verb>" purpose after a "use" subject once purposeOf has worked it out; null when there is none. */
  purpose?: string | null;
  /** #371: verb stems in the sentence after the anchor, once verbStemsAfterAnchor has worked them out. */
  stemsAfter?: Set<string>;
  /** #443: the version number right after the subject once versionOf has worked it out; null when there is none. */
  version?: string | null;
}

/**
 * BUG-011: After extracting a subject, detect whether the first stop-word that
 * terminated extraction was a scope qualifier ("for", "when", "in", "if", …).
 * If so, the directive is scoped ("don't use X for Y") rather than absolute.
 *
 * Works by re-walking the same token sequence that extractSubjectWords uses,
 * so the result is guaranteed to be consistent.
 */
function detectQualifierAfterSubject(
  line: string,
  anchorIndex: number,
  subject: string,
  skipLeadingVerb: boolean,
): boolean {
  return wordsAfterSubject(line, anchorIndex, subject, skipLeadingVerb).scoped;
}

/**
 * #371: the purpose a "use" directive names after its subject, "benchmark" in "don't use X to
 * benchmark Y" or "install" in "use X to install Y", or undefined. Only after the verb "use":
 * "never push directly to main" is about where, not what for.
 */
function purposeAfterSubject(line: string, anchorIndex: number, subject: string, skipLeadingVerb: boolean): string | undefined {
  return wordsAfterSubject(line, anchorIndex, subject, skipLeadingVerb).purpose;
}

/** The words that ended a subject: whether they scope it (BUG-011), and a "to <verb>" purpose after "use". */
function wordsAfterSubject(
  line: string,
  anchorIndex: number,
  subject: string,
  skipLeadingVerb: boolean,
): { scoped: boolean; purpose?: string; version?: string } {
  let rest = textAfterAnchor(line, anchorIndex);
  let afterUse = /\buses?\s*$/i.test(line.slice(Math.max(0, anchorIndex - 8), anchorIndex));

  if (skipLeadingVerb) {
    const fw = /^([a-zA-Z]+)\s+/.exec(rest);
    if (fw && LEADING_DIRECTIVE_VERBS.has(fw[1]!.toLowerCase())) {
      rest = rest.slice(fw[0].length);
      afterUse = fw[1]!.toLowerCase() === 'use';
    }
  }

  const truncated = rest
    .replace(/[—–].*$/, '')
    .replace(/\s*\(.*$/, '')   // strip parenthetical noise (URLs, comments)
    .replace(/[,;:.].*$/, '')
    .trim();

  const tokens = subject.split(' ').filter(Boolean);
  let remaining = truncated;

  // Consume the subject tokens from remaining
  for (const tok of tokens) {
    const idx = remaining.toLowerCase().indexOf(tok);
    if (idx < 0) return { scoped: false };
    remaining = remaining.slice(idx + tok.length).trimStart();
  }
  // #443: "Django 5", "React v18": the major version the subject is followed by.
  const version = /^[`*_]{0,3}v?(\d{1,6})(?![\w-])/i.exec(remaining)?.[1];
  remaining = remaining.replace(/^[^a-zA-Z]+/, '');

  // The next word is whatever terminated the subject extraction
  const next = /^([a-zA-Z]+)(?:\s+([a-zA-Z]+))?/.exec(remaining);
  const nextWord = next?.[1]?.toLowerCase() ?? '';
  const verb = next?.[2]?.toLowerCase();
  const purpose = afterUse && nextWord === 'to' && verb !== undefined && !STOP_WORDS.has(verb) ? verb : undefined;
  return { scoped: QUALIFIER_STOP_WORDS.has(nextWord), purpose, version };
}

/** #443: the major version right after the directive's subject ("5" in "Use Django 5"), worked out once and only when compared. */
function versionOf(d: DirectiveMatch): string | undefined {
  if (d.version === undefined) {
    d.version = d.anchorEnd === undefined ? null : (wordsAfterSubject(d.matchedLine, d.anchorEnd, d.subject, d.skip).version ?? null);
  }
  return d.version ?? undefined;
}

/** The directive's purpose (purposeAfterSubject), worked out once and only when compared. */
function purposeOf(d: DirectiveMatch): string | undefined {
  if (d.purpose === undefined) {
    d.purpose = d.anchorEnd === undefined ? null : (purposeAfterSubject(d.matchedLine, d.anchorEnd, d.subject, d.skip) ?? null);
  }
  return d.purpose ?? undefined;
}

/**
 * Whether a negative directive is scoped against this positive: "don't use X for Y" (BUG-011),
 * or "don't use X to <do Y>" (#371) unless the positive names the same purpose ("use X to <do
 * Y>"), which is a direct contradiction. A purpose rules X out for that job, not altogether, so
 * "use X in automated workflows" does not contradict "don't use X to benchmark models".
 */
function scopedAgainst(neg: DirectiveMatch, pos: DirectiveMatch): boolean {
  if (neg.hasQualifier) return true;
  const purpose = purposeOf(neg);
  return purpose !== undefined && !verbStemsAfterAnchor(pos).has(verbStem(purpose));
}

/**
 * A verb reduced past its simple inflections, so "install", "installs", "installed" and
 * "installing" compare equal (and "update" / "updating", "run" / "running"). Synonyms are not
 * matched: "run tests" and "execute tests" stay different purposes.
 */
function verbStem(word: string): string {
  return word
    .toLowerCase()
    .replace(/(?:ing|ed|es|s)$/, '')
    .replace(/([b-df-hj-np-tv-z])\1$/, '$1')
    .replace(/e$/, '');
}

/**
 * The stems of the words a positive directive's sentence carries after its anchor, worked out
 * once and only when compared. A positive that names the negative's purpose anywhere in that
 * sentence, however it phrases it ("use X to install", "for installing", "in order to install",
 * "when installing", "X, to install", "X (to install)"), is the same purpose (#371 review).
 */
function verbStemsAfterAnchor(d: DirectiveMatch): Set<string> {
  if (d.stemsAfter === undefined) {
    const from = d.anchorEnd ?? 0;
    const sentence = d.matchedLine.slice(from, from + SUBJECT_WINDOW).replace(/[.!?](?:\s|$)[\s\S]*$/, '');
    d.stemsAfter = new Set((sentence.match(/[a-zA-Z]+/g) ?? []).map(verbStem));
  }
  return d.stemsAfter;
}

function normalizeSubject(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Return true if the subject is too generic to produce a meaningful conflict.
 * Subjects must have at least one word that is not in the generic set.
 */
function isGenericSubject(subject: string): boolean {
  if (!subject || subject.length < 2) return true;
  const words = subject.split(' ').filter(Boolean);
  if (words.length === 0) return true;
  // All words are generic → skip
  return words.every((w) => GENERIC_SUBJECTS.has(w));
}

/**
 * Word-overlap (Jaccard) similarity between two subject strings.
 * Returns 0–1.
 */
function subjectSimilarity(a: string, b: string): number {
  const wa = new Set(a.split(' ').filter(Boolean));
  const wb = new Set(b.split(' ').filter(Boolean));
  if (wa.size === 0 || wb.size === 0) return 0;

  let intersection = 0;
  for (const w of wa) {
    if (wb.has(w)) intersection++;
  }
  const union = wa.size + wb.size - intersection;
  return intersection / union;
}

/**
 * BUG-005: Extract subject words from BEFORE an anchor position.
 * Used for copula sentences like "Synchronous handlers are preferred" where the
 * subject precedes the predicate.
 *
 * Looks backward from `anchorIndex` to the nearest clause boundary (comma,
 * period, or start of string), then extracts the last N content words.
 */
function extractSubjectWordsBefore(line: string, anchorIndex: number, maxWords = 4): string {
  const before = line.slice(Math.max(0, anchorIndex - SUBJECT_WINDOW), anchorIndex).trimEnd();
  if (!before) return '';

  // Find the nearest clause start (after a comma, period, semicolon, or start of line)
  let clauseStart = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    if (/[,;.]/.test(before[i]!)) {
      clauseStart = i + 1;
      break;
    }
  }

  const clause = before.slice(clauseStart).trim();
  const words: string[] = [];

  // Work backwards through the clause words
  for (const raw of clause.split(/\s+/).reverse()) {
    const word = raw.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '').toLowerCase();
    if (!word) continue;
    if (STOP_WORDS.has(word)) continue;
    words.unshift(word);
    if (words.length >= maxWords) break;
  }

  return words.join(' ');
}

/**
 * C3: build "logical lines" from a section's raw text — consecutive physical
 * lines are merged into one logical line when the earlier line does NOT end
 * with sentence-terminal punctuation (`.`/`!`/`?`/`:`/`;`), which is a strong
 * signal of a hard line-wrap mid-directive ("Do not\nuse Cobra."). Blank
 * lines and markdown table rows ("| Avoid | Use Instead |") always end a
 * logical line and are never merged across, so unrelated paragraphs don't
 * bleed into each other.
 *
 * This replaces per-physical-line iteration entirely (rather than testing
 * both the original lines AND a joined version) so that a directive spanning
 * a wrap is extracted exactly once — testing both would let the second half
 * of a wrapped negative sentence ALSO be misread as an unrelated standalone
 * positive directive.
 *
 * Each logical line comes with the 0-based index in `text` of the physical line it
 * starts on. Exported for the instruction-change gate
 * (pcic-k1t3.3), which reports base and head line numbers; pass text whose code
 * blocks are blanked (`blankCodeBlockLines`) so those indices stay valid.
 */
export function logicalLinesWithStarts(section: Pick<InstructionSection, 'text'>): Array<{ text: string; start: number }> {
  const rawLines = section.text.split('\n').map((l) => l.trim());
  const logical: Array<{ text: string; start: number }> = [];
  let buffer = '';
  let bufferStart = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    // Headings never end with terminal punctuation, so without this check a
    // "## Heading" line would merge into the body text that follows it,
    // corrupting extractSubjectWordsBefore's backward clause scan (the
    // heading's words bleed into the extracted subject). Headings are still
    // tested as their own logical line — only merging into/out of them is
    // disallowed.
    const isHeading = /^ {0,3}#{1,6}\s/.test(line);
    const isListItem = /^(?:[-*+]\s+|\d+[.)]\s+)/.test(line);

    if (!line || line.startsWith('|') || isHeading) {
      if (buffer) {
        logical.push({ text: buffer, start: bufferStart });
        buffer = '';
      }
      if (isHeading) logical.push({ text: line, start: i });
      continue;
    }
    if (isListItem && buffer) {
      logical.push({ text: buffer, start: bufferStart });
      buffer = '';
    }
    if (!buffer) bufferStart = i;
    buffer = buffer ? `${buffer} ${line}` : line;
    if (/[.!?:;]$/.test(line)) {
      logical.push({ text: buffer, start: bufferStart });
      buffer = '';
    }
  }
  if (buffer) logical.push({ text: buffer, start: bufferStart });

  return logical;
}

function execAll(pattern: RegExp, line: string): Array<{ index: number; text: string }> {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const matches: Array<{ index: number; text: string }> = [];
  let match: RegExpExecArray | null;

  while ((match = re.exec(line)) !== null) {
    matches.push({ index: match.index, text: match[0] });
    if (match[0].length === 0) re.lastIndex++;
  }

  return matches;
}

/**
 * pcic-k1t3.10: the spans of a line inside double quotes (straight or curly). A
 * directive word inside one is quoted, not directed: `Is a "the repo always does X"
 * claim actually checked?` names a kind of claim, it does not tell the agent to do
 * X. A straight quote opens only at the start of a word and closes at the end of
 * one, so an inch mark or a stray quote does not swallow the rest of the line; an
 * unclosed quote quotes nothing. One pass over the line.
 */
function quotedSpans(line: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let open = -1;
  let closer = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (open === -1) {
      if (c === '\u201C') {
        open = i;
        closer = '\u201D';
      } else if (c === '"' && (i === 0 || !/[\w"]/.test(line[i - 1]!)) && /\S/.test(line[i + 1] ?? '')) {
        open = i;
        closer = '"';
      }
    } else if (c === closer && (closer !== '"' || /\S/.test(line[i - 1]!))) {
      if (!wrapsWholeLine(line, open, i)) spans.push([open, i]);
      open = -1;
    }
  }
  return spans;
}

/**
 * A quote around the whole line, apart from a list marker before it and punctuation after
 * it, is the rule itself written in quotes (`- "Always use semicolons"`), not a mention of
 * one inside a sentence (PR #251 review).
 */
function wrapsWholeLine(line: string, open: number, close: number): boolean {
  return /^\s*(?:[-*+>]\s*|\d+[.)]\s*)?$/.test(line.slice(0, open)) && /^[\s.!?,;:]*$/.test(line.slice(close + 1));
}

/**
 * True when `index` in `line` lies inside double quotes: a directive word there is
 * mentioned, not given (pcic-k1t3.10). Exported for the instruction-change gate.
 */
export function isQuotedAt(line: string, index: number): boolean {
  return insideSpan(quotedSpans(line), index);
}

/** True when `index` lies inside one of the ascending `spans`. */
function insideSpan(spans: Array<[number, number]>, index: number): boolean {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]![1] < index) lo = mid + 1;
    else hi = mid;
  }
  return lo < spans.length && spans[lo]![0] < index && index < spans[lo]![1];
}

/** #412: a section's sentences with their roles, and where each of its lines starts. */
type FileRoles = { sentences: RoledSentence[]; blockKinds: string[]; lineStart: number[] };

function fileRolesOf(content: string): FileRoles {
  const lineStart = [0];
  for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineStart.push(i + 1);
  const { layer, sentences } = sentenceRoles(content);
  return { sentences, blockKinds: layer.blocks.map((b) => b.kind), lineStart };
}

/** The sentence holding file offset `offset`, else the first one after it on the same line. */
function sentenceAtOffset(roles: FileRoles, offset: number): RoledSentence | undefined {
  const list = roles.sentences;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.start <= offset) lo = mid + 1;
    else hi = mid;
  }
  const at = list[lo - 1];
  if (at && offset < at.end) return at;
  const next = list[lo];
  return next && next.startLine === firstAbove(roles.lineStart, offset) ? next : undefined;
}

/** Sentences that make no claim of their own: a directive word there is not given to the reader. */
const NO_CLAIM_ROLES = new Set(['heading', 'table-cell', 'example', 'question', 'reference']);

/**
 * #412: whether the sentence an anchor sits in can carry this side of the pair. A rule (directive
 * or conditional) can; a description only where the pair is about a stated stance; a heading,
 * table cell, example, question or pointer elsewhere never does.
 */
function admits(
  sentence: RoledSentence | undefined,
  pair: PairDef,
  polarity: 'positive' | 'negative',
  roles: FileRoles,
): 'rule' | 'described' | false {
  if (!sentence) return false;
  if (quotedRuleItem(sentence, roles)) return 'rule';
  if (NO_CLAIM_ROLES.has(sentence.role)) return false;
  if (sentence.role === 'directive' || sentence.role === 'conditional') return 'rule';
  if (pair.stated === 'both' || pair.stated === polarity) return 'rule';
  if (polarity === 'positive' && STANCE_RE.test(sentence.text)) return 'rule';
  return 'described';
}

/**
 * A list item that is one quotation and nothing else (`- "Always use semicolons"`) is the rule
 * written in quotes, not a quoted example (PR #251 review): it is read as the sentence inside.
 */
const quotedRuleItems = new WeakMap<RoledSentence, boolean>();
function quotedRuleItem(sentence: RoledSentence, roles: FileRoles): boolean {
  if (sentence.role !== 'example' || roles.blockKinds[sentence.block] !== 'list-item') return false;
  let known = quotedRuleItems.get(sentence);
  if (known === undefined) quotedRuleItems.set(sentence, (known = readsAsQuotedRule(sentence)));
  return known;
}

function readsAsQuotedRule(sentence: RoledSentence): boolean {
  const [span, more] = sentence.quoteSpans;
  if (!span || more || span[0] !== 0 || !/^[\s.!?,;:]*$/.test(sentence.text.slice(span[1]))) return false;
  const inner = sentenceRoles(sentence.text.slice(1, span[1] - 1)).sentences;
  return inner.length === 1 && isRule(inner[0]!);
}

/** Words that set a statement's polarity, removed when two statements are compared as mirrors. */
const POLARITY_WORDS_RE = /\b(?:always|never|not|no|don['’]t|doesn['’]t|isn['’]t|aren['’]t|avoid|must|should|prefer(?:red)?|use[sd]?)\b/gi;

/**
 * #412: two descriptions that say the same thing with opposite polarity words ("…and is never
 * edited after merge" / "…and is always edited after merge") contradict each other even though
 * neither is an imperative: one copy of a mirrored statement drifted. A description paired with
 * anything else is not read as a directive.
 */
function mirrored(a: RoledSentence | undefined, b: RoledSentence | undefined): boolean {
  if (!a || !b) return false;
  const bare = (s: RoledSentence) => s.text.replace(POLARITY_WORDS_RE, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  return bare(a) === bare(b);
}

/**
 * A project stating its own practice ("We use Redux for global state", "This project uses Lombok",
 * "Our team prefers default exports"): a convention the reader is held to, though not phrased as
 * an imperative. Read on the positive side of any pair.
 */
const STANCE_RE = /^(?:[-*+]\s+|\d+[.)]\s+)?(?:we|our\s+(?:team|project|codebase|repo(?:sitory)?)|this\s+(?:project|repo(?:sitory)?|codebase|package|app(?:lication)?|service|library))\b/i;

/** Extract all directive matches from a section (over its logical lines). */
function extractDirectives(section: InstructionSection, roles: FileRoles = fileRolesOf(section.text)): DirectiveMatch[] {
  const results: DirectiveMatch[] = [];
  // Code blocks are blanked, not removed, so each logical line knows the physical line it starts on.
  const logical = logicalLinesWithStarts({ text: blankCodeBlockLines(section.text) });
  const lines = logical.map((l) => l.text);
  const rawLines = section.text.split('\n');
  // #412: the sentence an index in a logical line falls in. A logical line is its physical lines,
  // trimmed and joined with single spaces.
  // Segment starts are built once per logical line and binary-searched, so a wrapped line of
  // many physical lines stays linear however many anchors it holds.
  const segments = new Map<number, number[]>();
  const segmentsOf = (li: number): number[] => {
    let starts = segments.get(li);
    if (!starts) {
      starts = [];
      const end = li + 1 < logical.length ? logical[li + 1]!.start : rawLines.length;
      let from = 0;
      for (let k = logical[li]!.start; k < Math.max(end, logical[li]!.start + 1) && k < rawLines.length; k++) {
        starts.push(from);
        from += rawLines[k]!.trim().length + 1;
      }
      segments.set(li, starts);
    }
    return starts;
  };
  const sentenceAt = (li: number, index: number): RoledSentence | undefined => {
    const starts = segmentsOf(li);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    const k = logical[li]!.start + lo;
    const raw = rawLines[k];
    const lineStart = roles.lineStart[k];
    if (raw === undefined || lineStart === undefined) return undefined;
    return sentenceAtOffset(roles, lineStart + (raw.length - raw.trimStart().length) + Math.max(0, index - starts[lo]!));
  };
  const quoted = new Map<string, Array<[number, number]>>();
  const quotedIn = (line: string): Array<[number, number]> => {
    let spans = quoted.get(line);
    if (!spans) quoted.set(line, (spans = quotedSpans(line)));
    return spans;
  };

  for (let pi = 0; pi < DIRECTIVE_PAIRS.length; pi++) {
    const pair = DIRECTIVE_PAIRS[pi];

    for (let li = 0; li < lines.length; li++) {
      const line = lines[li]!;
      const skip = pair.skipLeadingVerb ?? false;
      // extractSubjectBefore applies to both polarities (symmetric copula pairs)
      const beforeBoth = pair.extractSubjectBefore ?? false;

      // Try negative first (more specific — "do not use" is a superset of "use")
      const negMatches = execAll(pair.negativePattern, line);
      // C1: previously this branch `continue`d past the positive check, so a
      // line carrying BOTH polarities ("Use pandas, never use polars.") lost
      // its positive directive entirely. Now both checks always run; to keep
      // the positive check from re-matching text that's actually part of the
      // negative phrase (e.g. the "use" inside "do not use pandas"), the
      // negative match's span is masked out (replaced with spaces, same
      // length so all downstream indices stay valid) before the positive
      // pattern searches.
      // pcic-1ik0.25: the masked line is built once from its pieces; rebuilding the whole line per
      // negative match was quadratic on a long line of them.
      const maskedPieces: string[] = [];
      let maskedUpTo = 0;
      for (const negMatch of negMatches) {
        const anchorEnd = negMatch.index + negMatch.text.length;
        maskedPieces.push(line.slice(maskedUpTo, negMatch.index), ' '.repeat(negMatch.text.length));
        maskedUpTo = anchorEnd;
        // pcic-k1t3.10: a directive inside quotes is mentioned, not given.
        if (insideSpan(quotedIn(line), negMatch.index)) continue;
        // Negatives always extract AFTER the anchor unless the pair is fully symmetric
        const negBefore = beforeBoth;
        const subject = negBefore
          ? normalizeSubject(extractSubjectWordsBefore(line, negMatch.index, 4))
          : normalizeSubject(extractSubjectWords(line, anchorEnd, 3, skip));
        const sentence = sentenceAt(li, negMatch.index);
        const admitted = admits(sentence, pair, 'negative', roles);
        if (subject.length >= 2 && !isGenericSubject(subject) && admitted) {
          // BUG-011: detect scoped prohibition ("don't use X for Y")
          const hasQualifier = !negBefore && detectQualifierAfterSubject(line, anchorEnd, subject, skip);
          results.push({
            section, sentence, described: admitted === 'described', pairIndex: pi, polarity: 'negative', subject, matchedLine: line, hasQualifier,
            anchorEnd: negBefore ? undefined : anchorEnd, skip,
          });
        }
      }
      const lineForPositiveSearch = negMatches.length === 0 ? line : maskedPieces.join('') + line.slice(maskedUpTo);

      const posMatches = execAll(pair.positivePattern, lineForPositiveSearch);
      for (const posMatch of posMatches) {
        if (insideSpan(quotedIn(line), posMatch.index)) continue;
        // "Never use X": the "use" is part of a prohibition, not an endorsement of X.
        if (negatedAnchor(line, posMatch.index)) continue;
        if (pair.practice && !practiceAnchor(line, posMatch.index)) continue;
        // BUG-002: extractPositiveSubjectBefore allows copula patterns like "X is acceptable"
        // (positive extracts before) paired with verb negatives like "Never use X" (extracts after).
        const posBefore = beforeBoth || (pair.extractPositiveSubjectBefore ?? false);
        // Subject extraction reads from the ORIGINAL (unmasked) line — safe
        // because the mask only replaces characters with same-length spaces,
        // so posMatch's indices are valid positions in `line` too, and a
        // match can only land outside the masked span in the first place.
        const subject = posBefore
          ? normalizeSubject(extractSubjectWordsBefore(line, posMatch.index, 4))
          : normalizeSubject(extractSubjectWords(line, posMatch.index + posMatch.text.length, 3, skip));
        const sentence = sentenceAt(li, posMatch.index);
        const admitted = admits(sentence, pair, 'positive', roles);
        if (subject.length >= 2 && !isGenericSubject(subject) && admitted) {
          results.push({
            section, sentence, described: admitted === 'described', pairIndex: pi, polarity: 'positive', subject, matchedLine: line,
            anchorEnd: posBefore ? undefined : posMatch.index + posMatch.text.length, skip,
          });
        }
      }
    }
  }

  return results;
}

function conflictId(
  fileA: string,
  startA: number,
  fileB: string,
  startB: number,
  pairIndex: number,
  subject: string,
  known?: Map<string, string>,
): string {
  const parts = [`${fileA}:${startA}`, `${fileB}:${startB}`].sort();
  const raw = `${parts[0]}|${parts[1]}|${pairIndex}|${subject}`;
  const cached = known?.get(raw);
  if (cached) return cached;
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
  known?.set(raw, `conflict-${hash}`);
  return `conflict-${hash}`;
}

/**
 * pcic-1ik0.25: a ceiling on directive comparisons per scan. Ordinary files make hundreds at most;
 * a file built to repeat one subject in thousands of opposite directives stops here instead of
 * comparing every pair (the findings already reported stand).
 */
const MAX_DIRECTIVE_COMPARISONS = 250_000;
/** And on conflict findings per scan: past a few hundred, more of them tell the reader nothing new. */
const MAX_CONFLICT_FINDINGS = 500;
/** The reported-group key for "some pair already reported these two sections on this subject" (#371). */
const ANY_PAIR = -2;

/** The first position in an ascending list whose value is above `value`. */
function firstAbove(list: readonly number[], value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]! <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Detect conflicting directives across all instruction files.
 *
 * Confidence:
 *   0.8 — subjects are identical after normalisation
 *   0.5 — subjects share significant word overlap (Jaccard ≥ 0.5)
 *
 * Severity:
 *   confidence ≥ 0.7 → "high"
 *   confidence < 0.7  → "warning"
 */
export function detectConflicts(files: InstructionFile[], model: LoadModel = buildLoadModel(files)): PromptCiIssue[] {
  const sections: InstructionSection[] = [];
  for (const file of files) {
    for (const section of file.sections) {
      if (section.text.trim().length >= MIN_SECTION_LENGTH) {
        sections.push(section);
      }
    }
  }

  const directives: DirectiveMatch[] = [];
  const statements = new Map<string, MirrorGroup>();
  for (const section of sections) {
    // A loop, not push(...spread): a section of 100,000+ directives overflowed the call stack.
    // One reading of the section's sentences for both, so a sentence is one object in both.
    const roles = fileRolesOf(section.text);
    for (const directive of extractDirectives(section, roles)) directives.push(directive);
    collectStatements(section, roles, statements);
  }

  const issues: PromptCiIssue[] = [];
  const reported = new Set<string>();
  // #443: pairs of sentences a directive pair already matched, so the mirror pass below does not
  // report "Always use X" / "Never use X" a second time.
  // Keyed by the sentence objects: a line of thousands of opposite directives marks a pair per
  // comparison, and building a string for each was measurable (hostile-input-detectors.test.ts).
  const matchedSentences = new Map<RoledSentence, Set<RoledSentence>>();
  const markSentences = (pos: Placed, neg: Placed) => {
    if (!pos.sentence || !neg.sentence) return;
    const known = matchedSentences.get(pos.sentence);
    if (known) known.add(neg.sentence);
    else matchedSentences.set(pos.sentence, new Set([neg.sentence]));
  };

  // pcic-k1t3.10: two scoped rules with different scopes (two Roo Code modes, two
  // Kiro fileMatchPatterns, two Copilot applyTo / Cursor globs) are never loaded in
  // the same request, so opposite directives in them are not a conflict an agent sees.
  const fileByPath = new Map(files.map((f) => [f.path, f] as const));
  const apartScopes = (x: Placed, y: Placed): boolean => {
    const fx = fileByPath.get(x.section.filePath);
    const fy = fileByPath.get(y.section.filePath);
    return fx !== undefined && fy !== undefined && neverLoadedTogether(fx, fy);
  };


  // pcic-1ik0.25: only directives of the same pair, opposite polarity and at least one shared
  // subject word can conflict (identical subjects share every word; a partial match needs a
  // Jaccard overlap of 0.5). Comparing every directive with every other was quadratic: about
  // 80,000 directives in a 20,000-line file never finished. Candidates are visited in the old
  // (i, j) order, so the findings and their order are unchanged.
  const subjectWords = directives.map((d) => [...new Set(d.subject.split(' ').filter(Boolean))]);
  const byWord = new Map<string, number[]>();
  const wordKey = (pairIndex: number, polarity: string, word: string) => `${pairIndex}|${polarity}|${word}`;
  directives.forEach((d, index) => {
    for (const word of subjectWords[index]!) {
      const key = wordKey(d.pairIndex, d.polarity, word);
      const list = byWord.get(key);
      if (list) list.push(index);
      else byWord.set(key, [index]);
    }
  });
  // What a pair asks of its lines, answered once per line: a long logical line is shared by every
  // directive on it, and re-reading it per pair was quadratic (pcic-1ik0.25).
  const lineAnswers = new Map<string, Map<string, boolean>>();
  const lineHas = (line: string, question: string, answer: () => boolean): boolean => {
    let answers = lineAnswers.get(line);
    if (!answers) lineAnswers.set(line, (answers = new Map()));
    let known = answers.get(question);
    if (known === undefined) answers.set(question, (known = answer()));
    return known;
  };
  // A pair of sections shares one id per subject: hashed once, not per pair of directives in them,
  // and once reported, the other directive pairs of those sections and subject are passed over
  // before the id is even built (their id is the reported one, so the old code skipped them too).
  const knownIds = new Map<string, string>();
  const reportedGroups = new Map<InstructionSection, Map<InstructionSection, Set<string>>>();
  const alreadyReported = (pos: InstructionSection, neg: InstructionSection, pairIndex: number, subject: string) =>
    reportedGroups.get(pos)?.get(neg)?.has(`${pairIndex}|${subject}`) === true;
  const markReported = (pos: InstructionSection, neg: InstructionSection, pairIndex: number, subject: string) => {
    let byNeg = reportedGroups.get(pos);
    if (!byNeg) reportedGroups.set(pos, (byNeg = new Map()));
    let groups = byNeg.get(neg);
    if (!groups) byNeg.set(neg, (groups = new Set()));
    groups.add(`${pairIndex}|${subject}`);
  };
  let comparisons = 0;
  const exhausted = () => comparisons >= MAX_DIRECTIVE_COMPARISONS || issues.length >= MAX_CONFLICT_FINDINGS;

  for (let i = 0; i < directives.length && !exhausted(); i++) {
    const a = directives[i]!;
    const opposite = a.polarity === 'positive' ? 'negative' : 'positive';
    const candidates = new Set<number>();
    for (const word of subjectWords[i]!) {
      const list = byWord.get(wordKey(a.pairIndex, opposite, word));
      if (!list) continue;
      const from = firstAbove(list, i);
      for (let k = from; k < list.length; k++) candidates.add(list[k]!);
      comparisons += list.length - from;
    }
    for (const j of [...candidates].sort((x, y) => x - y)) {
      if (issues.length >= MAX_CONFLICT_FINDINGS) break;
      const b = directives[j]!;
      if (apartScopes(a, b)) continue;

      const pos = a.polarity === 'positive' ? a : b;
      const neg = a.polarity === 'negative' ? a : b;

      // Both sides must be about the same subject (sameSubject); this only vetoes.
      if (!sameSubject(pos, neg)) continue;
      if ((pos.described || neg.described) && !mirrored(pos.sentence, neg.sentence)) continue;
      // Scoped ("for Y", or "to <do Y>" that the positive does not share): not absolute (BUG-011, #371).
      const scoped = scopedAgainst(neg, pos);
      const sim = pos.subject === neg.subject ? 1 : subjectSimilarity(pos.subject, neg.subject);
      let confidence: number;

      if (pos.subject === neg.subject) {
        // BUG-011: scoped prohibition ("don't use X for Y") is usually complementary,
        // not contradictory. Lower confidence significantly so it stays below the
        // firing threshold when the negative is qualified.
        //
        // BUG-008: When a single-token subject was extracted from a line that contains a
        // backtick-enclosed method call (e.g. `React.memo()`), the subject was likely
        // truncated at the dot — "react" came from "React.memo", not from the library name
        // being the whole intent. This creates false HIGH-severity conflicts between
        // directives about different React sub-features (React.memo vs React 18 APIs).
        //
        // Only apply the downgrade when BOTH conditions hold:
        //   1. The subject is a single token (e.g. "react")
        //   2. The matched line contains a backtick span whose content starts with that
        //      token followed by a dot (evidence that extraction was cut at a method call)
        //
        // This leaves legitimate single-token conflicts (e.g. "jest", "dapper") at full
        // confidence because their lines don't contain "`jest.something`" patterns.
        const subjectTokenCount = pos.subject.split(' ').filter(Boolean).length;
        const truncatedByMethodCall = subjectTokenCount === 1 && (
          lineHas(pos.matchedLine, `call:${pos.subject}`, () => new RegExp(`\`${pos.subject}\\.[a-z]`, 'i').test(pos.matchedLine)) ||
          lineHas(neg.matchedLine, `call:${neg.subject}`, () => new RegExp(`\`${neg.subject}\\.[a-z]`, 'i').test(neg.matchedLine))
        );
        const pair = DIRECTIVE_PAIRS[a.pairIndex]!;
        const scopedButPositiveIsAbsoluteAlways =
          scoped && lineHas(pos.matchedLine, 'always', () => /\balways\b/i.test(pos.matchedLine)) && pair.label.includes('always');
        confidence = scopedButPositiveIsAbsoluteAlways
          ? 0.5
          : (scoped ? 0.35 : (truncatedByMethodCall ? 0.5 : 0.8));
      } else if (sim >= 0.5) {
        const pair = DIRECTIVE_PAIRS[a.pairIndex]!;
        const posWords = pos.subject.split(' ').filter(Boolean);
        const negWords = neg.subject.split(' ').filter(Boolean);

        // BUG-010: Require ≥ 2 tokens on both sides for partial Jaccard matches.
        // A 1-word subject (e.g. "react") spuriously collides with "react query"
        // at Jaccard 0.5, conflating unrelated library directives.
        if (posWords.length < 2 || negWords.length < 2) {
          // BUG-001 exception: pairs that explicitly allow single-token Jaccard matches
          // (e.g. "use / migrating away from" where "redux toolkit" vs "redux" is valid).
          // Only allow if the shorter subject is a prefix of the longer one.
          if (!pair.allowSingleTokenMatch) continue;
          const shorter = posWords.length <= negWords.length ? posWords[0]! : negWords[0]!;
          const longerSubject = posWords.length > negWords.length ? pos.subject : neg.subject;
          if (!longerSubject.startsWith(shorter)) continue;
        }
        // #443: the subjects end on the same word and each has a word before it that the other
        // lacks ("rebase feature branches" / "rebase release branches"): the differing word says
        // which branches, so these are two different things, not one thing ruled both ways. A
        // subject that only adds words to the other ("redux toolkit" / "redux") still matches, and
        // so do subjects that differ in their last word ("repository pattern helpers" / "repository
        // pattern wrappers"): a subject is cut at a fixed number of words, so its tail is weak
        // evidence of a different thing.
        if (
          posWords[posWords.length - 1] === negWords[negWords.length - 1] &&
          posWords.some((w) => !negWords.includes(w)) &&
          negWords.some((w) => !posWords.includes(w))
        ) {
          continue;
        }
        confidence = scoped ? 0.3 : 0.5;
      } else {
        continue;
      }

      // Below actionable threshold — skip
      if (confidence < 0.4) continue;
      markSentences(pos, neg);
      if (alreadyReported(pos.section, neg.section, a.pairIndex, pos.subject)) continue;
      // #371: "Always use X" / "Never use X" match both "always / never" and "use / do not use";
      // one finding per pair of sections and subject.
      if (alreadyReported(pos.section, neg.section, ANY_PAIR, pos.subject)) continue;

      const id = conflictId(
        sectionIdPath(pos.section),
        pos.section.startLine,
        sectionIdPath(neg.section),
        neg.section.startLine,
        a.pairIndex,
        pos.subject,
        knownIds,
      );

      if (reported.has(id)) continue;
      reported.add(id);
      markReported(pos.section, neg.section, a.pairIndex, pos.subject);
      // #371: the same two sentences match more than one pair ("use X" is in three, "do not use
      // X" in two), so the cross-pair pass below would report this pair again at warning.
      markReported(pos.section, neg.section, ANY_PAIR, pos.subject);

      const severity: PromptCiIssue['severity'] = confidence >= 0.7 ? 'high' : 'warning';
      const pair = DIRECTIVE_PAIRS[a.pairIndex];
      const shorter = pos.subject.length <= neg.subject.length ? pos : neg;
      const displaySubject = displayOf(shorter);
      const title = `Possible conflicting instruction: ${displaySubject}`;
      const evidence = [pos.matchedLine, neg.matchedLine];
      const filePaths = Array.from(new Set([pos.section.filePath, neg.section.filePath]));

      const before = issues.length;
      issues.push({
        id,
        severity,
        category: 'conflict',
        title,
        // 0.4.17 titled it with the normalised subject; the fingerprint keeps that title.
        ...legacyFingerprint(title, evidence, `Possible conflicting instruction: ${shorter.subject}`, evidence),
        summary:
          `These instructions may point in opposite directions on "${displaySubject}" ` +
          `(a "${pair.label}" directive pair).`,
        filePaths,
        locations: [
          {
            filePath: pos.section.filePath,
            startLine: pos.section.startLine,
            endLine: pos.section.endLine,
          },
          {
            filePath: neg.section.filePath,
            startLine: neg.section.startLine,
            endLine: neg.section.endLine,
          },
        ],
        evidence,
        recommendation:
          'Review these instructions together and consolidate into one clear directive.',
        confidence,
      });
      const pf = fileByPath.get(pos.section.filePath);
      const nf = fileByPath.get(neg.section.filePath);
      if (pf && nf) issues[before] = scopeByLoadSet(issues[before]!, model, pos, neg, pf, nf);
    }
  }

  // ── BUG-001: Cross-pair subject conflict ────────────────────────────────────
  // If the SAME subject appears as a positive directive in one pair (e.g. "prefer
  // default exports") and as a negative directive in a DIFFERENT pair (e.g. "never
  // use default exports"), that is still a conflict — just missed by the pair-index
  // filter above. Fire at warning/confidence 0.5 to stay conservative.

  // Build subject → { positives, negatives } maps across all directives
  const subjectPos = new Map<string, DirectiveMatch[]>();
  const subjectNeg = new Map<string, DirectiveMatch[]>();

  for (const d of directives) {
    if (d.polarity === 'positive') {
      if (!subjectPos.has(d.subject)) subjectPos.set(d.subject, []);
      subjectPos.get(d.subject)!.push(d);
    } else {
      if (!subjectNeg.has(d.subject)) subjectNeg.set(d.subject, []);
      subjectNeg.get(d.subject)!.push(d);
    }
  }

  for (const [subject, posList] of subjectPos) {
    const negList = subjectNeg.get(subject);
    if (!negList) continue;
    // BUG-010 below needs two words on both sides, and both sides carry this subject: a one-word
    // subject never fires, so its (possibly thousands of) pairs are not walked (pcic-1ik0.25).
    if (subject.split(' ').filter(Boolean).length < 2) continue;

    for (const pos of posList) {
      if (exhausted()) break;
      comparisons += negList.length;
      for (const neg of negList) {
        if (issues.length >= MAX_CONFLICT_FINDINGS) break;
        // Same pair is already handled — skip
        if (pos.pairIndex === neg.pairIndex) continue;
        // Same section — skip
        if (
          pos.section.filePath === neg.section.filePath &&
          pos.section.startLine === neg.section.startLine
        ) continue;

        // BUG-010: enforce ≥ 2-token requirement for cross-pair matches too
        {
          const posWords = pos.subject.split(' ').filter(Boolean).length;
          const negWords = neg.subject.split(' ').filter(Boolean).length;
          if (posWords < 2 || negWords < 2) continue;
        }
        // BUG-011: scoped negatives are complementary — skip cross-pair too
        if (scopedAgainst(neg, pos)) continue;
        // Two different commands that normalise alike (`npm run dev:authoring`, `npm run dev`).
        if (!sameSubject(pos, neg)) continue;
        if ((pos.described || neg.described) && !mirrored(pos.sentence, neg.sentence)) continue;
        if (apartScopes(pos, neg)) continue;

        markSentences(pos, neg);
        if (alreadyReported(pos.section, neg.section, -1, subject)) continue;
        // #371: these two sections were already reported on this subject by one pair above.
        if (alreadyReported(pos.section, neg.section, ANY_PAIR, subject)) continue;
        // Use -1 as pairIndex sentinel to distinguish cross-pair IDs from within-pair IDs
        const id = conflictId(
          sectionIdPath(pos.section),
          pos.section.startLine,
          sectionIdPath(neg.section),
          neg.section.startLine,
          -1,
          subject,
          knownIds,
        );
        if (reported.has(id)) continue;
        reported.add(id);
        markReported(pos.section, neg.section, -1, subject);

        const filePaths = Array.from(new Set([pos.section.filePath, neg.section.filePath]));

        const pf = fileByPath.get(pos.section.filePath);
        const nf = fileByPath.get(neg.section.filePath);
        const crossPair: PromptCiIssue = {
          id,
          severity: 'warning',
          category: 'conflict',
          title: `Possible conflicting instruction: ${displayOf(pos)}`,
          ...legacyFingerprint(
            `Possible conflicting instruction: ${displayOf(pos)}`,
            [pos.matchedLine, neg.matchedLine],
            `Possible conflicting instruction: ${subject}`,
            [pos.matchedLine, neg.matchedLine],
          ),
          summary: `These instructions may point in opposite directions on "${displayOf(pos)}".`,
          filePaths,
          locations: [
            { filePath: pos.section.filePath, startLine: pos.section.startLine, endLine: pos.section.endLine },
            { filePath: neg.section.filePath, startLine: neg.section.startLine, endLine: neg.section.endLine },
          ],
          evidence: [pos.matchedLine, neg.matchedLine],
          recommendation: 'Review these instructions together and consolidate into one clear directive.',
          confidence: 0.5,
        };
        issues.push(pf && nf ? scopeByLoadSet(crossPair, model, pos, neg, pf, nf) : crossPair);
      }
    }
  }

  // ── #443: a statement against its own negation in another file ──────────────
  // "Hotfixes are merged back to main." in one file and "Hotfixes are not merged back to main." in
  // another: neither side needs a directive word. Each key keeps one statement per file and
  // polarity, so the walk is bounded by the files that hold it.
  for (const group of statements.values()) {
    if (group.plain.size === 0 || group.negated.size === 0) continue;
    for (const pos of group.plain.values()) {
      if (exhausted()) break;
      comparisons += group.negated.size;
      for (const neg of group.negated.values()) {
        if (issues.length >= MAX_CONFLICT_FINDINGS) break;
        if (pos.section.filePath === neg.section.filePath) continue;
        if (apartScopes(pos, neg)) continue;
        if (matchedSentences.get(pos.sentence)?.has(neg.sentence)) continue;
        const id = conflictId(
          sectionIdPath(pos.section),
          pos.section.startLine,
          sectionIdPath(neg.section),
          neg.section.startLine,
          MIRROR_PAIR,
          neg.key,
          knownIds,
        );
        if (reported.has(id)) continue;
        reported.add(id);
        const line = (d: MirrorStatement) => d.section.startLine + d.sentence.startLine - 1;
        const endLine = (d: MirrorStatement) => d.section.startLine + d.sentence.endLine - 1;
        const mirror: PromptCiIssue = {
          id,
          severity: 'high',
          category: 'conflict',
          title: `Possible conflicting instruction: ${neg.display}`,
          summary:
            `These two statements read the same apart from a negation ("${neg.display}"), ` +
            'so one copy of a mirrored statement may have drifted.',
          filePaths: [pos.section.filePath, neg.section.filePath],
          locations: [
            { filePath: pos.section.filePath, startLine: line(pos), endLine: endLine(pos) },
            { filePath: neg.section.filePath, startLine: line(neg), endLine: endLine(neg) },
          ],
          evidence: [pos.text, neg.text],
          recommendation: 'Decide which statement is correct and make both files say it.',
          confidence: 0.8,
        };
        const pf = fileByPath.get(pos.section.filePath);
        const nf = fileByPath.get(neg.section.filePath);
        issues.push(pf && nf ? scopeByLoadSet(mirror, model, pos, neg, pf, nf) : mirror);
      }
    }
  }

  return issues.map(asHint);
}

// ── #443: mirrored statements ────────────────────────────────────────────────

/** The id sentinel of a mirror finding, as -1 is the cross-pair one's. */
const MIRROR_PAIR = -3;
/** Roles whose sentence makes a claim of its own (not a heading, table cell, example, question or pointer). */
const MIRROR_ROLES = new Set(['directive', 'conditional', 'description']);
/** A statement longer than this is a paragraph, not a rule that was copied and drifted. */
const MIRROR_MAX_CHARS = 300;
/** Words left once the negation is taken out; fewer ("Not required." / "Required.") say too little to compare. */
const MIRROR_MIN_WORDS = 4;
/** "It is not needed" / "It is needed": the subject is whatever the lines above were about, which two files need not share. */
const ANAPHORIC_RE = /^(?:it|they|this|that|these|those|he|she)\s+(?:is|are|was|were|do|does|did|must|should|shall|can|cannot|will|would|may|might|has|have)\b/i;
const MIRROR_WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’_./-]*/gu;

interface MirrorStatement {
  section: InstructionSection;
  sentence: RoledSentence;
  /** The statement with its negation taken out and each word reduced to its stem. */
  key: string;
  /** The sentence on one line, for evidence. */
  text: string;
  /** What the negation is about, as written; empty on the plain side. */
  display: string;
}

/** The statements that share one key: the first plain and the first negated one of each file. */
type MirrorGroup = { plain: Map<string, MirrorStatement>; negated: Map<string, MirrorStatement> };

/** "includes" / "include", "pushes" / "push", "applies" / "apply": the inflections a negation changes ("does not include"). */
function mirrorStem(word: string): string {
  const base = /ies$/.test(word) ? `${word.slice(0, -3)}y` : /[^s]s$/.test(word) ? word.slice(0, -1) : word;
  return base.replace(/e$/, '');
}

/**
 * A sentence with its negation taken out: "The export does not include rows" and "The export
 * includes rows" give one key. `negations` counts "not", "never" and "-n't"; the "do" a negation
 * leans on ("does not include") goes with it, and "always" is dropped, so "always includes" mirrors
 * "never includes". `after` is where the text after the negation starts.
 */
function bareStatement(text: string): { key: string; words: number; negations: number; after: number } {
  const kept: string[] = [];
  let negations = 0;
  let after = 0;
  MIRROR_WORD_RE.lastIndex = 0;
  for (let m = MIRROR_WORD_RE.exec(text); m; m = MIRROR_WORD_RE.exec(text)) {
    const word = m[0].toLowerCase().replace(/[.'’/-]+$/, '');
    const end = m.index + m[0].length;
    if (word === 'not' || word === 'never') {
      negations++;
      after = end;
      if (/^(?:do|doe|did)$/.test(kept[kept.length - 1] ?? '')) kept.pop();
      continue;
    }
    if (word === 'always') continue;
    const contracted = /^([a-z]+)n['’]t$/.exec(word);
    if (contracted || word === 'cannot') {
      negations++;
      after = end;
      const base = word === 'cannot' || contracted![1] === 'ca' ? 'can' : contracted![1] === 'wo' ? 'will' : contracted![1]!;
      if (!/^(?:do|does|did)$/.test(base)) kept.push(mirrorStem(base));
      continue;
    }
    kept.push(mirrorStem(word));
  }
  return { key: kept.join(' '), words: kept.length, negations, after };
}

/** Adds the statements of `section` that could be one side of a mirror to `groups`. */
function collectStatements(section: InstructionSection, roles: FileRoles, groups: Map<string, MirrorGroup>): void {
  for (const sentence of roles.sentences) {
    if (!MIRROR_ROLES.has(sentence.role) || sentence.text.length > MIRROR_MAX_CHARS) continue;
    const text = sentence.text.replace(/\s+/g, ' ').trim();
    if (ANAPHORIC_RE.test(text)) continue;
    const bare = bareStatement(text);
    if (bare.words < MIRROR_MIN_WORDS || bare.negations > 1) continue;
    let group = groups.get(bare.key);
    if (!group) groups.set(bare.key, (group = { plain: new Map(), negated: new Map() }));
    const side = bare.negations === 1 ? group.negated : group.plain;
    if (side.has(section.filePath)) continue;
    let display = '';
    if (bare.negations === 1) {
      const subject = normalizeSubject(extractSubjectWords(text, bare.after, 3, false));
      display = subject ? subjectAsWritten(text, bare.after, false, subject) : text.split(' ').slice(0, 4).join(' ');
    }
    side.set(section.filePath, { section, sentence, key: bare.key, text, display });
  }
}

// ── BUG-002: Version conflict detector ───────────────────────────────────────

/**
 * Patterns to extract framework+version declarations from instruction file text.
 * Each entry captures the major-version string from a prose reference.
 * normalise() reduces the raw capture to a comparable form (usually major version).
 */
interface VersionExtractPattern {
  re: RegExp;
  name: string;
  /** Normalise the raw captured version string for comparison (e.g. "8.0" → "8"). */
  normalize: (raw: string) => string;
}

const VERSION_EXTRACT_PATTERNS: VersionExtractPattern[] = [
  {
    // BUG-002: No leading \b — ".NET" is often preceded by "(" or "—" which are
    // non-word chars, so \b\. would fail to match (.NET 8) or — .NET 8.
    re: /\.NET\s+v?(\d+)(?:\.\d+)*/gi,
    name: '.NET',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /ASP\.NET\s+Core\s+v?(\d+)/gi,
    name: 'ASP.NET Core',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bNode(?:\.?js)?\s+v?(\d+)/gi,
    name: 'Node.js',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bReact\s+v?(\d+)/gi,
    name: 'React',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bNext\.?js\s+v?(\d+)/gi,
    name: 'Next.js',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bPython\s+v?(\d+\.\d+|\d+)/gi,
    name: 'Python',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bGo\s+v?(\d+\.\d+)/gi,
    name: 'Go',
    normalize: (v) => v,  // keep major.minor for Go (1.17 vs 1.18 is significant)
  },
  {
    re: /\bUnity\s+v?(20\d{2}\.\d+|\d+)/gi,
    name: 'Unity',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bMirror(?:\s+Networking)?\s+v?(\d{2,4}(?:\.\d+)?)/gi,
    name: 'Mirror',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bTypeScript\s+v?(\d+)/gi,
    name: 'TypeScript',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bDjango\s+v?(\d+)/gi,
    name: 'Django',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bRails?\s+v?(\d+)/gi,
    name: 'Rails',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bLaravel\s+v?(\d+)/gi,
    name: 'Laravel',
    normalize: (v) => v.split('.')[0]!,
  },
  // BUG-005: Rust ecosystem — edition (2018/2021/2024) and popular async crates
  {
    // "Rust 2024 edition" / "Rust (2024 edition, MSRV 1.82)" / "edition = '2021'"
    // The \(? handles the parenthesised form: "Rust (2024 edition, ...)"
    re: /\bRust\s*\(?\s*v?(20\d{2})\s+edition\b/gi,
    name: 'Rust edition',
    normalize: (v) => v,  // keep full year — 2018 vs 2024 is significant
  },
  {
    re: /\bedition\s*=\s*["']?(20\d{2})["']?/gi,
    name: 'Rust edition',
    normalize: (v) => v,
  },
  {
    // tokio 0.2 vs tokio 1.x — major API break between 0.x and 1.x
    // The `? handles backtick-quoted crate names: `tokio` 1.x
    re: /\btokio`?\s+v?(\d+(?:\.\d+)?)/gi,
    name: 'tokio',
    normalize: (v) => {
      const [major, minor] = v.split('.');
      // For 0.x crates, major.minor is significant (0.2 vs 0.3 broke things)
      return major === '0' && minor ? `0.${minor}` : (major ?? v);
    },
  },
  {
    // axum 0.5 vs axum 0.7 — significant API differences even within 0.x
    // The `? handles backtick-quoted crate names: `axum` 0.7
    re: /\baxum`?\s+v?(\d+(?:\.\d+)?)/gi,
    name: 'axum',
    normalize: (v) => {
      const [major, minor] = v.split('.');
      return major === '0' && minor ? `0.${minor}` : (major ?? v);
    },
  },
  // BUG-005: Rust MSRV — "MSRV 1.82" / "minimum supported rust version 1.70"
  {
    re: /\b(?:MSRV|minimum\s+supported\s+rust\s+version)\s+v?(\d+\.\d+)/gi,
    name: 'Rust MSRV',
    normalize: (v) => v,  // keep full semver — 1.70 vs 1.82 is meaningful
  },
  // BUG-005: Elixir / Phoenix ecosystem
  {
    re: /\bPhoenix\s+v?(\d+(?:\.\d+)?)/gi,
    name: 'Phoenix',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bElixir\s+v?(\d+(?:\.\d+)?)/gi,
    name: 'Elixir',
    normalize: (v) => v.split('.')[0]!,
  },
  // BUG-005: JVM ecosystem
  {
    re: /\bSpring\s+Boot\s+v?(\d+)/gi,
    name: 'Spring Boot',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bJava\s+v?(\d+)/gi,
    name: 'Java',
    normalize: (v) => v.split('.')[0]!,
  },
  {
    re: /\bKotlin\s+v?(\d+)/gi,
    name: 'Kotlin',
    normalize: (v) => v.split('.')[0]!,
  },
];

/**
 * Determine whether the match at `index` in `content` is preceded by a negation
 * word or a historical-context phrase within ~50 characters.
 *
 * Exclusions:
 *   - "not .NET 8"           — explicit negation
 *   - "deprecated in Go 1.16" — historical deprecation note, not a version requirement
 *   - "removed in Go 1.16"    — same
 *   - "introduced in Go 1.16" — same
 *   - "added in Go 1.16"      — same
 *   - "built into Node 24"    — same (#380); see isReleaseFact
 *   - "do not use Django 4"   — a prohibition (#443)
 *   - "migrated from Django 4" — where the project came from (#443); see isMigrationSource
 *
 * BUG-009 fix: extend the window to 50 chars and add historical-context patterns.
 */
function isPrecededByNegation(content: string, index: number): boolean {
  const preceding = content.slice(Math.max(0, index - 50), index).toLowerCase();
  return (
    /\bnot\s+$|\bnot\s*\($|\(not\s/.test(preceding)
    || preceding.trimEnd().endsWith('not')
    // #443: a version under a prohibition ("Do not use Django 4 APIs", "never target Node 16") is
    // one the project rules out, not one it targets; at most two words between the two
    || /(?:\b(?:not|never|avoid)|n['’]t)\s+(?:[a-z-]{1,20}\s+){0,2}$/.test(preceding)
    // BUG-009: historical version anchors — "deprecated in X 1.16" is a fact, not a target
    || isReleaseFact(content, index)
    // #443: "Migrated from Django 4 last year" is where the project came from, not what it targets
    || isMigrationSource(content, index)
  );
}

/**
 * Whether the match spanning `index`..`end` states a minimum rather than a version: "Node.js 22 or
 * newer", "Node 18+", "at least Java 17", "Python 3.10 and up". A floor is met by any later version, so
 * "Node.js 22 or newer" in one file and "Node 24" in another agree.
 */
function isVersionFloor(content: string, index: number, end: number): boolean {
  const after = content.slice(end, end + 30);
  const before = content.slice(Math.max(0, index - 30), index);
  return (
    // The rest of the version may follow the captured part ("20.9+", "22.x or newer"); a "+" only touching
    // it, since "React 18 + TypeScript 5" lists a stack.
    /^(?:\.\d+)*(?:\.x)?(?:\+|\s+or\s+(?:newer|later|higher|above|greater)\b|\s+and\s+(?:up|above|newer|later|higher)\b)/i.test(after)
    || /(?:>=|≥|\bat\s+least|\bminimum(?:\s+of)?|\bmin\.?)\s*$/i.test(before)
  );
}

/** Numeric order of two normalized versions ("22" < "24", "1.70" < "1.82"), segment by segment. */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

interface VersionDeclaration {
  /** 1-based line of the first mention in the file. */
  line: number;
  floor: boolean;
}

/**
 * Extract {frameworkName → normalizedVersion → declaration} from a single file's content. A version both
 * pinned and stated as a floor in one file counts as pinned. `content` keeps the file's line count
 * (`blankCodeBlockLines`), so each declaration carries the line it was read from.
 */
function extractVersionDeclarations(content: string): Map<string, Map<string, VersionDeclaration>> {
  const result = new Map<string, Map<string, VersionDeclaration>>();
  // Offsets where each line starts, so a match's line is a binary search, not a rescan (hostile input).
  const lineStarts = [0];
  for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const lineOf = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  for (const { re, name, normalize } of VERSION_EXTRACT_PATTERNS) {
    const cloned = new RegExp(re.source, re.flags);
    let m: RegExpExecArray | null;
    while ((m = cloned.exec(content)) !== null) {
      if (isPrecededByNegation(content, m.index)) continue;
      if (!numberInSamePhrase(content, m)) continue;
      const version = normalize(m[1]!);
      const floor = isVersionFloor(content, m.index, m.index + m[0].length);
      if (!result.has(name)) result.set(name, new Map());
      const seen = result.get(name)!;
      const prior = seen.get(version);
      if (!prior) {
        seen.set(version, { line: lineOf(m.index), floor });
      } else if (prior.floor && !floor) {
        prior.floor = false;
      }
    }
  }

  return result;
}


function versionConflictId(framework: string, versions: string[]): string {
  const raw = `version-conflict:${framework}:${[...versions].sort().join('|')}`;
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12);
  return `version-conflict-${hash}`;
}

/**
 * Detect when different instruction files specify conflicting major versions of
 * the same framework or runtime (e.g. CLAUDE.md says ".NET 8", AGENTS.md says ".NET 6").
 *
 * Only fires when at least two files carry DIFFERENT positively-stated versions for
 * the same framework — negation references ("not .NET 8") are excluded.
 *
 * Confidence 0.75 → severity "high".
 */
export function detectVersionConflicts(files: InstructionFile[], model: LoadModel = buildLoadModel(files)): PromptCiIssue[] {
  if (files.length < 2) return [];

  // Per-file maps: filePath → (frameworkName → version → declaration). Code blocks are blanked, not
  // removed, so a declaration's line is the file's own.
  const perFile = files.map((f) => ({
    file: f,
    versions: extractVersionDeclarations(blankCodeBlockLines(f.content)),
  }));

  // Aggregate: frameworkName → Map<version → { files, lines, floor in every file }>
  type Seen = { files: string[]; lines: Map<string, number>; floorOnly: boolean };
  const aggregate = new Map<string, Map<string, Seen>>();
  for (const { file, versions } of perFile) {
    for (const [framework, declarations] of versions) {
      if (!aggregate.has(framework)) aggregate.set(framework, new Map());
      const seenByVersion = aggregate.get(framework)!;
      for (const [v, { line, floor }] of declarations) {
        if (!seenByVersion.has(v)) seenByVersion.set(v, { files: [], lines: new Map(), floorOnly: true });
        const seen = seenByVersion.get(v)!;
        seen.files.push(file.path);
        seen.lines.set(file.path, line);
        if (!floor) seen.floorOnly = false;
      }
    }
  }

  const issues: PromptCiIssue[] = [];
  const import_path = (p: string) => p.split(/[\\/]/).pop() ?? p;

  for (const [framework, seenByVersion] of aggregate) {
    // A floor ("Node.js 22 or newer") disagrees only with a version pinned below it; one every pinned
    // version meets is no conflict, and is left out of the finding.
    const pinned = [...seenByVersion].filter(([, s]) => !s.floorOnly).map(([v]) => v);
    const verMap = new Map<string, string[]>();
    for (const [v, s] of seenByVersion) {
      if (!s.floorOnly || pinned.some((p) => compareVersions(p, v) < 0)) verMap.set(v, s.files);
    }
    if (verMap.size <= 1) continue; // all files agree (or only one version found)

    const allVersions = [...verMap.keys()];
    const allFilePaths = [...new Set([...verMap.values()].flat())];

    // Only flag when the conflict spans at least two different files
    const filesPerVersion = allVersions.map((v) => verMap.get(v)!);
    const allSameFile = filesPerVersion.every((fps) =>
      fps.every((fp) => fp === allFilePaths[0]),
    );
    if (allSameFile) continue;

    const id = versionConflictId(framework, allVersions);
    const fileByPathV = new Map(files.map((f) => [f.path, f] as const));
    // #270: the conflict is one an agent sees only when it loads two files that
    // name different versions together (or one file names both).
    const seenTogether = allVersions.some((v, i) =>
      allVersions.slice(i + 1).some((w) =>
        verMap.get(v)!.some((pa) =>
          verMap.get(w)!.some((pb) => {
            const fa = fileByPathV.get(pa);
            const fb = fileByPathV.get(pb);
            return fa !== undefined && fb !== undefined && coLoaded(model, fa, fb);
          }),
        ),
      ),
    );
    const involved = allFilePaths.map((fp) => fileByPathV.get(fp)).filter((f): f is InstructionFile => f !== undefined);
    // A scoped rule may name its own version on purpose (a legacy package's runtime).
    const scopedNote = involved.some((f) => ruleActivation(f) === 'scoped')
      ? ' One of these files is a rule loaded only for some files or modes; if it names a different version on purpose ' +
        'for that part of the repository, say so in it rather than removing it.'
      : '';

    const evidence = allVersions.map(
      (v) => `${framework} ${v} referenced in: ${verMap.get(v)!.map(import_path).join(', ')}`,
    );

    const versionIssue: PromptCiIssue = {
      id,
      severity: 'high',
      category: 'conflict',
      title: `Version conflict: ${framework} (${allVersions.join(' vs ')})`,
      summary:
        `Different instruction files specify different versions of ${framework}: ` +
        `${allVersions.join(' vs ')}.`,
      filePaths: allFilePaths,
      // Each file at its first conflicting mention, so a fix can find the line without the evidence.
      locations: allFilePaths.map((fp) => {
        const line = Math.min(...allVersions.map((v) => seenByVersion.get(v)!.lines.get(fp) ?? Infinity));
        return Number.isFinite(line) ? { filePath: fp, startLine: line, endLine: line } : { filePath: fp };
      }),
      evidence,
      recommendation:
        `Ensure all instruction files agree on which version of ${framework} this project targets. ` +
        `Remove or update whichever reference is out of date.${scopedNote}`,
      confidence: 0.75,
    };
    // #443: graded on the labelled train sets, no version conflict was ever judged right (0 of 3),
    // so it is a hint like a directive conflict: warning at most, and unscored.
    issues.push(asHint(seenTogether ? versionIssue : demoteIfApart(versionIssue, model, involved, true)));
  }

  return issues;
}

// ── BUG-B1/B2/B3/B5/B6: Competing-technology conflict detector ───────────────

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const COMPETING_TERM_ALIASES: Record<string, string[]> = {
  'kebab-case': ['kebab-case', 'kebab case', 'kebabcase'],
  camelcase: ['camelcase', 'camel case', 'camel-case'],
  pascalcase: ['pascalcase', 'pascal case', 'pascal-case'],
};

function competingTermRegex(term: string): RegExp {
  const key = term.toLowerCase();
  const aliases = Object.hasOwn(COMPETING_TERM_ALIASES, key) ? COMPETING_TERM_ALIASES[key]! : [term];
  return new RegExp(`\\b(?:${aliases.map(escapeRegex).join('|')})\\b`, 'i');
}

interface CompetingPairDef {
  termA: string;
  termB: string;
  dimension: string;
}

/**
 * Mutually-exclusive technology/pattern pairs. When different instruction files
 * recommend competing choices for the same dimension, agents cannot resolve the
 * contradiction on their own.
 *
 * BUG-B1: naming conventions
 * BUG-B2: ORM / data-access / state-management / package manager
 * BUG-B5: export style
 * BUG-B6: Unity async patterns
 */
const COMPETING_PAIRS: readonly CompetingPairDef[] = COMPETING_TECHNOLOGIES_TABLE.entries;

/**
 * #412: how a file mentions a competing term, read sentence by sentence through the sentence-role
 * layer. A mention counts only in a sentence that makes a claim (not a heading, table cell, example,
 * reference or prohibition) and only outside code spans, quotations and link text: "`--kebab-case`
 * flag", "the `PascalCase` story title" and "do not use Redux" name the term without choosing it.
 * 'rule' when one such sentence is a rule (directive or conditional), else 'mention', else null.
 * For a file-naming pair the sentence must be about files: "kebab-case files" and "PascalCase
 * classes" are compatible conventions for different things.
 */
function termUse(file: InstructionFile, termRe: RegExp, aboutFiles: boolean): 'rule' | 'mention' | null {
  if (!termRe.test(file.content)) return null;
  const roles = sentenceRoles(file.content);
  const blocks = roles.layer.blocks;
  let found: 'mention' | null = null;
  // "## Zustand" over "Use this for all client state.": the heading names what the first sentence
  // under it chooses.
  let heading: RoledSentence | null = null;
  // "Use these libraries:" over "- Zustand": each list item completes the rule.
  let listLead = false;
  for (const s of roles.sentences) {
    const block = blocks[s.block]!;
    if (block.kind !== 'list-item') listLead = false;
    if (s.role === 'heading') {
      heading = termRe.test(s.text) && termOutsideSpans(s, termRe) ? s : null;
      continue;
    }
    const fromHeading = heading;
    heading = null;
    const inList = listLead && block.kind === 'list-item';
    if (block.kind === 'paragraph' && isRule(s) && s.directive?.polarity !== 'dont' && /:\s*$/.test(s.text)) listLead = true;
    if (COMPETING_NO_CLAIM_ROLES.has(s.role)) continue;
    // "Never use Redux; use Zustand": the prohibition's own clause names the term without choosing
    // it, the clause after it chooses.
    const from = s.directive?.polarity === 'dont' ? positiveClauseStart(s.text) : 0;
    if (from < 0) continue;
    const named = termOutsideSpans(s, termRe, from);
    if (!named && !fromHeading) continue;
    if (aboutFiles && !FILE_NAMING_RE.test(s.text) && !(fromHeading && FILE_NAMING_RE.test(fromHeading.text))) continue;
    if (isRule(s) || (named && inList)) return 'rule';
    if (named) found = 'mention';
  }
  return found;
}

/** Where the clause after a prohibition starts ("; use …", ", but use …", "instead, …"), or -1. */
function positiveClauseStart(text: string): number {
  const m = /;\s*|,?\s+(?:but|instead)\b,?\s*|,\s*(?=(?:use|prefer|choose|pick)\b)/i.exec(text);
  if (!m) return -1;
  const start = m.index + m[0].length;
  return /\b(?:not|never|don['’]?t|avoid|no)\b/i.test(text.slice(start)) ? -1 : start;
}

const COMPETING_NO_CLAIM_ROLES = new Set(['heading', 'table-cell', 'example', 'reference', 'question']);
const FILE_NAMING_RE = /\b(?:file\s*names?|filenames?|files?|director(?:y|ies)|folders?|file\s+paths?)\b/i;

/** Whether `termRe` matches `s.text` at or after `from`, outside its code spans, quotations and link text. */
function termOutsideSpans(s: RoledSentence, termRe: RegExp, from = 0): boolean {
  const re = new RegExp(termRe.source, 'gi');
  re.lastIndex = from;
  const spans = [...s.codeSpans, ...s.quoteSpans, ...s.linkSpans];
  for (let m = re.exec(s.text); m; m = re.exec(s.text)) {
    const start = m.index;
    const end = start + m[0].length;
    if (!spans.some(([a, b]) => start < b && a < end)) return true;
    if (m[0].length === 0) re.lastIndex++;
  }
  return false;
}

/**
 * Detect conflicts where different instruction files recommend mutually-exclusive
 * technologies or conventions for the same dimension.
 *
 * Fires only when at least one mention is in a directive context (use/prefer/must/…)
 * to avoid false-positives on casual mentions.
 *
 * Confidence: 0.6 (warning).
 */
export function detectCompetingTechConflicts(
  files: InstructionFile[],
  model: LoadModel = buildLoadModel(files),
  /** #464: entries this scan adds to the competing-technologies table (`dataTables` config key), already validated. */
  extraPairs: readonly CompetingTechnologyEntry[] = [],
): PromptCiIssue[] {
  if (files.length < 2) return [];

  const issues: PromptCiIssue[] = [];
  const reported = new Set<string>();
  // The built-in pairs, then this scan's added ones. With nothing added, the built-in list itself.
  const pairs = extraPairs.length === 0 ? COMPETING_PAIRS : [...COMPETING_PAIRS, ...extraPairs];
  const userAdded = new Set<CompetingPairDef>(extraPairs);

  for (const pair of pairs) {
    const reA = competingTermRegex(pair.termA);
    const reB = competingTermRegex(pair.termB);
    const aboutFiles = pair.dimension === 'file naming convention';

    const usesA = new Map(files.map((f) => [f, termUse(f, reA, aboutFiles)] as const));
    const usesB = new Map(files.map((f) => [f, termUse(f, reB, aboutFiles)] as const));
    const filesWithA = files.filter((f) => usesA.get(f) !== null);
    const filesWithB = files.filter((f) => usesB.get(f) !== null);

    if (filesWithA.length === 0 || filesWithB.length === 0) continue;

    // Only flag when the terms appear in DIFFERENT files — same-file coexistence is
    // likely an explicit comparison or migration note, not a real conflict.
    const pathsA = new Set(filesWithA.map((f) => f.path));
    const pathsB = new Set(filesWithB.map((f) => f.path));
    const fullyOverlapping =
      [...pathsA].every((p) => pathsB.has(p)) && [...pathsB].every((p) => pathsA.has(p));
    if (fullyOverlapping) continue;

    // At least one mention must be in a directive context to reduce noise.
    const hasDirectiveA = filesWithA.some((f) => usesA.get(f) === 'rule');
    const hasDirectiveB = filesWithB.some((f) => usesB.get(f) === 'rule');
    if (!hasDirectiveA && !hasDirectiveB) continue;

    const pairKey = [pair.termA.toLowerCase(), pair.termB.toLowerCase()].sort().join('|');
    if (reported.has(pairKey)) continue;
    reported.add(pairKey);

    const allFilePaths = [...new Set([...filesWithA, ...filesWithB].map((f) => f.path))];
    const id = `competing-tech-${crypto.createHash('sha1').update(pairKey).digest('hex').slice(0, 12)}`;

    // #270: an agent sees the clash only when it loads a file naming one choice
    // together with a different file naming the other.
    const seenTogether = filesWithA.some((fa) => filesWithB.some((fb) => fa !== fb && coLoaded(model, fa, fb)));
    const techIssue: PromptCiIssue = {
      id,
      severity: 'warning',
      category: 'conflict',
      title: `Possible ${pair.dimension} conflict: "${pair.termA}" vs "${pair.termB}"`,
      summary:
        `Different instruction files reference ` +
        `competing ${pair.dimension} choices: "${pair.termA}" and "${pair.termB}".`,
      filePaths: allFilePaths,
      locations: allFilePaths.map((fp) => ({ filePath: fp })),
      evidence: [
        `"${pair.termA}" referenced in: ${filesWithA.map((f) => path.basename(f.path)).join(', ')}`,
        `"${pair.termB}" referenced in: ${filesWithB.map((f) => path.basename(f.path)).join(', ')}`,
        ...(userAdded.has(pair) ? [`The pair "${pair.termA}" and "${pair.termB}" is ${userTableSource('competing-technologies')}`] : []),
      ],
      recommendation:
        `Review both instruction files and decide which ${pair.dimension} is canonical. ` +
        `Remove or update whichever reference contradicts the team's actual choice.`,
      confidence: 0.6,
    };
    issues.push(seenTogether ? techIssue : demoteIfApart(techIssue, model, [...new Set([...filesWithA, ...filesWithB])], true));
  }

  return issues;
}
