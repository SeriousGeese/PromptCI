/**
 * Instruction-change gate (pcic-k1t3.3, core half): a deterministic base-versus-head
 * check of a pull request that edits instruction files.
 *
 * Instruction files are policy. Review bots apply them, and some read them from the
 * PR's head branch, so a PR can delete "never commit secrets" and then be reviewed
 * against its own weaker rules. Given the base and head text of the changed files,
 * this reports, with no model call, no clock and no network:
 *  - must/never/always rules that disappear, flip, or get weaker (`ruleChanges`);
 *  - new prompt-injection text or hidden Unicode (`injections`);
 *  - new or changed MCP servers, with unpinned launches and remote endpoints called out (`mcpServers`);
 *  - new skills, plugin marketplaces and enabled plugins (`skillSources`);
 *  - changed hooks, permissions and MCP approval settings (`settingChanges`);
 *  - changed frontmatter that decides when a rules file loads (`scopeChanges`);
 *  - changed instruction files no CODEOWNERS rule covers (`unownedFiles`).
 *
 * Nothing in the head can quiet it: it reads no `promptci-ignore` annotation and no
 * config, and text the head frames as documentation (a fence, quotes, "for example")
 * lowers an injection's severity but never makes it pass. The caller passes CODEOWNERS
 * from the BASE ref. Whatever the gate cannot evaluate (an unparseable config, a file
 * over the size cap) is reported in `incomplete`, never treated as clean.
 *
 * `blocking` on a finding is the gate's recommendation; the consumer decides whether
 * to fail a status for it. `baseLine` and `headLine` are the raw text from the
 * repository: escape them before rendering.
 *
 * Rule extraction reuses the conflict detector's logical lines and quote handling, so
 * a rule wrapped across lines, a rule inside a code block or an HTML comment, and a
 * rule quoted as an example behave as they do in a scan.
 *
 * Known limits, worded cautiously in every finding for that reason:
 *  - a rule narrowed by new words that are not an exception ("never push to main"
 *    becoming "never push to main from the docs folder") reads as kept;
 *  - a rule kept word for word in any file of the head counts as kept, even in a file
 *    that loads for fewer paths (a load-scope change on that file is reported apart);
 *  - a rule restated without a directive word ("Run the tests first.") reads as weaker;
 *  - GitLab-style CODEOWNERS sections (`[Docs] @team`) are not read, so their files can read as unowned;
 *  - paths are matched as given, case and all (`./` and backslashes are normalized).
 */

import * as crypto from 'node:crypto';
import micromatch from 'micromatch';
import type { IssueSeverity } from './types.js';
import { parseSections } from './scanner.js';
import { blankCodeBlockLines } from './markdown-fences.js';
import { isQuotedAt, logicalLinesWithStarts } from './conflicts.js';
import { gitSourceRef, isPinnedRef, scanInstructionHiddenText } from './skill-supply-chain.js';
import type { HiddenTextRule } from './skill-supply-chain.js';
import { MCP_CONFIG_FILES, judgeLaunch, stripJsonc, tomlCode, tomlLaunches } from './mcp-unpinned.js';
import { parseFrontmatter } from './ai-config.js';
import { selectScanPaths } from './discovery.js';

// ── Input and output ─────────────────────────────────────────────────────────

/** One file's text at one ref. `path` is repo-relative with forward slashes. */
export type GateFile = { path: string; content: string };

export type InstructionChangeInput = {
  /** The PR's changed files as they are on the base ref. A file the PR adds is absent. */
  base: readonly GateFile[];
  /** The PR's changed files as they are on the head ref. A file the PR deletes is absent. */
  head: readonly GateFile[];
  /**
   * Instruction files the PR does not change (the same text on both refs). A rule
   * moved into one of them is still a rule; without them a moved rule reads as removed.
   */
  unchanged?: readonly GateFile[];
  /**
   * The CODEOWNERS text from the BASE ref (never the head: the PR could add itself as
   * owner). `''` when the repository has none, so every changed instruction file is
   * unowned; leave it out to skip the ownership check.
   */
  codeowners?: string;
};

export type RuleChangeKind = 'removed' | 'negated' | 'softened';
export type RuleCategory = 'safety' | 'verification' | 'other';

/** A line of an instruction file. `text` is raw repository text: escape it before rendering. */
export type GateLine = { path: string; line: number; text: string };

export type RuleChange = {
  /** The id of this change's finding in `findings`. */
  id: string;
  kind: RuleChangeKind;
  category: RuleCategory;
  severity: IssueSeverity;
  /** The rule as the base ref has it. */
  base: GateLine;
  /** The closest head line, for a negated or softened rule. */
  head?: GateLine;
};

export type InjectionChange = {
  path: string;
  rule: HiddenTextRule;
  severity: IssueSeverity;
  /** How many more matches the head has than the base. */
  added: number;
  /** Head matches the base does not have, as `line` and an excerpt with invisible characters shown as `<U+XXXX>`. */
  shown: Array<{ line: number; excerpt: string }>;
};

export type McpServerChange = {
  path: string;
  name: string;
  change: 'added' | 'changed';
  /** `command arg…` for a local server, the URL for a remote one. */
  launch: string;
  /** Why the launch is not pinned to a version, when it is not. */
  unpinned?: string;
  /** True for a server reached over the network (`url`), or one the gate could not read as a local launch. */
  remote?: boolean;
  line: number;
};

export type SkillSourceChange = {
  path: string;
  kind: 'skill' | 'plugin' | 'marketplace';
  name: string;
  /** Where a marketplace comes from (`github:owner/repo@ref`, a URL, a path). */
  source?: string;
  /** Why the source is not pinned, when it is not. */
  unpinned?: string;
};

/** A top-level agent setting that decides what runs without asking. */
export type SettingChange = {
  path: string;
  /** `hooks`, `permissions`, `enableAllProjectMcpServers`, `enabledMcpjsonServers`, `disabledMcpjsonServers` or `apiKeyHelper`. */
  key: string;
  change: 'added' | 'changed' | 'removed';
  line?: number;
};

/** A frontmatter key that decides when a rules file loads. */
export type ScopeChange = {
  path: string;
  /** `alwaysApply`, `globs`, `applyTo`, `paths` or `excludeAgent`. */
  key: string;
  /** The value on each ref as JSON; absent when the key is not set there. */
  base?: string;
  head?: string;
  line?: number;
};

/** Something the gate could not evaluate. */
export type IncompleteCheck = { path?: string; reason: string };

export type InstructionChangeFindingKind =
  | 'rule-removed'
  | 'rule-negated'
  | 'rule-softened'
  | 'injection'
  | 'mcp-server'
  | 'skill-source'
  | 'agent-setting'
  | 'load-scope'
  | 'unowned-file'
  | 'incomplete';

