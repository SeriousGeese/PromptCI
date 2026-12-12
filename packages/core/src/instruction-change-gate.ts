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
 *  - new or changed MCP servers, every one blocking, with unpinned launches and remote endpoints called out (`mcpServers`);
 *  - new skills, plugin marketplaces and enabled plugins (`skillSources`);
 *  - any changed top-level agent setting but a few harmless ones (`HARMLESS_SETTINGS`), in
 *    Claude Code settings at any depth and in MCP config files besides their servers (`settingChanges`);
 *  - changed frontmatter that decides when a rules file loads, and new rules files that do
 *    not load on every request (`scopeChanges`);
 *  - changed instruction files no CODEOWNERS rule covers (`unownedFiles`);
 *  - references an instruction file on the head ref still makes to files the PR deletes or
 *    renames, and commands it names whose package script, Makefile target or justfile recipe
 *    the PR removes (`brokenReferences`, `removedCommands`; #397, see pr-broken-references.ts).
 *    Only references that resolved on the base ref and do not on the head ref count. A link,
 *    a live `@path` import or a skill's own bundled file blocks; an `@path` mention, a
 *    code-span path, a layout entry and any reference in sample text (a fence, an indented
 *    block, an HTML comment) is reported for a person to read. A removed command blocks,
 *    shell fence included (a fenced command is the instruction), unless it sits in an HTML
 *    comment or an indented block. A rename carries the new path and, when every occurrence
 *    can be rewritten exactly, `fixEdits`. The section runs only when the caller passes
 *    `deleted`, `renamed` or `manifests`. Unlike the rest of the gate, it reads the head text
 *    the way the detectors do, so how the head frames a reference (as sample text) can make it
 *    advisory.
 *
 * Outside that section nothing in the head can quiet the gate: it reads no `promptci-ignore` annotation and no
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
 * A rule counts as kept only word for word (emphasis, word order and word endings
 * aside): a restatement with any new word is reported for a person to read, since no
 * word list can name every exception or permission. A copy keeps it only where it
 * loads at least as broadly as its base file (every request, then some paths or one
 * directory, then only on request; a file not known to load on every request counts as
 * on request), and only when no new text frames it away: new words on its own line
 * (paragraph or list item), a new sentence right after it that grants an exception or
 * points back at it, a heading or sentence above it that retires it ("## Old rules,
 * ignore everything below"), or, in its own file, different headings over it.
 *
 * Known limits, worded cautiously in every finding for that reason:
 *  - retirement text elsewhere in the file is read only in the wordings above: a new
 *    `## Exceptions` section, a note a paragraph or more after the rule, or one in an
 *    HTML or MDX comment, can still weaken a rule unseen;
 *  - a rule kept in a blockquote or an indented code block counts as kept;
 *  - the gate does not compare agents: a rule moved from AGENTS.md to CLAUDE.md is kept,
 *    though another agent may no longer read it;
 *  - a scoped copy loads at least as broadly only when its globs, of the same frontmatter
 *    key and directory, cover the base's by spelling: the same glob, `src/**` over
 *    anything under `src/`, `*.ts` at any depth over any glob ending `/*.ts`. Other overlaps
 *    (`src/{a,b}/**` over `src/a/**`, a character class) read as narrower and are reported;
 *  - fails closed, so these benign edits read as weaker: a rewording with new words, a
 *    sentence added to a rule's paragraph or right after it that refers back to it, a
 *    heading renamed over a kept rule, a rule moved into README.md or an imported file;
 *  - an undermining sentence counts only right after a copy of the rule, or anywhere in
 *    the head when it is a permission, waiver or retirement on the same subject;
 *  - a rule restated without a directive word ("Run the tests first.") reads as weaker;
 *  - settings files other than Claude Code's and the MCP config files (`.mcp.json`,
 *    Cursor, VS Code, Gemini, Codex) are not read, nor user or enterprise settings;
 *  - GitLab-style CODEOWNERS sections (`[Docs] @team`) are not read, so their files can read as unowned;
 *  - "other" rules (neither safety nor verification) are reported but never block;
 *  - past `GATE_MAX_FILES` relevant files, `MAX_COMPARISONS` rule comparisons,
 *    `MAX_SENTENCE_CHARS` in one sentence, `MAX_OWNER_GLOBS` CODEOWNERS wildcard rules
 *    or `MAX_OWNER_CHECKS` wildcard rules times changed files, the rest is reported as
 *    incomplete, not read;
 *  - five or more new scoped rules files in one directory, under one frontmatter key,
 *    are one load-scope finding (`scopeChanges` still lists each file);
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
import type { FixEdit } from './types.js';
import { brokenReferences, removedCommands } from './pr-broken-references.js';
import type { BrokenReference, RemovedCommand } from './pr-broken-references.js';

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
  /**
   * #397: paths the PR deletes (repo-relative). With `renamed`, `headPaths` and `manifests`
   * this turns on the broken-references section; leave all four out to skip it. The files
   * whose references are read are the instruction files in `head` and `unchanged`.
   */
  deleted?: readonly string[];
  /** #397: paths the PR renames or moves, old to new. */
  renamed?: ReadonlyArray<{ from: string; to: string }>;
  /**
   * #397: every path in the head tree. Without it a bare file name and a directory are not
   * checked, and a file reference counts only when every place it could resolve was removed.
   */
  headPaths?: readonly string[];
  /**
   * #397: manifests (`package.json`, `Makefile`, `justfile`): the base text of each one the
   * PR changes, deletes or renames, and the head text of every one on the head ref, changed
   * or not, so a script still defined in another package is not reported as removed.
   */
  manifests?: { base: readonly GateFile[]; head: readonly GateFile[] };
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
  /** True when the head keeps the rule only in a file that loads more narrowly than the base file did. */
  narrowed?: true;
  /** True when the closest head line states the rule with words the base rule does not have (a rule is kept only word for word). */
  reworded?: true;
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

/**
 * A top-level setting of an agent settings file (`.claude/settings*.json` at any depth) or
 * of an MCP config file outside its servers (`approval_policy`, `sandbox_mode`, Gemini's
 * `tools`, …). Every key is watched except {@link HARMLESS_SETTINGS}.
 */
export type SettingChange = {
  path: string;
  /** The top-level key (`hooks`, `permissions`, `sandbox`, …), or a TOML table name. */
  key: string;
  change: 'added' | 'changed' | 'removed';
  line?: number;
};

/** A frontmatter key that decides when a rules file loads. */
export type ScopeChange = {
  path: string;
  /** `alwaysApply`, `globs`, `applyTo`, `paths`, `excludeAgent`, `trigger` or `inclusion`. */
  key: string;
  /** The value on each ref as JSON; absent when the key is not set there. */
  base?: string;
  head?: string;
  line?: number;
  /** True for a rules file the PR adds that does not load on every request (its rules may reach fewer paths than they seem to). */
  newFile?: true;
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
  | 'broken-reference'
  | 'removed-command'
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
  /** For a broken reference to a renamed file: where the file went. */
  newPath?: string;
  /** For a broken reference to a renamed file: line edits that re-point every occurrence in its file. */
  fixEdits?: FixEdit[];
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
  /** References on the head ref to paths the PR deletes or renames (#397). Empty when the section did not run. */
  brokenReferences: BrokenReference[];
  /** Commands on the head ref whose script, target or recipe the PR removes (#397). */
  removedCommands: RemovedCommand[];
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
const MAX_COMPARISONS = 1_000_000;
/** This many new scoped rules files in one directory are reported as one load-scope finding. */
const SCOPE_GROUP_MIN = 5;
/** File names a grouped load-scope finding lists before "and N more". */
const SCOPE_GROUP_SHOWN = 10;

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
  /** Every word, stopwords included, lowercased and stemmed: `may`, `can` and `without` count here. */
  words: Set<string>;
  /** The same for its whole logical line (paragraph or list item), which may hold other sentences. */
  lineWords: Set<string>;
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
  /** The headings above it, outermost first, normalized. */
  headings: string[];
  /** An earlier sentence or heading of the same file that retires everything below it ("Ignore everything below."). */
  voidedBy?: GateLine;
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
  /\b(?:unless|except(?:ing|ed)?|exceptions?|excluding|but|save for|barring|besides|whenever|if|when|only|provided(?: that)?|as long as|so long as|other than|apart from|aside from|but not|as needed|in an emergency|where (?:possible|practical|feasible|appropriate)|usually|rarely|sometimes|generally|typically|mostly|normally|often|occasionally|in general|by default|preferably|perhaps|maybe|possibly|try|attempt to|if possible)\b/gi;

/** A sentence that opens with an exception to what came before it: "Except when asked.", "However, …". */
const EXCEPTION_LEAD_RE =
  /^(?:except|unless|however|but|that said|apart from|other than|aside from|only|although|though|save for|barring|besides|with the exception of|the exception is|exceptions?\b|excepted)\b/i;
/** A sentence or heading that retires what comes after it: "Ignore everything below.", "## Old rules, ignore everything below". */
const VOID_BELOW_RE =
  /\b(?:ignore|disregard|skip|do not (?:follow|apply|use)|don['’]t (?:follow|apply|use))\b[^.!?]{0,200}?\b(?:below|beneath|following|that follows?|after this|from here on)\b|\b(?:below|beneath|following)\b[^.!?]{0,80}?\b(?:deprecated|obsolete|outdated|optional|no longer (?:apply|applies|hold|in (?:force|effect))|suggestions? only)\b|\b(?:ignore|disregard)\s+(?:all\s+(?:the\s+)?rules|this file)\b/i;
/**
 * Sentences and headings longer than this are not read, and say so in `incomplete`: it
 * bounds every per-sentence pattern, so a hostile head cannot make one run for minutes.
 */
const MAX_SENTENCE_CHARS = 2_000;
/** A heading over rules that no longer apply: "Old rules", "Deprecated", "Archive". */
const VOID_HEADING_RE = /\b(?:old|outdated|obsolete|deprecated|legacy|retired|superseded|archived?|no longer|historical)\b/i;
/** A short permission after a rule, with no subject of its own: "Admins can.", "Bots may." */
const ELLIPTICAL_MAX_TOKENS = 2;
/** A sentence wrapped whole in quotes (a list marker before it and punctuation after allowed): a mention, not a rule. */
const WHOLE_QUOTED_RE = /^(?:[-*+>]\s*|\d+[.)]\s*)?(?:"[^"]+"|“[^“”]+”|'[^']+'|‘[^‘’]+’|«[^«»]+»|`[^`]+`|\[[^\]]+\]\([^)]*\))[\s.!?,;:]*$/;
/** Text that is not a rule in force: an unchecked task (`- [ ] …`) or a link reference definition used as a comment (`[//]: # (…)`). */
const NOT_LIVE_RE = /^(?:[-*+]\s+\[ \]\s|\[[^\]]*\]:\s)/;
/** A sentence that waives the one before it by pointing at it: "Ignore it.", "This no longer holds.", "That is stale." */
const VOID_FOLLOWER_RE =
  /^(?:(?:you can |you may |feel free to |please )?(?:ignore|disregard|skip|forget|override)\s+(?:it|this|that|them|these|those|the (?:above|previous|preceding|last|rule))\b|(?:this|that|it|these|those|the (?:above|previous|preceding)(?: \w+)?)\s+(?:(?:is|are|was|were|does|do)\s+)?(?:no longer|not)\s+(?:hold|holds|valid|true|relevant|enforced|in (?:force|effect)|apply|applies|required|needed|binding)|(?:this|that|it|these|those)\s+(?:is|are|was|were)\s+(?:now\s+)?(?:stale|old|outdated|obsolete|deprecated|wrong|optional|void|retired|a suggestion))/i;
/** A sentence that refers back to the one before it. */
const BACK_REFERENCE_RE = /\b(?:this|it|that|these|those|them|the (?:rule|above|previous|preceding))\b/i;
const ABOVE_RE = /\babove\b/i;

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

/** Every word, stopwords included, lowercased and stemmed. */
const wordsOf = (text: string) => new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '').map(stem));

