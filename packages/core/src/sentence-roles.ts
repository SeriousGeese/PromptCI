/**
 * Sentence roles (epic #412): what each sentence of an instruction file is doing.
 *
 * Built on the sentence layer (sentences.ts). Every sentence gets one role:
 *
 * - `directive`: a rule for the reader to follow. Imperative mood ("Run the tests", "Never push to
 *   main", "Avoid default exports"), a prohibition fragment ("No emojis in commits"), or a deontic
 *   modal: "you/agents must...", and also a thing as subject with must/should/shall ("Arguments must
 *   stay valid"), which states a requirement the reader has to meet.
 * - `conditional`: a directive behind a leading condition ("If the build fails, rerun it"). The
 *   condition and the directive are kept apart, so a negation inside the condition ("if they don't
 *   make sense") is not read as the rule's polarity.
 * - `description`: how something is or behaves ("The module never checks membership", "This
 *   command cannot widen access"). A thing as subject with can/cannot/never/does not is indicative,
 *   not deontic: it describes, it does not ask.
 * - `example`: sample text: "For example:", a sentence that is wholly a code span or a quotation,
 *   "Before:"/"After:"/"Bad:"/"Good:" samples.
 * - `question`: a question, often a review checklist item.
 * - `reference`: a pointer to another document ("See X", "@AGENTS.md", a sentence that is mostly a
 *   link).
 * - `heading`, `table-cell`: from the Markdown container; a heading or a table cell is a label, not a
 *   sentence a reader is asked to follow, whatever its words.
 *
 * Directives (and the directive part of a conditional) carry structure: polarity (do / do not), the
 * operative verb, the object (what the rule is about), and scope (paths and code spans named, the
 * condition, a "for X" scope prefix).
 *
 * A rule grammar, not a statistical tagger: the role of a sentence can be explained by naming the
 * rule that fired (`reason`), and the result never changes with a model or a dictionary update. The
 * part-of-speech tagger evaluation that led to this choice is in Docs/sentence-roles.md.
 *
 * Deterministic and linear: each sentence is read a bounded number of times, and only its first
 * {@link ANALYSED_CHARS} characters are read for its role (a rule states itself early; a longer run
 * of text is a pasted paragraph, and reading all of it per clause break would be quadratic).
 */

import { sentenceLayer, type Block, type Sentence, type SentenceLayer } from './sentences.js';

export type SentenceRole =
  | 'directive'
  | 'conditional'
  | 'description'
  | 'example'
  | 'question'
  | 'reference'
  | 'heading'
  | 'table-cell';

export type Polarity = 'do' | 'dont';

export type Directive = {
  polarity: Polarity;
  /** The operative verb, lowercased ("use", "run", "edit"); for a "No X" fragment, "no". */
  verb: string;
  /** What the rule is about: the words after the verb up to the first clause break, lowercased. */
  object: string;
  scope: DirectiveScope;
  /** The directive text itself (for a conditional, without the condition). */
  text: string;
};

export type DirectiveScope = {
  /** Code spans and path-like words in the sentence, without backticks. */
  terms: string[];
  /** The leading or trailing condition ("if the build fails", "when editing docs"), lowercased. */
  condition?: string;
  /** A leading "For X," / "In X," scope phrase, lowercased. */
  prefix?: string;
};

export type RoledSentence = Sentence & {
  role: SentenceRole;
  /** Set for `directive` and `conditional`. */
  directive?: Directive;
  /** The rule that decided the role, for explanations and tests. */
  reason: string;
  /** A leading "Label:" that was read past ("Note", "Important", "Testing"). */
  label?: string;
};

export type RoleLayer = {
  layer: SentenceLayer;
  sentences: RoledSentence[];
};

const memo = new Map<string, RoleLayer>();
const MEMO_LIMIT = 64;
const ANALYSED_CHARS = 1500;

/** The sentences of `content` with their roles. Memoized per content. */
export function sentenceRoles(content: string): RoleLayer {
  const known = memo.get(content);
  if (known) {
    memo.delete(content);
    memo.set(content, known);
    return known;
  }
  const layer = sentenceLayer(content);
  const roled = layer.sentences.map((s) => ({ ...s, ...classify(s, layer.blocks[s.block]!) }));
  const result = { layer, sentences: roled };
  if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value as string);
  memo.set(content, result);
  return result;
}

/** Directive or conditional: a sentence that asks something of the reader. */
export function isRule(s: RoledSentence): boolean {
  return s.role === 'directive' || s.role === 'conditional';
}

// ── Lexicon ──────────────────────────────────────────────────────────────────

/**
 * Verbs an instruction sentence starts with in the imperative. Many are also nouns ("test",
 * "build", "check"); the noun-subject test below tells "Test the parser" from "Test files live in
 * tests/".
 */