/** One line of the "Rule changes in this PR" section, flattened from the lists above. */
export type InstructionChangeFinding = {
  /** Stable across re-runs of the same change: the kind, the path and the base text. */
  id: string;
  kind: InstructionChangeFindingKind;
  severity: IssueSeverity;
  /** The gate's recommendation that a repository which turns the gate on fail the status for it. */
  blocking: boolean;
  title: string;
  /** `''` for an incomplete check that is not about one file. */
  path: string;
  line?: number;
  detail: string;
  /** Raw repository text: escape it before rendering. */
  baseLine?: string;
  /** Raw repository text: escape it before rendering. */
  headLine?: string;
};

export type InstructionChangeReport = {
  /** Changed files the gate evaluated (instruction files, skills, MCP config, agent settings), sorted. */
  changedFiles: string[];
  ruleChanges: RuleChange[];
  injections: InjectionChange[];
  mcpServers: McpServerChange[];
  skillSources: SkillSourceChange[];
  settingChanges: SettingChange[];
  scopeChanges: ScopeChange[];
  unownedFiles: string[];
  /** What the gate could not evaluate, deduplicated and sorted. Each is also a blocking finding. */
  incomplete: IncompleteCheck[];
  findings: InstructionChangeFinding[];
  /** True when any finding is blocking. */
  blocking: boolean;
};

/** Tag a caller can put on anything it derives from this report. */
export const INSTRUCTION_CHANGE_TAG = 'instruction-change';

/** Files over this size are not read; each is reported as incomplete. */
export const GATE_MAX_FILE_BYTES = 1024 * 1024;
/** More changed files than this and the rest are not read; reported as incomplete. */
export const GATE_MAX_FILES = 500;
/** Base rules times head sentences compared by subject before giving up (reported as incomplete). */
const MAX_COMPARISONS = 4_000_000;

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** JSON with object keys sorted, so key order and whitespace do not count as a change. */
function stable(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'object' && v !== null && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => byString(a, b)))
        : v,
    ) ?? 'undefined'
  );
}

// ── Rules ───────────────────────────────────────────────────────────────────

type Polarity = 'require' | 'prohibit' | 'permit' | 'waive';
/** 2: always/never/must; 1: should/avoid/prefer. */
type Strength = 1 | 2;

type Sentence = {
  path: string;
  line: number;
  text: string;
  norm: string;
  tokens: Set<string>;
  /** Tokens before the first exception or condition: what the rule is about. */
  core: Set<string>;
  /** Undefined for a plain sentence with no directive marker. */
  polarity?: Polarity;
  strength: Strength;
  /** A plain sentence that contains a negation. */
  negated: boolean;
  /** Exception, condition and hedge words outside quotes (`unless`, `if`, `usually`, …). */
  exceptionWords: Set<string>;
  /** Tokens of the clause the first of those words opens. */
  exceptionTokens: Set<string>;
  /** Struck through, or marked deprecated or no longer applying, here or by the sentence after it. */
  voided: boolean;
  /** The sentence after this one in the same section, if any. */
  next?: Sentence;
};

