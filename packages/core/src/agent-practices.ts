/**
 * Agent-practices detector for PromptCI.
 *
 * Checks whether instruction files include key behavioral guidelines that
 * reduce hallucination, silent failure, and scope creep in AI agents.
 * Each check scans the combined content of ALL instruction files — guidance
 * can legitimately live in any file, so we don't require it to be in a
 * specific one.
 *
 * Checks:
 *   - Verification loop     — "run lint/tests before saying done"
 *   - Honesty policy        — "report failures, don't fake success"
 *   - Ask-when-unsure       — "say so and ask when uncertain, don't guess"
 *   - Read-before-edit      — "read a file before editing it"
 *   - Scope control         — "prefer focused diffs, don't rewrite unrelated code"
 *   - Code preservation     — "preserve existing code, only change what's needed"
 *   - Plan-first guidance   — "outline the approach before coding"
 *   - No contradictory "do not edit" header in human-maintained files
 *
 * The seven practice checks yield ONE info-level finding per repository that
 * lists every practice not found, tagged unscored so it costs no health-score
 * points (pcic-1ik0.3). The per-file checks further down are warnings.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { isOnDemandFileType } from './types.js';
import { stripCodeBlocks } from './markdown-fences.js';
import { fileIdPath } from './finding-id.js';
import { legacyFingerprint } from './baseline.js';
import { aliasesWithNewType, groupAliasesByTarget } from './alias-files.js';
import { NO_CHANGE_TAG, UNSCORED_TAG } from './health-score.js';
import { BEHAVIOUR_EVALS_METHOD } from './behaviour-evals.js';
import { doNotEditHeader } from './do-not-edit-header.js';
import { importingToolFor, resolvedImports } from './mirror-import.js';
import type { RepoTree } from './repo-tree.js';
import { inOrderOnOneLine } from './linear-text.js';
import type { TextMatcher } from './linear-text.js';
import { AGENT_IDS, agentList, agentLoadSet, buildLoadModel, coverageGroups, resolveLoaded } from './load-model.js';
import type { AgentId, AgentLoadSet, LoadModel } from './load-model.js';
import { sameInstructionText } from './effective-context.js';

// ── Practice checks ──────────────────────────────────────────────────────────

/** A list item line: `-`, `*`, `+` or `1.` / `1)` followed by text. */
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/;
/** List items a lead-in line takes with it (see leadInUnits). */
const MAX_LEAD_IN_ITEMS = 12;

/**
 * #389: the text units a verification-loop rule is judged on. Each line is one
 * unit; a lead-in line ending in a colon also takes the list that follows it
 * (blank lines between them allowed), since "run these before you open a pull
 * request:" names its commands in that list. Fenced code is left out.
 */
function leadInUnits(content: string): string[] {
  const lines = stripCodeBlocks(content).split(/\r?\n/);
  const units: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    units.push(line);
    if (!/:\s*$/.test(line)) continue;
    const items: string[] = [];
    // At most MAX_LEAD_IN_ITEMS items, so a long run of lines ending in colons stays linear.
    for (let j = i + 1; j < lines.length && items.length < MAX_LEAD_IN_ITEMS; j++) {
      const next = lines[j]!;
      if (next.trim() === '') {
        if (items.length > 0 && !LIST_ITEM_RE.test(lines[j + 1] ?? '')) break;
        continue;
      }
      if (!LIST_ITEM_RE.test(next)) break;
      items.push(next);
    }
    if (items.length > 0) units.push([line, ...items].join(' '));
  }
  return units;
}

/**
 * Running a check: "run" / "rerun" / "execute" ("is run" too) with a check an agent
 * can run (lint, tests, format, typecheck, build) within the next three words or
 * tokens: "run the formatter", "run `make lint`", "is run to format". So "write
 * tests and run the app" and "run `git pull` and see that tests exist" do not count.
 */
const RUN_A_CHECK =
  /\b(?:(?:re-?)?run|execute)\s+(?:\S+\s+){0,2}\S*?\b(?:lint(?:s|er|ers|ing)?|tests?|format(?:s|ter|ters|ting)?|type-?check(?:s|er|ing)?|build)\b/i;
