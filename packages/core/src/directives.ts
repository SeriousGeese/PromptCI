/**
 * Directives (#623): the sentences and command lines of an instruction file that ask the reader to
 * do, or not do, something. The directive inventory, `promptci diff` and `context optimize` read
 * instruction text through this module, so they agree on what counts as a rule.
 *
 * Six kinds:
 *
 * - `must`: a positive rule in the imperative or with a strong modal ("Run the tests", "Always sign
 *   off", "You must use pnpm").
 * - `must_not`: a prohibition ("Never commit secrets", "Do not edit generated files", "No emojis in
 *   commit messages").
 * - `should`: a softer positive rule ("Prefer named exports", "You should add a test", "Use tabs
 *   where possible").
 * - `should_not`: a softer prohibition ("Avoid default exports", "You should not mock the database").
 * - `sequence`: a positive rule that fixes an order ("Run `pnpm lint` before committing", "After
 *   editing the schema, regenerate the types", a rule under a "Before you finish" heading).
 * - `command`: a command line in a code fence under a command-like heading ("## Commands",
 *   "## Testing", "## Before you finish"), or a list item or table row under one that names a
 *   command in a code span.
 *
 * Built on the sentence layer and its role grammar (sentences.ts, sentence-roles.ts): a sentence is
 * a directive here only when that grammar reads it as a rule, so headings, table cells, questions,
 * descriptions ("The module never checks membership") and samples are not. The kind then comes from
 * the words the rule itself uses. Rule-based and deterministic: no model, no clock, no randomness.
 *
 * Precision comes before recall. A sentence that is not read as a directive is left alone by the
 * callers, and a prose sentence wrongly read as one would be reported as lost or weakened when it is
 * edited. So sections that list work, not rules (a changelog, a TODO list, examples) yield none.
 */

import { scanFencedLines } from './markdown-fences.js';
import { withoutTrailing } from './linear-readers.js';
import { isImperativeVerb, isRule, sentenceRoles, type RoledSentence } from './sentence-roles.js';

export type DirectiveKind = 'must' | 'must_not' | 'should' | 'should_not' | 'command' | 'sequence';

export interface Directive {
  kind: DirectiveKind;
  /** The sentence as a reader sees it (code spans in backticks), or the command line. */
  text: string;
  /** `text` in lower case without Markdown marks or sentence punctuation, for matching. */
  normalized: string;
  /** 1-based line where the sentence or command starts. */
  line: number;
  file: string;
  /** The nearest heading above, or null before the first heading. */
  heading: string | null;
  /** The commands, paths and flags it names, in order, without duplicates. */
  tokens: string[];
}

// ── Headings ─────────────────────────────────────────────────────────────────

/**
 * Headings whose commands are ones the reader is expected to run: "Commands", "Testing", "Build and
 * lint", "Verification", "Before you finish", "Setup".
 */
const COMMAND_HEADING =
  /\b(?:commands?|scripts?|tests?|testing|build(?:ing|s)?|lint(?:ing)?|format(?:ting)?|type[\s-]?check(?:ing|s)?|verif(?:y|ying|ication)|validat(?:e|ing|ion)|checks?|quality gates?|set[\s-]?up|install(?:ing|ation)?|getting started|quick[\s-]?start|develop(?:ing|ment)|workflows?|run(?:ning)?|usage|deploy(?:ing|ment)?|releas(?:e|es|ing)|publish(?:ing)?|ci|pre-?commit|hand(?:ing)?[\s-]?off|definition of done|done when)\b/i;

/** Headings that fix when their rules apply: "Before you finish", "After editing the schema". */
const ORDER_HEADING = /^(?:before|after|once|prior to)\b/i;

/**
 * Headings whose sentences are records or samples, not rules: a changelog entry ("Add the diff
 * command") and a TODO item are written in the imperative, and an example quotes one.
 */