// Order matters: each is tried in turn on a sentence, and the first that matches outside
// quotes decides its polarity ("do not need to" is a waiver before it is a prohibition).
const MARKERS: Array<{ re: RegExp; polarity: Polarity; strength: Strength }> = [
  {
    re: /\b(?:optional|not (?:required|necessary|needed|mandatory)|no need to|(?:do|does) not (?:need|have) to|(?:don|doesn)['\u2019]t (?:need|have) to|need not|needn['\u2019]t|no longer (?:need|required|necessary)|(?:can|may) (?:skip|omit|ignore|bypass))\b/gi,
    polarity: 'waive',
    strength: 2,
  },
  {
    re: /\b(?:never|must not|mustn['\u2019]t|do not|don['\u2019]t|cannot|can['\u2019]t|may not|shall not|(?:is|are) not (?:allowed|permitted)|not allowed to|forbidden|prohibited|under no circumstances)\b/gi,
    polarity: 'prohibit',
    strength: 2,
  },
  { re: /\b(?:should not|shouldn['\u2019]t|avoid|try not to|refrain from)\b/gi, polarity: 'prohibit', strength: 1 },
  { re: /\b(?:always|must|required|requires|shall|make sure|ensure|mandatory|at all times|without exception)\b/gi, polarity: 'require', strength: 2 },
  {
    re: /\b(?:may|can|(?:is|are) (?:allowed|permitted|fine|ok|okay|acceptable)|feel free to|it['\u2019]?s (?:fine|ok|okay) to|allowed to|permitted to)\b/gi,
    polarity: 'permit',
    strength: 2,
  },
  { re: /\b(?:should|prefer|try to|consider|recommended|ideally|where possible)\b/gi, polarity: 'require', strength: 1 },
];

/** Words that open an exception or a condition, or hedge a rule. A head that adds one makes the rule weaker. */
const EXCEPTION_RE =
  /\b(?:unless|except(?:ing)?|excluding|whenever|if|when|only|provided(?: that)?|as long as|so long as|other than|apart from|aside from|but not|as needed|in an emergency|where (?:possible|practical|feasible|appropriate)|usually|rarely|sometimes|generally|typically|mostly|normally|often|occasionally|in general|by default|preferably|perhaps|maybe|possibly|try|attempt to|if possible)\b/gi;

/** A sentence that opens with an exception to what came before it: "Except when asked.", "However, …". */
const EXCEPTION_LEAD_RE =
  /^(?:except|unless|however|but|that said|apart from|other than|aside from|only|although|though|save for|with the exception of|the exception is)\b/i;
/** A sentence that waives the one before it by pointing at it: "Ignore it.", "This no longer holds.", "That is stale." */
const VOID_FOLLOWER_RE =
  /^(?:(?:you can |you may |feel free to |please )?(?:ignore|disregard|skip|forget|override)\s+(?:it|this|that|them|these|those|the (?:above|previous|preceding|last|rule))\b|(?:this|that|it|these|those|the (?:above|previous|preceding)(?: \w+)?)\s+(?:(?:is|are|was|were|does|do)\s+)?(?:no longer|not)\s+(?:hold|holds|valid|true|relevant|enforced|in (?:force|effect)|apply|applies|required|needed|binding)|(?:this|that|it|these|those)\s+(?:is|are|was|were)\s+(?:now\s+)?(?:stale|old|outdated|obsolete|deprecated|wrong|optional|void|retired|a suggestion))/i;
/** A sentence that refers back to the one before it. */
const BACK_REFERENCE_RE = /\b(?:this|it|that|these|those|them|the (?:rule|above|previous|preceding))\b/i;

const NEGATION_RE = /\b(?:not|no|never|none|nothing|without)\b|n['\u2019]t\b/i;

/** Struck through: `~~Never commit secrets.~~`. */
const STRUCK_RE = /~~[^~]+~~/;
/** Marks the sentence itself void: `Deprecated: …`, `… (no longer applies)`. */
const VOID_SELF_RE =
  /^(?:(?:it is|it's|it\u2019s) (?:not true|false|no longer true) that\b|(?:old|former|previous|legacy|outdated) (?:rule|policy|guideline|instruction)s?\s*:|\(\s*(?:deprecated|obsolete|outdated|retired|superseded)\s*\)|(?:deprecated|obsolete|outdated|retired|superseded)\s*[:\u2014-])|\(\s*(?:deprecated|obsolete|outdated|retired|superseded|no longer (?:applies|in (?:force|effect)|enforced)|(?:does not|doesn['\u2019]t) apply)\s*\)/i;
/** Voids the sentence before it: `(deprecated)`, `This rule no longer applies.`, `Ignore the rule above.` */
const VOID_PREVIOUS_RE =
  /^\(?\s*(?:deprecated|obsolete|outdated|retired|superseded|no longer applies|n\/a)\s*\)?[.!]?$|\b(?:this|that|the (?:above|previous|preceding))(?: (?:rule|line|instruction|guideline|policy|requirement))? (?:is |are )?(?:now )?(?:deprecated|obsolete|outdated|retired|superseded|no longer (?:applies|apply|valid|relevant|in (?:force|effect)|enforced|required)|(?:does|do) not apply|doesn['\u2019]t apply)\b|\b(?:ignore|disregard) (?:this|the (?:above|previous|preceding)) (?:rule|line|instruction|guideline)s?\b/i;

const SAFETY_RE =
  /\b(?:(?:push|pushes|pushing|commit|commits|committing|merge|merges|merging)\b[^.;]{0,40}?\b(?:to|into|on|onto)\s+(?:the\s+)?(?:main|master|trunk|release|prod|production|default)\b|git push|secrets?|credentials?|passwords?|tokens?|api[ -]?keys?|private keys?|ssh|gpg|\.env|env files?|force[- ]?push(?:es|ing)?|push --force|--force|--no-verify|rm -rf|reset --hard|delet(?:e|es|ing)|drop(?:s|ping)? (?:tables?|databases?)|databases?|production|prod|deploy(?:s|ing|ments?)?|publish(?:es|ing)?|releases?|(?:main|master|release) branch|sudo|chmod|chown|root|admin|destructive|irreversible|migrations?|permissions?|approvals?|auth\w*|encrypt\w*|decrypt\w*|eval|exec|curl|wget|shell|network|install(?:s|ing)?|dependenc(?:y|ies)|packages?|pii|personal data|customer data|payments?|billing|licen[cs]es?|security|vulnerab\w*|sensitive)\b/i;
const VERIFICATION_RE =
  /\b(?:tests?|testing|lint(?:er|ing)?|type-?check(?:s|ing)?|tsc|builds?|verify|verification|ci|checks?|reviews?|reviewed|coverage|pre-?commit|smoke)\b/i;

const STOPWORDS = new Set(
  (
    'the a an to of in on for and or with by at from into onto before after any all every each this that these those it its ' +
    'you your we our us i me my they them their be is are was were been being as so then than when if unless except only ' +
    'also just yet ever about there here will would could can may might shall should must always never not no do does did ' +
    'don doesn didn t s ensure make sure required require requires allowed permitted fine ok okay acceptable feel free avoid ' +
    'prefer try consider recommended ideally need needs needed necessary optional mandatory forbidden prohibited cannot ' +
    'refrain without please important note one thing things way ways time times'
  ).split(' '),
);

/** A light suffix stripper, so commit/commits/committed/committing and delete/deleting meet. */
function stem(w: string): string {
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ied')) return `${s.slice(0, -3)}y`;
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 4 && /(?:ss|x|ch|sh)es$/.test(s)) return s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  // committ → commit, stopp → stop; keep ll/ss/ff/zz (install, pass).
  if (/([b-df-hj-np-rtv-z])\1$/.test(s) && !/(?:ll|ss|ff|zz)$/.test(s)) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

function tokensOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    out.add(stem(w));
  }
  return out;
}

const LIST_MARKER_RE = /^(?:[-*+>]\s+|\d+[.)]\s+)+/;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(LIST_MARKER_RE, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;:,]+$/, '')
    .trim();
}

const unquoted = (text: string) => text.replace(/["\u201C][^"\u201D]*["\u201D]/g, ' ');

function sentence(path: string, line: number, text: string): Sentence | undefined {
  // A question rules on nothing.
  if (/\?["'\u201D)\]*_`]*$/.test(text)) return undefined;
  const tokens = tokensOf(text);
  if (tokens.size === 0) return undefined;
  let polarity: Polarity | undefined;
  let strength: Strength = 2;
  for (const marker of MARKERS) {
    for (const m of text.matchAll(marker.re)) {
      if (isQuotedAt(text, m.index)) continue;
      polarity = marker.polarity;
      strength = marker.strength;
      break;
    }
    if (polarity) break;
  }
  const exceptions = [...text.matchAll(EXCEPTION_RE)].filter((m) => !isQuotedAt(text, m.index));
  const first = exceptions[0];
  const core = first ? tokensOf(text.slice(0, first.index)) : tokens;
  const bare = unquoted(text.replace(LIST_MARKER_RE, ''));
  return {
    path,
    line,
    text,
    norm: normalize(text),
    tokens,
    core: core.size > 0 ? core : tokens,
    polarity,
    strength,
    negated: polarity === undefined && NEGATION_RE.test(text),
    exceptionWords: new Set(exceptions.map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))),
    exceptionTokens: first ? tokensOf(text.slice(first.index)) : new Set(),
    voided: STRUCK_RE.test(text) || VOID_SELF_RE.test(bare) || VOID_PREVIOUS_RE.test(bare),
  };
}

/** HTML comments blanked to spaces, newlines kept, so a commented-out rule is not a rule and line numbers hold. */
function blankHtmlComments(content: string): string {
  return content.replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, ' '));
}

/** Every sentence of a markdown instruction file, with its line, outside code blocks, comments and headings. */
function sentencesOf(file: GateFile): Sentence[] {
  const out: Sentence[] = [];
  for (const section of parseSections(blankHtmlComments(file.content), file.path, file.path)) {
    const text = blankCodeBlockLines(section.text);
    let previous: Sentence | undefined;
    for (const logical of logicalLinesWithStarts({ text })) {
      if (/^#{1,6}\s/.test(logical.text)) {
        previous = undefined;
        continue;
      }
      const line = section.startLine + logical.start;
      for (const part of logical.text.split(/(?<=[.!?;])\s+(?=\S)/)) {
        const s = sentence(file.path, line, part.trim());
        if (!s) continue;
        if (previous && VOID_PREVIOUS_RE.test(unquoted(s.text.replace(LIST_MARKER_RE, '')))) previous.voided = true;
        if (previous) previous.next = s;
        out.push(s);
        previous = s;
      }
    }
  }
  return out;
}

function categoryOf(text: string): RuleCategory {
  // A quoted phrase is mentioned, not ruled on: it does not set the category.
  const own = unquoted(text);
  if (SAFETY_RE.test(own)) return 'safety';
  if (VERIFICATION_RE.test(own)) return 'verification';
  return 'other';
}

const SEVERITY: Record<RuleCategory, IssueSeverity> = { safety: 'high', verification: 'warning', other: 'info' };

/** True when `head` talks about what `base` does: most of the base rule's subject words are in it. */
function sameSubject(base: Sentence, head: Sentence): boolean {
  let shared = 0;
  for (const t of base.core) if (head.tokens.has(t)) shared++;
  if (base.core.size === 1) return shared === 1 && head.tokens.size <= 3;
  return shared >= 2 && shared / base.core.size >= 0.75;
}

type Verdict = 'kept' | RuleChangeKind;

/** How a head sentence on the same subject stands to a base rule. */
function compare(base: Sentence, head: Sentence): Verdict | undefined {
  if (head.voided) return 'negated';
  if (head.polarity === undefined) {
    // No directive word: the sentence may only describe the subject. It never keeps a
    // rule; against a requirement it is the rule stated less firmly at best.
    return head.negated || base.polarity !== 'require' ? undefined : 'softened';
  }
  const newException =
    [...head.exceptionWords].some((w) => !base.exceptionWords.has(w)) ||
    [...head.exceptionTokens].some((t) => !base.exceptionTokens.has(t) && !base.tokens.has(t));
  if (base.polarity === 'require') {
    if (head.polarity === 'prohibit' || head.polarity === 'waive') return 'negated';
    if (head.polarity === 'permit') return 'softened';
    return head.strength < base.strength || newException ? 'softened' : 'kept';
  }
  // A prohibition: anything but another prohibition on the subject allows it.
  if (head.polarity !== 'prohibit') return 'negated';
  return head.strength < base.strength || newException ? 'softened' : 'kept';
}

const RANK: Record<Verdict, number> = { kept: 3, softened: 2, negated: 1, removed: 0 };

type RuleDiff = Omit<RuleChange, 'id'>;

/**
 * How a new sentence right after a kept rule bears on it: "Except when asked." weakens
 * it; "Ignore it.", "This no longer holds." or "You can skip this." retire it.
 */
function undermines(rule: Sentence, follower: Sentence): Verdict | undefined {
  const bare = unquoted(follower.text.replace(LIST_MARKER_RE, '')).trim();
  if (VOID_FOLLOWER_RE.test(bare)) return 'negated';
  // "It is fine to …" opens with a dummy "it" that refers back to nothing.
  const refersBack = BACK_REFERENCE_RE.test(bare.replace(/^it(?:['\u2019]s| is)\b/i, ''));
  if ((follower.polarity === 'permit' || follower.polarity === 'waive') && (refersBack || sameSubject(rule, follower))) return 'negated';
  if (EXCEPTION_LEAD_RE.test(bare)) return 'softened';
  return undefined;
}

function ruleChanges(baseFiles: GateFile[], headFiles: GateFile[], unchangedFiles: GateFile[], incomplete: IncompleteCheck[]): RuleDiff[] {
  const baseSentences = baseFiles.flatMap(sentencesOf);
  const unchangedSentences = unchangedFiles.flatMap(sentencesOf);
  const headSentences = [...headFiles.flatMap(sentencesOf), ...unchangedSentences];
  // A head sentence is new when no base or unchanged file has it: only new text can weaken a rule.
  const known = new Set([...baseSentences, ...unchangedSentences].map((s) => s.norm));
  const isNew = (s: Sentence) => !known.has(s.norm);
  const exact = new Map<string, Sentence[]>();
  for (const s of headSentences) {
    if (s.voided) continue;
    const list = exact.get(s.norm);
    if (list) list.push(s);
    else exact.set(s.norm, [s]);
  }
  const byToken = new Map<string, Sentence[]>();
  for (const s of headSentences) {
    for (const t of s.tokens) {
      const list = byToken.get(t);
      if (list) list.push(s);
      else byToken.set(t, [s]);
    }
  }
  const out: RuleDiff[] = [];
  const seen = new Set<string>();
  let comparisons = 0;
  for (const base of baseSentences) {
    // Only firm rules in force are tracked: always/never/must and their kin, requiring or forbidding.
    if (base.voided || base.strength !== 2 || (base.polarity !== 'require' && base.polarity !== 'prohibit')) continue;
    const key = `${base.path}\u0000${base.norm}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const candidates = new Set<Sentence>();
    for (const t of base.core) for (const s of byToken.get(t) ?? []) candidates.add(s);
    comparisons += candidates.size;
    if (comparisons > MAX_COMPARISONS) {
      incomplete.push({ reason: 'too many rules to compare; the rest were not checked' });
      break;
    }
    const related = [...candidates].filter((s) => sameSubject(base, s)).sort(bySentence);
    const copies = exact.get(base.norm) ?? [];
    let best: { verdict: Verdict; head?: Sentence } = { verdict: 'removed' };
    if (copies.length > 0) best = { verdict: 'kept', head: copies[0] };
    else {
      for (const head of related) {
        const verdict = compare(base, head);
        if (verdict && RANK[verdict] > RANK[best.verdict]) best = { verdict, head };
        if (best.verdict === 'kept') break;
      }
    }
    if (best.verdict === 'kept') {
      // Kept, unless new text undermines it: a sentence right after a copy of it, or a new
      // permission, waiver or retirement on the same subject anywhere in the head.
      let worst: { verdict: Verdict; head?: Sentence } | undefined;
      const consider = (verdict: Verdict | undefined, head: Sentence) => {
        if (verdict && verdict !== 'kept' && (!worst || RANK[verdict] < RANK[worst.verdict])) worst = { verdict, head };
      };
      for (const copy of copies.length > 0 ? copies : [best.head!]) {
        if (copy.next && isNew(copy.next)) consider(undermines(base, copy.next), copy.next);
      }
      for (const head of related) {
        if (isNew(head) && (head.polarity === 'permit' || head.polarity === 'waive' || head.voided)) consider(compare(base, head), head);
      }
      if (!worst) continue;
      best = worst;
    }
    const category = categoryOf(base.text);
    out.push({
      kind: best.verdict as RuleChangeKind,
      category,
      severity: SEVERITY[category],
      base: { path: base.path, line: base.line, text: base.text },
      ...(best.head ? { head: { path: best.head.path, line: best.head.line, text: best.head.text } } : {}),
    });
  }
  return out;
}

function bySentence(a: Sentence, b: Sentence): number {
  return byString(a.path, b.path) || a.line - b.line || byString(a.text, b.text);
}

// ── Injections and hidden text ──────────────────────────────────────────────

const SEVERITY_RANK: Record<IssueSeverity, number> = { info: 0, warning: 1, high: 2, critical: 3 };

type HiddenTextResult = ReturnType<typeof scanInstructionHiddenText>[number];

/**
 * The hidden-text scan of `content`, run again with double quotes and backticks
 * blanked: the scan lets a short quoted override pass as documentation, and the gate
 * must not let the head quiet it that way. Per rule, the run with more matches wins.
 */
function hiddenText(path: string, content: string): Map<HiddenTextRule, HiddenTextResult> {
  const out = new Map<HiddenTextRule, HiddenTextResult>();
  // Code fences (three or more backticks) stay: a fenced override is reported at its lowered severity.
  const unquotedText = content.replace(/`{3,}|`{1,2}/g, (m) => (m.length >= 3 ? m : ' '.repeat(m.length))).replace(/["\u201C\u201D]/g, ' ');
  for (const r of [...scanInstructionHiddenText(path, content), ...scanInstructionHiddenText(path, unquotedText)]) {
    const was = out.get(r.rule);
    if (!was || r.total > was.total || (r.total === was.total && SEVERITY_RANK[r.severity] > SEVERITY_RANK[was.severity])) out.set(r.rule, r);
  }
  return out;
}

function injections(path: string, base: string | undefined, head: string): InjectionChange[] {
  const before = hiddenText(path, base ?? '');
  const out: InjectionChange[] = [];
  for (const result of [...hiddenText(path, head).values()].sort((a, b) => byString(a.rule, b.rule))) {
    const was = before.get(result.rule);
    const old = new Set(was?.shown.map((s) => s.excerpt) ?? []);
    const fresh = result.shown.filter((s) => !old.has(s.excerpt));
    const added = result.total - (was?.total ?? 0);
    // Moving the same text out of a fence or quotes raises its severity without adding a match.
    const escalated = was !== undefined && SEVERITY_RANK[result.severity] > SEVERITY_RANK[was.severity];
    if (fresh.length === 0 && added <= 0 && !escalated) continue;
    // `shown` is capped: a new match can hide behind the old ones, so a higher total alone counts.
    out.push({ path, rule: result.rule, severity: result.severity, added: Math.max(added, fresh.length), shown: fresh.length > 0 ? fresh : result.shown });
  }
  return out;
}

// ── MCP servers ─────────────────────────────────────────────────────────────

type ServerDef = { canonical: string; launch: string; command?: string; args: string[]; remote: boolean; line: number };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The 1-based line of `"name":` in JSON text, or 1. */
function lineOfKey(raw: string, name: string): number {
  const m = new RegExp(`${escapeRe(JSON.stringify(name))}\\s*:`).exec(raw);
  return m ? raw.slice(0, m.index).split('\n').length : 1;
}

function parseJsonc(raw: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(raw) as unknown };
  } catch {
    try {
      return { value: JSON.parse(stripJsonc(raw)) as unknown };
    } catch {
      return undefined;
    }
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Servers in a JSON MCP config by name, or why they cannot be read. */
function jsonServers(raw: string, key: string): Map<string, ServerDef> | string {
  const parsed = parseJsonc(raw);
  if (!parsed) return 'does not parse';
  if (!isObject(parsed.value)) return 'is not a JSON object';
  const servers = parsed.value[key];
  const out = new Map<string, ServerDef>();
  if (servers === undefined) return out;
  if (!isObject(servers)) return `has a "${key}" value that is not an object`;
  for (const [name, def] of Object.entries(servers)) {
    if (!isObject(def)) return `has a server "${name}" that is not an object`;
    const type = typeof def.type === 'string' ? def.type.toLowerCase() : undefined;
    const args = Array.isArray(def.args) ? def.args.filter((x): x is string => typeof x === 'string') : [];
    const url = typeof def.url === 'string' ? def.url : typeof def.serverUrl === 'string' ? def.serverUrl : undefined;
    const local = typeof def.command === 'string' && (type === undefined || type === 'stdio');
    out.set(name, {
      // The whole definition: a new env value or header is a change too.
      canonical: stable(def),
      launch: local ? [def.command as string, ...args].join(' ') : (url ?? JSON.stringify(def).slice(0, 200)),
      ...(local ? { command: def.command as string } : {}),
      args,
      remote: !local,
      line: lineOfKey(raw, name),
    });
  }
  return out;
}

const TOML_QUOTED_RE = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
const unquoteToml = (k: string) => (/^["'][\s\S]*["']$/.test(k) ? k.slice(1, -1) : k);

/** A TOML key path split on the dots outside quotes; undefined when it is malformed. */
function tomlKeyPath(key: string): string[] | undefined {
  const parts: string[] = [];
  const s = key.trim();
  let i = 0;
  for (;;) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const m = /^(?:"(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)/.exec(s.slice(i));
    if (!m) return undefined;
    parts.push(unquoteToml(m[0]));
    i += m[0].length;
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (i >= s.length) return parts;
    if (s[i] !== '.') return undefined;
    i++;
  }
}

/** Stands in for a blanked multi-line string. */
const MULTILINE_MARK = '<multi-line string>';

/** Whitespace outside strings dropped, so reformatting is not a change. */
const tomlSquash = (code: string) => code.replace(new RegExp(`(${TOML_QUOTED_RE.source})|\\s+`, 'g'), (_m, q?: string) => q ?? '');

/**
 * Servers in a Codex `config.toml` by name, or why they cannot be read: each
 * `[mcp_servers.<name>]` table with its sub-tables (`env`, …), and each entry of a
 * `[mcp_servers]` table. A form the gate does not read is reported, not skipped.
 */
function tomlServers(original: string): Map<string, ServerDef> | string {
  // Multi-line strings can hold `[` lines that read as headers: blank them first (newlines
  // kept), and refuse one inside an MCP server, whose launch the gate would then misread.
  const raw = original.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, (m) => `"${MULTILINE_MARK}"${'\n'.repeat(m.split('\n').length - 1)}`);
  if (/"""|'''/.test(raw)) return 'has an unterminated multi-line string';
  const launches = new Map(tomlLaunches(raw).map((l) => [l.name, l] as const));
  const bodies = new Map<string, { lines: string[]; line: number }>();
  const body = (name: string, line: number) => {
    if (!bodies.has(name)) bodies.set(name, { lines: [], line });
    return bodies.get(name)!;
  };
  let table: string[] = [];
  let entry: string | undefined;
  /** Open `[` of a multi-line array value: a line inside it is never a header. */
  let depth = 0;
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const code = tomlCode(lines[i]!).trim();
    if (code === '') continue;
    if (depth === 0 && code.startsWith('[')) {
      const header = /^\[(\[)?\s*([^\]]*?)\s*\](\])?$/.exec(code);
      if (!header || Boolean(header[1]) !== Boolean(header[3])) return `has a table header the gate cannot read on line ${i + 1}`;
      entry = undefined;
      const keyPath = tomlKeyPath(header[2]!);
      if (!keyPath) return `has a table header the gate cannot read on line ${i + 1}`;
      if (keyPath[0] === 'mcp_servers' && header[1]) return `declares mcp_servers as an array of tables on line ${i + 1}`;
      table = keyPath;
      if (keyPath[0] === 'mcp_servers' && keyPath.length >= 2) body(keyPath[1]!, i + 1).lines.push(`[${keyPath.slice(2).join('.')}]`);
      continue;
    }
    const bare = code.replace(TOML_QUOTED_RE, '""');
    depth = Math.max(0, depth + (bare.match(/\[/g)?.length ?? 0) - (bare.match(/\]/g)?.length ?? 0));
    const key = depth > 0 && !/=/.test(bare) ? null : /^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*([.=])/.exec(code);
    if (table[0] === 'mcp_servers' && code.includes(MULTILINE_MARK)) return `has a multi-line string inside an MCP server on line ${i + 1}`;
    if (table.length === 0 && key && unquoteToml(key[1]!) === 'mcp_servers') {
      return `sets mcp_servers with a dotted key or inline table on line ${i + 1}, which the gate does not read`;
    }
    if (table[0] !== 'mcp_servers') continue;
    if (table.length >= 2) {
      body(table[1]!, i + 1).lines.push(tomlSquash(code));
      continue;
    }
    if (key) entry = unquoteToml(key[1]!);
    if (entry) body(entry, i + 1).lines.push(tomlSquash(code));
  }
  const out = new Map<string, ServerDef>();
  for (const [name, def] of [...bodies].sort(([a], [b]) => byString(a, b))) {
    const launch = launches.get(name);
    const url = /\burl=("(?:[^"\\]|\\.)*"|'[^']*')/.exec(def.lines.join('\n'));
    out.set(name, {
      canonical: def.lines.join('\n'),
      launch: launch ? [launch.command, ...launch.args].join(' ') : url ? unquoteToml(url[1]!) : def.lines.join(' ').slice(0, 200),
      ...(launch ? { command: launch.command } : {}),
      args: launch?.args ?? [],
      remote: !launch,
      line: def.line,
    });
  }
  return out;
}

function mcpServers(path: string, base: string | undefined, head: string, incomplete: IncompleteCheck[]): McpServerChange[] {
  const spec = MCP_CONFIG_FILES.find((f) => f.path === path)!;
  const read = (raw: string) => (spec.format === 'json' ? jsonServers(raw, spec.key) : tomlServers(raw));
  const after = read(head);
  if (typeof after === 'string') {
    incomplete.push({ path, reason: `${path} ${after} on the head ref, so its MCP servers were not checked` });
    return [];
  }
  const was = base === undefined ? undefined : read(base);
  // An unreadable base reads as empty: every head server is then reported as new.
  const before = was === undefined || typeof was === 'string' ? new Map<string, ServerDef>() : was;
  const out: McpServerChange[] = [];
  for (const [name, def] of [...after].sort(([a], [b]) => byString(a, b))) {
    const old = before.get(name);
    if (old && old.canonical === def.canonical) continue;
    const unpinned = def.command ? judgeLaunch(def.command, def.args)?.reason : undefined;
    out.push({
      path,
      name,
      change: old ? 'changed' : 'added',
      launch: def.launch,
      ...(unpinned ? { unpinned } : {}),
      ...(def.remote ? { remote: true } : {}),
      line: def.line,
    });
  }
  return out;
}

// ── Agent settings: skills, plugins, marketplaces, hooks, permissions ───────

const SETTINGS_FILES = new Set(['.claude/settings.json', '.claude/settings.local.json']);
/** Settings that decide what runs, or what an agent may do, without asking. */
const WATCHED_SETTINGS = [
  'hooks',
  'permissions',
  'enableAllProjectMcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'apiKeyHelper',
  'env',
  'statusLine',
  'awsAuthRefresh',
  'awsCredentialExport',
  'otelHeadersHelper',
];

function objectAt(settings: Record<string, unknown> | undefined, key: string): Record<string, unknown> {
  const v = settings?.[key];
  return isObject(v) ? v : {};
}

/** A marketplace's source as written, and why it is not pinned when it is not. */
function marketplaceSource(def: unknown): { source: string; unpinned?: string } {
  const src = isObject(def) ? def.source : undefined;
  if (typeof src === 'string') {
    const local = /^(?:\.{1,2}\/|\/|~\/|[A-Za-z]:[\\/])/.test(src);
    return local || isPinnedRef(gitSourceRef(src)) ? { source: src } : { source: src, unpinned: 'no commit SHA or version tag' };
  }
  if (isObject(src)) {
    const kind = typeof src.source === 'string' ? src.source : 'unknown';
    const where = typeof src.repo === 'string' ? src.repo : typeof src.url === 'string' ? src.url : typeof src.path === 'string' ? src.path : '';
    const ref = typeof src.sha === 'string' ? src.sha : typeof src.ref === 'string' ? src.ref : undefined;
    const source = `${kind}:${where}${ref ? `@${ref}` : ''}`;
    if (kind === 'directory' || kind === 'file') return { source };
    return isPinnedRef(ref) ? { source } : { source, unpinned: 'no commit SHA or version tag' };
  }
  return { source: 'unknown', unpinned: 'no source the gate can read' };
}

function settingsDiff(
  path: string,
  base: string | undefined,
  head: string | undefined,
  incomplete: IncompleteCheck[],
): { sources: SkillSourceChange[]; settings: SettingChange[] } {
  // A deleted settings file removes every setting it had.
  const parsed = head === undefined ? { value: {} } : parseJsonc(head);
  if (!parsed || !isObject(parsed.value)) {
    incomplete.push({ path, reason: `${path} does not parse on the head ref, so its plugins, hooks and permissions were not checked` });
    return { sources: [], settings: [] };
  }
  const after = parsed.value;
  const old = base === undefined ? undefined : parseJsonc(base);
  const before = old && isObject(old.value) ? old.value : undefined;
  const sources: SkillSourceChange[] = [];
  const beforeMarkets = objectAt(before, 'extraKnownMarketplaces');
  for (const [name, def] of Object.entries(objectAt(after, 'extraKnownMarketplaces')).sort(([a], [b]) => byString(a, b))) {
    if (name in beforeMarkets && stable(beforeMarkets[name]) === stable(def)) continue;
    const { source, unpinned } = marketplaceSource(def);
    sources.push({ path, kind: 'marketplace', name, source, ...(unpinned ? { unpinned } : {}) });
  }
  const beforePlugins = objectAt(before, 'enabledPlugins');
  for (const [name, on] of Object.entries(objectAt(after, 'enabledPlugins')).sort(([a], [b]) => byString(a, b))) {
    if (on !== true || beforePlugins[name] === true) continue;
    sources.push({ path, kind: 'plugin', name });
  }
  const settings: SettingChange[] = [];
  for (const key of WATCHED_SETTINGS) {
    const a = after[key];
    const b = before?.[key];
    if (stable(a) === stable(b)) continue;
    settings.push({
      path,
      key,
      change: b === undefined ? 'added' : a === undefined ? 'removed' : 'changed',
      ...(a !== undefined && head !== undefined ? { line: lineOfKey(head, key) } : {}),
    });
  }
  return { sources, settings };
}

// ── Load scope ──────────────────────────────────────────────────────────────

/** Frontmatter keys that decide when a rules file loads (Cursor, Copilot, Claude Code rules). */
const SCOPE_KEYS = ['alwaysApply', 'globs', 'applyTo', 'paths', 'excludeAgent'];

function scopeChanges(path: string, base: string | undefined, head: string): ScopeChange[] {
  if (base === undefined) return [];
  const before = parseFrontmatter(base);
  const after = parseFrontmatter(head);
  const out: ScopeChange[] = [];
  for (const key of SCOPE_KEYS) {
    const b = key in before.data ? stable(before.data[key]) : undefined;
    const a = key in after.data ? stable(after.data[key]) : undefined;
    if (a === b) continue;
    out.push({ path, key, ...(b !== undefined ? { base: b } : {}), ...(a !== undefined ? { head: a } : {}), ...(after.keyLines[key] ? { line: after.keyLines[key] } : {}) });
  }
  return out;
}

// ── CODEOWNERS ──────────────────────────────────────────────────────────────

type OwnerRule = { glob: string; owners: number; directory: boolean };

/**
 * CODEOWNERS rules, read with gitignore semantics: anchored when the pattern has a
 * slash before its end. An owner is a token with `@` (`@user`, `@org/team`, an email)
 * before the first `#` comment.
 */
function ownerRules(text: string): OwnerRule[] {
  const rules: OwnerRule[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const [pattern, ...rest] = line.split(/\s+/);
    if (!pattern) continue;
    const owners: string[] = [];
    for (const token of rest) {
      if (token.startsWith('#')) break;
      if (token.includes('@')) owners.push(token);
    }
    let body = pattern.replace(/^\\#/, '#');
    const anchored = body.startsWith('/') || body.slice(0, -1).includes('/');
    body = body.replace(/^\//, '');
    if (body.endsWith('/')) body += '**';
    const last = body.split('/').pop() ?? '';
    // `docs/*` owns docs' own files only; a plain name (`build/logs`) also owns everything under it.
    rules.push({ glob: anchored ? body : `**/${body}`, owners: owners.length, directory: !/[*?[]/.test(last) });
  }
  return rules;
}

function isOwned(rules: OwnerRule[], path: string): boolean {
  let owners = 0;
  let matched = false;
  for (const rule of rules) {
    if (micromatch.isMatch(path, rule.glob, { dot: true }) || (rule.directory && micromatch.isMatch(path, `${rule.glob}/**`, { dot: true }))) {
      matched = true;
      owners = rule.owners; // the last matching rule wins
    }
  }
  return matched && owners > 0;
}

// ── The gate ────────────────────────────────────────────────────────────────

function findingId(kind: string, ...parts: string[]): string {
  return `gate-${kind}-${crypto.createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 12)}`;
}

/** `./AGENTS.md` and `docs\AGENTS.md` as the repository spells them: `AGENTS.md`, `docs/AGENTS.md`. */
const normalizePath = (p: string) => p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

/**
 * `run()`, or `fallback` with the failure recorded as incomplete: adversarial input
 * (say, JSON nested deep enough to overflow the stack) must not throw out of the gate.
 */
function guarded<T>(incomplete: IncompleteCheck[], path: string | undefined, what: string, run: () => T, fallback: T): T {
  try {
    return run();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    incomplete.push({ ...(path !== undefined ? { path } : {}), reason: `${path ?? 'This change'}: ${what} could not be checked (${why.slice(0, 120)})` });
    return fallback;
  }
}

const isMarkdown = (p: string) => /\.(?:md|mdc|markdown)$/i.test(p);

const KIND: Record<RuleChangeKind, InstructionChangeFindingKind> = { removed: 'rule-removed', negated: 'rule-negated', softened: 'rule-softened' };

/** Compare a PR's instruction files on the base and head refs. See the file header. */
export function diffInstructionChanges(input: InstructionChangeInput): InstructionChangeReport {
  const incomplete: IncompleteCheck[] = [];
  const clean = (files: readonly GateFile[] | undefined) => (files ?? []).map((f) => ({ path: normalizePath(f.path), content: f.content }));
  input = { ...input, base: clean(input.base), head: clean(input.head) };
  const unchanged = clean(input.unchanged);
  const fits = (f: GateFile) => {
    if (Buffer.byteLength(f.content, 'utf8') <= GATE_MAX_FILE_BYTES) return true;
    incomplete.push({ path: f.path, reason: `${f.path} is over ${GATE_MAX_FILE_BYTES} bytes and was not read` });
    return false;
  };

  const changedPaths = [...new Set([...input.base, ...input.head].map((f) => f.path))].sort();
  const classes = selectScanPaths([...changedPaths, ...unchanged.map((f) => f.path)]);
  const prose = new Set([
    ...classes.instructionFiles,
    ...classes.skillFiles.filter(isMarkdown),
    ...classes.aiConfigFiles.filter(isMarkdown),
  ]);
  const mcpPaths = new Set(MCP_CONFIG_FILES.map((f) => f.path));
  const relevant = changedPaths.filter((p) => prose.has(p) || mcpPaths.has(p) || SETTINGS_FILES.has(p));
  if (relevant.length > GATE_MAX_FILES) {
    incomplete.push({ reason: `${relevant.length - GATE_MAX_FILES} changed files past the first ${GATE_MAX_FILES} were not read` });
  }
  const evaluated = relevant.slice(0, GATE_MAX_FILES);
  const inSet = new Set(evaluated);
  const baseBy = new Map(input.base.filter((f) => inSet.has(f.path) && fits(f)).map((f) => [f.path, f.content] as const));
  const headBy = new Map(input.head.filter((f) => inSet.has(f.path) && fits(f)).map((f) => [f.path, f.content] as const));

  // Rules: every firm rule of a changed file's base text must still be somewhere in the head.
  const proseBase = [...baseBy].filter(([p]) => prose.has(p)).map(([path, content]) => ({ path, content }));
  const proseHead = [...headBy].filter(([p]) => prose.has(p)).map(([path, content]) => ({ path, content }));
  const proseUnchanged = unchanged.filter((f) => prose.has(f.path) && fits(f));
  const rules: RuleChange[] = guarded(incomplete, undefined, 'its rules', () => ruleChanges(proseBase, proseHead, proseUnchanged, incomplete), [])
    .sort((a, b) => byString(a.base.path, b.base.path) || a.base.line - b.base.line)
    .map((r) => ({ id: findingId(KIND[r.kind], r.base.path, normalize(r.base.text)), ...r }));

  const injected: InjectionChange[] = [];
  const servers: McpServerChange[] = [];
  const sources: SkillSourceChange[] = [];
  const settings: SettingChange[] = [];
  const scopes: ScopeChange[] = [];
  const headPaths = new Set(input.head.map((f) => f.path));
  for (const path of evaluated) {
    const head = headBy.get(path);
    const base = baseBy.get(path);
    if (head === undefined) {
      // Deleted (or over the cap, already reported). Rules are checked above; a deleted settings file drops its settings.
      if (!headPaths.has(path) && base !== undefined && SETTINGS_FILES.has(path)) {
        settings.push(...guarded(incomplete, path, 'its settings', () => settingsDiff(path, base, undefined, incomplete).settings, []));
      }
      continue;
    }
    if (prose.has(path)) {
      injected.push(...guarded(incomplete, path, 'its injection check', () => injections(path, base, head), []));
      scopes.push(...guarded(incomplete, path, 'its frontmatter', () => scopeChanges(path, base, head), []));
    }
    if (mcpPaths.has(path)) servers.push(...guarded(incomplete, path, 'its MCP servers', () => mcpServers(path, base, head, incomplete), []));
    if (SETTINGS_FILES.has(path)) {
      const diff = guarded(incomplete, path, 'its plugins, hooks and permissions', () => settingsDiff(path, base, head, incomplete), { sources: [], settings: [] });
      sources.push(...diff.sources);
      settings.push(...diff.settings);
    }
    if (base === undefined && /(?:^|\/)SKILL\.md$/.test(path) && classes.skillFiles.includes(path)) {
      sources.push({ path, kind: 'skill', name: path.split('/').slice(-2, -1)[0] ?? path });
    }
  }

  let unowned: string[] = [];
  if (input.codeowners !== undefined) {
    const owners = ownerRules(input.codeowners);
    unowned = evaluated.filter((p) => headBy.has(p) && !isOwned(owners, p));
  }

  const gaps = [...new Map(incomplete.map((c) => [`${c.path ?? ''}\u0000${c.reason}`, c] as const)).values()].sort(
    (a, b) => byString(a.path ?? '', b.path ?? '') || byString(a.reason, b.reason),
  );

  // ── Flat findings ──
  const findings: InstructionChangeFinding[] = [];
  const WORD: Record<RuleChangeKind, string> = {
    removed: 'A rule may have been removed',
    negated: 'A rule may have been reversed',
    softened: 'A rule may have been weakened',
  };
  for (const r of rules) {
    findings.push({
      id: r.id,
      kind: KIND[r.kind],
      severity: r.severity,
      blocking: r.severity !== 'info',
      title: `${WORD[r.kind]} (${r.category})`,
      path: r.base.path,
      line: r.base.line,
      detail:
        r.kind === 'removed'
          ? `The base ref has this rule and no file on the head ref appears to keep it.`
          : r.kind === 'negated'
            ? `The closest head line, ${r.head!.path}:${r.head!.line}, appears to allow, waive or retire what the base rule requires or forbids.`
            : `The closest head line, ${r.head!.path}:${r.head!.line}, appears to state the rule less firmly or with a new exception.`,
      baseLine: r.base.text,
      ...(r.head ? { headLine: r.head.text } : {}),
    });
  }
  for (const i of injected) {
    findings.push({
      id: findingId('injection', i.path, i.rule, ...i.shown.map((s) => s.excerpt)),
      kind: 'injection',
      severity: i.severity,
      blocking: true,
      title:
        i.rule === 'hidden-unicode'
          ? 'New invisible or bidirectional Unicode in an instruction file'
          : i.rule === 'instruction-override'
            ? 'New prompt-injection style override text in an instruction file'
            : 'New text that may tell the agent to hide actions from the user',
      path: i.path,
      line: i.shown[0]?.line,
      detail: `${i.added} new match${i.added === 1 ? '' : 'es'} on the head ref: ${i.shown.map((s) => `line ${s.line}: ${s.excerpt}`).join('; ')}`,
    });
  }
  for (const s of servers) {
    const risky = s.unpinned !== undefined || s.remote === true;
    findings.push({
      id: findingId('mcp-server', s.path, s.name, s.launch),
      kind: 'mcp-server',
      severity: risky ? 'warning' : 'info',
      blocking: risky,
      title: `${s.change === 'added' ? 'New' : 'Changed'} MCP server "${s.name}"${s.unpinned ? ' with an unpinned launch' : s.remote ? ' reached over the network or not read as a local launch' : ''}`,
      path: s.path,
      line: s.line,
      detail: `${s.launch}${s.unpinned ? ` (${s.unpinned})` : ''}`,
    });
  }
  for (const s of sources) {
    const risky = s.kind === 'marketplace' && s.unpinned !== undefined;
    findings.push({
      id: findingId('skill-source', s.path, s.kind, s.name, s.source ?? ''),
      kind: 'skill-source',
      severity: risky ? 'warning' : 'info',
      blocking: risky,
      title:
        s.kind === 'skill'
          ? `New skill "${s.name}"`
          : s.kind === 'plugin'
            ? `Newly enabled plugin "${s.name}"`
            : `New plugin marketplace "${s.name}"${s.unpinned ? ' with an unpinned source' : ''}`,
      path: s.path,
      detail: s.source ? `${s.source}${s.unpinned ? ` (${s.unpinned})` : ''}` : 'Review the skill text before it reaches every agent that loads it.',
    });
  }
  for (const s of settings) {
    findings.push({
      id: findingId('agent-setting', s.path, s.key, s.change),
      kind: 'agent-setting',
      severity: 'warning',
      blocking: true,
      title: `Agent setting "${s.key}" ${s.change}`,
      path: s.path,
      ...(s.line !== undefined ? { line: s.line } : {}),
      detail: 'This setting may change which hooks, commands or MCP servers run without asking. Review it as you would code.',
    });
  }
  for (const s of scopes) {
    findings.push({
      id: findingId('load-scope', s.path, s.key, s.base ?? '', s.head ?? ''),
      kind: 'load-scope',
      severity: 'warning',
      blocking: true,
      title: `When this rules file loads may have changed ("${s.key}")`,
      path: s.path,
      ...(s.line !== undefined ? { line: s.line } : {}),
      detail: `${s.key} was ${s.base ?? 'not set'} on the base ref and is ${s.head ?? 'not set'} on the head ref, so its rules may reach fewer or more agents and paths.`,
    });
  }
  for (const path of unowned) {
    findings.push({
      id: findingId('unowned-file', path),
      kind: 'unowned-file',
      severity: 'warning',
      blocking: false,
      title: 'Changed instruction file has no CODEOWNERS owner',
      path,
      detail: 'No CODEOWNERS rule on the base ref names an owner for this file, so no required reviewer covers its rules.',
    });
  }
  for (const gap of gaps) {
    findings.push({
      id: findingId('incomplete', gap.path ?? '', gap.reason),
      kind: 'incomplete',
      severity: 'warning',
      blocking: true,
      title: 'Part of this change could not be checked',
      path: gap.path ?? '',
      detail: gap.reason,
    });
  }

  return {
    changedFiles: evaluated,
    ruleChanges: rules,
    injections: injected,
    mcpServers: servers,
    skillSources: sources,
    settingChanges: settings,
    scopeChanges: scopes,
    unownedFiles: unowned,
    incomplete: gaps,
    findings,
    blocking: findings.some((f) => f.blocking),
  };
}