const IMPERATIVE_VERBS = new Set(
  (
    'accept access add adjust align allow annotate append apply archive ask assert assign assume attach audit ' +
    'avoid back be bump build bundle call cap capture cast catch cd change check choose cite clarify classify clean ' +
    'clear clone close collapse collect combine comment commit compare compile complete compose compute confirm ' +
    'consider consolidate construct consult continue convert copy correct count create cross cut debug decide ' +
    'declare default defer define delegate delete demote deploy deprecate describe design detect determine ' +
    'diff disable discard dispatch do document double drop dump edit emit enable encode end enforce ensure enter ' +
    'escalate escape estimate evaluate examine exclude execute exit expand expect explain export expose extend ' +
    'extract fail favor favour fetch file fill filter find finish fix flag flush focus follow force fork format ' +
    'forward gate generate get give go grep group guard handle hide highlight hold identify ignore implement import ' +
    'improve include increase inform inject inline insert inspect install instrument introduce investigate invoke ' +
    'isolate keep kill label launch lay lead leave let limit link lint list load locate lock log look maintain make ' +
    'manage map mark match measure memoize mention merge migrate minimize mirror mock model modify monitor mount ' +
    'move name narrow navigate nest normalize note notify number obey omit open opt order organize output override ' +
    'own parse pass paste pay patch pause pick pin place plan poll populate port post prefer prefix prepare ' +
    'present preserve prevent print prioritize probe proceed process produce profile promote prompt propagate ' +
    'propose protect prove provide prune publish pull push put query queue quote raise rate re-run read rebase ' +
    'rebuild recommend record recover redact reduce refactor refer reference refrain refresh regenerate register ' +
    'reflect reject release reload rely remember remind remove rename render reopen reorder repeat rephrase replace reply ' +
    'report reproduce request require rerun research reserve reset resolve respect respond restart restore ' +
    'restrict resume retry return reuse review revert revise rewrite route run sanitize save say scaffold scan ' +
    'schedule scope search select send separate serialize serve set share ship show shorten sign simplify size ' +
    'skip sort specify spell split squash stage start state stay stick stop store stream strip structure stub ' +
    'submit substitute suggest summarize supersede supply suppress surface swap switch sync tag take target tell ' +
    'test thread throw tie time touch trace track transform translate treat trigger trim trust try tune turn type ' +
    'unwrap update upgrade upload use validate vendor verify view wait walk warn watch wire wrap write yield ' +
    'analyse analyze color colour deliver drive exercise perform qualify triage ' +
    // Verbs rules on real repositories use that the first list lacked: without them "Always indent
    // with tabs" read as a description while "Never indent with tabs" read as a rule.
    'acknowledge activate adapt address adhere adopt advise aggregate allocate amend anchor approve arrange ' +
    'assemble assess associate attempt authenticate authorize automate begin blame blend bypass calculate ' +
    'cancel capitalize categorize characterize claim coerce communicate compress concatenate configure conflate ' +
    'connect contact coordinate cover decouple deduplicate derive destructure develop deviate disclose disconnect ' +
    'dismiss distinguish distribute divide download eliminate embed embrace emphasize employ encapsulate ' +
    'encourage encrypt enumerate establish exceed fabricate finalize flatten forget force-push guess ' +
    'formulate freeze hand-edit hand-roll hard-code hardcode honor honour improvise incorporate indent infer ' +
    'inflate inherit initialize integrate interact interpolate interpret invent iterate join justify learn ' +
    'leverage listen loosen lowercase maximize memorize minimise mix mutate narrate negotiate observe obtain ' +
    'offload optimise optimize organise overwrite parameterize paraphrase permit persist place prioritise ' +
    'reach re-export re-read reconcile recreate redirect reinforce reintroduce reiterate relay ' +
    'repair replicate reread reroute restate restructure retain retrieve revisit revoke roll rotate sanitise ' +
    'satisfy scroll seek segregate simulate solicit solve spawn standardise standardize steer subscribe ' +
    'summarise suspend swallow synchronize synthesize tackle tailor terminate throttle tighten toggle transcribe ' +
    'transfer traverse truncate uncomment understand undo unify uninstall uppercase utilize vary visit ' +
    'weaken weigh'
  ).split(' '),
);

/** Whether `word` (lower case) is a verb an instruction sentence may start with in the imperative. */
export function isImperativeVerb(word: string): boolean {
  return IMPERATIVE_VERBS.has(word);
}

/** Imperative verbs whose object is often a whole clause: "Ensure X uses Y". */
const CLAUSE_VERBS = new Set(['ensure', 'verify', 'check', 'confirm', 'assume', 'remember', 'assert', 'expect', 'ask', 'say', 'state', 'tell', 'explain', 'mention', 'decide', 'determine', 'prove']);

/** Adverbs that may stand before the verb of an imperative ("Always run", "Only edit", "First read"). */
const LEAD_ADVERBS = new Set([
  'either', 'always', 'only', 'please', 'just', 'first', 'then', 'also', 'now', 'finally', 'next', 'instead', 'still',
  'carefully', 'explicitly', 'immediately', 'simply', 'additionally', 'otherwise', 'again', 'usually',
  'generally', 'ideally', 'preferably', 'strictly', 'second', 'third', 'lastly', 'afterwards', 'afterward',
]);

/** Words that, right after the first word, show the first word is a noun or adjective subject. */
/** Adjectives that commonly modify a plural object noun after an imperative verb. */
const NOUN_MODIFIERS = new Set([
  'default', 'relative', 'absolute', 'explicit', 'implicit', 'existing', 'new', 'old', 'single', 'multiple',
  'separate', 'shared', 'global', 'local', 'inline', 'async', 'static', 'private', 'public', 'internal',
  'external', 'small', 'large', 'short', 'long', 'custom', 'native', 'pure', 'plain', 'raw',
]);

const FINITE_AFTER_SUBJECT = new Set([
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'does', 'did', 'can', 'cannot', 'could', 'will', 'would',
  'may', 'might', 'must', 'should', 'shall', "isn't", "aren't", "doesn't", "can't", "won't", "don't",
  'live', 'lives', 'go', 'goes', 'sit', 'sits', 'contain', 'contains', 'include', 'includes', 'run', 'runs',
  'need', 'needs', 'use', 'uses', 'get', 'gets', 'take', 'takes', 'belong', 'belongs', 'come', 'comes', 'stay',
  'stays', 'fail', 'fails', 'pass', 'passes', 'work', 'works', 'mean', 'means', 'happen', 'happens', 'depend',
  'depends', 'require', 'requires', 'produce', 'produces', 'cover', 'covers', 'hold', 'holds', 'keep', 'keeps',
  'apply', 'applies', 'exist', 'exists', 'match', 'matches', 'read', 'reads', 'write', 'writes', 'call', 'calls',
  'return', 'returns', 'point', 'points', 'reside', 'resides', 'appear', 'appears', 'show', 'shows', 'look',
  'looks', 'remain', 'remains', 'become', 'becomes', 'end', 'ends', 'start', 'starts', 'land', 'lands', 'break',
  'breaks', 'expect', 'expects', 'handle', 'handles', 'make', 'makes', 'add', 'adds', 'build', 'builds',
  'expire', 'expires', 'fire', 'fires', 'differ', 'differs',
]);