const NON_RULE_HEADING =
  /\b(?:change[\s-]?log|release notes|what['’]s new|to-?dos?|roadmap|backlog|examples?|samples?)\b/i;

function isCommandHeading(heading: string | null): boolean {
  return heading !== null && (COMMAND_HEADING.test(heading) || ORDER_HEADING.test(heading.trim()));
}

// ── Commands ─────────────────────────────────────────────────────────────────

/**
 * Programs a command line starts with. A line in a fence that starts with none of them (and has no
 * `$` prompt, and is not a `./script`) is taken for output, a file listing or sample code.
 */
const COMMAND_WORDS = new Set(
  (
    'npm npx pnpm pnpx yarn bun bunx node deno tsx ts-node tsc corepack nvm volta ' +
    'make just task cargo rustc rustup rustfmt go gofmt golangci-lint ' +
    'python python3 py pip pip3 pipx uv uvx poetry pdm hatch tox nox pytest ruff black mypy pyright flake8 isort pre-commit ' +
    'git gh glab docker docker-compose podman kubectl helm terraform tofu ansible ansible-playbook ' +
    'bash sh zsh fish pwsh powershell cd mkdir rm cp mv ls cat echo export source curl wget chmod touch grep rg sed awk find xargs tar unzip ' +
    'dotnet msbuild nuget mvn mvnw gradle gradlew ant java javac kotlin sbt scala lein clj ' +
    'ruby gem bundle bundler rake rails rspec rubocop php composer phpunit artisan ' +
    'swift xcodebuild pod flutter dart mix elixir rebar3 cmake ctest ninja meson bazel bazelisk buck buck2 ' +
    'nx turbo lerna vite vitest jest mocha playwright cypress eslint prettier biome stylelint tsup rollup webpack esbuild ' +
    'next nuxt astro wrangler vercel netlify supabase prisma drizzle-kit sqlx diesel alembic flask django-admin uvicorn gunicorn ' +
    'jupyter conda mamba brew apt apt-get yum dnf pacman nix nix-shell nix-build direnv zig stack cabal ghc dune opam ' +
    'rscript julia lua luarocks perl prove shellcheck shfmt hadolint markdownlint act promptci'
  ).split(' '),
);

/** Words that may stand before the program: `sudo make install`, `time pnpm test`, `CI=1 pnpm test`. */
const COMMAND_PREFIX = /^(?:(?:sudo|time|exec|env|command)\s+|[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/;

/** A `$ ` or `% ` shell prompt at the start of a console line. */
const PROMPT = /^[$%]\s+/;

/**
 * The command `text` holds, without its prompt and trailing comment, or null when it does not read
 * as one. `fenced` is set for a line of a code fence, where a shell prompt alone is enough.
 */
function commandOf(text: string, fenced: boolean): string | null {
  let rest = text.trim();
  if (rest === '' || rest.startsWith('#') || rest.startsWith('//')) return null;
  const prompt = PROMPT.exec(rest);
  if (prompt) rest = rest.slice(prompt[0].length).trimStart();
  // A trailing "# comment", unless the "#" sits inside a quoted argument.
  const hash = /\s#(?:\s|$)/.exec(rest);
  if (hash && !insideQuotes(rest, hash.index)) rest = rest.slice(0, hash.index).trimEnd();
  if (rest === '') return null;
  const command = rest;
  const prefix = COMMAND_PREFIX.exec(rest);
  if (prefix) rest = rest.slice(prefix[0].length);
  const first = /^\S+/.exec(rest)?.[0] ?? '';
  if (prompt && fenced) return command;
  if (/^\.{1,2}\/[\w.@/-]+$/.test(first)) return command;
  return COMMAND_WORDS.has(first.toLowerCase()) ? command : null;
}

/** Whether position `at` of `text` follows an odd number of one kind of quotation mark. */
function insideQuotes(text: string, at: number): boolean {
  let double = 0;
  let single = 0;
  for (let i = 0; i < at; i++) {
    if (text[i] === '"') double++;
    else if (text[i] === "'") single++;
  }
  return double % 2 === 1 || single % 2 === 1;
}

// A span opens at the start of a run of backticks. Opening it part-way through the run would try
// the same run again from each of its backticks: a square of its length.
const CODE_SPAN = /(?<!`)(`+)([^`\n]+)\1/g;

/** A list item or a table row: the two places a command is listed outside a code fence. */
const LISTING_LINE = /^\s*(?:[-*+]\s+|\d{1,9}[.)]\s+|\|)/;

/**
 * The commands that the code spans of a list item or table row name. A program's bare name counts
 * only where it leads the item or cell ("- `make`: build everything"): elsewhere it is a mention of
 * the tool ("needs `docker`").
 *
 * `wrapped`: the line carries on the paragraph or list item above it. A number that opens such a
 * line ("2019. `make legacy` went with it.") is text, not the marker of a list item.
 */
function listedCommands(line: string, wrapped = false): string[] {
  const marker = LISTING_LINE.exec(line);
  if (!marker) return [];
  if (wrapped && !marker[0].endsWith('|')) return [];
  const out: string[] = [];
  CODE_SPAN.lastIndex = 0;
  for (let m = CODE_SPAN.exec(line); m; m = CODE_SPAN.exec(line)) {
    const command = commandOf(m[2]!, false);
    if (!command) continue;
    if (/\s/.test(command) || leadsItsCell(line, m.index, marker[0].length)) out.push(command);
  }
  return out;
}

/** Whether the code span at `at` is the first thing in its list item (after `markerEnd`) or table cell. */
function leadsItsCell(line: string, at: number, markerEnd: number): boolean {
  let i = at;
  // Emphasis around the span, then the blanks before it.
  while (i > 0 && (line[i - 1] === '*' || line[i - 1] === '_')) i--;
  while (i > 0 && (line[i - 1] === ' ' || line[i - 1] === '\t')) i--;
  return i <= markerEnd || line[i - 1] === '|';
}

// ── Kinds of a rule sentence ─────────────────────────────────────────────────

/** `text` with code spans and quotations blanked, so a word a rule only mentions is not read as its own. */
function proseOf(text: string): string {
  return text.replace(/`[^`]*`/g, ' ').replace(/"[^"]*"|“[^”]*”/g, ' ');
}

/** The first negation of a prohibition, with the soft ones named. "should never" stays strong. */
const NEGATION =
  /\b(?:(?<strong>(?:must|shall|should|can|will)\s+never|never|must\s+not|mustn['’]t|shall\s+not|shan['’]t|do\s+not|don['’]?t|can\s*not|can['’]t|may\s+not|not\s+(?:allowed|permitted)|refrain)|(?<soft>should\s+not|shouldn['’]t|ought\s+not|not\s+supposed|avoid|try\s+not|prefer\s+not))\b/i;

/** The modal of a rule stated with one, with the soft ones named. */
const MODAL =
  /\b(?:(?<strong>must|shall|needs?\s+to|ha(?:s|ve)\s+to|(?:is|are)\s+required\s+to|always|are\s+to)|(?<soft>should|ought\s+to|(?:is|are)\s+(?:expected|supposed)\s+to))\b/i;

/** Imperative verbs that state a preference: "Prefer X", "Consider Y", "Try to Z". */
const SOFT_VERBS = new Set(['prefer', 'consider', 'try', 'favor', 'favour', 'attempt']);

/** Words that leave a rule to the reader's judgement. */
const HEDGE =
  /\b(?:(?:where|when|whenever|wherever|if|as (?:much|far) as) (?:possible|practical|feasible|reasonable)|ideally|preferably|generally|usually|typically|optionally|as a rule of thumb)\b/i;

/**
 * Order words inside a rule. "Once" for "one time" ("Run the migration once") and "after all" are
 * not about order.
 */
const ORDER_WORDS =
  /\b(?:before|prior to|as soon as|followed by)\b|\bonce\s+(?:you|we|it|the|a|an|all|every|each|this|that|these|those|your|its|ci|tests?|checks?)\b|\bafter\b(?!\s+all\b)|(?:[,;]|\band)\s+then\b|\bfirst\b[^.]*\bthen\b/i;

/** "Name files after their component", "look after the cache": an "after" that is not about order. */
const AFTER_IDIOM = /\b(?:nam(?:e|es|ed|ing)|model(?:s|ed|led|ing|ling)?|tak(?:e|es|ing))\b[^,.;:]*?\bafter\b|\blook(?:s|ed|ing)?\s+after\b/gi;

const ORDER_LEAD = /^(?:before|after|once|as soon as|prior to)\b/i;

/**
 * "Something it should have caught", "you must have seen": a guess or a regret about the past, said
 * of a pronoun. With a noun as subject the same words state a rule ("Every PR must have linked
 * tests", "The suite must have been run").
 */
const MODAL_PERFECT =
  /\b(?:it|they|he|she|i|we|you|this|that|which|who)\s+(?:should|must|ought\s+to|shall)(?:\s+not|n['’]t)?\s+have\s+(?:been\b|[a-z]+(?:ed|en|ne|ght|wn|un)\b)/i;

/**
 * A line of a status record: "Current Branch: main", "Active Task: fix the login bug", "Next: run
 * the migration", "TODO: add tests". The words after the colon say what is going on, in the
 * imperative mood, and change from day to day. "Note:", "Important:" and "Rule:" are not such
 * labels: what follows them is the rule.
 */
const STATUS_LABEL =
  /^\s*(?:[-*+]\s+)?[*_]{0,2}(?:current|active|last|latest|next|up next|open|pending|remaining|in[- ]progress|completed?|done|blocked|blockers?|todo|to[- ]do|wip|status|state|phase|progress|milestone|sprint|tasks?|branch|owner|assignee|focus|updated?|working on)\b[\w /-]{0,30}?[*_]{0,2}\s*:/i;
/** Any "Label: value" line. A sentence that runs over two or more of them is a record, not a rule. */
const LABELLED_LINE = /^\s*(?:[-*+]\s+)?[*_]{0,2}[A-Z][\w /-]{0,30}?[*_]{0,2}\s*:\s*\S/;

/**
 * "No findings.", "No tests yet.", "No issues found.": a report that there is nothing, not a
 * prohibition. "No force pushes." and "No default exports." stay rules. Read as a report when the
 * thing named is a result (findings, issues, errors) or the fragment ends in a word of state
 * ("yet", "found", "so far", "needed").
 */
const NOTHING_REPORTED =
  /^\s*(?:[-*+]\s+)?no\s+(?:(?:known|open|new|further|outstanding|remaining|other)\s+)*(?:(?:findings?|issues?|errors?|warnings?|results?|problems?|matches|regressions?|failures?|blockers?|violations?|conflicts?|changes|updates?|action|actions|output|data|entries|items?|questions?)\b(?:\s+(?:were|was|are|is)\b)?(?:\s+(?:found|detected|reported|needed|required|known|remaining|left|yet|so far|at this time|currently|for now|to report))?|[\w\s-]{1,40}?\s+(?:yet|found|detected|reported|needed|required|so far|at this time|currently|for now|to report))\s*[.!]?\s*$/i;

/** A rule whose subject is "no ...": "No tests should be skipped", "No PR may merge without review". */
const NO_SUBJECT = /^\s*(?:[-*+]\s+)?no\s+[a-z][^,]*?\b(?:should|must|shall|may|can|will|is to|are to)\b/i;

/**
 * All that stands in front of the clause a rule was read from, when that is one code span and a
 * dash: "`ac/` — ", after the marks the role grammar skips at the start of a sentence. A checkbox
 * is no such mark: an item of a task list is a thing to do, so "[ ] `ac/` — update the rules"
 * stays a rule.
 */
const NAME_THEN_DASH = /^[^\p{L}\p{N}`"'“@[(]*`[^`\n]{1,60}`\s+(?:—|–|--?)\s+$/u;

/** Where a further clause of a sentence starts: behind a dash with a space on each side, or a semicolon. */
const FURTHER_CLAUSE = /(?:\s(?:—|–|--?)\s+|;\s+)(?=\S)/g;
/** The most further clauses of one sentence that are read for a rule of their own. */
const MAX_FURTHER_CLAUSES = 4;

/**
 * Words of the imperative list that, right behind a name, are more often the first noun of what
 * the name is: "`reporters/` — output reporters", "`tests/` — test fixtures", "`Makefile` - build
 * automation". A verb that is seldom such a noun is not listed: "`make unit` - run unit tests" says
 * what to run, and stays a rule.
 */
const NAME_NOUNS = new Set(['access', 'build', 'compile', 'design', 'file', 'log', 'model', 'number', 'output', 'query', 'release', 'state', 'tag', 'test', 'type']);

/**
 * Words that, right behind one of {@link NAME_NOUNS}, show it is the verb after all: an article or
 * a pronoun ("test the parser", "log it"), a preposition or a particle ("build for production",
 * "log to stderr"), a word of number or of manner.
 */
const AFTER_VERB = new Set(
  (
    'the a an this that these those each every all any no your its their our my it them us me one both either ' +
    'neither some more less most many few several enough another other such what which who whose whether how ' +
    'where when why if unless until to for with without within in on onto from into at by as via up out down ' +
    'back over off away through across against about per before after again together instead not only just ' +
    'also first then once twice yourself everything anything nothing something'
  ).split(' '),
);

/**
 * Words of a rule, wherever they stand in the clause: second person, a condition, "only", "every",
 * a preference. With {@link NEGATION} and {@link MODAL} they keep "`fixtures/` — test data, never
 * load it in production" and "`pnpm` — build tool, use it instead of npm" rules.
 */
const RULE_WORDS =
  /\b(?:you|your|please|every|each|only|if|when|whenever|unless|until|not|instead(?:\s+of)?|rather\s+than|prefer(?:s|red|ably)?|make\s+sure|ensure|remember)\b/i;

/** A word of a clause that can be one of its verbs: after a comma, "and", "or", "then", "+", "&" or "/". */
const COORDINATED = /(?:,|[+&/]|\b(?:and|or|then))\s*([A-Za-z][A-Za-z-]*)/g;

/**
 * Whether `clause`, which the role grammar read as an imperative with `verb`, reads as well as a
 * noun phrase that says what a name is: "output reporters", "test fixtures and helpers", "build
 * automation". It does when all of these hold:
 * - its first word is one of {@link NAME_NOUNS};
 * - the next word is a plain word, and none of {@link AFTER_VERB}, an adverb in -ly, a code span
 *   or a number, which an imperative's object or complement opens with;
 * - no verb is joined to it ("build and publish the docs", "log the error, continue");
 * - it has no negation, no modal and none of {@link RULE_WORDS}.
 *
 * Everything else behind a name stays the rule the role grammar read: losing a rule costs more
 * than keeping a description.
 */
function readsAsNounPhrase(clause: string, verb: string): boolean {
  if (!NAME_NOUNS.has(verb)) return false;
  const prose = proseOf(clause);
  if (NEGATION.test(prose) || MODAL.test(prose) || RULE_WORDS.test(prose)) return false;
  const at = clause.toLowerCase().indexOf(verb);
  const next = /^[\s*_]*([^\s,;:()[\]{}]*)/.exec(clause.slice(at + verb.length))![1]!;
  if (next !== '') {
    const word = withoutTrailing(next, '.,;:!?*_').toLowerCase();
    if (!/^\p{L}[\p{L}\p{N}'’_./-]*$/u.test(word) || AFTER_VERB.has(word) || /^[a-z]{4,}ly$/.test(word)) return false;
  }
  for (const m of prose.matchAll(COORDINATED)) {
    const word = m[1]!.toLowerCase();
    if (isImperativeVerb(word) && !NAME_NOUNS.has(word)) return false;
  }
  return true;
}

/**
 * True for "`reporters/` — output reporters": a code span, a dash, and right behind it a clause
 * that the role grammar read as an imperative and that reads as well as a noun phrase
 * ({@link readsAsNounPhrase}). The span names a thing and the clause says what it is. The role
 * grammar records a label only in front of a colon, so the dash form is recognised here.
 *
 * A rule in a clause further on is not what the name is, and stays a rule: "`tests/` — test
 * fixtures; keep one file for each depot".
 */
function namedBeforeDash(s: RoledSentence): boolean {
  if (s.label !== undefined || s.reason !== 'later clause + imperative') return false;
  const clause = s.directive!.text;
  const at = s.text.indexOf(clause);
  if (at <= 0 || !NAME_THEN_DASH.test(s.text.slice(0, at))) return false;
  if (!readsAsNounPhrase(clause, s.directive!.verb)) return false;
  let read = 0;
  for (const m of clause.matchAll(FURTHER_CLAUSE)) {
    if (read++ === MAX_FURTHER_CLAUSES) break;
    // A dash or a semicolon inside a code span separates nothing.
    if ((clause.slice(0, m.index).split('`').length - 1) % 2 === 1) continue;
    const further = sentenceRoles(clause.slice(m.index + m[0].length)).sentences.find(isRule);
    if (further && kindOfRule(further, null) !== null) return false;
  }
  return true;
}

/**
 * The kind of a sentence that the role grammar reads as a rule, or null for the shapes that are
 * not one here: a past guess ("it should have caught"), a name with what it does ("`ac/`: manage
 * the firewall rules", where the words after the colon describe, in the imperative mood), a name
 * with what it is behind a dash ("`reporters/` — output reporters"), a status record ("Active
 * Task: fix the login bug") and a report of nothing ("No findings.").
 */
function kindOfRule(s: RoledSentence, heading: string | null): DirectiveKind | null {
  const d = s.directive!;
  const prose = proseOf(d.text);
  if (/modal|deontic/.test(s.reason) && MODAL_PERFECT.test(prose)) return null;
  if (STATUS_LABEL.test(s.text)) return null;
  if (d.polarity === 'dont' && NOTHING_REPORTED.test(s.text)) return null;
  const orderWords = ORDER_WORDS.test(prose.replace(AFTER_IDIOM, ' '));
  const named =
    ((s.label ?? '').startsWith('`') && (s.reason === 'imperative' || s.reason === 'later clause + imperative')) || namedBeforeDash(s);
  if (named && d.polarity === 'do' && !orderWords) return null;
  const hedged = HEDGE.test(proseOf(s.text));

  if (d.polarity === 'dont') {
    const label = (s.label ?? '').toLowerCase();
    const negation = NEGATION.exec(prose);
    const soft = negation ? negation.groups!.soft !== undefined : label === 'avoid';
    return soft || hedged ? 'should_not' : 'must_not';
  }

  // "No tests should be skipped": the "no" makes the modal a prohibition, and a firm one.
  if (/modal|deontic/.test(s.reason) && NO_SUBJECT.test(prose)) return hedged ? 'should_not' : 'must_not';

  const condition = s.role === 'conditional' ? (d.scope.condition ?? '') : '';
  const ordered =
    ORDER_LEAD.test(condition) ||
    ORDER_LEAD.test(s.label ?? '') ||
    orderWords ||
    (heading !== null && ORDER_HEADING.test(heading.trim()));
  if (ordered) return 'sequence';
  return softPositive(s, prose, hedged) ? 'should' : 'must';
}

/** Whether a positive rule is stated as a preference: a hedge, a verb such as "prefer", or a soft modal. */
function softPositive(s: RoledSentence, prose: string, hedged: boolean): boolean {
  if (hedged || SOFT_VERBS.has(s.directive!.verb)) return true;
  // A rule stated with a modal ("Agents should add a test") takes its strength from the modal. An
  // imperative does not: in "Remove code that should not ship", "should" is not the rule's own.
  if (!/modal|deontic/.test(s.reason)) return false;
  const modal = MODAL.exec(prose);
  return modal !== null && modal.groups!.soft !== undefined;
}

// ── Text ─────────────────────────────────────────────────────────────────────

/** Lower case, without Markdown marks or sentence punctuation; flags and paths keep their shape. */
function normalize(text: string): string {
  const words: string[] = [];
  for (const raw of text.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').split(/\s+/)) {
    const word = withoutTrailing(raw.replace(/^[`*_~"'([{<]+/, ''), '`*_~"\')]}>.,;:!?');
    if (/[\p{L}\p{N}]/u.test(word)) words.push(word);
  }
  return words.join(' ');
}

const FLAG = /(?<![\w-])--?[A-Za-z][\w-]*/g;
/** Word pairs written with a slash that are not paths. */
const SLASH_PAIRS = new Set(['and/or', 'either/or', 'read/write', 'input/output', 'client/server', 'true/false', 'yes/no', 'on/off', 'pass/fail', 'ci/cd', 'i/o', 'tcp/ip', 'before/after', 'n/a', 'w/o', 'add/remove', 'his/her', 'he/she', 's/he']);

// A path with a slash starts where its first word starts. "@" is a character of that word
// ("@scope/pkg"), so a start after one would read the rest of a run of them again from every
// position. A file name may follow one: "@AGENTS.md" names AGENTS.md.
const PATH_WORD =
  /(?<![\w./-])(?:(?<!@)(?:\.{1,2}\/)?[\w.@-]+(?:\/[\w.@*-]+)+\/?|[\w-]+\.(?:md|mdc|ts|tsx|js|jsx|mjs|cjs|py|rs|go|json|ya?ml|toml|lock|sh|txt))(?![\w/-])/g;

/** The code spans, flags and path-like words of `text`, in order, each once. */
function tokensOf(text: string, command?: string): string[] {
  const found: Array<[number, string]> = [];
  if (command) found.push([-1, command]);
  CODE_SPAN.lastIndex = 0;
  for (let m = CODE_SPAN.exec(text); m; m = CODE_SPAN.exec(text)) {
    const inner = m[2]!.trim().replace(/\s+/g, ' ');
    if (inner) found.push([m.index, inner]);
  }
  for (const m of text.matchAll(FLAG)) found.push([m.index, m[0]]);
  // Paths are read outside code spans only: a span is already a token as a whole.
  const prose = text.replace(CODE_SPAN, (span) => ' '.repeat(span.length));
  for (const m of prose.matchAll(PATH_WORD)) {
    const word = withoutTrailing(m[0], '.,;:');
    if (!SLASH_PAIRS.has(word.toLowerCase())) found.push([m.index, word]);
  }
  found.sort((a, b) => a[0] - b[0]);
  return [...new Set(found.map(([, token]) => token))];
}

// ── API ──────────────────────────────────────────────────────────────────────

/**
 * The directive kind of one line, or null when it holds none.
 *
 * `heading` is the nearest heading above the line. With `inCodeFence`, the line is the content of a
 * fenced block and can only be a `command`. A line that holds several sentences takes the kind of
 * its first rule. A sentence that runs over several lines is read best by {@link extractDirectives},
 * which sees the whole file.
 */
export function classifyLine(line: string, ctx: { heading: string | null; inCodeFence: boolean }): DirectiveKind | null {
  const heading = ctx.heading;
  if (heading !== null && NON_RULE_HEADING.test(heading)) return null;
  if (ctx.inCodeFence) return isCommandHeading(heading) && commandOf(line, true) !== null ? 'command' : null;

  // A table row holds cells, which are labels: only a command it lists counts. An indented line on
  // its own would be read as indented code; here it is a nested list item.
  const trimmed = line.trim();
  const rule = trimmed.startsWith('|') ? undefined : sentenceRoles(trimmed).sentences.find(isRule);
  const kind = rule ? kindOfRule(rule, heading) : null;
  if (kind) return kind;
  return isCommandHeading(heading) && listedCommands(line).length > 0 ? 'command' : null;
}

/**
 * Whether a directive is stated firmly ("must", "never", a plain imperative, a command) or as a
 * preference ("should", "prefer", "avoid", "where possible"). For a `sequence`, whose kind says only
 * that it fixes an order, the answer comes from the words of its text.
 */
export function directiveStrength(directive: Pick<Directive, 'kind' | 'text'>): 'strong' | 'soft' {
  if (directive.kind === 'should' || directive.kind === 'should_not') return 'soft';
  if (directive.kind !== 'sequence') return 'strong';
  const rule = sentenceRoles(directive.text).sentences.find(isRule);
  if (!rule || rule.directive!.polarity === 'dont') return 'strong';
  return softPositive(rule, proseOf(rule.directive!.text), HEDGE.test(proseOf(rule.text))) ? 'soft' : 'strong';
}

/**
 * Whether a directive names a command to run: a `command`, or a rule with a code span that reads
 * as one ("Run `pnpm test` before you push"). A span that holds a path, a flag or a name alone
 * does not count.
 */
export function namesCommand(directive: Pick<Directive, 'kind' | 'text'>): boolean {
  if (directive.kind === 'command') return true;
  CODE_SPAN.lastIndex = 0;
  for (let m = CODE_SPAN.exec(directive.text); m; m = CODE_SPAN.exec(directive.text)) {
    if (commandOf(m[2]!, false) !== null) return true;
  }
  return false;
}

/**
 * Every directive of `markdown`, in document order. `file` is recorded on each as given.
 *
 * Rule sentences come from the whole file's sentence layer, so a rule wrapped over several lines is
 * one directive at its first line. Commands come from closed shell or bare code fences, and from
 * list items and table rows, under a command-like heading (the nearest heading or one above it); a
 * list item that is already a rule ("Run `pnpm test`") is listed once, as the rule.
 */
export function extractDirectives(file: string, markdown: string): Directive[] {
  const { layer, sentences } = sentenceRoles(markdown);
  const fenceLines = scanFencedLines(markdown);

  // The headings above every line, with their levels: a fence line has no sentence to ask.
  type Above = ReadonlyArray<{ text: string; level: number }>;
  const aboveByLine: Above[] = new Array<Above>(fenceLines.length + 2).fill([]);
  let above: Above = [];
  let at = 1;
  for (const block of layer.blocks) {
    if (block.kind !== 'heading') continue;
    for (; at < block.startLine && at < aboveByLine.length; at++) aboveByLine[at] = above;
    above = [...above.filter((h) => h.level < block.headingLevel), { text: block.text, level: block.headingLevel }];
  }
  for (; at < aboveByLine.length; at++) aboveByLine[at] = above;

  const nearest = (path: Above): string | null => path[path.length - 1]?.text ?? null;
  // The nearest heading, or a section heading above it. The document's title is not asked, as for
  // commands below: "# Sample App" or "# Examples monorepo" would make every rule a record.
  const isRecord = (path: Above): boolean =>
    path.some((h, i) => (i === path.length - 1 || h.level > 1) && NON_RULE_HEADING.test(h.text));
  // The nearest heading, or a section heading above it ("## Commands" over "### Backend"). The
  // document's title is not asked: "# Development guide" would make every list a list of commands.
  const underCommandHeading = (path: Above): boolean =>
    path.some((h, i) => (i === path.length - 1 || h.level > 1) && isCommandHeading(h.text));

  // The lines that carry on a paragraph or list item, as the sentence layer reads the file. A list
  // marker never opens one: the layer starts an item wherever Markdown does (list-marker.ts).
  const wrappedLines = new Set<number>();
  for (const block of layer.blocks) {
    if (block.kind !== 'paragraph' && block.kind !== 'list-item') continue;
    for (let line = block.startLine + 1; line <= block.endLine; line++) wrappedLines.add(line);
  }

  const found: Array<{ order: number; directive: Directive }> = [];
  const ruleLines = new Set<number>();
  for (const s of sentences) {
    if (!isRule(s)) continue;
    const path = aboveByLine[s.startLine] ?? [];
    if (isRecord(path)) continue;
    const heading = nearest(path);
    const kind = kindOfRule(s, heading);
    if (!kind) continue;
    // A sentence that runs over two or more "Label: value" lines is a record ("Health Score: 87 /
    // Next Run: ..."), whatever mood its last value is in.
    if (s.endLine > s.startLine) {
      let labelled = true;
      for (let line = s.startLine; line <= s.endLine && labelled; line++) labelled = LABELLED_LINE.test(fenceLines[line - 1]?.text ?? '');
      if (labelled) continue;
    }
    for (let line = s.startLine; line <= s.endLine; line++) ruleLines.add(line);
    found.push({
      order: s.start,
      directive: { kind, text: s.text, normalized: normalize(s.text), line: s.startLine, file, heading, tokens: tokensOf(s.text) },
    });
  }

  let offset = 0;
  for (const fenceLine of fenceLines) {
    const lineStart = offset;
    offset += fenceLine.text.length + 1;
    const path = aboveByLine[fenceLine.lineNumber] ?? [];
    if (isRecord(path) || !underCommandHeading(path)) continue;
    const text = fenceLine.text.replace(/\r$/, '');
    let commands: string[];
    if (fenceLine.kind === 'content') {
      if (!fenceLine.closed || !isShellFence(fenceLine.lang)) continue;
      const command = commandOf(text, true);
      commands = command ? [command] : [];
    } else if (fenceLine.kind === 'text' && !ruleLines.has(fenceLine.lineNumber)) {
      commands = listedCommands(text, wrappedLines.has(fenceLine.lineNumber));
    } else {
      continue;
    }
    if (commands.length === 0) continue;
    // A fence line is shown as the command; a list item without its marker, as a rule sentence is;
    // a table row whole.
    const shown = fenceLine.kind === 'content' ? commands[0]! : text.trim().replace(/^(?:[-*+]|\d{1,9}[.)])\s+/, '');
    found.push({
      order: lineStart,
      directive: {
        kind: 'command',
        text: shown,
        normalized: normalize(commands.join(' ')),
        line: fenceLine.lineNumber,
        file,
        heading: nearest(path),
        tokens: [...new Set(commands.flatMap((command) => tokensOf(command.replace(/`/g, ''), command)))],
      },
    });
  }

  return found.sort((a, b) => a.order - b.order).map((entry) => entry.directive);
}

/** Fence languages read as shell: a bare fence counts, as it does for the command checks. */
const SHELL_FENCE_LANGS = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'fish', 'console', 'shell-session', 'shellsession', 'terminal', 'powershell', 'pwsh', 'cmd', 'command-line', 'text', 'txt']);

function isShellFence(lang: string): boolean {
  return SHELL_FENCE_LANGS.has(/^[a-zA-Z0-9_-]*/.exec(lang)![0]);
}