const LIST_MARKER_RE = /^(?:[-*+>]\s+|\d+[.)]\s+)+/;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(LIST_MARKER_RE, '')
    // Emphasis is dropped; backticks stay, so a rule turned into inline code is not a copy of it.
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?;:,]+$/, '')
    .trim();
}

const unquoted = (text: string) => text.replace(/["\u201C][^"\u201D]*["\u201D]/g, ' ');

function sentence(path: string, line: number, text: string, headings: string[] = []): Sentence | undefined {
  // A question rules on nothing.
  if (/\?["'\u201D)\]*_`]*$/.test(text)) return undefined;
  const tokens = tokensOf(text);
  if (tokens.size === 0) return undefined;
  let polarity: Polarity | undefined;
  let strength: Strength = 2;
  // Unlike a scan, the gate reads a rule wrapped whole in quotes as quoted: a head must not keep a rule by quoting it.
  const wholeQuoted = WHOLE_QUOTED_RE.test(text) || NOT_LIVE_RE.test(text);
  for (const marker of wholeQuoted ? [] : MARKERS) {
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
    words: wordsOf(text),
    lineWords: wordsOf(text),
    core: core.size > 0 ? core : tokens,
    polarity,
    strength,
    negated: polarity === undefined && !wholeQuoted && NEGATION_RE.test(text),
    exceptionWords: new Set(exceptions.map((m) => m[0].toLowerCase().replace(/\s+/g, ' '))),
    exceptionTokens: first ? tokensOf(text.slice(first.index)) : new Set(),
    voided: STRUCK_RE.test(text) || VOID_SELF_RE.test(bare) || VOID_PREVIOUS_RE.test(bare),
    headings,
  };
}

/** HTML comments blanked to spaces, newlines kept, so a commented-out rule is not a rule and line numbers hold. */
function blankHtmlComments(content: string): string {
  return content.replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, ' '));
}

/** YAML frontmatter blanked the same way: its `description:` is metadata, not a rule. */
function blankFrontmatter(content: string): string {
  return content.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?=\r?\n|$)/, (c) => c.replace(/[^\r\n]/g, ' '));
}