/** Words that, right after an imperative verb, confirm it ("Use the", "Run `x`", "Keep it"). */
const OBJECT_STARTERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'each', 'every', 'all', 'any', 'no', 'your', 'its', 'their',
  'our', 'it', 'them', 'him', 'her', 'me', 'us', 'one', 'both', 'only', 'what', 'which', 'who', 'whether',
  'how', 'where', 'when', 'why', 'to', 'for', 'with', 'in', 'on', 'from', 'into', 'at', 'by', 'before', 'after',
  'if', 'up', 'out', 'down', 'back', 'over', 'through', 'as', 'about', 'via', 'instead', 'and', 'or', 'not',
  'away', 'off', 'again', 'together', 'yourself', 'such', 'some', 'more', 'less', 'other', 'another', 'existing',
  'new', 'unless', 'until', 'there', 'here', 'so', 'than', 'without', 'within', 'across', 'against', 'per',
  'two', 'three', 'four', 'five', 'several', 'many', 'few', 'most', 'enough', 'just', 'exactly', 'at',
]);

/** "Always X", "Please X": X is a verb, never the noun of a subject ("Always merge pull requests with ..."). */
const VERB_ADVERBS = new Set(['always', 'please']);

/** Verbs read only after one of {@link VERB_ADVERBS}: at the start of a sentence they are mostly names or nouns. */
const ADVERB_ONLY_VERBS = new Set(['answer', 'batch', 'block', 'branch', 'duplicate', 'echo', 'express', 'hash', 'index', 'offer', 'pair', 'rank', 'react']);

/** Verb forms in -s that are seldom a plural noun: "List recovery stops before the enclosing boundary." */
const SELDOM_NOUNS = new Set(['stops', 'follows', 'waits', 'proceeds', 'resolves', 'exits', 'ensures', 'describes', 'determines']);

/**
 * Finite verbs in base form. One needs a plural subject, so after a singular word it is not the
 * subject's verb: "Write idiomatic Go code", "Keep action-only work in `action()`".
 */
const BASE_FINITE = new Set([
  'live', 'go', 'sit', 'contain', 'include', 'run', 'need', 'use', 'get', 'take', 'belong', 'come', 'stay',
  'fail', 'pass', 'work', 'mean', 'happen', 'depend', 'require', 'produce', 'cover', 'hold', 'keep', 'apply',
  'exist', 'match', 'read', 'write', 'call', 'return', 'point', 'reside', 'appear', 'show', 'look', 'remain',
  'become', 'end', 'start', 'land', 'break', 'expect', 'handle', 'make', 'add', 'build', 'expire', 'fire', 'differ',
]);

/** Plural nouns that do not end in -s. */
const IRREGULAR_PLURALS = new Set(['data', 'people', 'children', 'criteria', 'media', 'indices', 'metadata']);

/** Words of {@link FINITE_AFTER_SUBJECT} that are as often a plural noun ("Put API calls in hooks"). */
const FINITE_PLURAL_NOUNS = new Set(['calls', 'reads', 'writes', 'builds', 'matches']);

/**
 * Words that follow an object noun and seldom a transitive verb: "Submit unit tests for your
 * changes", "Keep status updates under 5 words", against "Quote stripping uses the helper".
 */
const AFTER_OBJECT = new Set([
  'with', 'for', 'in', 'on', 'at', 'from', 'to', 'as', 'of', 'by', 'and', 'or', 'but', 'into', 'under', 'over',
  'through', 'via', 'per', 'across', 'behind', 'inside', 'outside', 'between', 'against', 'near', 'above',
  'below', 'without', 'within', 'alongside', 'together', 'when', 'whenever', 'if', 'unless', 'until', 'before',
  'after', 'while', 'where', 'that', 'instead', 'rather', 'first', 'only', 'next', 'beside',
  // #446: more words no finite verb's object starts with. "Ignore pre-release tags such as ...",
  // "Replace example names like ...", "Push follow-up commits so reviews stay valid", "Fix models not
  // respecting ...", "Resolve review threads yourself", "Use Redis queues everywhere".
  'such', 'like', 'around', 'so', 'not', 'yourself', 'yourselves',
  'here', 'there', 'everywhere', 'anywhere', 'elsewhere', 'wherever',
]);

/**
 * An adverb of manner by its shape: an adjective of four letters or more plus -ly ("carefully",
 * "sparingly", "exactly"). "Apply", "reply" and "supply" are verbs, and "daily" or "early" are too
 * short a stem; an adjective in -ly on a longer stem ("weekly", "friendly") is still read as one.
 */
function mannerAdverb(word: string): boolean {
  return /^[a-z]{4,}ly$/.test(word) && !IMPERATIVE_VERBS.has(word);
}

/**
 * Whether `following`, the word after a plural noun that is also a verb form ("queues", "tests",
 * "checks"), shows the noun is the object of the imperative `verb` (#446): a word of
 * {@link AFTER_OBJECT}, an adverb of manner ("Add debug prints liberally", against "Type metadata
 * records a label"), or the complement of a verb that takes one ("Keep UI labels concise").
 */
function followsObject(verb: string, following: string): boolean {
  return (
    AFTER_OBJECT.has(following) ||
    mannerAdverb(following) ||
    (OBJECT_COMPLEMENT_VERBS.has(verb) && OBJECT_ADJECTIVES.has(following))
  );
}

/**
 * Whether `word`, the word after `next`, is the finite verb of a noun subject ("Test files live in
 * tests/", "Quote stripping uses the helper"), not the noun the imperative acts on ("Merge pull
 * requests with ...", "Include code comments."). `verb` is the sentence's first verb and `following`
 * the word after `word`, or ''.
 */