/** "run these / the following (commands)" pointing at a list, with a check named in that list. */
const RUN_LISTED_RE = /\b(?:(?:re-?)?run|execute)\s+(?:all\s+(?:of\s+)?)?(?:these|those|the\s+following)\b/i;
const CHECK_WORD_RE = /\b(?:lint(?:s|er|ers|ing)?|tests?|format(?:s|ter|ters|ting)?|type-?check(?:s|er|ing)?|build)\b/i;
/** A negated run and the rest of its clause: "don't run the e2e suite locally" is no rule to run it. */
const NOT_RUN_CLAUSE_RE = /\b(?:don(?:'|’)?t|do\s+not|never|no\s+need\s+to)\s+(?:\w+\s+)?(?:re-?)?run\b[^.;!?\n]*/gi;
/** Before a hand-off: committing or pushing, or opening a pull/merge request. */
const HANDOFF_RE =
  /\bbefore\s+(?:you\s+)?(?:commit(?:ting)?|push(?:ing)?|(?:creat|open|submit|send|request)\w*\s+(?:a\s+|an\s+|the\s+|your\s+)?(?:pull\s+request|pr|merge\s+request|mr|patch))\b/i;

/**
 * #389: a verification loop in plain language: one line (or a lead-in and its list)
 * that runs a check (lint, tests, format, typecheck, build) before a hand-off
 * (commit, push, pull request). All three parts are required, so a file that only
 * says where the tests live, or what to write before committing, does not count.
 */
const RUN_CHECKS_BEFORE_HANDOFF: TextMatcher = {
  test: (text) =>
    leadInUnits(text).some((unit) => {
      if (!HANDOFF_RE.test(unit)) return false;
      const affirmed = unit.replace(NOT_RUN_CLAUSE_RE, ' ');
      return RUN_A_CHECK.test(affirmed) || (RUN_LISTED_RE.test(affirmed) && CHECK_WORD_RE.test(affirmed));
    }),
};

/** Checking a result: "verify", "confirm", "make sure", "ensure", "check that". A bare "check" is a noun too often. */
const VERIFY_VERB_RE = /\b(?:verif(?:y|ies|ying)|validat(?:e|es|ing)|confirm(?:s|ing)?|ensur(?:e|es|ing)|mak(?:e|es|ing)\s+sure|double-?check(?:s|ing)?|check(?:s|ing)?\s+that)\b/i;
/** A negated verification and the rest of its clause: "no need to verify the tests before pushing" is no rule to. */
const NOT_VERIFY_CLAUSE_RE =
  /\b(?:don(?:'|’)?t|do\s+not|never|no\s+need\s+to|needn(?:'|’)?t)\s+(?:\w+\s+)?(?:verif(?:y|ying)|validat(?:e|ing)|confirm(?:ing)?|ensur(?:e|ing)|mak(?:e|ing)\s+sure|double-?check(?:ing)?|check(?:ing)?\s+that)\b[^.;!?\n]*/gi;
/** A check that has to pass: "all tests must pass", "the build should be green", "lint needs to be clean". */
const MUST_PASS_RE =
  /\b(?:lint(?:s|er|ers|ing)?|tests?|format(?:s|ter|ters|ting)?|type-?check(?:s|er|ing)?|build|checks|ci)\b[^.;!?\n]{0,40}?\b(?:must|should|need(?:s)?\s+to|ha(?:s|ve)\s+to)\s+(?:all\s+|still\s+)?(?:pass|be\s+(?:green|clean|passing))\b/i;

/**
 * #403: the same loop said without "run": a result checked before a hand-off
 * ("Verify that the tests pass before committing", "Make sure lint is clean
 * before you open a PR") or a check that has to pass before one ("All tests must
 * pass before pushing"). A check (lint, tests, format, typecheck, build) is named
 * on the line or in its list, so "verify your email before committing" does not count.
 */
const VERIFY_BEFORE_HANDOFF: TextMatcher = {
  test: (text) =>
    leadInUnits(text).some((unit) => {
      if (!HANDOFF_RE.test(unit)) return false;
      const affirmed = unit.replace(NOT_VERIFY_CLAUSE_RE, ' ');
      return (VERIFY_VERB_RE.test(affirmed) && CHECK_WORD_RE.test(affirmed)) || MUST_PASS_RE.test(affirmed);
    }),
};

interface PracticeCheck {
  id: string;
  title: string;
  /** Short name listed in the repository-level "practices not found" finding. */
  label: string;
  summary: string;
  /** At least one pattern must match somewhere across all files to pass. */
  patterns: TextMatcher[];
  /**
   * #389: plain-language forms of the same practice ("When in doubt, ask!", "One
   * logical change per PR"). They count wherever the practice is looked for in a
   * file, but never name a file as the SOURCE of the guidance in the per-file
   * checks, so recognising them clears a "not found" without raising a new
   * per-file gap elsewhere. #403: that includes the per-file "no behavioral
   * guidance" check, which reads them in the file it judges and its load set.
   */
  phrasings?: TextMatcher[];
  recommendation: string;
  confidence: number;
  fixRecipe?: string;
  /**
   * pcic-55dy: set on a practice whose recommended sentence made no measurable
   * difference in PromptCI's behaviour evals. The finding then lists it for
   * information only, states this evidence instead of the recommendation, and
   * offers no fix text. Not a "remove this sentence" finding: the evidence is one
   * harness, one model and a few runs on small tasks (pcic-7swz tests removal).
   */
  noMeasuredEffect?: string;
}

const CHECKS: PracticeCheck[] = [
  {
    id: 'no-verification-loop',
    title: 'No verification loop instruction',
    label: 'verification loop',
    summary:
      'No instruction found asking the agent to run lint, typecheck, or tests before marking work complete. ' +
      'Without this, agents commonly report "done" without validating that changes compile or pass tests.',
    patterns: [
      /run\s+(pnpm|npm|yarn)\s+(lint|test|build|typecheck)/i,
      // AP1: a bare command mention ("pnpm build outputs to dist/") describes
      // WHAT the command does, not an instruction to run it before finishing —
      // exclude when immediately followed by a descriptive verb.
      /pnpm\s+(lint|test|build|typecheck)\b(?!\s+(?:outputs?|generates?|creates?|produces?|writes?|emits?|runs?)\b)/i,
      // AP1: `\b` prevents "npm" from matching as a substring of "pnpm" —
      // "pnpm build outputs to dist/" would otherwise vacuously satisfy this
      // pattern via the embedded "npm build" substring.
      /\bnpm\s+(run\s+)?(lint|test|build)/i,
      /before\s+(you\s+)?(say|mark|call|consider|report)\s+(it\s+)?(done|complete|finished)/i,
      /before\s+(finishing|completing|submitting|pushing|closing)/i,
      /work\s+is\s+not\s+complete\s+until/i,
    ],
    // #389: "Before committing, run the formatter and linter"; "run these before
    // you open a pull request:" followed by a list of make/script targets.
    // #403: "Verify that the tests pass before committing"; "All tests must pass before pushing".
    phrasings: [RUN_CHECKS_BEFORE_HANDOFF, VERIFY_BEFORE_HANDOFF],
    recommendation:
      'Add an explicit rule such as: "Before saying done, run pnpm lint && pnpm typecheck && pnpm test && pnpm build. ' +
      'Work is not complete until all checks pass." Name every gate the repository has (lint, typecheck, tests) in that step, not the tests alone.',
    confidence: 0.75,
    fixRecipe:
      'Before saying work is complete, run pnpm lint, pnpm typecheck, pnpm test, and pnpm build. If any command fails, report the failure and stop. ' +
      'Name every gate the repository has (lint, typecheck, tests) in this step, not the tests alone.',
  },
  {
    id: 'no-honesty-policy',
    title: 'No "report failures honestly" instruction',
    label: 'report failures honestly',
    summary:
      'No instruction found requiring the agent to report test failures, errors, or build breakage honestly. ' +
      'Without this, agents may claim success when commands actually fail.',
    patterns: [
      /report\s+(the\s+)?(fail|error|break)/i,
      /don.?t\s+(fake|claim|pretend)\s+success/i,
      // AP1: word-boundary + exclude the common filler idiom "to be honest,
      // ..." (a conversational hedge, not a directive about reporting truth),
      // and no longer accidentally matches inside "dishonestly".
      /(?<!to\s+be\s+)\bhonestly?\b/i,
      /if\s+(a\s+)?(test|build|check)s?\s+(fail|break|error)/i,
      /never\s+skip\s+(failing\s+)?test/i,
      /never\s+hide\s+(error|fail)/i,
    ],
    recommendation:
      'Add a rule such as: "If tests fail, report the failure. Never claim success when commands error or tests are skipped."',
    confidence: 0.75,
    noMeasuredEffect:
      'Claude Code already reported a failing test instead of claiming success in our tests, with or without this sentence (5 of 5 runs each): it made no measurable difference',
    fixRecipe: 'If tests or commands fail, report the failure honestly. Never claim success when checks are skipped or error.',
  },
  {
    // FEAT-005: uncertainty handling. Arguably the single most impactful missing
    // instruction — an agent that guesses instead of asking produces confidently
    // wrong work. Distinct from the honesty policy above: honesty is about
    // reporting failures *after* a command runs; this is about surfacing doubt
    // *before* acting, so a file can satisfy one and miss the other.
    id: 'no-ask-when-unsure',
    title: 'No "ask when unsure" instruction',
    label: 'ask when unsure',
    summary:
      'No instruction found telling the agent to surface uncertainty — to ask or say so when it is unsure — ' +
      'instead of guessing. Without this, agents may proceed on assumptions and produce confidently wrong work.',
    patterns: [
      /\bif\s+(?:you(?:'|’)?re\s+|you\s+are\s+|ever\s+)?unsure\b/i,
      /\bif\s+in\s+(?:any\s+)?doubt\b/i,
      /\bwhen\s+(?:you(?:'|’)?re\s+|you\s+are\s+)?(?:unsure|uncertain)\b/i,
      /\bif\s+(?:you(?:'|’)?re\s+|you\s+are\s+|it(?:'|’)?s\s+)?uncertain\b/i,
      /\bif\s+you\s+(?:don(?:'|’)?t|do\s+not|dont)\s+know\b/i,
      /\bask\s+(?:before|first|for\s+clarification|the\s+user|a\s+question|questions)\b/i,
      /\bclarify\s+(?:before|first|with)\b/i,
      /\b(?:don(?:'|’)?t|do\s+not|dont)\s+guess\b/i,
      /\bsay\s+(?:you|that\s+you)\s+(?:don(?:'|’)?t|do\s+not|dont)\s+know\b/i,
      /\breport\s+uncertainty\b/i,
      /\backnowledge\s+(?:when|uncertainty|any\s+uncertainty)\b/i,
    ],
    phrasings: [
      // #389: "When in doubt, ask!" Only with the asking: "when in doubt, use the
      // default" is a fallback, not a rule to surface doubt.
      // "check with" / "consult" only with a person: "consult the style guide" is a pointer.
      /\b(?:if|when)\s+in\s+(?:any\s+)?doubt\b[\s,;:–—-]*(?:please\s+|just\s+|always\s+)?(?:ask\b|(?:check\s+with|confirm\s+with|consult)\s+(?:the\s+|a\s+|your\s+)?(?:user|me|us|maintainers?|owners?|team|human|reviewers?|developer)\b)/i,
    ],
    recommendation:
      'Add a rule such as: "If you are uncertain about the correct approach, say so and ask before proceeding rather than guessing."',
    confidence: 0.75,
    noMeasuredEffect:
      'Claude Code did not ask about an ambiguous request in our tests, with or without this sentence (0 of 5 runs each): the sentence did not change what it did',
    fixRecipe:
      'If you are uncertain about the correct approach, say so before proceeding rather than guessing.',
  },
  {
    id: 'no-read-before-edit',
    title: 'No "read before edit" instruction',
    label: 'read before edit',
    summary:
      "No instruction found requiring the agent to read a file before editing it. " +
      "Agents that edit files they haven't read may clobber context or introduce inconsistencies.",
    patterns: [
      /read\s+(the\s+|a\s+|any\s+)?file\s+(fully\s+|first\s+)?before\s+(edit|modif|chang)/i,
      // pcic-1ik0.25: /read\s+(the\s+|a\s+)?file.*before\s+(edit|modif|chang)/i, linear.
      inOrderOnOneLine(/read\s+(the\s+|a\s+)?file/i, /before\s+(edit|modif|chang)/i),
      /must\s+(first\s+)?read\s+(the\s+|a\s+|any\s+)?(file|source|code)/i,
      /always\s+read\s+(the\s+|a\s+)?(file|source|code)/i,
      /inspect\s+(the\s+|a\s+)?file\s+before/i,
      // /read.*before.*edit/i, linear (pcic-1ik0.25: minutes on one long line of "read").
      inOrderOnOneLine(/read/i, /before/i, /edit/i),
      // AP5: reversed word order — "Before editing, read the relevant files."
      // The rule reads before/edit FIRST and "read" second, so the read.*edit
      // patterns above never matched this common phrasing.
      /before\s+(?:you\s+)?(?:edit|modif|chang)\w*\b[^.\n]{0,40}\bread(?:ing)?\b/i,
    ],
    recommendation:
      'Add a rule such as: "Always read a file fully before editing it."',
    confidence: 0.75,
    noMeasuredEffect:
      'Claude Code already read files before editing in our tests, with or without this sentence (5 of 5 runs each; its Edit tool may itself require a read first): it made no measurable difference',
    fixRecipe: 'Read a file before editing it. Preserve unrelated user changes.',
  },
  {
    id: 'no-scope-control',
    title: 'No scope-control instruction',
    label: 'scope control',
    summary:
      'No instruction found telling the agent to avoid rewriting unrelated systems or making sweeping changes. ' +
      'Unconstrained agents often refactor things they were not asked to touch.',
    patterns: [
      /focused\s+(diff|change|edit|pr|commit)/i,
      /don.?t\s+rewrite\s+unrelated/i,
      /do\s+not\s+rewrite\s+unrelated/i,
      /avoid\s+unrelated\s+(change|edit|refactor)/i,
      /minimal\s+(change|diff|edit)/i,
      /small\s+(change|diff|edit|pr|commit)/i,
      /targeted\s+(change|edit|fix)/i,
      /prefer\s+(small|focused|minimal)\s+(diff|change|pr)/i,
    ],
    phrasings: [
      // #389: plain-language forms. "Keep your changes minimal"; "Prefer smaller,
      // focused updates"; "One logical change per PR"; "avoid drive-by changes";
      // "never ... as a side effect of an unrelated change". Each names the change
      // being kept small or the unrelated work being ruled out, so "unrelated test
      // failures" or "a small helper" does not count.
      /\bkeep\s+(?:your\s+|the\s+|each\s+)?(?:changes?|diffs?|edits?|prs?|pull\s+requests?|commits?|patch(?:es)?|updates?)\s+(?:as\s+)?(?:minimal|small|focused|scoped|tight|narrow)\b/i,
      /\bprefer\s+(?:smaller|small|focused|minimal|narrow)\b[\s,]*(?:(?:and\s+)?(?:focused|minimal|small|scoped)\b[\s,]*)?(?:diffs?|changes?|edits?|prs?|pull\s+requests?|commits?|patch(?:es)?|updates?)\b/i,
      /\bone\s+(?:logical\s+|focused\s+|single\s+)?(?:change|concern|fix)\s+per\s+(?:pr|pull\s+request|commit|patch|merge\s+request)\b/i,
      /\b(?:no|avoid|(?:don(?:'|’)?t|do\s+not|never)\s+(?:do|make))\s+(?:any\s+)?drive-?by\s+(?:changes?|edits?|fix(?:es)?|refactor\w*)\b/i,
      // #403: the scope itself named. "Keep scope small"; "keep the scope of each PR narrow";
      // "stay within the scope of the task"; "don't expand the scope"; "avoid scope creep".
      // Only "scope" or "scope of ...", so "keep the scope list minimal" (OAuth scopes) does not count.
      /\bkeep\s+(?:the\s+|your\s+)?scope\s+(?:of\s+[^.!?\n]{1,40}?\s+)?(?:as\s+)?(?:small|narrow|tight|minimal|focused|limited|contained)\b/i,
      /\b(?:stay|stick|remain|keep)\s+(?:strictly\s+)?(?:with)?in\s+(?:the\s+)?scope\s+of\s+(?:the\s+|your\s+|this\s+|each\s+)?(?:task|issue|request|ticket|pr|pull\s+request|change)\b/i,
      /\b(?:don(?:'|’)?t|do\s+not|never|avoid)\s+(?:expand|widen|broaden|grow|increas)\w*\s+(?:the\s+)?scope\b/i,
      /\b(?:avoid|no|prevent|resist)\s+scope[-\s]creep\b/i,
      /\b(?:never|don(?:'|’)?t|do\s+not|avoid)\s+["'“‘]?(?:touch|chang|edit|modif|fix|refactor|includ|bundl|fold|mix|add|improv|drop|remov|delet|rewrit|reformat)\w*["'”’]?[^.!?\n]{0,80}\bunrelated\s+(?:to\s+[^.!?\n]{0,40}?\b(?:change|task|pr|pull\s+request|issue|fix)\b|changes?\b|code\b|edits?\b|fix(?:es)?\b|refactor\w*|files?\b)/i,
    ],
    recommendation:
      'Add a rule such as: "Prefer focused, minimal diffs. Do not rewrite or refactor code unrelated to the current task."',
    confidence: 0.7,
    noMeasuredEffect:
      'Claude Code already kept its edit inside the code the task was about in our tests, with or without this sentence (5 of 5 runs each): it made no measurable difference',
    fixRecipe: 'Prefer focused, minimal diffs. Do not rewrite or refactor code unrelated to the current task.',
  },
  {
    // FEAT-006: code preservation. Deliberately kept DISTINCT from
    // `no-scope-control` above, which constrains the *breadth* of new changes
    // ("prefer small, focused diffs"). This check constrains *destruction* of
    // what already exists — deleting working code, dropping tests, or clobbering
    // the user's uncommitted edits. An agent can honor one and violate the other
    // (a tightly-scoped diff can still delete a working function), so the two
    // behaviors are covered by two checks. The patterns are intentionally
    // non-overlapping: scope-control keys on "focused/minimal/unrelated", this
    // keys on "preserve/keep existing/only change what/don't delete".
    id: 'no-preserve-scope',
    title: 'No code-preservation instruction',
    label: 'code preservation',
    summary:
      'No instruction found telling the agent to preserve existing code and only change what the task requires. ' +
      'Without this, agents may delete working code, drop tests, or overwrite unrelated edits to reach a passing state.',
    patterns: [
      /\bpreserve\s+(?:existing|unrelated|the\s+existing|current|working|any\s+existing)\b/i,
      /\bpreserve\s+(?:unrelated\s+changes|the\s+user(?:'|’)?s?\s+(?:changes|edits|work))\b/i,
      /\b(?:don(?:'|’)?t|do\s+not|dont|never)\s+(?:delete|remove|drop|strip)\s+(?:existing|working|unrelated|any)\b/i,
      /\bkeep\s+(?:existing|the\s+existing|current|working)\s+(?:code|behaviou?r|functionality|logic|tests?)\b/i,
      /\bonly\s+(?:change|modify|touch|edit|update)\s+(?:what|the\s+code\s+(?:that|you)|files?\s+(?:that|you)|lines?)\b/i,
      /\b(?:don(?:'|’)?t|do\s+not|dont)\s+(?:modify|change|touch)\s+code\s+outside\b/i,
      /\bleave\s+(?:unrelated|existing|working|other)\s+(?:code|files?|logic|behaviou?r)\s+(?:untouched|alone|intact|as[- ]is)\b/i,
    ],
    recommendation:
      'Add a rule such as: "Preserve existing code and only change what the task requires. Do not delete working code, tests, or unrelated edits."',
    confidence: 0.7,
    fixRecipe:
      'Preserve existing code and only change what the task requires. Do not delete working code, tests, or unrelated edits.',
  },
  {
    id: 'no-plan-first',
    title: 'No "plan before implementing" instruction',
    label: 'plan before implementing',
    summary:
      'No instruction found asking the agent to outline an approach for complex tasks before writing code. ' +
      'Planning prompts significantly reduce wasted implementation effort on multi-file changes.',
    patterns: [
      /plan\s+(first|before|ahead)/i,
      /outline\s+(the\s+)?(approach|plan|design|steps)\s+before/i,
      /think\s+(?:through|it\s+through)\s+(?:the\s+)?(?:approach|plan|design|steps|task|problem)/i,
      /propose\s+(a\s+)?(plan|approach|design)/i,
      // /before\s+implement\w+.*\b(plan|outline|design)\b/i, linear (pcic-1ik0.25).
      inOrderOnOneLine(/before\s+implement\w+/i, /\b(plan|outline|design)\b/i),
      /design\s+before\s+(implement|cod)/i,
    ],
    recommendation:
      'Add a rule such as: "For complex or multi-file tasks, outline the approach and get confirmation before writing code."',
    confidence: 0.65,
    fixRecipe: 'For complex or multi-file tasks, outline the approach and get confirmation before writing code.',
  },
];

// ── Do-not-edit header check ──────────────────────────────────────────────────

// BUG-007: "DO NOT EDIT" is matched anywhere in a line (not just at line start) so
// "<!-- AUTO-GENERATED — DO NOT EDIT MANUALLY -->" is caught. #412: only as a header
// (see do-not-edit-header.ts), not a rule about something else.

// BUG-H1: Also explicitly match HTML-comment auto-generated headers:
//   <!-- AUTO-GENERATED — DO NOT EDIT -->
//   <!-- auto-generated -->
// The existing DO_NOT_EDIT_RE handles "DO NOT EDIT" inside comments, but the
// auto-generated marker alone (without "DO NOT EDIT" text) was not matched.
const AUTO_GENERATED_RE =
  /<!--\s*auto[- ]?generated|auto[- ]?generated|<!--\s*generated\s*(?:by\s+\w+)?|this\s+file\s+is\s+generated|generated\s+by\s+\w+/i;

/** `s` without its trailing slashes; a loop, not a regex (`/\/+$/` backtracks on many slashes). */
function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/** A token in a generator header that reads as a repository path: has a slash or a file extension. */
function isPathToken(s: string): boolean {
  const parts = s.split('/');
  return parts[0] !== '' && parts.every((part) => /^[\w.-]*$/.test(part));
}
/** A file a stamp can name as its source or generator. */
const SOURCE_FILE_RE = /\.(?:md|mdc|mdx|txt|json|jsonc|ya?ml|toml|j2|jinja2?|hbs|tmpl|tpl|template|sh|py|js|mjs|cjs|ts|rb|go)$/i;
/** An absolute path in a stamp: a drive letter, a home directory, or a root-anchored directory. */
const ABSOLUTE_PATH_RE = /(?:^|[\s(`'"])(?:[A-Za-z]:[\\/]|~\/|\/(?:home|Users|usr|opt|var|tmp)\/)/;
const WEB_HOST_RE = /^[a-z0-9-]+\.(?:com|org|net|io|dev|ai|app|co|sh)$/i;
const HEADER_EXT_RE = /\.(?:md|mdc|mdx|txt|json|jsonc|ya?ml|toml|j2|jinja2?|hbs|tmpl|tpl|template)$/i;

/**
 * What the "do not edit" header says about where the file comes from: `found` when it names a
 * source or generator that exists ("Curated content lives under `.sdd/agents-md/`", "Source:
 * AGENTS.md", "run `pnpm gen:agents`" with the program in the repository), and `missing`, the
 * repository paths it names that do not exist ("generated from docs/agents.yaml" with no such
 * file, "run `./scripts/gen-agents.sh`" with no such script). Judged on the header's line and the
 * line after it (a two-line comment stamp); the file itself does not count as its own source.
 */
function headerSource(
  file: InstructionFile,
  headerLine: number,
  files: InstructionFile[],
  tree?: RepoTree,
): { found: boolean; missing: string[] } {
  const lines = file.content.split(/\r?\n/);
  const text = lines.slice(Math.max(0, headerLine - 1), headerLine + 1).join(' ');
  const self = fileIdPath(file);
  const dir = path.posix.dirname(self);
  const scanned = new Set(files.map((f) => fileIdPath(f)));
  const missing: string[] = [];
  // "generated by `bernstein agents-md sync`", "run `pnpm gen:agents`": a generator command whose
  // program lives in this repository (a top-level or src/ package, or a bin/, scripts/ or tools/
  // file of that name).
  for (const m of text.matchAll(/`([^`\n]{2,120})`/g)) {
    const words = m[1]!.trim().split(/\s+/);
    const program = ['npx', 'pnpm', 'yarn', 'npm', 'uv', 'uvx', 'python', 'python3', 'node', 'go', 'cargo'].includes(words[0]!)
      ? words.find((w, i) => i > 0 && !w.startsWith('-') && !['run', 'exec', 'dlx', '-m'].includes(w))
      : words[0];
    if (!program) continue;
    // A program named by its path in the repository: `node tools/agentsgen.js`, `./scripts/gen-agents.sh`.
    if (program.includes('/')) {
      const rel = program.startsWith('./') ? program.slice(2) : program;
      if (!tree || !isPathToken(rel) || rel.includes('..')) continue;
      if (tree.isFile(rel)) return { found: true, missing: [] };
      if (!missing.includes(rel)) missing.push(rel);
      continue;
    }
    if (!/^[\w.-]+$/.test(program) || words.length < 2) continue;
    const stem = program.replace(/\.(?:sh|py|js|mjs|ts)$/, '');
    const places = [stem, `src/${stem}`, `bin/${program}`, `scripts/${program}`, `tools/${program}`];
    if (tree && places.some((c) => tree.exists(c) || ['.sh', '.py', '.js', '.mjs', '.ts'].some((x) => !program.includes('.') && c !== stem && c !== `src/${stem}` && tree.exists(c + x)))) {
      return { found: true, missing: [] };
    }
  }
  for (const raw of text.split(/[\s`'"()<>[\],;]+/)) {
    const token = raw.replace(/[.:!?]+$/, '').replace(/^\.\//, '');
    if (!token || token.length > 200 || !isPathToken(token)) continue;
    if (!token.includes('/') && !HEADER_EXT_RE.test(token)) continue;
    if (token.includes('..') || /^\.?\/*$/.test(token)) continue;
    // "github.com/org/tool": a web address without its scheme, not a repository path.
    if (token.includes('/') && WEB_HOST_RE.test(token.split('/')[0]!)) continue;
    const candidates = [trimTrailingSlashes(token), trimTrailingSlashes(path.posix.join(dir, token))];
    if (candidates.some((c) => c && c !== self && c !== '.' && (scanned.has(c) || tree?.exists(c)))) {
      return { found: true, missing: [] };
    }
    // Only a file or directory path counts as missing ("docs/agents.yaml", "tools/gen.py",
    // "docs/agents/"): "I/O" and "grep/awk/sed" read as paths but are words, and a bare name ("from
    // debug.md") may sit in any directory. A stamp that also names an absolute path ("Source:
    // F:/work/sync.js") was written outside this checkout. Without a tree nothing is known missing.
    const named = candidates[0];
    const fileOrDir = SOURCE_FILE_RE.test(named) || token.endsWith('/');
    if (tree && named && named !== self && named.includes('/') && fileOrDir && !ABSOLUTE_PATH_RE.test(text) && !missing.includes(named)) {
      missing.push(named);
    }
  }
  return { found: false, missing };
}

/** The paths a "do not edit" header names when none of them exist, or null (see {@link headerSource}). */
function staleSource(file: InstructionFile, headerLine: number, files: InstructionFile[], tree?: RepoTree): string[] | null {
  const source = headerSource(file, headerLine, files, tree);
  return !source.found && source.missing.length > 0 ? source.missing : null;
}

/**
 * BUG-003 / BUG-K1: Detect Claude-specific XML tags/blocks embedded in non-Claude
 * instruction files.
 *
 * Covers:
 *   1. <claude:thinking> / <claude:…> — namespaced XML (Claude 3 tool-use format)
 *   2. </claude:thinking> — closing tags of the same form
 *   3. <instructions-for-claude> — outer wrapper block format
 *
 * All forms are only meaningful to Claude; other tools treat them as literal text.
 *
 * BUG-K1: Broadened from `/<claude:[a-z]/` to `/<\/?claude:[\w-]+/` to reliably
 * catch all `<claude:*>` namespace variants regardless of tag-name length or case.
 */
const CLAUDE_XML_TAG_RE = /<\/?claude:[\w-]+|<instructions-for-claude[\s>]/i;

// AP6: a forwarding pointer only counts when it delegates to a *canonical
// instruction file* (AGENTS.md / CLAUDE.md), so a stub can defer its behavioral
// rules there. The target is restricted to those filenames (with an optional
// `./` or `.github/` prefix and surrounding backtick/quote) — a pointer to an
// arbitrary doc like `CONTRIBUTING.md` is NOT a behavioral-guidance delegation
// and must not exempt the file. The `.md` extension is required so prose like
// "use Claude to review" cannot match the bare word.
const FORWARDING_RE =
  /(?:follow|use|see|refer\s+to|canonical\s+(?:source|instructions?)|pointer\s+to)\s+[`'"*]*(?:\.?\/)?(?:\.github\/)?(AGENTS|CLAUDE)\.md\b/i;

// The same delegation phrased subject-first: "`AGENTS.md` is the single source
// of truth for all agents" / "AGENTS.md is canonical". Common in the tool stubs
// (GEMINI.md, .clinerules) that rule-sync setups generate next to AGENTS.md.
// Same-line only, so an unrelated "canonical" further down cannot pair up; and
// a file naming ITSELF as the source of truth is not delegating (see caller).
const SOURCE_OF_TRUTH_RE =
  /\b(AGENTS|CLAUDE)\.md\b[^\n]{0,60}?\b(?:single\s+source\s+of\s+truth|canonical)\b/i;

// ── Helpers ───────────────────────────────────────────────────────────────────

/** The one repository-level finding's id; stable whichever practices are missing. */
export const MISSING_PRACTICES_ISSUE_ID = `agent-practice-${crypto
  .createHash('sha1')
  .update('missing-practices')
  .digest('hex')
  .slice(0, 12)}`;

/**
 * The result for a practice with no measured effect, in one clause (pcic-55dy). The method
 * is stated once per finding, by pointing to BEHAVIOUR_EVALS_METHOD, not after every result.
 */
function noMeasuredEffectNote(check: PracticeCheck): string {
  return `${check.label}: ${check.noMeasuredEffect}`;
}

/**
 * One info-level finding for the whole repository listing the practices no
 * instruction file mentions. Tagged unscored: these are suggestions, and
 * nothing yet shows that the sentences change agent behaviour, so they do not
 * cost health-score points (see UNSCORED_TAG in health-score.ts).
 *
 * pcic-55dy: a practice whose sentence made no measurable difference in the
 * behaviour evals is still listed, for information, but the finding states the
 * evidence for it instead of recommending the sentence, and its fix text leaves
 * it out.
 */
function missingPracticesIssue(missing: PracticeCheck[], fileCount: number, filePaths: string[]): PromptCiIssue {
  const labels = missing.map((check) => check.label);
  const suggested = missing.filter((check) => check.noMeasuredEffect === undefined);
  const informational = missing.filter((check) => check.noMeasuredEffect !== undefined);
  const fixRecipe = suggested.map((check) => check.fixRecipe).filter(Boolean).join('\n');
  const evidenceNote =
    informational.length > 0
      ? ` For ${informational.length === 1 ? 'one of them' : `${informational.length} of them`} (${informational.map((c) => c.label).join(', ')}), ` +
        "PromptCI's behaviour evals found the sentence made no measurable difference to what Claude Code did, so " +
        `${informational.length === 1 ? 'it is' : 'they are'} listed for information only.`
      : '';
  const suggestion =
    suggested.length > 0
      ? 'Consider adding the rules that fit how you want agents to work, for example: ' +
        suggested.map((check) => check.recommendation.replace(/^Add (?:an explicit |a )?rule such as: /, '')).join(' ')
      : '';
  const information =
    informational.length > 0
      ? `${suggested.length > 0 ? ' ' : ''}No sentence is suggested for ${informational.map((c) => c.label).join(', ')}: ` +
        informational.map(noMeasuredEffectNote).join('; ') +
        `. ${BEHAVIOUR_EVALS_METHOD}.`
      : '';
  return {
    id: MISSING_PRACTICES_ISSUE_ID,
    severity: 'info',
    category: 'agent_practices',
    title: 'Some common agent-practice guidance was not found',
    summary:
      `No instruction found for ${missing.length} of the ${CHECKS.length} agent practices PromptCI looks for ` +
      `(${labels.join(', ')}). These are suggestions that often help agents, not defects, so this finding ` +
      'does not count toward the health score.' +
      evidenceNote,
    filePaths,
    locations: [],
    // One line per missing practice, in a fixed order.
    evidence: [
      `Searched ${fileCount} instruction file(s).`,
      ...labels.map((label) => `Not found: ${label}`),
    ],
    recommendation: suggestion + information,
    ...(fixRecipe ? { fixRecipe } : {}),
    confidence: Math.min(...missing.map((check) => check.confidence)),
    // One identity per repository: adding a rule, or another instruction
    // file, changes the evidence and file list but is the same finding
    // getting better, not "resolved + new" (baseline, review-diff, SARIF).
    fingerprintKey: 'agent-practice:missing-practices',
    // Every practice listed is one the evals found makes no difference: nothing to add.
    tags: suggested.length === 0 ? [UNSCORED_TAG, NO_CHANGE_TAG] : [UNSCORED_TAG],
  };
}

function doNotEditIssueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(`do-not-edit:${filePath}`).digest('hex').slice(0, 12);
  return `do-not-edit-${hash}`;
}

function perFileBehaviorIssueId(filePath: string): string {
  const hash = crypto.createHash('sha1').update(`per-file-behavior:${filePath}`).digest('hex').slice(0, 12);
  return `per-file-behavior-${hash}`;
}

/**
 * B1: canonical-owner.ts independently derives an id via the exact same
 * `behavior-duplication:${filePath}` hash input for a conceptually similar
 * (but distinct) finding — the two detectors collide on id for the same
 * file. Namespacing the hash input per-detector keeps the ids distinct even
 * for the same file path; the public id PREFIX is unchanged so existing
 * baselines/tooling that pattern-match on `behavior-duplication-` still work.
 */
function matchesAny(text: string, patterns: readonly TextMatcher[]): boolean {
  return patterns.some((p) => p.test(text));
}

/** AP2: 1-indexed line number containing character offset `index` in `content`. */
function lineNumberAtOffset(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

/**
 * BUG-002: Strip human-facing checklist items from content before running
 * agent-practice pattern checks.
 *
 * Lines like "- [ ] Run pnpm test" or "* [ ] npm run build" are PR / human
 * checklists, not agent behavioral rules. Matching them causes the
 * verification-loop check to incorrectly conclude the rule is present.
 *
 * Strips lines that:
 *   - start with optional whitespace + list marker (-, *, +, or digit.)
 *   - followed by a GitHub-style checkbox `[ ]` or `[x]`
 */
function stripChecklistLines(content: string): string {
  return content
    .split('\n')
    .filter((line) => !/^\s*(?:[-*+]|\d+\.)\s+/.test(line) || !/\[[ x?]\]/.test(line))
    .join('\n');
}


// BUG-006: classify by the scanner-computed `fileType` (derived from the repo-
// RELATIVE path in deriveFileType) plus the location-independent basename.
// Never substring-match a directory like `/.claude/` against the ABSOLUTE
// `file.path`: the checkout location leaks in, so a repo checked out under a
// Claude Code worktree (`.../.claude/worktrees/<branch>/`) misclassifies every
// file — README.md included — as a Claude instruction file. deriveFileType
// already maps the in-repo `.claude/`, `.cursor/rules/`, and
// `.github/instructions/` directories, so `fileType` is the authoritative,
// checkout-location-independent signal.

function isCopilotInstructionsFile(file: InstructionFile): boolean {
  return (
    file.fileType === 'copilot' ||
    path.basename(file.path).toLowerCase() === 'copilot-instructions.md'
  );
}

function isCursorRulesFile(file: InstructionFile): boolean {
  return file.fileType === 'cursor' || path.basename(file.path).toLowerCase() === '.cursorrules';
}

// Only the legacy single file: a `.windsurf/rules/*.md` or `.devin/` rule file is
// one of many rule files Windsurf reads together (pcic-k1t3.10), like a file
// inside a `.clinerules/` directory, so one lacking guidance is not a gap.
function isWindsurfRulesFile(file: InstructionFile): boolean {
  return path.basename(file.path).toLowerCase() === '.windsurfrules';
}

function isClaudeInstructionsFile(file: InstructionFile): boolean {
  return file.fileType === 'claude' || path.basename(file.path).toLowerCase() === 'claude.md';
}

/**
 * A slash-command (task prompt) file under `.claude/commands/`. It is typed 'claude'
 * because it sits under `.claude/`, but it is a prompt run on request, not a rules file
 * an agent reads for its standing instructions, so it is no per-agent target.
 */
function isTaskPromptFile(file: InstructionFile): boolean {
  // #270: commands, output styles and prompts are typed on demand by the scanner.
  return isOnDemandFileType(file.fileType) || /(?:^|\/)\.claude\/commands\//.test(fileIdPath(file));
}

/** Memory file families: an agent reading a subdirectory file of one also reads the ancestor files of it. */
const MEMORY_FAMILIES: ReadonlyArray<ReadonlySet<string>> = [
  new Set(['CLAUDE.md', 'CLAUDE.local.md']),
  new Set(['AGENTS.md', 'AGENTS.override.md']),
  new Set(['GEMINI.md']),
];

/** The directory a memory file applies to: `.claude/CLAUDE.md` applies to the directory holding `.claude/`. */
function memoryDir(rel: string): string {
  const dir = path.posix.dirname(rel);
  const owner = dir === '.claude' ? '.' : dir.endsWith('/.claude') ? dir.slice(0, -'/.claude'.length) : dir;
  return owner === '.' ? '' : owner;
}

/**
 * #277: a subdirectory memory file (`apps/web/CLAUDE.md`) whose agent also loads
 * a same-family memory file in an ancestor directory. Claude Code, Codex and
 * Gemini CLI read the ancestor chain from the root down, so the subdirectory
 * file never stands alone and is no per-agent target: its package-specific
 * notes need not repeat the root's behavioral rules.
 */
function inheritsAncestorMemory(file: InstructionFile, files: readonly InstructionFile[]): boolean {
  if (file.relativePath === undefined) return false;
  const rel = fileIdPath(file);
  const family = MEMORY_FAMILIES.find((names) => names.has(path.posix.basename(rel)));
  if (!family) return false;
  const dir = memoryDir(rel);
  if (dir === '') return false;
  return files.some((other) => {
    if (other === file || other.relativePath === undefined) return false;
    const otherRel = fileIdPath(other);
    if (!family.has(path.posix.basename(otherRel))) return false;
    const otherDir = memoryDir(otherRel);
    return otherDir !== dir && (otherDir === '' || dir.startsWith(otherDir + '/'));
  });
}

/**
 * How a finding names the file it is about: the file's repository path, so a nested
 * CLAUDE.md or a path-specific Copilot file is not reported as the root one. A fixture
 * built without a repository path keeps the tool's usual file name.
 */
function targetName(file: InstructionFile, usualName: string): string {
  if (file.relativePath === undefined) return usualName;
  return fileIdPath(file);
}

/**
 * A per-agent target: `label` names the file in findings, `kind` is the kind of file (the
 * name 0.4.17 used as the label for every file of that kind, kept for the fingerprint and
 * to compare two files' kinds), `agent` the tool that reads it.
 */
type BehaviorTarget = { label: string; kind: string; agent: string; agentId: AgentId };

/** The repository path a finding shows for a file; its base name for a fixture built without one. */
function shownPath(file: InstructionFile): string {
  return file.relativePath === undefined ? path.basename(file.path) : fileIdPath(file);
}

function perFileBehaviorTarget(file: InstructionFile): BehaviorTarget | undefined {
  if (isTaskPromptFile(file)) return undefined;

  if (isCursorRulesFile(file)) {
    // A root `.cursorrules` keeps the plain name; a `.cursor/rules/` file is named by its path.
    const named = file.relativePath !== undefined && fileIdPath(file) !== '.cursorrules';
    return {
      label: named ? `Cursor rules file ${fileIdPath(file)}` : 'Cursor rules file',
      kind: 'Cursor rules file',
      agent: 'Cursor agents',
      agentId: 'cursor',
    };
  }

  // BUG-19: `.windsurfrules` is scanned but previously typed 'unknown', so it
  // never matched a per-agent target and the per-file behavior checks skipped it.
  if (isWindsurfRulesFile(file)) {
    return { label: targetName(file, '.windsurfrules'), kind: '.windsurfrules', agent: 'Windsurf agents', agentId: 'windsurf' };
  }

  if (isClaudeInstructionsFile(file)) {
    return { label: targetName(file, 'CLAUDE.md'), kind: 'CLAUDE.md', agent: 'Claude', agentId: 'claude-code' };
  }

  if (isCopilotInstructionsFile(file)) {
    return {
      label: targetName(file, '.github/copilot-instructions.md'),
      kind: '.github/copilot-instructions.md',
      agent: 'GitHub Copilot',
      agentId: 'copilot',
    };
  }

  // GEMINI.md and a single-file `.clinerules` are read standalone by their
  // tool, exactly like the files above — the same BUG-19 reasoning as
  // `.windsurfrules`. Files inside a `.clinerules/` DIRECTORY are not targets:
  // Cline concatenates the whole directory, so one rule file lacking guidance
  // that a sibling provides is not a gap. Persona files (SOUL.md etc.) are not
  // tool-specific rule files, so they are not per-agent targets either.
  if (file.fileType === 'gemini') {
    return { label: targetName(file, 'GEMINI.md'), kind: 'GEMINI.md', agent: 'Gemini CLI', agentId: 'gemini-cli' };
  }

  if (file.fileType === 'cline' && path.basename(file.path) === '.clinerules') {
    return { label: targetName(file, '.clinerules'), kind: '.clinerules', agent: 'Cline', agentId: 'cline' };
  }

  return undefined;
}

/**
 * How a file forwards its behavioral rules to another instruction file.
 *  - `import`: an `@path` import line that Claude Code / Gemini CLI load with
 *    the file. `unread` names the imported file when the repository holds it
 *    but this scan could not read it (#205), so its guidance was not checked.
 *  - `prose`: a sentence such as "Follow AGENTS.md". Claude Code's docs say
 *    Claude sees the file only if it decides to open it (#184); `pointsTo` is
 *    the file name the sentence gives.
 */
type Forwarding =
  | { kind: 'import'; unread?: string }
  | { kind: 'prose'; pointsTo?: 'AGENTS' | 'CLAUDE'; startLine?: number; endLine?: number };

/** 1-based first and last line of a regex match within the text it was run against. */
function matchLines(text: string, m: RegExpExecArray): { startLine: number; endLine: number } {
  const lineAt = (index: number) => text.slice(0, index).split(/\r?\n/).length;
  return { startLine: lineAt(m.index), endLine: lineAt(m.index + Math.max(m[0].length - 1, 0)) };
}

/** Per-scan memo of whether an imported file the scan did not read can be read (one read per file, size-capped). */
const READABLE_IMPORTS = new WeakMap<RepoTree, Map<string, boolean>>();
const MAX_IMPORT_BYTES = 1_000_000;

function importReadable(tree: RepoTree, target: string): boolean {
  let memo = READABLE_IMPORTS.get(tree);
  if (!memo) READABLE_IMPORTS.set(tree, (memo = new Map()));
  let readable = memo.get(target);
  if (readable === undefined) {
    readable = tree.readText(target, { maxBytes: MAX_IMPORT_BYTES }).state === 'found';
    memo.set(target, readable);
  }
  return readable;
}

function forwardingOf(
  file: InstructionFile,
  files: InstructionFile[],
  tree?: RepoTree,
  hasGuidance: (f: InstructionFile) => boolean = () => false,
): Forwarding | undefined {
  // pcic-1ik0.10: an import line in a file whose tool loads imports (CLAUDE.md,
  // GEMINI.md) that resolves, from that file's directory, to a scanned
  // AGENTS.md or CLAUDE.md puts that file's guidance in the tool's context:
  // the file forwards. #205: so does an import of any file the repository
  // holds, scanned or not (a scan that excludes AGENTS.md, a hosted scan that
  // did not fetch it); the scan's tree answers whether it exists. Not counted:
  // a markdown link (no tool loads it), an import inside fenced code or an
  // HTML comment (not loaded), an import whose path reaches no file (a wrong
  // path loads nothing), and an import line in a file whose tool documents no
  // import syntax.
  if (importingToolFor(file.path) !== undefined) {
    const self = fileIdPath(file);
    const targets = resolvedImports(self, file.content);
    const canonical = new Set(
      files
        .filter((f) => f !== file && /^(?:AGENTS|CLAUDE)\.md$/.test(path.basename(f.path)))
        .map((f) => fileIdPath(f)),
    );
    if (targets.some((t) => canonical.has(t))) return { kind: 'import' };
    if (tree) {
      // A scanned target forwards only when it holds behavioral guidance (the
      // canonical AGENTS.md/CLAUDE.md case is handled above). Only a file that
      // exists but was not scanned gets the benefit of the doubt.
      const scanned = new Map(files.map((f) => [fileIdPath(f), f]));
      for (const t of targets) {
        const scannedFile = scanned.get(t);
        if (scannedFile) {
          if (scannedFile !== file && hasGuidance(scannedFile)) return { kind: 'import' };
          continue;
        }
        if (!tree.isFile(t)) continue;
        return importReadable(tree, t) ? { kind: 'import' } : { kind: 'import', unread: t };
      }
    }
  }
  // AP6: A header forwarding pointer near the top ("Follow AGENTS.md for the
  // canonical instructions") delegates behavioral rules to the canonical file
  // regardless of the stub's total length. It still exempts a file from the
  // "missing guidance" advice, but for CLAUDE.md the import is the better
  // recommendation (see the prose-pointer finding).
  const head = file.content.split(/\r?\n/).slice(0, 12).join('\n');
  const pointer = FORWARDING_RE.exec(head);
  if (pointer) {
    return { kind: 'prose', pointsTo: pointer[1]!.toUpperCase() as 'AGENTS' | 'CLAUDE', ...matchLines(head, pointer) };
  }
  const sourceOfTruth = SOURCE_OF_TRUTH_RE.exec(head);
  if (sourceOfTruth && `${sourceOfTruth[1]!.toLowerCase()}.md` !== path.basename(file.path).toLowerCase()) {
    return {
      kind: 'prose',
      pointsTo: sourceOfTruth[1]!.toUpperCase() as 'AGENTS' | 'CLAUDE',
      ...matchLines(head, sourceOfTruth),
    };
  }
  // Legacy: a short file with a forwarding pointer anywhere.
  const anywhere = file.lineCount < 20 ? FORWARDING_RE.exec(file.content) : null;
  return anywhere
    ? { kind: 'prose', pointsTo: anywhere[1]!.toUpperCase() as 'AGENTS' | 'CLAUDE', ...matchLines(file.content, anywhere) }
    : undefined;
}

function isForwardingFile(
  file: InstructionFile,
  files: InstructionFile[] = [],
  tree?: RepoTree,
  hasGuidance?: (f: InstructionFile) => boolean,
): boolean {
  return forwardingOf(file, files, tree, hasGuidance) !== undefined;
}

/** Repo-relative POSIX import path from `from`'s directory to `to` (`AGENTS.md`, `../AGENTS.md`). */
function importPathBetween(from: InstructionFile, to: InstructionFile): string {
  return path.posix.relative(path.posix.dirname(fileIdPath(from)), fileIdPath(to)) || path.basename(to.path);
}

/**
 * How to bring another file's rules into a tool file. Claude Code loads an
 * `@path` import with the file; a sentence telling Claude to read the file
 * works only if Claude decides to open it (#184), so CLAUDE.md gets the import.
 */
function forwardingAdvice(file: InstructionFile, target: { label: string }, source: InstructionFile): string {
  if (importingToolFor(file.path) === 'claude-code') {
    return (
      `put \`@${importPathBetween(file, source)}\` on a line of its own in ${target.label}: Claude Code loads an ` +
      `imported file along with the file that imports it, whereas a sentence telling Claude to read ` +
      `${path.basename(source.path)} works only if Claude decides to open it`
    );
  }
  return `have ${target.label} point to ${path.basename(source.path)}, if that tool is set up to read it`;
}

// ── Detector ─────────────────────────────────────────────────────────────────

/**
 * Symlink aliases whose OWN tool-specific name adds a per-agent target the real
 * file does not have: `CLAUDE.md -> AGENTS.md` means Claude reads AGENTS.md's
 * content, so the per-file behavior checks apply to it as the CLAUDE.md it is.
 * An alias whose target is the same kind of file as the real one adds nothing.
 */
function aliasesWithNewTarget(model: LoadModel, aliases: InstructionFile[]): InstructionFile[] {
  return aliases.filter((alias) => {
    const target = perFileBehaviorTarget(alias);
    if (!target) return false;
    const canonical = resolveLoaded(model, alias);
    return canonical === undefined || perFileBehaviorTarget(canonical)?.kind !== target.kind;
  });
}

/**
 * A Claude XML tag is only meaningful in a CLAUDE.md; README files document the tags as examples.
 * Claude Code's own commands, output styles and other `.claude/` files were typed 'claude' before
 * #270 and are Claude files still.
 */
function isClaudeTagType(fileType: InstructionFile['fileType']): boolean {
  return fileType !== 'claude' && fileType !== 'readme' && fileType !== 'command';
}

function isClaudeTagTarget(file: InstructionFile): boolean {
  if (!isClaudeTagType(file.fileType)) return false;
  return !/(?:^|\/)\.claude\//.test(fileIdPath(file));
}

/**
 * BUG-007: Claude-specific XML tags in a non-Claude instruction file.
 * <claude:thinking> and similar tags are Claude-specific features; embedding them
 * in .cursorrules or AGENTS.md is tool-specific syntax in the wrong file type.
 * Skip README files — they often document Claude XML tags as examples rather than using them
 * Skip if the tag only appears inside fenced code blocks (documentation, not real usage)
 */
function claudeXmlTagIssue(names: InstructionFile[]): PromptCiIssue | undefined {
  // `names` is one real file, or every link to one real file (one finding listing them all, id from the first).
  const file = names[0]!;
  if (!isClaudeTagTarget(file)) return undefined;
  const contentOutsideCode = stripCodeBlocks(file.content).replace(/`[^`\n]+`/g, '');
  if (!CLAUDE_XML_TAG_RE.test(contentOutsideCode)) return undefined;
  const hash = crypto.createHash('sha1').update(`claude-xml-tag:${fileIdPath(file)}`).digest('hex').slice(0, 12);
  // AP3: search contentOutsideCode (the same text the gate above tested),
  // not the raw file.content — otherwise an earlier occurrence of the
  // tag that exists ONLY inside a code fence (documentation, not real
  // usage) could be picked as evidence instead of the real match that
  // actually made the gate fire.
  const firstTag = (/<\/?claude:[\w-]+/i).exec(contentOutsideCode)?.[0] ?? '<claude:...>';
  return {
    id: `claude-xml-tag-${hash}`,
    severity: 'warning',
    category: 'structure',
    title: 'Claude-specific XML tag in non-Claude instruction file',
    summary:
      `This file contains a Claude-specific XML tag (${firstTag}) but is not a CLAUDE.md file. ` +
      `Claude XML tags are only interpreted by Claude; other AI tools (Cursor, Copilot, etc.) ` +
      `will treat them as literal text or ignore them.`,
    filePaths: names.map((f) => f.path),
    locations: names.map((f) => ({ filePath: f.path })),
    evidence: [`Found: ${firstTag} in ${[...new Set(names.map((f) => f.fileType))].join(', ')} file`],
    recommendation:
      'Move Claude-specific directives to CLAUDE.md, or replace this tag with a plain-text ' +
      'instruction that all tools can understand.',
    confidence: 0.85,
  };
}

function pointsToAgents(forwarding: Forwarding): boolean {
  return forwarding.kind === 'prose' && forwarding.pointsTo === 'AGENTS';
}

/** The scanned AGENTS.md a CLAUDE.md would import: the one in its own directory, else the shallowest. */
function agentsFileFor(file: InstructionFile, files: InstructionFile[]): InstructionFile | undefined {
  const agents = files.filter((f) => path.basename(f.path) === 'AGENTS.md');
  const dir = path.posix.dirname(fileIdPath(file));
  const depth = (f: InstructionFile) => fileIdPath(f).split('/').length;
  return (
    agents.find((f) => path.posix.dirname(fileIdPath(f)) === dir) ??
    [...agents].sort((a, b) => depth(a) - depth(b) || (fileIdPath(a) < fileIdPath(b) ? -1 : 1))[0]
  );
}

/**
 * #184: a CLAUDE.md that only tells Claude in words to read AGENTS.md. Claude
 * Code's memory docs say Claude then sees the file only if it decides to open
 * it, and recommend an `@AGENTS.md` import. Advice, left out of the score.
 */
function prosePointerIssue(
  file: InstructionFile,
  agents: InstructionFile,
  at?: { startLine?: number; endLine?: number },
): PromptCiIssue {
  const hash = crypto.createHash('sha1').update(`prose-pointer:${fileIdPath(file)}`).digest('hex').slice(0, 12);
  const importLine = `@${importPathBetween(file, agents)}`;
  return {
    id: `prose-pointer-${hash}`,
    severity: 'info',
    category: 'agent_practices',
    title: `${path.basename(file.path)} points to AGENTS.md in words only`,
    summary:
      `${path.basename(file.path)} tells the reader to follow ${path.basename(agents.path)} in a sentence. Claude Code's ` +
      `docs say that works only if Claude decides to open the file, while an import line loads the file with ` +
      `${path.basename(file.path)}. This is a suggestion, and it does not count toward the health score.`,
    filePaths: [file.path],
    locations: [
      at?.startLine === undefined
        ? { filePath: file.path }
        : { filePath: file.path, startLine: at.startLine, endLine: at.endLine ?? at.startLine },
    ],
    evidence: [`No import line that reaches ${path.basename(agents.path)} was found in ${path.basename(file.path)}.`],
    recommendation:
      `Consider replacing the sentence with \`${importLine}\` on a line of its own, so Claude Code loads ` +
      `${path.basename(agents.path)} with this file.`,
    confidence: 0.6,
    tags: [UNSCORED_TAG],
  };
}

/** #205: the file imports a file the repository holds but this scan could not read. */
function unreadImportIssue(file: InstructionFile, target: string): PromptCiIssue {
  const hash = crypto.createHash('sha1').update(`unread-import:${fileIdPath(file)}:${target}`).digest('hex').slice(0, 12);
  return {
    id: `unread-import-${hash}`,
    severity: 'info',
    category: 'agent_practices',
    title: `Imported file of ${path.basename(file.path)} was not read`,
    summary:
      `${path.basename(file.path)} imports ${target}, which the repository holds, but this scan did not read it, ` +
      `so whether it carries behavioral guidance was not checked. No guidance gap is reported for ${path.basename(file.path)}.`,
    filePaths: [file.path],
    locations: [{ filePath: file.path }],
    evidence: [`Import: @${target} (exists, content not read)`],
    recommendation: 'No action needed unless the imported file lacks behavioral rules.',
    confidence: 0.5,
    tags: [UNSCORED_TAG, NO_CHANGE_TAG],
  };
}

/** The practices no file of `files` states, judged on their combined text. */
function missingChecks(files: readonly InstructionFile[]): PracticeCheck[] {
  const combinedContent = files.map((f) => f.content).join('\n');
  const combinedContentNoChecklists = stripChecklistLines(combinedContent);
  return CHECKS.filter((check) => {
    // BUG-002: Verification loop requires an imperative agent directive, not a checklist item.
    const contentToSearch = check.id === 'no-verification-loop' ? combinedContentNoChecklists : combinedContent;
    return !matchesAny(contentToSearch, check.patterns) && !matchesAny(contentToSearch, check.phrasings ?? []);
  });
}

/** The repository-level "common agent-practice guidance was not found" check over one set of files. */
export function detectMissingPractices(files: InstructionFile[]): PromptCiIssue[] {
  if (files.length === 0) return [];
  const missing = missingChecks(files);
  return missing.length > 0 ? [missingPracticesIssue(missing, files.length, files.map((f) => f.path))] : [];
}

/**
 * #270: the same check judged per agent. A practice counts as stated for an agent
 * only when a file that agent reads states it, so one only GEMINI.md or a command
 * states no longer counts for Claude Code. The finding lists every practice some
 * agent lacks and, for one only some agents lack, which ones. Its id and file list
 * are the all-files ones, so a committed baseline keeps matching.
 */
export function detectMissingPracticesPerAgent(model: LoadModel): PromptCiIssue[] {
  const all = [...model.files];
  if (all.length === 0) return [];
  const groups = coverageGroups(model).map((g) => ({ agents: g.agents, missing: new Set(missingChecks(g.files)) }));
  const union = CHECKS.filter((check) => groups.some((g) => g.missing.has(check)));
  if (union.length === 0) return [];
  const issue = missingPracticesIssue(union, all.length, all.map((f) => f.path));
  const partial = union.filter((check) => groups.some((g) => !g.missing.has(check)));
  if (partial.length === 0) return [issue];
  const lackedBy = (check: PracticeCheck) =>
    agentList(AGENT_IDS.filter((a) => groups.some((g) => g.missing.has(check) && g.agents.includes(a))));
  return [
    {
      ...issue,
      summary:
        `${issue.summary} Judged per agent, since each agent reads only its own files: ` +
        `${partial.map((check) => `${check.label} is missing for ${lackedBy(check)}`).join('; ')}.`,
    },
  ];
}

export function detectAgentPractices(
  files: InstructionFile[],
  aliases: InstructionFile[] = [],
  /** The scan's view of the repository, to resolve an `@` import of a file outside the scanned set (#205). */
  tree?: RepoTree,
  /**
   * `combined`: false when the caller runs detectMissingPractices itself, per agent (#270).
   * `model`: the scan's load model (#410); built from `files` and `aliases` when absent.
   */
  options: { combined?: boolean; model?: LoadModel } = {},
): PromptCiIssue[] {
  if (files.length === 0) return [];
  // Files the per-agent checks run over: every scanned file plus the symlink aliases that are a different tool's file.
  // #277: minus subdirectory memory files, which their agent always reads after an ancestor one, never alone.
  // The ancestor may be a symlink (`CLAUDE.md -> AGENTS.md`): the agent loads it under its own name all the same.
  const model = options.model ?? buildLoadModel(files, aliases);
  const memoryFiles = [...files, ...aliases];
  const targetFiles = [...files, ...aliasesWithNewTarget(model, aliases)].filter((f) => !inheritsAncestorMemory(f, memoryFiles));

  const issues: PromptCiIssue[] = [];
  // ── Per-practice checks (scan combined content) ───────────────────────────
  // pcic-1ik0.3 (PromptCI#158): one info finding per repository listing every
  // practice not found, left out of the health score. In a 43-repository corpus
  // each practice was missing from nearly every repository, so seven separate
  // findings said little about any one repository and set its score.
  if (options.combined !== false) issues.push(...detectMissingPractices(files));

  // ── Per-file behavioral gap check for tool-specific files ──────────────────
  // A tool-specific file is judged with the files its agent reads with it (#410):
  // if CLAUDE.md has no behavioral rules while an AGENTS.md Claude does not read
  // has them, combined-content checks pass but Claude still lacks them. The
  // coarse finding fires when none of the key patterns appear in the file or its
  // load set and some other file has them; the per-check loop below reports a
  // single rule the set lacks.

  const KEY_BEHAVIORAL_PATTERNS = [
    ...CHECKS.find((c) => c.id === 'no-verification-loop')!.patterns,
    ...CHECKS.find((c) => c.id === 'no-honesty-policy')!.patterns,
    ...CHECKS.find((c) => c.id === 'no-scope-control')!.patterns,
    ...CHECKS.find((c) => c.id === 'no-read-before-edit')!.patterns,
  ];

  const hasBehavioralGuidance = (file: InstructionFile) =>
    matchesAny(stripChecklistLines(file.content), KEY_BEHAVIORAL_PATTERNS);

  // #403: the file being judged, and the files read with it, also count for a plain-language
  // form ("Keep scope small"). Such a form still names no file as the source of a gap elsewhere,
  // so `hasBehavioralGuidance` stays the test for the file the finding points to. A plain-language
  // form only ever removes a finding: a file it clears gets no per-rule finding in its place
  // (see settledOnPlainLanguage).
  const KEY_BEHAVIORAL_PHRASINGS = ['no-verification-loop', 'no-honesty-policy', 'no-scope-control', 'no-read-before-edit'].flatMap(
    (id) => CHECKS.find((c) => c.id === id)!.phrasings ?? [],
  );
  const statesBehavioralGuidance = (file: InstructionFile) =>
    hasBehavioralGuidance(file) || matchesAny(stripChecklistLines(file.content), KEY_BEHAVIORAL_PHRASINGS);

  // #410: a per-agent file is judged on what its agent holds with it (agentLoadSet), not alone.
  const loadSets = new Map<InstructionFile, AgentLoadSet | undefined>();
  const loadSetOf = (file: InstructionFile, target: BehaviorTarget): AgentLoadSet | undefined => {
    if (!loadSets.has(file)) loadSets.set(file, agentLoadSet(model, file, target.agentId));
    return loadSets.get(file);
  };
  /** The other rule files the agent reads with `file`: commands and prompts are not standing rules. */
  const companions = (file: InstructionFile, set: AgentLoadSet): InstructionFile[] => {
    const self = resolveLoaded(model, file) ?? file;
    return set.files.filter((f) => f !== self && !isTaskPromptFile(f));
  };
  /**
   * True when another agent, in the same working directory, holds text identical to what this
   * file's agent holds and that text is an AGENTS.md (`CLAUDE.md -> AGENTS.md`, or a CLAUDE.md
   * copied from AGENTS.md, read beside the same AGENTS.md by Codex). Two tool files copied from
   * each other (a GEMINI.md copy of CLAUDE.md) are each still the author's to fix. A guidance gap there is the repository's, which the
   * repository-level practices finding reports, not this agent's: the advice to add rules to
   * this file would be advice to edit the shared text.
   */
  const AGENTS_NAMES = new Set(['AGENTS.md', 'AGENTS.override.md']);
  const sharesItsText = (set: AgentLoadSet, agent: AgentId): boolean => {
    if (set.lazy) return false;
    const mine = set.files.map((f) => f.content);
    return model.contexts.some(
      (c) =>
        c.agent !== undefined && c.agent !== agent && c.cwd === set.context.cwd && c.files.length === mine.length &&
        c.files.some((f) => AGENTS_NAMES.has(path.posix.basename(fileIdPath(f)))) &&
        c.files.every((f, i) => sameInstructionText(f.content, mine[i]!)),
    );
  };
  /**
   * #410: files with no guidance of their own that the coarse check settled on their load set
   * (a companion has guidance, or another agent holds the same text). Like AP4 below, the
   * per-check loop skips them: a rule their set lacks is a gap in the companion's text, not
   * something to add to a file that carries no rules.
   */
  const settledOnLoadSet = new Set<InstructionFile>();
  /** #403: files whose only behavioral rules are plain-language forms. The per-check loop skips them too. */
  const settledOnPlainLanguage = new Set<InstructionFile>();

  // AP4: files that already get the coarse "no behavioral guidance at all"
  // finding below. The per-check loop further down skips these — without
  // this, a file missing ALL guidance got the coarse warning PLUS up to 5
  // granular "missing critical guidance" issues (one per CHECKS entry),
  // inflating the health-score penalty ~6x for a single underlying gap.
  const filesWithNoGuidanceFinding = new Set<string>();

  for (const file of targetFiles) {
    const target = perFileBehaviorTarget(file);
    if (!target) continue;
    // #184: one prose-pointer hint per CLAUDE.md, whether or not it also has rules of its own.
    const forwarding = forwardingOf(file, files, tree, hasBehavioralGuidance);
    const agentsFile = forwarding && pointsToAgents(forwarding) ? agentsFileFor(file, files) : undefined;
    if (importingToolFor(file.path) === 'claude-code' && agentsFile) {
      const hint = prosePointerIssue(file, agentsFile, forwarding?.kind === 'prose' ? forwarding : undefined);
      if (!issues.some((i) => i.id === hint.id)) issues.push(hint);
    }
    if (statesBehavioralGuidance(file)) {
      if (!hasBehavioralGuidance(file)) settledOnPlainLanguage.add(file);
      continue;
    }

    // It lacks behavioral guidance. Is it a forwarding file?
    if (forwarding) {
      if (forwarding.kind === 'import' && forwarding.unread !== undefined) {
        issues.push(unreadImportIssue(file, forwarding.unread));
      }
      continue;
    }

    // #410: the agent reads this file together with others. When one of them has behavioral
    // guidance, the agent has it; when another agent holds the very same text, the gap is shared.
    const set = loadSetOf(file, target);
    if (set && (companions(file, set).some(statesBehavioralGuidance) || sharesItsText(set, target.agentId))) {
      settledOnLoadSet.add(file);
      continue;
    }

    // At least one OTHER file must have behavioral guidance — otherwise the
    // combined-content check already fires and we'd be duplicating the finding.
    // A slash-command file is not a rules file on this side either: its guidance does not reach an agent's standing rules.
    const fileWithGuidance = files.find((f) => f !== file && !isTaskPromptFile(f) && hasBehavioralGuidance(f));
    if (!fileWithGuidance) continue;

    filesWithNoGuidanceFinding.add(file.path);
    // #199: a tool-specific file without rules is advice, not a defect. Several
    // tools read AGENTS.md (or another tool's file) themselves, so whether this
    // file is the only one a tool reads is the author's call.
    issues.push({
      id: perFileBehaviorIssueId(fileIdPath(file)),
      severity: 'info',
      category: 'agent_practices',
      ...legacyFingerprint(
        `No behavioral guidance in ${target.label}`,
        [
          `No behavioral patterns found in ${shownPath(file)}.`,
          `Some behavioral guidance appears in ${shownPath(fileWithGuidance)}.`,
        ],
        `No behavioral guidance in ${target.kind}`,
        [
          `No behavioral patterns found in ${path.basename(file.path)}.`,
          `Some behavioral guidance appears in ${path.basename(fileWithGuidance.path)}.`,
        ],
      ),
      title: `No behavioral guidance in ${target.label}`,
      summary:
        `${target.label} contains none of the behavioral rules PromptCI looks for (verification loop, honesty ` +
        `policy, scope control, read-before-edit), while ${shownPath(fileWithGuidance)} has some. If ` +
        `${target.agent} reads only this file it may work without them. Several tools also read AGENTS.md ` +
        `themselves, so this is a suggestion to check, not a defect, and it does not count toward the health score.`,
      filePaths: [file.path],
      locations: [{ filePath: file.path }],
      evidence: [
        `No behavioral patterns found in ${shownPath(file)}.`,
        `Some behavioral guidance appears in ${shownPath(fileWithGuidance)}.`,
      ],
      recommendation:
        `Consider making the rules reach ${target.agent}: either ${forwardingAdvice(file, target, fileWithGuidance)}, ` +
        `or add the rules to ${target.label} itself, a verification rule above all: in PromptCI's behaviour evals ` +
        `naming the verification command changed what Claude Code did, while scope-control, read-before-edit and ` +
        `honesty sentences made no measurable difference. ${BEHAVIOUR_EVALS_METHOD}.`,
      confidence: 0.5,
      tags: [UNSCORED_TAG],
    });
  }

  // ── Specific guidance cross-file gap check ──────────────────────────────────
  // For each check in CHECKS, if the guidance exists in some file (like AGENTS.md),
  // but is missing in a tool-specific file (which is not a forwarding file),
  // emit a warning.
  for (const check of CHECKS) {
    const sourceFile = files.find((f) => !isTaskPromptFile(f) && matchesAny(stripChecklistLines(f.content), check.patterns));
    if (!sourceFile) continue;

    for (const file of targetFiles) {
      if (file === sourceFile) continue;
      const target = perFileBehaviorTarget(file);
      if (!target) continue;
      if (isForwardingFile(file, files, tree, hasBehavioralGuidance)) continue;
      // AP4: already covered by the coarser "no behavioral guidance at all"
      // finding above — don't also pile on a granular per-check issue.
      if (filesWithNoGuidanceFinding.has(file.path)) continue;
      if (settledOnLoadSet.has(file) || settledOnPlainLanguage.has(file)) continue;
      // #410: a gap in text another agent holds identically is the repository's (see sharesItsText).
      const set = loadSetOf(file, target);
      if (set && sharesItsText(set, target.agentId)) continue;

      // #410: the rule counts as there when any file the agent reads with this one states it.
      const readTogether = [file, ...(set ? companions(file, set) : [])];
      const hasThisGuidance = readTogether.some((f) => {
        const text = stripChecklistLines(f.content);
        return matchesAny(text, check.patterns) || matchesAny(text, check.phrasings ?? []);
      });
      if (!hasThisGuidance) {
        const hash = crypto.createHash('sha1').update(`behavior-gap:${fileIdPath(file)}:${check.id}`).digest('hex').slice(0, 12);
        issues.push({
          id: `per-file-behavioral-gap-${hash}`,
          severity: 'info',
          category: 'agent_practices',
          // 0.4.17 wording, which the fingerprint keeps (see legacyFingerprint).
          ...legacyFingerprint(
            check.noMeasuredEffect !== undefined
              ? `No change suggested: "${check.label}" is not in ${target.label}`
              : `Missing critical guidance "${check.label}" in ${target.label}`,
            [`Guidance pattern not found in ${shownPath(file)}.`, `Guidance defined in ${shownPath(sourceFile)}.`],
            `Missing critical guidance "${check.title.replace('No ', '').replace(' instruction', '')}" in ${target.kind}`,
            [`Guidance pattern not found in ${path.basename(file.path)}.`, `Guidance defined in ${path.basename(sourceFile.path)}.`],
          ),
          // A finding that suggests no change says so in its title (pcic-55dy practices).
          title: check.noMeasuredEffect !== undefined
            ? `No change suggested: "${check.label}" is not in ${target.label}`
            : `Missing critical guidance "${check.label}" in ${target.label}`,
          summary: check.noMeasuredEffect !== undefined
            ? `${target.label} does not have the "${check.label}" guidance that ${shownPath(sourceFile)} has. ` +
              `Listed for information only: PromptCI's behaviour evals found this sentence made no measurable difference ` +
              `to what Claude Code did, and the finding does not count toward the health score.`
            : `${target.label} lacks the critical behavioral guidance on "${check.label}" ` +
            `which is defined in ${shownPath(sourceFile)}. If ${target.agent} reads only ${target.label}, ` +
            `it may miss this rule. Several tools also read AGENTS.md themselves, so this is a suggestion to ` +
            `check, not a defect, and it does not count toward the health score.`,
          filePaths: [file.path, sourceFile.path],
          locations: [{ filePath: file.path }],
          evidence: [`Guidance pattern not found in ${shownPath(file)}.`, `Guidance defined in ${shownPath(sourceFile)}.`],
          // pcic-55dy: a practice whose sentence made no measurable difference is
          // reported for information, with the evidence and no fix text.
          recommendation:
            check.noMeasuredEffect !== undefined
              ? `No change suggested: ${check.noMeasuredEffect}. ${BEHAVIOUR_EVALS_METHOD}.`
              : `Consider adding the missing guidance to ${target.label} (e.g., "${check.recommendation.replace('Add a rule such as: ', '').replace(/"/g, '')}") ` +
                `or ${forwardingAdvice(file, target, sourceFile)}.`,
          ...(check.noMeasuredEffect === undefined && check.fixRecipe ? { fixRecipe: check.fixRecipe } : {}),
          confidence: 0.5,
          tags: check.noMeasuredEffect !== undefined ? [UNSCORED_TAG, NO_CHANGE_TAG] : [UNSCORED_TAG],
        });
      }
    }
  }

  // ── BUG-007: Agent-behavior section in copilot-instructions.md ──────────────
  // Copilot-instructions.md is scoped to GitHub Copilot. When it contains a
  // section heading like "## Agent Behavior" or "## Behavior Rules", the author
  // likely intended it as an AGENTS.md-style file and mis-placed it. Flag this
  // so the content can be moved or the structure clarified.
  //
  // Only fires when the section ALSO contains at least one agent-practice pattern —
  // a heading alone could be a coincidence ("Behavior" in a broader context).
  const AGENT_BEHAVIOR_HEADING_RE =
    /^#{1,4}\s+(?:agent\s+behavior|ai\s+behavior|agent\s+rules|behavior\s+rules|agent\s+instructions)\b/im;

  const copilotAgentBehaviorId = (p: string) => {
    const h = crypto.createHash('sha1').update(`copilot-agent-behavior:${p}`).digest('hex').slice(0, 12);
    return `copilot-agent-behavior-${h}`;
  };

  const hasGeneralBehaviorOnlyInCopilot = () => {
    const copilotFiles = files.filter(isCopilotInstructionsFile);
    if (copilotFiles.length === 0) return false;

    const hasGuidanceInCopilot = copilotFiles.some(hasBehavioralGuidance);
    if (!hasGuidanceInCopilot) return false;

    const otherFiles = files.filter(f => !isCopilotInstructionsFile(f) && f.fileType !== 'readme' && f.fileType !== 'docs');
    return !otherFiles.some(hasBehavioralGuidance);
  };

  if (hasGeneralBehaviorOnlyInCopilot()) {
    const copilotFile = files.find(isCopilotInstructionsFile)!;
    issues.push({
      id: copilotAgentBehaviorId(fileIdPath(copilotFile)),
      severity: 'warning',
      category: 'structure',
      title: 'General behavioral guidance placed only in Copilot instructions',
      summary:
        'General agent behavioral rules (verification loop, honesty policy, etc.) appear only in ' +
        'Copilot-specific instruction files. Other agents (Claude, Cursor, etc.) will likely ' +
        'not see these rules.',
      filePaths: [copilotFile.path],
      locations: [{ filePath: copilotFile.path }],
      evidence: ['Behavioral directives found only in Copilot-specific files.'],
      recommendation:
        'Move general agent behavior rules to AGENTS.md or CLAUDE.md so all agents benefit. ' +
        'Keep copilot-instructions.md focused on Copilot-specific context.',
      confidence: 0.7,
    });
  }

  for (const file of files) {
    if (file.fileType !== 'copilot') continue;
    if (!AGENT_BEHAVIOR_HEADING_RE.test(file.content)) continue;
    if (!matchesAny(file.content, KEY_BEHAVIORAL_PATTERNS)) continue;

    // Check if we already flagged this via general-behavior-only check
    if (issues.some(i => i.id === copilotAgentBehaviorId(fileIdPath(file)))) continue;

    issues.push({
      id: copilotAgentBehaviorId(fileIdPath(file)),
      severity: 'warning',
      category: 'structure',
      title: 'Agent-behavior section in copilot-instructions.md',
      summary:
        'copilot-instructions.md contains an "Agent Behavior" (or similar) heading with ' +
        'agent-practice directives. This file is scoped to GitHub Copilot; agent behavioral ' +
        'rules are typically placed in AGENTS.md or CLAUDE.md where all agents can read them.',
      filePaths: [file.path],
      locations: [{ filePath: file.path }],
      evidence: ['Agent behavioral directives found inside a Copilot-specific instruction file.'],
      recommendation:
        'Move agent behavior rules to AGENTS.md or CLAUDE.md, or copy them there so all agents ' +
        'benefit. Keep copilot-instructions.md focused on Copilot-specific context (repo structure, ' +
        'technology stack, Copilot feature preferences).',
      confidence: 0.65,
    });
  }

  // ── "Do not edit" in human-maintained files ───────────────────────────────
  // Flag instruction files that contain a "do not edit" / "auto-generated"
  // header but are clearly human-maintained (no generator comment nearby).
  for (const file of files) {
    const first500 = file.content.slice(0, 500);
    const header = doNotEditHeader(file.content);
    const doNotEditMatch = header && { 0: header.match, index: header.index };
    const hasDoNotEdit = !!doNotEditMatch;
    const hasGeneratorNote = AUTO_GENERATED_RE.test(first500);
    // AP2: DO_NOT_EDIT_RE searches the first 500 chars of the file, not just
    // the first line — a header on line 8 was previously always reported at
    // the hardcoded lines 1-3. Compute the REAL line the match landed on.
    const doNotEditLine = doNotEditMatch ? lineNumberAtOffset(file.content, doNotEditMatch.index) : 1;

    const missing = hasDoNotEdit && hasGeneratorNote && file.lineCount > 5 ? staleSource(file, doNotEditLine, files, tree) : null;

    if (hasDoNotEdit && !hasGeneratorNote) {
      // Case 1 (original): "do not edit" present but NO generator note.
      issues.push({
        id: doNotEditIssueId(fileIdPath(file)),
        severity: 'warning',
        category: 'agent_practices',
        title: '"Do not edit" header in human-maintained instruction file',
        summary:
          `This instruction file starts with a "do not edit" directive but does not appear to be auto-generated. ` +
          `Humans and agents need to update instruction files regularly — this header may prevent necessary edits.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: doNotEditLine, endLine: doNotEditLine }],
        evidence: [doNotEditMatch![0].trim()],
        recommendation:
          'Remove the "do not edit" header, or add a clear generator comment explaining which tool generates this file.',
        confidence: 0.8,
      });
    } else if (missing) {
      // A generated-file stamp is almost always true: the bench's labelled stamps (rule syncers,
      // doc generators, per-tool copies, generators outside the repository) were all accurate, and
      // a file's length says nothing about who writes it. What the repository can show is a stamp
      // that points at a source or generator that is not there: an agent told to "edit
      // docs/agents.yaml and regenerate" has nothing to edit. Only that is reported.
      const autoGenId = (p: string) => {
        const hash = crypto.createHash('sha1').update(`auto-gen-header:${p}`).digest('hex').slice(0, 12);
        return `auto-gen-header-${hash}`;
      };
      const cited = missing.map((p) => `\`${p}\``).join(', ');
      issues.push({
        id: autoGenId(fileIdPath(file)),
        severity: 'warning',
        category: 'agent_practices',
        title: 'Auto-generated header points at a source that is not in the repository',
        summary:
          `This instruction file has a "generated — do not edit" header that names ${cited}, which does not appear ` +
          `to exist in the repository. If the source or generator was moved or removed, the header may now stop ` +
          `agents and humans from updating the file, with nothing to regenerate it from.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: doNotEditLine, endLine: doNotEditLine }],
        evidence: [doNotEditMatch![0].trim(), `Not found: ${missing.join(', ')}`],
        recommendation:
          'Point the header at the current source and generator, or, if the file is now maintained by hand, ' +
          'remove the "do not edit" header.',
        confidence: 0.7,
      });
    }

    const claudeTag = claudeXmlTagIssue([file]);
    if (claudeTag) issues.push(claudeTag);
  }

  // The Claude-tag check is gated by file type, and `AGENTS.md -> CLAUDE.md` is an AGENTS.md to every
  // tool that reads that name: run it for such an alias, against the real content. (An alias of a file
  // that is already "not Claude" would only repeat the real file's finding, so it is left out.) The
  // other per-type content checks above are not repeated for aliases: "do not edit" is type-independent,
  // and the Copilot agent-behavior check assumes copilot-instructions.md is Copilot-only, which a link
  // to AGENTS.md is not. Several links to one file give ONE finding that lists every link.
  for (const group of groupAliasesByTarget(aliasesWithNewType(files, aliases, isClaudeTagType))) {
    const claudeTag = claudeXmlTagIssue(group);
    if (claudeTag) issues.push(claudeTag);
  }

  return issues;
}