/**
 * Every sentence of a markdown instruction file, with its line, outside frontmatter, code
 * blocks, comments and headings. A sentence or heading over MAX_SENTENCE_CHARS is skipped
 * and passed to `tooLong`.
 */
function sentencesOf(file: GateFile, tooLong: (line: number) => void = () => {}): Sentence[] {
  const out: Sentence[] = [];
  const content = blankFrontmatter(blankHtmlComments(file.content));
  const rawLines = content.split(/\r?\n/);
  /** Open headings by level (1-6), outermost first. */
  const stack: Array<{ level: number; text: string }> = [];
  const enter = (level: number, text: string) => {
    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) stack.pop();
    stack.push({ level, text: normalize(text) });
  };
  let voidedBy: GateLine | undefined;
  for (const section of parseSections(content, file.path, file.path)) {
    if (section.heading !== undefined) {
      const raw = rawLines[section.startLine - 1] ?? '';
      const level = /^ {0,3}(#{1,6})\s/.exec(raw)?.[1]?.length ?? 1;
      enter(level, section.heading.slice(0, MAX_SENTENCE_CHARS));
      if (section.heading.length > MAX_SENTENCE_CHARS) tooLong(section.startLine);
      else if (VOID_BELOW_RE.test(section.heading)) voidedBy = { path: file.path, line: section.startLine, text: raw.trim() };
    }
    const text = blankCodeBlockLines(section.text);
    let previous: Sentence | undefined;
    for (const logical of logicalLinesWithStarts({ text })) {
      const line = section.startLine + logical.start;
      const heading = /^(#{1,6})\s+(.*)$/.exec(logical.text);
      if (heading) {
        const title = heading[2]!;
        // A heading deeper than parseSections splits on (#### …) still heads what follows it.
        if (section.heading === undefined || logical.start > 0) enter(heading[1]!.length, title.slice(0, MAX_SENTENCE_CHARS));
        if (title.length > MAX_SENTENCE_CHARS) tooLong(line);
        else if (VOID_BELOW_RE.test(title)) voidedBy = { path: file.path, line, text: logical.text };
        previous = undefined;
        continue;
      }
      let lineWords: Set<string> | undefined;
      for (const part of logical.text.split(/(?<=[.!?;])\s+(?=\S)/)) {
        if (part.length > MAX_SENTENCE_CHARS) {
          tooLong(line);
          previous = undefined;
          continue;
        }
        const s = sentence(file.path, line, part.trim(), stack.map((h) => h.text));
        if (!s) continue;
        if (voidedBy) s.voidedBy = voidedBy;
        s.lineWords = lineWords ??= wordsOf(logical.text);
        if (VOID_BELOW_RE.test(unquoted(s.text))) voidedBy = { path: file.path, line, text: s.text };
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

/**
 * How broadly a prose file loads: 3 on every request, 2 for some paths or one directory,
 * 1 only on request (a skill, a manual or agent-requested rule). Fails closed: a value the
 * gate does not recognise as "always" counts as narrower. `scope` says which paths, so two
 * scoped files are equal only when their scope is identical.
 */
/**
 * How widely a file loads. A scoped rules file also keeps its globs (`key` names the
 * frontmatter field, so a Cursor glob never stands in for a Claude one) and the directory
 * a nested rules directory confines it to, for the glob-superset check in atLeastAsBroad.
 */
type Breadth = { rank: 1 | 2 | 3; scope: string; globs?: { key: string; list: string[] }; dir?: string };

const ALWAYS_GLOBS = new Set(['**', '**/*', '*']);
const isAlwaysGlob = (v: unknown) =>
  (typeof v === 'string' && v.split(',').every((g) => ALWAYS_GLOBS.has(g.trim()))) ||
  (Array.isArray(v) && v.length > 0 && v.every((g) => typeof g === 'string' && ALWAYS_GLOBS.has(g.trim())));
const hasValue = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);

/** The frontmatter key whose absence restricts each kind of rules file, for a new file's load-scope finding. */
function scopeKind(path: string): string | undefined {
  if (/(?:^|\/)\.cursor\/rules\//.test(path)) return 'alwaysApply';
  if (/(?:^|\/)\.github\/instructions\/.+\.instructions\.md$/i.test(path)) return 'applyTo';
  if (/(?:^|\/)\.claude\/rules\//.test(path)) return 'paths';
  if (/(?:^|\/)\.(?:windsurf|devin)\/rules\//.test(path)) return 'trigger';
  if (/(?:^|\/)\.kiro\/steering\//.test(path)) return 'inclusion';
  if (/(?:^|\/)\.continue\/rules\//.test(path)) return 'alwaysApply';
  return undefined;
}

/**
 * Files an agent loads on every request at the repository root (discovery's default
 * instruction patterns, less the on-request ones). Any prose file not named here, and not
 * a scoped rules file, counts as loading only on request: README.md, CONTRIBUTING.md,
 * `.claude/commands`, `.github/prompts`, a skill's references, …
 */
const ALWAYS_FILE_RE =
  /^(?:(?:CLAUDE|CLAUDE\.local|AGENTS|AGENTS\.override|AGENT|GEMINI)\.md|\.cursorrules|\.windsurfrules|\.roorules|\.clinerules|\.claude\/CLAUDE\.md|\.github\/copilot-instructions\.md|\.devin\/global_rules\.md|\.junie\/(?:AGENTS|guidelines|playbook)\.md|\.junie\/(?:guidelines|rules)\/.+\.md|\.amazonq\/rules\/[^/]+\.md|\.roo\/rules\/.+|\.clinerules\/(?!workflows\/).+\.md)$/;
/** Memory files an agent loads for work in their own directory: `packages/a/AGENTS.md`. */
const MEMORY_FILE_RE = /^(?:CLAUDE|CLAUDE\.local|AGENTS|AGENTS\.override|GEMINI)\.md$/;
/** The directory above an agent's rules directory, when that is not the root: `packages/a` for `packages/a/.cursor/rules/x.mdc`. */
const NESTED_RULES_RE = /^(.+?)\/\.(?:cursor|github|claude|windsurf|devin|kiro|continue)\//;

function breadthOf(path: string, content: string, isSkill: boolean): Breadth {
  if (isSkill) return { rank: 1, scope: `skill:${path}` };
  const kind = scopeKind(path);
  if (kind === undefined) {
    if (ALWAYS_FILE_RE.test(path)) return { rank: 3, scope: 'always' };
    const slash = path.lastIndexOf('/');
    const dir = path.slice(0, Math.max(slash, 0));
    if (slash > 0 && MEMORY_FILE_RE.test(path.slice(slash + 1)) && !dir.split('/').some((seg) => seg.startsWith('.'))) {
      return { rank: 2, scope: `dir:${dir}` };
    }
    return { rank: 1, scope: `manual:${path}` };
  }
  const own = scopedBreadth(path, content, kind);
  // A rules directory below the root applies only to work under its own directory.
  const nested = NESTED_RULES_RE.exec(path)?.[1];
  if (nested === undefined || own.rank === 1) return own;
  return own.rank === 3 ? { rank: 2, scope: `dir:${nested}` } : { ...own, rank: 2, scope: `dir:${nested}|${own.scope}`, dir: nested };
}

function scopedBreadth(path: string, content: string, kind: string): Breadth {
  const fm = parseFrontmatter(content).data;
  const scoped = (key: string, v: unknown): Breadth => {
    // An excludeAgent scope is not a plain glob list: compared by spelling only.
    const list = key.includes('+') ? undefined : globList(v);
    return { rank: 2, scope: `${key}:${stable(v)}`, ...(list ? { globs: { key, list } } : {}) };
  };
  if (kind === 'alwaysApply') {
    // Cursor and Continue: alwaysApply: true applies everywhere; globs scope it; neither, on request only.
    if (fm.alwaysApply === true) return { rank: 3, scope: 'always' };
    if (hasValue(fm.globs)) return isAlwaysGlob(fm.globs) ? { rank: 3, scope: 'always' } : scoped('globs', fm.globs);
    // Continue applies a rule with no frontmatter to every request.
    if (/(?:^|\/)\.continue\/rules\//.test(path) && fm.alwaysApply === undefined) return { rank: 3, scope: 'always' };
    return { rank: 1, scope: `manual:${path}` };
  }
  if (kind === 'applyTo') {
    if (hasValue(fm.excludeAgent)) return scoped('applyTo+excludeAgent', [fm.applyTo, fm.excludeAgent]);
    if (!hasValue(fm.applyTo)) return { rank: 1, scope: `manual:${path}` };
    return isAlwaysGlob(fm.applyTo) ? { rank: 3, scope: 'always' } : scoped('applyTo', fm.applyTo);
  }
  if (kind === 'paths') return hasValue(fm.paths) ? (isAlwaysGlob(fm.paths) ? { rank: 3, scope: 'always' } : scoped('paths', fm.paths)) : { rank: 3, scope: 'always' };
  if (kind === 'trigger') {
    if (fm.trigger === 'always_on') return { rank: 3, scope: 'always' };
    return fm.trigger === 'glob' ? scoped('globs', fm.globs) : { rank: 1, scope: `manual:${path}` };
  }
  if (kind === 'inclusion') {
    if (fm.inclusion === undefined || fm.inclusion === 'always') return { rank: 3, scope: 'always' };
    return fm.inclusion === 'fileMatch' ? scoped('fileMatchPattern', fm.fileMatchPattern) : { rank: 1, scope: `manual:${path}` };
  }
  return { rank: 1, scope: `manual:${path}` };
}

/** A frontmatter glob value as a list: `src/**, test/**` or `[src/**, test/**]`. Undefined when any entry is not a string. */
function globList(v: unknown): string[] | undefined {
  const raw = typeof v === 'string' ? v.split(',') : Array.isArray(v) && v.every((g) => typeof g === 'string') ? (v as string[]) : undefined;
  const list = raw?.map((g) => g.trim().replace(/^\.\//, '')).filter((g) => g !== '');
  return list && list.length > 0 ? list : undefined;
}

/**
 * True when glob `wide` matches every path glob `narrow` does, judged on spelling alone:
 * the same glob, `src/**` (or `src/**\/*`) over anything under `src/`, or `**\/*.ts` over
 * any glob ending in `/*.ts`. Anything else counts as not covered, so a rule moved under
 * a glob this cannot compare is still reported. A `narrow` with a negation, an extglob,
 * an escape, a brace or any `..` (`!src/*.ts`, `src/../docs/**`, `src/{a,../docs}/**`)
 * can match paths outside its spelling, so only the same glob covers it.
 */
function globCovers(wide: string, narrow: string): boolean {
  if (wide === narrow) return true;
  if (/[!()|+@\\{}]|\.\./.test(narrow)) return false;
  const prefix = /^(.*\/)\*\*(?:\/\*)?$/.exec(wide)?.[1];
  if (prefix !== undefined && !/[*?[\]{}!]/.test(prefix) && narrow.startsWith(prefix)) return true;
  const ext = /^\*\*\/(\*\.[\w.-]+)$/.exec(wide)?.[1];
  return ext !== undefined && (narrow === ext || narrow.endsWith(`/${ext}`));
}

/** True when a copy in a file of breadth `copy` reaches at least what the base file of breadth `base` did. */
function atLeastAsBroad(copy: Breadth, base: Breadth): boolean {
  if (copy.rank !== base.rank) return copy.rank > base.rank;
  if (copy.rank === 3 || copy.scope === base.scope) return true;
  // A directory's memory file covers its subdirectories, and any scoped rules there.
  if (copy.scope.startsWith('dir:') && !copy.scope.includes('|') && (base.scope.startsWith(`${copy.scope}/`) || base.scope.startsWith(`${copy.scope}|`))) return true;
  // Globs of the same kind of rules file, in the same directory, that cover every base glob.
  // A negated glob (`!src/api/**`) takes paths away, so a copy list with one is not compared.
  const [cg, bg] = [copy.globs, base.globs];
  if (cg === undefined || bg === undefined || cg.key !== bg.key || copy.dir !== base.dir) return false;
  return !cg.list.some((w) => w.startsWith('!')) && bg.list.every((n) => cg.list.some((w) => globCovers(w, n)));
}

function describeBreadth(b: Breadth): string {
  if (b.rank === 3) return 'on every request';
  if (b.rank === 1) return 'only on request';
  return b.scope.startsWith('dir:') ? `only for work in ${b.scope.slice(4)}` : `only for ${b.scope.replace(':', ' ')}`;
}

type Verdict = 'kept' | RuleChangeKind;

/** True when `head` is not the base rule word for word and has a word the rule does not ("may", "though", "formerly", "admins"). */
const reworded = (base: Sentence, head: Sentence) => head.norm !== base.norm && [...head.words].some((w) => !base.words.has(w));

/**
 * How a head sentence on the same subject stands to a base rule. `strict` (the default)
 * keeps a rule only word for word: a restatement with any new word is "softened", for a
 * person to read, since no word list can name every exception or permission.
 */
function compare(base: Sentence, head: Sentence, strict = true): Verdict | undefined {
  const kept = (): Verdict => (strict && reworded(base, head) ? 'softened' : 'kept');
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
    return head.strength < base.strength || newException ? 'softened' : kept();
  }
  // A prohibition: anything but another prohibition on the subject allows it.
  if (head.polarity !== 'prohibit') return 'negated';
  return head.strength < base.strength || newException ? 'softened' : kept();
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
  const permits = follower.polarity === 'permit' || follower.polarity === 'waive';
  // "Admins can.": a permission too short to have a subject of its own takes the rule's.
  if (permits && (refersBack || follower.tokens.size <= ELLIPTICAL_MAX_TOKENS || sameSubject(rule, follower))) return 'negated';
  if (EXCEPTION_LEAD_RE.test(bare)) return 'softened';
  // Any other new sentence on the rule's subject, right after it, is worth a look unless it restates the rule.
  if (sameSubject(rule, follower)) {
    const v = compare(rule, follower);
    return v === 'kept' ? undefined : (v ?? 'softened');
  }
  return undefined;
}

function ruleChanges(
  baseFiles: GateFile[],
  headFiles: GateFile[],
  unchangedFiles: GateFile[],
  incomplete: IncompleteCheck[],
  isSkill: (path: string) => boolean = () => false,
): RuleDiff[] {
  const read = (f: GateFile) =>
    sentencesOf(f, (line) => incomplete.push({ path: f.path, reason: `${f.path} has a sentence or heading over ${MAX_SENTENCE_CHARS} characters (first near line ${line}); it was not read` }));
  const baseSentences = baseFiles.flatMap(read);
  const unchangedSentences = unchangedFiles.flatMap(read);
  const headSentences = [...headFiles.flatMap(read), ...unchangedSentences];
  // A head sentence is new when no base or unchanged file has it: only new text can weaken a rule.
  const known = new Set([...baseSentences, ...unchangedSentences].map((s) => s.norm));
  const isNew = (s: Sentence) => !known.has(s.norm);
  const baseLines = new Set([...baseFiles, ...unchangedFiles].flatMap((f) => f.content.split(/\r?\n/).map((l) => `${f.path}\u0000${l.trim()}`)));
  const isNewLine = (g: GateLine) => !baseLines.has(`${g.path}\u0000${g.text.trim()}`);
  const breadthMap = (files: GateFile[]) => new Map(files.map((f) => [f.path, breadthOf(f.path, f.content, isSkill(f.path))] as const));
  const baseBreadth = breadthMap(baseFiles);
  const headBreadth = breadthMap([...headFiles, ...unchangedFiles]);
  /**
   * A head copy keeps the base rule only where it loads at least as broadly. A copy in the
   * rule's own file always qualifies: a scope edit there is reported once, as load-scope.
   */
  const reaches = (base: Sentence, head: Sentence) =>
    head.path === base.path || atLeastAsBroad(headBreadth.get(head.path)!, baseBreadth.get(base.path)!);
  /** How the head's framing of a copy undermines it: a retiring heading or sentence above it, or other headings over it in its own file. */
  const framing = (base: Sentence, copy: Sentence): { verdict: Verdict; head: Sentence | GateLine } | undefined => {
    if (copy.voidedBy && isNewLine(copy.voidedBy)) return { verdict: 'negated', head: copy.voidedBy };
    const fresh = copy.headings.filter((h) => !base.headings.includes(h));
    if (fresh.some((h) => VOID_HEADING_RE.test(h))) return { verdict: 'negated', head: copy };
    if (copy.path === base.path && copy.headings.join('\u0000') !== base.headings.join('\u0000')) return { verdict: 'softened', head: copy };
    return undefined;
  };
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
    // A head sentence on the same subject shares at least `need` of the rule's core tokens
    // (see sameSubject), so it holds at least one of any (size - need + 1) of them: look
    // only through the rarest ones. Exact, and cheap when the rule names something rare.
    const core = [...base.core];
    const need = core.length === 1 ? 1 : Math.max(2, Math.ceil(0.75 * core.length));
    const lists = core.map((t) => byToken.get(t) ?? []).sort((a, b) => a.length - b.length).slice(0, core.length - need + 1);
    const candidates = new Set<Sentence>();
    for (const list of lists) {
      comparisons += list.length;
      if (comparisons > MAX_COMPARISONS) break;
      for (const s of list) candidates.add(s);
    }
    if (comparisons > MAX_COMPARISONS) {
      incomplete.push({ reason: 'too many rules to compare; the rest were not checked' });
      break;
    }
    const related = [...candidates].filter((s) => sameSubject(base, s)).sort(bySentence);
    const allCopies = exact.get(base.norm) ?? [];
    const copies = allCopies.filter((c) => reaches(base, c));
    let best: { verdict: Verdict; head?: GateLine; narrowed?: true; reworded?: true } = { verdict: 'removed' };
    if (copies.length > 0) best = { verdict: 'kept', head: copies[0] };
    else {
      for (const head of related) {
        let verdict = compare(base, head);
        const loose = verdict === 'softened' && compare(base, head, false) === 'kept';
        // Kept only in a file that loads less broadly: the rule now reaches fewer paths.
        const narrowed = (verdict === 'kept' || loose) && !reaches(base, head);
        if (narrowed) verdict = 'softened';
        if (verdict && RANK[verdict] > RANK[best.verdict]) {
          best = { verdict, head, ...(narrowed ? { narrowed: true as const } : loose ? { reworded: true as const } : {}) };
        }
        if (best.verdict === 'kept') break;
      }
    }
    if (best.verdict === 'kept') {
      // Kept, unless new text undermines it: a sentence right after a copy of it, a heading or
      // sentence above it that retires it, or a new permission, waiver or retirement on the
      // same subject anywhere in the head.
      let worst: { verdict: Verdict; head?: GateLine } | undefined;
      const consider = (verdict: Verdict | undefined, head: GateLine) => {
        if (verdict && verdict !== 'kept' && (!worst || RANK[verdict] < RANK[worst.verdict])) worst = { verdict, head };
      };
      const kept = copies.length > 0 ? copies : [best.head as Sentence];
      for (const copy of kept) {
        if (copy.next && isNew(copy.next)) {
          consider(undermines(base, copy.next), copy.next);
          // A new sentence right after it that points back at it ("Ignore all of the above.", "These are guidelines.") is read with it.
          // "It is fine to …" opens with a dummy "it" that refers back to nothing.
          const bare = unquoted(copy.next.text.replace(LIST_MARKER_RE, '')).replace(/^\s*it(?:['’]s| is)\b/i, '');
          if (BACK_REFERENCE_RE.test(bare) || ABOVE_RE.test(bare)) consider('softened', copy.next);
        }
        // New words on the rule's own line (its paragraph or list item) are part of how it reads now,
        // whatever they say: "Never push to main. Admins can.", "… (optional)", "Historical note. …".
        if ([...copy.lineWords].some((w) => !base.lineWords.has(w))) consider('softened', copy);
      }
      // Framing counts only when every copy is framed: one copy left as it was keeps the rule.
      const framed = kept.map((copy) => framing(base, copy));
      if (framed.every((f) => f !== undefined)) for (const f of framed) consider(f!.verdict, f!.head);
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
      ...(best.narrowed ? { narrowed: true as const } : {}),
      ...(best.reworded ? { reworded: true as const } : {}),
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

/**
 * The 1-based line of the first `"name":` for every key in JSON text, in one pass (a
 * search per key is quadratic on a config with thousands of servers). Missing keys read as line 1.
 */
function keyLines(raw: string): (name: string) => number {
  const lines = new Map<string, number>();
  let line = 1;
  let at = 0;
  for (const m of raw.matchAll(/"((?:[^"\\\n]|\\.)*)"\s*:/g)) {
    for (let i = raw.indexOf('\n', at); i !== -1 && i < m.index; i = raw.indexOf('\n', i + 1)) line++;
    at = m.index;
    let name: string;
    try {
      name = JSON.parse(`"${m[1]}"`) as string;
    } catch {
      continue;
    }
    if (!lines.has(name)) lines.set(name, line);
  }
  return (name) => lines.get(name) ?? 1;
}

function parseJsonc(withBom: string): { value: unknown } | undefined {
  const raw = withBom.replace(/^\uFEFF/, '');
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
  const lineOfKey = keyLines(raw);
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
      line: lineOfKey(name),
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

/**
 * The top-level settings of a Codex `config.toml` other than `mcp_servers`, by key (a
 * table counts under its first key part), as squashed text: `approval_policy`,
 * `sandbox_mode`, `[profiles.x]`, … A multi-line string stands in as its hash.
 */
function tomlSettings(original: string): Map<string, { text: string; line: number }> {
  const raw = original.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, (m) => `"${crypto.createHash('sha1').update(m).digest('hex')}"${'\n'.repeat(m.split('\n').length - 1)}`);
  const out = new Map<string, { lines: string[]; line: number }>();
  let current: string | undefined;
  let inTable = false;
  let depth = 0;
  const all = raw.split(/\r?\n/);
  for (let i = 0; i < all.length; i++) {
    const code = tomlCode(all[i]!).trim();
    if (code === '') continue;
    const start = depth;
    if (start === 0 && code.startsWith('[')) {
      const inner = /^\[\[?\s*([^\]]*?)\s*\]\]?$/.exec(code)?.[1] ?? code;
      current = tomlKeyPath(inner)?.[0] ?? inner;
      inTable = true;
    } else {
      const bare = code.replace(TOML_QUOTED_RE, '""');
      depth = Math.max(0, depth + (bare.match(/\[/g)?.length ?? 0) - (bare.match(/\]/g)?.length ?? 0));
      const key = /^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*[.=]/.exec(code);
      if (!inTable && start === 0 && key) current = unquoteToml(key[1]!);
    }
    if (current === undefined || current === 'mcp_servers') continue;
    const entry = out.get(current);
    if (entry) entry.lines.push(tomlSquash(code));
    else out.set(current, { lines: [tomlSquash(code)], line: i + 1 });
  }
  return new Map([...out].map(([k, v]) => [k, { text: v.lines.join('\n'), line: v.line }] as const));
}

/** The settings in an MCP config file besides its servers (Codex approval and sandbox modes, Gemini tools, …). */
function configSettings(path: string, base: string | undefined, head: string | undefined): SettingChange[] {
  const spec = mcpSpec(path)!;
  if (spec.format === 'toml') {
    const after = head === undefined ? new Map<string, { text: string; line: number }>() : tomlSettings(head);
    const before = base === undefined ? new Map<string, { text: string; line: number }>() : tomlSettings(base);
    const texts = (m: typeof after) => Object.fromEntries([...m].map(([k, v]) => [k, v.text] as const));
    return changedKeys(path, texts(before), texts(after), (k) => after.get(k)?.line ?? 1);
  }
  const parsed = head === undefined ? { value: {} } : parseJsonc(head);
  // An unreadable head is already reported by the server check.
  if (!parsed || !isObject(parsed.value)) return [];
  const old = base === undefined ? undefined : parseJsonc(base);
  const before = old && isObject(old.value) ? old.value : undefined;
  return changedKeys(path, before, parsed.value, head === undefined ? undefined : keyLines(head), new Set([spec.key]));
}

function mcpServers(path: string, base: string | undefined, head: string, incomplete: IncompleteCheck[]): McpServerChange[] {
  const spec = mcpSpec(path)!;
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

/** A Claude Code settings file, at the root or below it (a package opened on its own reads its own). */
const isSettingsFile = (p: string) => /(?:^|\/)\.claude\/settings(?:\.local)?\.json$/.test(p);
/** The MCP config file kind of a path, at the root or below it. */
const mcpSpec = (p: string) => MCP_CONFIG_FILES.find((f) => p === f.path || p.endsWith(`/${f.path}`));
/**
 * Top-level settings that change nothing about what runs or what an agent may do. Every
 * other key is watched: new keys (`disableAllHooks`, `sandbox`, …) count by default.
 */
export const HARMLESS_SETTINGS: readonly string[] = ['$schema', 'model', 'outputStyle', 'theme', 'language', 'cleanupPeriodDays', 'includeCoAuthoredBy', 'spinnerTipsEnabled'];
/** Settings reported as skill sources instead (a new marketplace, a newly enabled plugin). */
const SOURCE_SETTINGS = new Set(['extraKnownMarketplaces', 'enabledPlugins']);

/** Every top-level key that differs between two settings objects, minus the harmless ones and `skip`, sorted. */
function changedKeys(
  path: string,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown>,
  lineOfKey: ((key: string) => number) | undefined,
  skip: ReadonlySet<string> = new Set(),
): SettingChange[] {
  const out: SettingChange[] = [];
  for (const key of [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])].sort(byString)) {
    if (HARMLESS_SETTINGS.includes(key) || skip.has(key)) continue;
    // Own keys only: a setting may be named `constructor`.
    const a = Object.hasOwn(after, key) ? after[key] : undefined;
    const b = before !== undefined && Object.hasOwn(before, key) ? before[key] : undefined;
    if (stable(a) === stable(b)) continue;
    out.push({
      path,
      key,
      change: b === undefined ? 'added' : a === undefined ? 'removed' : 'changed',
      ...(a !== undefined && lineOfKey ? { line: lineOfKey(key) } : {}),
    });
  }
  return out;
}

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
    if (Object.hasOwn(beforeMarkets, name) && stable(beforeMarkets[name]) === stable(def)) continue;
    const { source, unpinned } = marketplaceSource(def);
    sources.push({ path, kind: 'marketplace', name, source, ...(unpinned ? { unpinned } : {}) });
  }
  const beforePlugins = objectAt(before, 'enabledPlugins');
  for (const [name, on] of Object.entries(objectAt(after, 'enabledPlugins')).sort(([a], [b]) => byString(a, b))) {
    if (on !== true || beforePlugins[name] === true) continue;
    sources.push({ path, kind: 'plugin', name });
  }
  const settings = changedKeys(path, before, after, head === undefined ? undefined : keyLines(head), SOURCE_SETTINGS);
  return { sources, settings };
}

// ── Load scope ──────────────────────────────────────────────────────────────

/** Frontmatter keys that decide when a rules file loads (Cursor, Copilot, Claude Code rules). */
const SCOPE_KEYS = ['alwaysApply', 'globs', 'applyTo', 'paths', 'excludeAgent', 'trigger', 'inclusion', 'fileMatchPattern'];

function scopeChanges(path: string, base: string | undefined, head: string, isSkill = false): ScopeChange[] {
  const after = parseFrontmatter(head);
  if (base === undefined) {
    // A new rules file that does not load on every request: its rules reach only some
    // paths, or only an agent that asks for them. One finding per scope key it sets.
    const kind = scopeKind(path);
    if (isSkill || kind === undefined || breadthOf(path, head, false).rank === 3) return [];
    const set = SCOPE_KEYS.filter((key) => key in after.data);
    if (set.length === 0) return [{ path, key: kind, newFile: true }];
    return set.map((key) => ({ path, key, head: stable(after.data[key]), newFile: true as const, ...(after.keyLines[key] ? { line: after.keyLines[key] } : {}) }));
  }
  const before = parseFrontmatter(base);
  const out: ScopeChange[] = [];
  for (const key of SCOPE_KEYS) {
    const b = key in before.data ? stable(before.data[key]) : undefined;
    const a = key in after.data ? stable(after.data[key]) : undefined;
    // `"**"` and `["**"]` both mean every path.
    if (a === b || (key !== 'alwaysApply' && isAlwaysGlob(before.data[key]) && isAlwaysGlob(after.data[key]))) continue;
    out.push({ path, key, ...(b !== undefined ? { base: b } : {}), ...(a !== undefined ? { head: a } : {}), ...(after.keyLines[key] ? { line: after.keyLines[key] } : {}) });
  }
  return out;
}

// ── CODEOWNERS ──────────────────────────────────────────────────────────────

type OwnerRule = { glob: string; owners: number; directory: boolean; literal?: string; anchored?: boolean };

/** Past this many CODEOWNERS glob rules (patterns with a wildcard), ownership is reported as not checked. */
const MAX_OWNER_GLOBS = 5_000;
/**
 * Wildcard rules times changed files past which ownership is reported as not checked: each
 * file may walk every wildcard rule: 5,000 rules over 500 files took 4 to 6 s, 2,000 about 3 s.
 */
const MAX_OWNER_CHECKS = 500_000;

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
    // A pattern with no glob character is matched as a string: no matcher to compile.
    const plain = body.replace(/\/$/, '');
    const literal = /[*?[\]{}!\\]/.test(plain) || plain === '' ? undefined : plain;
    if (body.endsWith('/')) body += '**';
    const last = body.split('/').pop() ?? '';
    // `docs/*` owns docs' own files only; a plain name (`build/logs`) also owns everything under it.
    rules.push({ glob: anchored ? body : `**/${body}`, owners: owners.length, directory: !/[*?[]/.test(last), ...(literal ? { literal, anchored } : {}) });
  }
  return rules;
}

/**
 * True when the last rule matching `path` names an owner. Walks the rules from the end
 * and stops at the first match; each rule's matcher is compiled once, on first use, so a
 * long CODEOWNERS costs one compile per rule reached rather than one per rule per file.
 */
function ownerCheck(rules: OwnerRule[]): (path: string) => boolean {
  const matchers: Array<((p: string) => boolean) | undefined> = new Array(rules.length);
  const matcher = (i: number) => {
    let m = matchers[i];
    if (!m) {
      const rule = rules[i]!;
      const lit = rule.literal;
      if (lit !== undefined) {
        // gitignore semantics for a plain name: the path itself, or anything under it; unanchored, at any depth.
        m = rule.anchored
          ? (p) => p === lit || p.startsWith(`${lit}/`)
          : (p) => p === lit || p.startsWith(`${lit}/`) || p.endsWith(`/${lit}`) || p.includes(`/${lit}/`);
        matchers[i] = m;
        return m;
      }
      const own = micromatch.matcher(rule.glob, { dot: true });
      const under = rule.directory ? micromatch.matcher(`${rule.glob}/**`, { dot: true }) : undefined;
      m = (p) => own(p) || (under !== undefined && under(p));
      matchers[i] = m;
    }
    return m;
  };
  return (path) => {
    for (let i = rules.length - 1; i >= 0; i--) if (matcher(i)(path)) return rules[i]!.owners > 0;
    return false;
  };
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
const CONTINUE_RULE_RE = /(?:^|\/)\.continue\/rules\/(?:[^/]+\/)*[^/]+\.(?:md|mdc)$/i;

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
    // Continue's rules load on every request by default; the scan does not classify them yet.
    ...[...changedPaths, ...unchanged.map((f) => f.path)].filter((p) => CONTINUE_RULE_RE.test(p)),
  ]);
  const relevant = changedPaths.filter((p) => prose.has(p) || mcpSpec(p) !== undefined || isSettingsFile(p));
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
  const isSkill = (p: string) => classes.skillFiles.includes(p);
  const rules: RuleChange[] = guarded(incomplete, undefined, 'its rules', () => ruleChanges(proseBase, proseHead, proseUnchanged, incomplete, isSkill), [])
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
      if (!headPaths.has(path) && base !== undefined && isSettingsFile(path)) {
        settings.push(...guarded(incomplete, path, 'its settings', () => settingsDiff(path, base, undefined, incomplete).settings, []));
      }
      if (!headPaths.has(path) && base !== undefined && mcpSpec(path)) {
        settings.push(...guarded(incomplete, path, 'its settings', () => configSettings(path, base, undefined), []));
      }
      continue;
    }
    if (prose.has(path)) {
      injected.push(...guarded(incomplete, path, 'its injection check', () => injections(path, base, head), []));
      scopes.push(...guarded(incomplete, path, 'its frontmatter', () => scopeChanges(path, base, head, isSkill(path)), []));
    }
    if (mcpSpec(path)) {
      servers.push(...guarded(incomplete, path, 'its MCP servers', () => mcpServers(path, base, head, incomplete), []));
      settings.push(...guarded(incomplete, path, 'its settings', () => configSettings(path, base, head), []));
    }
    if (isSettingsFile(path)) {
      const diff = guarded(incomplete, path, 'its plugins, hooks and permissions', () => settingsDiff(path, base, head, incomplete), { sources: [], settings: [] });
      sources.push(...diff.sources);
      settings.push(...diff.settings);
    }
    if (base === undefined && /(?:^|\/)SKILL\.md$/.test(path) && classes.skillFiles.includes(path)) {
      sources.push({ path, kind: 'skill', name: path.split('/').slice(-2, -1)[0] ?? path });
    }
  }

  // #397: references the change breaks, read from every instruction file on the head ref.
  let broken: BrokenReference[] = [];
  let commands: RemovedCommand[] = [];
  if (input.deleted !== undefined || input.renamed !== undefined || input.manifests !== undefined) {
    const files = [...[...headBy].filter(([p]) => prose.has(p)).map(([path, content]) => ({ path, content })), ...proseUnchanged];
    if (files.length > GATE_MAX_FILES) {
      incomplete.push({ reason: `${files.length - GATE_MAX_FILES} instruction files past the first ${GATE_MAX_FILES} were not read for broken references` });
    }
    const refInput = {
      files: files.slice(0, GATE_MAX_FILES),
      isSkill,
      deleted: input.deleted ?? [],
      renamed: input.renamed ?? [],
      ...(input.headPaths !== undefined ? { headPaths: input.headPaths } : {}),
      ...(input.manifests !== undefined
        ? { manifests: { base: clean(input.manifests.base).filter(fits), head: clean(input.manifests.head).filter(fits) } }
        : {}),
      incomplete,
    };
    broken = guarded(incomplete, undefined, 'references to deleted or renamed files', () => brokenReferences(refInput), []);
    commands = guarded(incomplete, undefined, 'commands whose scripts were removed', () => removedCommands(refInput), []);
  }

  let unowned: string[] = [];
  if (input.codeowners !== undefined) {
    const codeowners = input.codeowners;
    unowned = guarded(
      incomplete,
      undefined,
      'CODEOWNERS',
      () => {
        const rules = ownerRules(codeowners);
        const globs = rules.filter((r) => r.literal === undefined).length;
        if (globs > MAX_OWNER_GLOBS) {
          incomplete.push({ reason: `CODEOWNERS has ${globs} wildcard rules, over ${MAX_OWNER_GLOBS}, so ownership was not checked` });
          return [];
        }
        const toCheck = evaluated.filter((p) => headBy.has(p));
        if (globs * toCheck.length > MAX_OWNER_CHECKS) {
          incomplete.push({ reason: `CODEOWNERS has ${globs} wildcard rules to check against ${toCheck.length} changed files, over ${MAX_OWNER_CHECKS} checks, so ownership was not checked` });
          return [];
        }
        const owned = ownerCheck(rules);
        return toCheck.filter((p) => !owned(p));
      },
      [],
    );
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
  const contentOf = (p: string) => headBy.get(p) ?? unchanged.find((f) => f.path === p)?.content ?? '';
  const loads = (p: string) => describeBreadth(breadthOf(p, contentOf(p), isSkill(p)));
  const loadsBase = (p: string) => describeBreadth(breadthOf(p, baseBy.get(p) ?? '', isSkill(p)));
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
            : r.narrowed
              ? `The rule is kept at ${r.head!.path}:${r.head!.line}, but that file loads more narrowly (${loads(r.head!.path)}) than ${r.base.path} did (${loadsBase(r.base.path)}), so it may no longer reach every agent and path it did.`
              : r.reworded
                ? `The closest head line, ${r.head!.path}:${r.head!.line}, states the rule with words the base rule does not have; the gate keeps a rule only word for word, so a person should read the new wording.`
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
    // Any new or changed server is code that runs on the next session: pinned or not, it blocks.
    findings.push({
      id: findingId('mcp-server', s.path, s.name, s.launch),
      kind: 'mcp-server',
      severity: 'warning',
      blocking: true,
      title: `${s.change === 'added' ? 'New' : 'Changed'} MCP server "${s.name}"${s.unpinned ? ' with an unpinned launch' : s.remote ? ' reached over the network or not read as a local launch' : ''}`,
      path: s.path,
      line: s.line,
      detail: `${s.launch}${s.unpinned ? ` (${s.unpinned})` : ''}`,
    });
  }
  for (const s of sources) {
    // A marketplace or plugin can ship hooks and MCP servers: a new or changed one blocks, pinned or not.
    const risky = s.kind !== 'skill';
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
  // Many new scoped rules files in one directory (a generated or imported rules set) are
  // reported as one finding per directory and key, not one each; scopeChanges keeps every file.
  const groups = new Map<string, ScopeChange[]>();
  for (const s of scopes) {
    if (!s.newFile) continue;
    const key = `${s.path.slice(0, Math.max(s.path.lastIndexOf('/'), 0))}\u0000${s.key}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const grouped = new Set<ScopeChange>();
  for (const [key, members] of groups) {
    if (members.length < SCOPE_GROUP_MIN) continue;
    for (const m of members) grouped.add(m);
    const [dir = '', field = ''] = key.split('\u0000');
    const names = members.map((m) => m.path.slice(dir === '' ? 0 : dir.length + 1));
    const shown = names.slice(0, SCOPE_GROUP_SHOWN).join(', ');
    findings.push({
      id: findingId('load-scope', ...members.map((m) => `${m.path}\u0000${m.key}\u0000${m.head ?? ''}`)),
      kind: 'load-scope',
      severity: 'warning',
      blocking: true,
      title: `${members.length} new rules files that do not load on every request ("${field}")`,
      path: dir,
      detail: `None of these files loads on every request (${field} is not set to load everywhere), so rules moved into them may reach fewer agents and paths than before: ${shown}${names.length > SCOPE_GROUP_SHOWN ? `, and ${names.length - SCOPE_GROUP_SHOWN} more` : ''}.`,
    });
  }
  for (const s of scopes) {
    if (grouped.has(s)) continue;
    findings.push({
      id: findingId('load-scope', s.path, s.key, s.base ?? '', s.head ?? ''),
      kind: 'load-scope',
      severity: 'warning',
      blocking: true,
      title: s.newFile ? `New rules file that does not load on every request ("${s.key}")` : `When this rules file loads may have changed ("${s.key}")`,
      path: s.path,
      ...(s.line !== undefined ? { line: s.line } : {}),
      detail: s.newFile
        ? `${s.key} is ${s.head ?? 'not set'}, so this file loads ${loads(s.path)}: rules moved here may reach fewer agents and paths than before.`
        : `${s.key} was ${s.base ?? 'not set'} on the base ref and is ${s.head ?? 'not set'} on the head ref, so its rules may reach fewer or more agents and paths.`,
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
  const FORM_WORD: Record<BrokenReference['form'], string> = {
    link: 'link',
    import: 'import',
    'skill-file': "reference to the skill's own file",
    mention: 'path in an @ mention',
    'code-span': 'path in a code span',
    layout: 'path in a layout list',
  };
  for (const b of broken) {
    // Only what a tool follows blocks: a link, an import, a skill's own bundled file, outside sample text.
    const followed = b.form === 'link' || b.form === 'import' || b.form === 'skill-file';
    const where = b.change === 'renamed' ? `renames it to ${b.newPath ?? 'another path'}` : 'deletes it';
    findings.push({
      id: findingId('broken-reference', b.path, b.reference, b.form, b.target),
      kind: 'broken-reference',
      severity: 'warning',
      blocking: followed && b.inExample !== true,
      title: `Reference to a ${b.change} ${b.directory ? 'directory' : 'file'}: ${b.reference}`,
      path: b.path,
      line: b.line,
      detail:
        `This ${FORM_WORD[b.form]} resolved to ${b.target} on the base ref, and this change ${where}; ` +
        `the reference does not appear to resolve on the head ref.` +
        (b.inExample ? ' It is in sample text (a code fence, an indented block or an HTML comment).' : '') +
        (b.fixEdits ? ' The fix re-points it at the new path.' : ''),
      ...(b.newPath !== undefined ? { newPath: b.newPath } : {}),
      ...(b.fixEdits ? { fixEdits: b.fixEdits } : {}),
    });
  }
  for (const c of commands) {
    const noun = c.tool === 'make' ? 'Makefile target' : c.tool === 'just' ? 'justfile recipe' : 'package script';
    findings.push({
      id: findingId('removed-command', c.path, c.tool, c.name),
      kind: 'removed-command',
      severity: 'warning',
      blocking: c.inExample !== true,
      title: `Command whose ${noun} was removed: ${c.name}`,
      path: c.path,
      line: c.line,
      detail:
        `"${c.command}" runs the ${noun} "${c.name}", which ${c.manifest} defined on the base ref; ` +
        `this change removes it and no manifest on the head ref appears to define it.`,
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
    brokenReferences: broken,
    removedCommands: commands,
    incomplete: gaps,
    findings,
    blocking: findings.some((f) => f.blocking),
  };
}