function isSubjectsVerb(verb: string, next: string, word: string, following: string): boolean {
  if (BASE_FINITE.has(word)) return /[^s]s$/.test(next) || IRREGULAR_PLURALS.has(next);
  if (FINITE_PLURAL_NOUNS.has(word) || (!FINITE_AFTER_SUBJECT.has(word) && !SELDOM_NOUNS.has(word) && thirdPerson(word, true))) {
    return following !== '' && /^[\p{L}\p{N}`"]/u.test(following) && !followsObject(verb, following);
  }
  return FINITE_AFTER_SUBJECT.has(word) || SELDOM_NOUNS.has(word);
}

/**
 * Adjectives that often follow an imperative verb or its object ("Provide good defaults", "Keep logs
 * clean"); several are also verbs, so they would otherwise read as a noun subject's verb.
 */
const OBJECT_ADJECTIVES = new Set([
  'good', 'great', 'sensible', 'clear', 'concise', 'short', 'small', 'simple', 'meaningful', 'descriptive',
  'helpful', 'useful', 'proper', 'consistent', 'explicit', 'reasonable', 'safe', 'specific', 'accurate',
  'detailed', 'minimal', 'readable', 'clean', 'robust', 'appropriate', 'relevant', 'focused', 'atomic',
  'open', 'closed', 'narrow', 'tidy', 'green', 'private', 'public', 'stable', 'current', 'fresh', 'secure',
]);

/** Verbs that take an object and then a second object or complement: "Give users access", "Keep logs clean". */
const OBJECT_COMPLEMENT_VERBS = new Set(['keep', 'give', 'leave', 'send', 'show', 'tell', 'offer', 'grant', 'hand', 'pass', 'set', 'mark', 'call', 'name', 'consider']);

/** Leading words of a condition clause. "For/In/With" phrases are scope, see SCOPE_LEADS. */
const CONDITION_LEADS =
  /^(if|when|whenever|unless|once|before|after|while|until|where|wherever|as soon as|each time|every time|in case|whether or not|if and only if)\b/i;
const SCOPE_LEADS = /^(for|in|on|with|without|during|throughout|within|across|inside|outside|under|at)\b/i;

const SUBJECT_YOU =
  /^(?:you|we|agents?|the agent|ai agents?|ai assistants?|assistants?|claude(?: code)?|codex|copilot|gemini|cursor|the (?:model|assistant|llm|ai)|llms?|contributors?|reviewers?|developers?|maintainers?|everyone|all (?:agents|contributors|code|changes|tests|prs|pull requests|commits))\b/i;

const DEONTIC = /\b(must|shall|should|ought to|needs? to|ha(?:s|ve) to|(?:is|are) (?:required|expected|supposed) to)\b/i;
/** With a thing as subject, "needs to"/"has to" are often descriptive ("the cache needs to warm"). */
const THING_DEONTIC = /\b(must|shall|should|ought to|(?:is|are) (?:required|expected|supposed) to)\b/i;
const DEONTIC_NEG =
  /\b(must\s+not|mustn['’]t|shall\s+not|shan['’]t|should\s+not|shouldn['’]t|ought\s+not|(?:is|are)\s+not\s+(?:allowed|permitted|supposed)\s+to|(?:must|should|shall)\s+never)\b/i;
/** "you cannot", "agents may not", "you never": only with a person subject is this a prohibition. */
const PERSON_NEG = /^\s*(?:can\s*not|cannot|can['’]t|may\s+not|are\s+not\s+allowed\s+to|never|do\s+not|don['’]t)\b/i;
/** "You don't need to X", "you do not have to X": a permission, not a rule. */
const PERSON_NEEDNT = /^\s*(?:do\s+not|don['’]t|never)\s+(?:need|have)\s+to\b/i;
const PERSON_ALWAYS = /^\s*(?:always|will\s+always|are\s+to)\b/i;

const NEG_IMPERATIVE = /^(do\s+not|don['’]?t|dont|never|avoid|refrain\s+from)\b/i;
/** "Don't forget to X", "Never fail to X": a negated negative, so the rule is to do X. */
const DOUBLE_NEG = /^(?:do\s+not|don['’]?t|dont|never)\s+(?:forget\s+(?:to\s+)?|(?:fail|hesitate|neglect)\s+to\s+)/i;
/** "Make sure not to X", "Be careful never to X", "Ensure you don't X": the rule is not to X. */
const CAREFUL_NOT =
  /^(?:make\s+sure|be\s+sure|be\s+careful|take\s+care|try|remember|ensure)\s+(?:(?:that\s+)?(?:you|we)\s+)?(?:not\s+to|never\s+to|do\s+not|don['’]t|never)\s+/i;
/** A word that may stand before a negative imperative: "Please do not", "Also never". */
const NEG_LEADS = new Set(['please', 'also', 'just', 'always', 'then', 'and', 'but', 'so', 'first', 'finally', 'still', 'simply', 'strictly', 'again', 'instead', 'otherwise', 'generally', 'ideally']);

// ── Classification ───────────────────────────────────────────────────────────

type Classified = Pick<RoledSentence, 'role' | 'directive' | 'reason' | 'label'>;

function classify(s: Sentence, block: Block): Classified {
  if (block.kind === 'heading') return { role: 'heading', reason: 'heading' };
  if (block.kind === 'table-header' || block.kind === 'table-cell') return { role: 'table-cell', reason: block.kind };

  let text = s.text.length > ANALYSED_CHARS ? s.text.slice(0, ANALYSED_CHARS) : s.text;
  let offset = 0;
  // Leading markers: checkboxes, emoji and symbols, "Step 3:" numbering.
  const lead = /^(?:\[[ xX]\]\s*|[^\p{L}\p{N}`"'“@[(]+\s*)/u.exec(text);
  if (lead && lead[0].length < text.length) {
    offset += lead[0].length;
    text = text.slice(lead[0].length);
  }

  if (/^@[\w./~-]+$/.test(text.trim())) return { role: 'reference', reason: 'import line' };
  // Wholly sample: a code span or a quotation with at most two words of prose around it, unless
  // those words are a directive's ("Run `pnpm test`.", "With `--json`, read `x`.").
  const sample = proseWords(s.text, [...s.codeSpans, ...s.quoteSpans]) <= 2 && (s.codeSpans.length > 0 || s.quoteSpans.length > 0);
  if (sample) {
    const rest = classifyProse(s, text, offset);
    if (rest.role === 'directive' || rest.role === 'conditional') return rest;
    return { role: 'example', reason: s.codeSpans.length > 0 ? 'code span' : 'quotation' };
  }
  return classifyProse(s, text, offset);
}

function classifyProse(s: Sentence, text: string, offset: number): Classified {

  if (/\?\s*$/.test(text)) return { role: 'question', reason: 'question' };

  // "Label: rest". The label is read past; a sample label makes the rest an example.
  let label: string | undefined;
  const labelMatch = /^([\p{L}\p{N}][\p{L}\p{N} '’/&()+.,-]{0,48}?|`[^`]{1,60}`)\s*:\s+(?=\S)/u.exec(text);
  if (labelMatch) {
    const name = labelMatch[1]!;
    const rest = text.slice(labelMatch[0].length);
    if (/^(?:for )?(?:example|examples|e\.g|eg|sample|output|bad|good|wrong|right|incorrect|correct|before|after|input|prompt|response|user|assistant|usage)$/i.test(name)) {
      return { role: 'example', reason: 'sample label', label: name };
    }
    if (/^do$/i.test(name) && /^["“`]/.test(rest)) return { role: 'example', reason: 'sample label', label: name };
    if (/^don['’]?t$|^avoid$|^never$/i.test(name)) {
      // "Don't: use var" — the label carries the polarity.
      const inner = readClause(rest, s, offset + labelMatch[0].length);
      if (inner && /^["“`]/.test(rest) === false) {
        return {
          role: 'directive',
          reason: 'negative label',
          label: name,
          directive: { ...inner.directive, polarity: 'dont' },
        };
      }
      return { role: 'example', reason: 'sample label', label: name };
    }
    // "Always update frontmatter: a, b, c" — the "label" is the directive itself.
    if (readClause(name, s, offset)) {
      const whole = readClause(text, s, offset);
      if (whole) return { role: 'directive', reason: `${whole.reason} (colon list)`, directive: whole.directive };
    }
    label = name;
    offset += labelMatch[0].length;
    text = rest;
  }

  if (/^(?:for example|for instance|e\.g\.?|i\.e\.?|example)\b/i.test(text)) {
    return { role: 'example', reason: 'example lead', label };
  }
  if (/^(?:see|refer to|cf\.|more (?:details|info|information) (?:in|at))\b/i.test(text)) {
    return { role: 'reference', reason: 'see', label };
  }
  const linkDominant = isMostly(s.linkSpans, s.text, 0.6);
  // A bare link ("[Install guide](x)") points elsewhere; a longer sentence written mostly as link
  // text ("[Run the tests](x) before pushing") may still be a rule, so it is read for one first.
  if (linkDominant && proseWords(s.text, []) <= 4) return { role: 'reference', reason: 'link', label };

  // Leading condition: "If X, do Y." The directive is the clause after the condition.
  // Leading scope phrase: "For X, do Y." / "In tests, prefer Z."
  const opening = readLed(text, s, offset);
  if (opening) return { ...opening, label };
  if (CONDITION_LEADS.test(text)) return { role: 'description', reason: 'condition without directive', label };

  const clause = readClause(text, s, offset);
  if (clause) return { role: 'directive', reason: clause.reason, directive: clause.directive, label };

  // A directive after a dash, a semicolon or a colon: "Size labels are automatic — don't set them."
  const tail = /(?:\s[—–-]{1,2}\s|;\s+|[:：]\s+|,\s+so\s+)(?=\S)/g;
  const led: number[] = [];
  for (let m = tail.exec(text); m; m = tail.exec(text)) {
    const at = m.index + m[0].length;
    if (inCode(s, offset + m.index)) continue;
    const rest = text.slice(at);
    const later = readClause(rest, s, offset + at, true);
    if (later) return { role: 'directive', reason: `later clause + ${later.reason}`, directive: later.directive, label };
    if (led.length < MAX_LED_READS && opensLed(rest)) led.push(at);
  }
  // No later clause opens with its rule. One may open with a condition or a scope of its own:
  // "`out/` vs `reports/`: when adding a report, put it under `reports/`." The words before it are
  // a label that the pattern above does not read (two names, a name among words, a long phrase),
  // or a clause that describes.
  for (const at of led) {
    const later = readLed(text.slice(at), s, offset + at, true);
    if (later) return { ...later, reason: `later clause + ${later.reason}`, label };
  }

  if (linkDominant) return { role: 'reference', reason: 'link', label };
  return { role: 'description', reason: 'no directive', label };
}

/**
 * How many later clauses of one sentence are read for a condition or a scope of their own. Each
 * read tries up to six places to split, so the cap bounds the work on a sentence of many clauses.
 */
const MAX_LED_READS = 4;

/** "Where to ask questions", "when to use it": a question in other words, not a condition. */
const INDIRECT_QUESTION = /^(?:where|when|whether or not)\s+to\b/i;

/** Whether a later clause opens with a condition or a scope phrase that a rule may follow. */
function opensLed(text: string): boolean {
  return (CONDITION_LEADS.test(text) || SCOPE_LEADS.test(text)) && !INDIRECT_QUESTION.test(text);
}

/**
 * A clause that opens with a condition ("If X, do Y.") or with a scope phrase ("For X, do Y.", "In
 * tests, prefer Z."): the rule after it, or null when the words after it are no rule.
 *
 * `later` is set for a clause behind a dash, a semicolon or a colon, which is read more strictly:
 * - its condition ends before the next semicolon, which ends the clause;
 * - "never" is read as a prohibition only before a verb. Behind a comma it more often sets two
 *   things against each other: "it reads the gauges, never the boards".
 */
function readLed(text: string, s: Sentence, offset: number, later = false): Pick<Classified, 'role' | 'reason' | 'directive'> | null {
  const condition = CONDITION_LEADS.test(text);
  if (!condition && !SCOPE_LEADS.test(text)) return null;
  for (const split of conditionSplits(text, s, offset)) {
    if (later && split.condition.includes(';')) break;
    // After a condition the main clause may be one word: "If in doubt, ask."
    const main = readClause(split.main, s, offset + split.mainOffset, condition);
    if (!main) continue;
    if (later && main.reason === 'negative imperative' && main.directive.verb !== '' && !isImperativeVerb(main.directive.verb) && /^(?:\w+[,\s]+){0,3}never\b/i.test(split.main)) continue;
    if (condition) {
      main.directive.scope.condition = split.condition.toLowerCase();
      return { role: 'conditional', reason: `condition + ${main.reason}`, directive: main.directive };
    }
    main.directive.scope.prefix = split.condition.toLowerCase();
    return { role: 'directive', reason: `scope + ${main.reason}`, directive: main.directive };
  }
  return null;
}

/** Words of `text` outside `spans`. */
function proseWords(text: string, spans: ReadonlyArray<[number, number]>): number {
  let out = '';
  let at = 0;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a > at) out += text.slice(at, a);
    out += ' ';
    at = Math.max(at, b);
  }
  out += text.slice(at);
  return (out.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) ?? []).length;
}

/** Whether `spans` cover at least `share` of the letters and digits in `text`. */
function isMostly(spans: ReadonlyArray<[number, number]>, text: string, share: number): boolean {
  if (spans.length === 0) return false;
  let covered = 0;
  let total = 0;
  let k = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[\p{L}\p{N}]/u.test(text[i]!)) continue;
    total++;
    while (k < spans.length && spans[k]![1] <= i) k++;
    if (k < spans.length && i >= spans[k]![0]) covered++;
  }
  return total > 0 && covered / total >= share;
}

function inCode(s: Sentence, at: number): boolean {
  return inSorted(s.codeSpans, at);
}

/** Whether `at` lies in one of the ascending, disjoint `spans`: found by halving. */
function inSorted(spans: ReadonlyArray<[number, number]>, at: number): boolean {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid]![1] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo < spans.length && at >= spans[lo]![0];
}

/**
 * The places "If X, Y" / "When X: Y" / "For A, B, or C, Y" may split between condition and main
 * clause: each comma, colon or dash outside code spans, quotes and parentheses, in order (at most
 * six, which bounds the work per sentence). The caller takes the first split whose remainder reads
 * as a directive, so a list of commas inside the condition is passed over.
 */
function conditionSplits(text: string, s: Sentence, offset: number): Array<{ condition: string; main: string; mainOffset: number }> {
  const out: Array<{ condition: string; main: string; mainOffset: number }> = [];
  let depth = 0;
  for (let i = 0; i < text.length && out.length < 6; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    if (depth > 0 || (c !== ',' && c !== ':' && c !== '：' && c !== '—')) continue;
    if (inCode(s, offset + i) || inSorted(s.quoteSpans, offset + i)) continue;
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j]!)) j++;
    if (j >= text.length) break;
    out.push({ condition: text.slice(0, i).trim(), main: text.slice(j), mainOffset: j });
  }
  return out;
}

type ClauseRead = { reason: string; directive: Directive };

const WORD_RE = /`[^`]*`|"[^"]*"|[\p{L}\p{N}][\p{L}\p{N}'’_./-]*|[^\s\p{L}\p{N}]/gu;

function words(text: string, limit = 12): string[] {
  const out: string[] = [];
  WORD_RE.lastIndex = 0;
  for (let m = WORD_RE.exec(text); m && out.length < limit; m = WORD_RE.exec(text)) {
    out.push(m[0].startsWith('`') || m[0].startsWith('"') ? m[0] : m[0].replace(/[.'’/-]+$/, ''));
  }
  return out;
}

/**
 * Read one clause as a directive, or return null. `later` is set for a clause after a dash or
 * semicolon, where a lowercase imperative is normal.
 */
function readClause(text: string, s: Sentence, offset: number, later = false): ClauseRead | null {
  const ws = words(text);
  if (ws.length === 0) return null;
  const lower = ws.map((w) => w.toLowerCase());

  // Lead words before a negative imperative: "Please do not X", "Also, never Y".
  let negText = text;
  for (let k = 0; k < 3; k++) {
    const m = /^([A-Za-z]+)[,\s]+/.exec(negText);
    if (!m || !NEG_LEADS.has(m[1]!.toLowerCase())) break;
    negText = negText.slice(m[0].length);
  }

  // "Don't forget to X": the rule is to do X.
  const doubleNeg = DOUBLE_NEG.exec(negText);
  if (doubleNeg) {
    const after = negText.slice(doubleNeg[0].length);
    // "Don't forget the changelog": no verb follows, so the rule is to remember the object.
    const directive = /to\s*$/i.test(doubleNeg[0])
      ? build('do', firstWord(after), skipWord(after), text, s)
      : build('do', 'remember', after, text, s);
    return { reason: 'double negative', directive };
  }
  // "Make sure not to X": the rule is not to X.
  const carefulNot = CAREFUL_NOT.exec(negText);
  if (carefulNot) {
    const after = negText.slice(carefulNot[0].length);
    return { reason: 'careful not to', directive: build('dont', firstWord(after), skipWord(after), text, s) };
  }

  // Negative imperative: "Do not X", "Never X", "Avoid X", "Don't X".
  const neg = NEG_IMPERATIVE.exec(negText);
  if (neg) {
    const restText = negText.slice(neg[0].length).trimStart();
    const rest = words(restText);
    // "Never" as a sentence adverb before a subject ("Never has this worked") is rare; accept.
    const negWord = neg[1]!.toLowerCase().replace(/\s+/g, ' ');
    let verb = negWord === 'avoid' || negWord.startsWith('refrain') ? negWord.split(' ')[0]! : '';
    let objectText = restText;
    if (!verb) {
      const v = (rest[0] ?? '').toLowerCase();
      // "never aborts": a third-person verb, so "never" describes a subject left unsaid.
      if (thirdPerson(v)) return null;
      if (/^[a-z][a-z-]*$/.test(v)) {
        verb = v;
        objectText = restText.slice(restText.toLowerCase().indexOf(v) + v.length);
      } else {
        verb = '';
      }
    }
    return { reason: 'negative imperative', directive: build('dont', verb, objectText, text, s) };
  }

  // "No X" prohibition fragment: "No emojis in commit messages."
  if (/^No\s+(?!one\b|longer\b|matter\b|need\b|problem\b|worries\b|change\b|changes\b|doubt\b|longer\b)[\p{L}`_]/u.test(text) && !later) {
    // "No X is/are Y" is a statement, not a prohibition.
    const firstFinite = lower.slice(1, 5).findIndex((w) => FINITE_AFTER_SUBJECT.has(w) && !['use', 'run', 'add', 'call', 'read', 'write', 'make', 'build'].includes(w));
    if (firstFinite === -1) return { reason: 'no-fragment', directive: build('dont', 'no', text.slice(3), text, s) };
  }

  // Imperative: optional adverbs, then a verb in base form.
  let i = 0;
  while (i < lower.length - 1 && LEAD_ADVERBS.has(lower[i]!)) i++;
  const first = ws[i] ?? '';
  const verb = lower[i] ?? '';
  const capitalOk = later || /^[A-Z]/.test(first) || i > 0 || /^[a-z]/.test(text) /* list items */;
  const afterVerbAdverb = i > 0 && VERB_ADVERBS.has(lower[i - 1]!);
  if (capitalOk && (IMPERATIVE_VERBS.has(verb) || (afterVerbAdverb && ADVERB_ONLY_VERBS.has(verb)) || (verb === 'make' && lower[i + 1] === 'sure'))) {
    const next = lower[i + 1] ?? '';
    const nextRaw = ws[i + 1] ?? '';
    const afterNext = lower[i + 2] ?? '';
    const causative = ['make', 'let', 'help', 'have', 'see', 'watch', 'get', 'hear'].includes(verb);
    const nounSubject = afterVerbAdverb
      ? verb === 'note' && next === 'that'
      : // "Use of X is ...": a noun.
      next === 'of' ||
      // "Build scripts generate the bundle": a plural noun, then a verb in base form. Verbs that take
      // an object and a bare infinitive ("Make tests pass", "Let CI run") are not read this way.
      (next.length > 3 && /[^s]s$/.test(next) && !OBJECT_STARTERS.has(next) && IMPERATIVE_VERBS.has(afterNext) &&
        !causative && !OBJECT_COMPLEMENT_VERBS.has(verb) && !OBJECT_ADJECTIVES.has(afterNext)) ||
      // "Test files live in tests/": the word after next is a finite verb. A participle or a common
      // modifier in that slot is an adjective on the object instead: "Use named exports", "Prefer
      // default imports".
      (next && !causative && !OBJECT_ADJECTIVES.has(next) && !OBJECT_STARTERS.has(next) && !nextRaw.startsWith('`') &&
        !/[^e]ed$/.test(next) && !NOUN_MODIFIERS.has(next) &&
        isSubjectsVerb(verb, next, afterNext, lower[i + 3] ?? '')) ||
      // "Lint does not enforce it", "Stop remains resumable": next itself is a finite verb. One in
      // base form is not, after a singular noun: "Search live GitHub".
      (FINITE_AFTER_SUBJECT.has(next) && !BASE_FINITE.has(next)) ||
      // A possessive or a plural subject: "Tests' fixtures", "Check's output".
      /['’]s?$/.test(first) ||
      // "Note that X" is a lead-in to a statement.
      (verb === 'note' && next === 'that') ||
      // "Exit codes: ...", "Build output: dist/": a noun phrase used as a label.
      (later && (ws[i + 2] === ':' || ws[i + 1] === ':'));
    // Verbs that take a clause ("Ensure the build passes", "Check the file exists") keep their
    // imperative reading whatever follows.
    const clauseVerb = CLAUSE_VERBS.has(verb) || (verb === 'make' && next === 'sure');
    // A one-word sentence ("Done.") or a verb with nothing after it in a paragraph is too thin.
    if ((!nounSubject || (clauseVerb && ws[i + 1] !== ':')) && (next || later || afterVerbAdverb)) {
      const verbAt = text.toLowerCase().indexOf(verb);
      return {
        reason: i > 0 ? 'adverb + imperative' : 'imperative',
        directive: build(lower[i - 1] === 'never' ? 'dont' : 'do', verb, text.slice(verbAt + verb.length), text, s),
      };
    }
  }

  // Person subject + modal: "You must X", "Agents should never Y", "We don't Z".
  const subject = SUBJECT_YOU.exec(text);
  if (subject) {
    const rest = text.slice(subject[0].length);
    if (PERSON_NEEDNT.test(rest)) return null;
    const negModal = DEONTIC_NEG.exec(rest);
    const posModal = DEONTIC.exec(rest);
    if (PERSON_NEG.test(rest) || (negModal && negModal.index < 24)) {
      const m = negModal && negModal.index < 24 ? negModal : PERSON_NEG.exec(rest)!;
      const after = rest.slice(m.index + m[0].length);
      return { reason: 'person + negative modal', directive: build('dont', firstWord(after), skipWord(after), text, s) };
    }
    if (PERSON_ALWAYS.test(rest) || (posModal && posModal.index < 24)) {
      const m = posModal && posModal.index < 24 ? posModal : PERSON_ALWAYS.exec(rest)!;
      const after = rest.slice(m.index + m[0].length).replace(/^\s*always\b/i, '');
      return { reason: 'person + modal', directive: build('do', firstWord(after), skipWord(after), text, s) };
    }
    return null;
  }

  // "No one should X", "Nobody may X": a prohibition with a person subject.
  const nobody = /^(?:no[\s-]?one|nobody)\s+(?:should|must|shall|may|can|is\s+allowed\s+to)\s+/i.exec(text);
  if (nobody) {
    const after = text.slice(nobody[0].length);
    return { reason: 'nobody + modal', directive: build('dont', firstWord(after), skipWord(after), text, s) };
  }

  // Thing subject + deontic modal: "Arguments must stay valid", "Skills should be symlinks".
  // Indicative can/cannot/never/does not describes, so it is not read here.
  const negModal = mainModal(DEONTIC_NEG, text, s, offset);
  const firstPos = mainModal(DEONTIC, text, s, offset);
  const negFirst = negModal && (!firstPos || negModal.index <= firstPos.index);
  if (negModal && negFirst) {
    const after = text.slice(negModal.index + negModal[0].length);
    return { reason: 'subject + deontic negative', directive: build('dont', firstWord(after), skipWord(after), text, s) };
  }
  const posModal = mainModal(THING_DEONTIC, text, s, offset);
  if (posModal && !/\b(?:if|when|whenever|whether|because|since|unless)\b[^,]*$/i.test(text.slice(0, posModal.index))) {
    const after = text.slice(posModal.index + posModal[0].length);
    return { reason: 'subject + deontic', directive: build('do', firstWord(after), skipWord(after), text, s) };
  }
  return null;
}

/**
 * The first match of the modal pattern `re` within 160 characters that is not in a code span and not
 * in a relative clause ("Files that must be generated live in gen/": the modal belongs to "that").
 */
function mainModal(re: RegExp, text: string, s: Sentence, offset: number): RegExpExecArray | null {
  const global = new RegExp(re.source, 'gi');
  const window = text.slice(0, 200);
  for (let m = global.exec(window); m && m.index < 160; m = global.exec(window)) {
    if (inCode(s, offset + m.index)) continue;
    // "that must", "that we must": the modal belongs to the relative clause. "Tests that fail must be
    // fixed" keeps its modal: a verb between "that" and the modal ends the relative clause.
    if (/\b(?:that|which|who|whom|whose)\s+(?:(?:you|we|they|it|one|i|he|she)\s+)?$/iu.test(window.slice(Math.max(0, m.index - 40), m.index))) continue;
    return m;
  }
  return null;
}

/** "runs", "aborts", "pushes", "applies": a verb inflected for a third-person subject. */
function thirdPerson(word: string, knownStemOnly = false): boolean {
  if (IMPERATIVE_VERBS.has(word) || !/s$/.test(word) || /ss$/.test(word)) return false;
  // A known verb stem. Without one, an -s word is as likely a plural noun ("components"), so only a
  // caller where a noun cannot stand (right after "never") takes the shape alone.
  const known =
    IMPERATIVE_VERBS.has(word.slice(0, -1)) ||
    (/es$/.test(word) && IMPERATIVE_VERBS.has(word.slice(0, -2))) ||
    (/ies$/.test(word) && IMPERATIVE_VERBS.has(`${word.slice(0, -3)}y`));
  if (known || knownStemOnly) return known;
  return /(?:[^aeiou]s|ts|ds|ks|ps|ls|ns|rs|gs|ms)$/.test(word);
}

function firstWord(text: string): string {
  const w = words(text.replace(/^\s*(?:not|never|always|be|only)\s+/i, ''), 1)[0] ?? '';
  return w.toLowerCase();
}

function skipWord(text: string): string {
  const trimmed = text.replace(/^\s*(?:not|never|always|be|only)\s+/i, '').trimStart();
  const w = words(trimmed, 1)[0] ?? '';
  return trimmed.slice(w.length);
}

const DETERMINERS = /^(?:the|a|an|any|all|every|each|your|our|their|its|this|that|these|those|some)\s+/i;
const CLAUSE_BREAK = /(?:[,;:(]|\s[—–]\s|\s-\s|\.\s|\.$|\bwhen\b|\bif\b|\bunless\b|\bbecause\b|\bsince\b|\bso that\b|\bso\b|\binstead\b|\bexcept\b|\buntil\b|\bbefore\b|\bafter\b|\bwhile\b|\bas long as\b)/i;

function build(polarity: Polarity, verb: string, objectText: string, text: string, s: Sentence): Directive {
  let obj = objectText.trim();
  const brk = CLAUSE_BREAK.exec(obj);
  if (brk && brk.index > 0) obj = obj.slice(0, brk.index).trimEnd();
  else if (brk && brk.index === 0) obj = '';
  obj = obj.replace(DETERMINERS, '').replace(/[.!]+$/, '').trim().toLowerCase();
  // Trailing condition: "Include it when the requirements change."
  const trailing = /\b(when|if|unless|whenever|once|before|after|until)\b\s+(.+)$/i.exec(text);
  const scope: DirectiveScope = { terms: termsOf(s) };
  if (trailing && !CONDITION_LEADS.test(text)) scope.condition = `${trailing[1]!.toLowerCase()} ${trailing[2]!.replace(/[.!]+$/, '').toLowerCase()}`;
  return { polarity, verb: verb.toLowerCase(), object: obj, scope, text };
}

/** Code spans and path-like words of a sentence, without backticks; de-duplicated, in order. */
function termsOf(s: Sentence): string[] {
  const text = s.text.slice(0, ANALYSED_CHARS);
  const terms: string[] = [];
  for (const [a, b] of s.codeSpans) if (b <= text.length) terms.push(text.slice(a + 1, b - 1).trim());
  const pathRe = /(?:^|\s)((?:\.{0,2}\/)?[\w.-]+\/[\w./*-]*|[\w-]+\.(?:md|mdc|ts|tsx|js|jsx|mjs|cjs|py|rs|go|json|ya?ml|toml|lock|sh|txt))(?=[\s,.;:)]|$)/g;
  let k = 0;
  for (let m = pathRe.exec(text); m; m = pathRe.exec(text)) {
    // Matches and code spans both come in order, so one cursor walks the spans.
    while (k < s.codeSpans.length && s.codeSpans[k]![1] <= m.index) k++;
    if (k < s.codeSpans.length && m.index >= s.codeSpans[k]![0]) continue;
    terms.push(m[1]!);
  }
  return [...new Set(terms.filter(Boolean))];
}
