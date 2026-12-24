/**
 * #436: paths the text itself says are not part of this checkout. Shared by the
 * dead-reference and skill dead-reference checks, so both read a sentence the
 * same way.
 *
 * A missing file is a broken reference only when the text claims the file is
 * here. On the precision corpus the findings left after #411 were paths that
 * were never meant to be here:
 *
 *  - `output`: a description of what something writes ("writes the request
 *    body to `codex/requests.jsonl`", "a generated `RELEASE_NOTES.md` file",
 *    "`sqlite/index.ts` and `postgresdb/index.ts` are gitignored build
 *    artifacts").
 *  - `other-repository`: a file another project owns ("ty's
 *    `docs/reference/typing-faq.md`", "the new FAB's
 *    `flask_appbuilder/security/sqla/manager.py`"), or a path in a paragraph that
 *    links to a different GitHub repository and whose first directory this
 *    checkout does not have.
 *  - `installed-package`: a path in a paragraph that sends the reader to an
 *    installed copy ("Locate the installed source", `site-packages`,
 *    `node_modules`), whose first directory this checkout does not have.
 *  - `archive-internal`: a path inside a built archive ("reads
 *    `META-INF/MANIFEST.MF` out of each ZIP").
 *  - `run-directory`: a path under a directory the text places in a run-time
 *    folder (`<runDir>/judge/summary-blind.txt` makes `judge/blind-map.json` a
 *    run-time file) or under a variable named for it
 *    (`$BH_AGENT_WORKSPACE/agent_helpers.py` for `agent-workspace/agent_helpers.py`).
 *  - `config-location`: a project-level tool config path listed beside its
 *    home-directory twin ("Global: `~/Documents/Cline/Hooks/TaskStart`",
 *    "Workspace: `.clinerules/hooks/TaskStart`"): a place a tool reads from when
 *    the user creates it. Also an explicit `./opencode.json` beside
 *    `~/.config/opencode/opencode.json`.
 *
 * A second pass over the train sets found four more shapes, all of them text
 * that says the file is not here:
 *
 *  - `to-be-created`: a file a rule tells the reader to create, or not to create
 *    ("Create `releases/vX.Y.0.mdx` following the style guide", "Do not create
 *    flat provider files such as `src/stream-text/openai.ts`"). Read from the
 *    sentence-role layer: the sentence is a directive whose verb is the creation
 *    verb, and its polarity says which of the two it is.
 *  - `stated-absent`: a path the text says does not exist ("not
 *    `apps/vscode/CHANGELOG.md` (doesn't exist)", "so `../cli.md` would point at
 *    nothing").
 *  - `illustrative`: a path given as an example of the form ("**Examples**:
 *    `references/finance.md` for financial schemas", "A `scripts/rotate_pdf.py`
 *    script would be helpful").
 *  - `output` also covers build verbs with a destination ("bundled into one
 *    minified `extension.js`").
 *
 * A third pass added four shapes:
 *
 *  - `probed`: a path a tool tests for ("the loader looks for `conf/local.toml`",
 *    "if `conf/site.toml` exists"): the text makes its existence the open question.
 *    Also an explicit `./mcp.json` in a list of places a tool scans ("Scans Claude
 *    Desktop, Cursor, and `./mcp.json`"): the working directory at run time.
 *  - `fallback-chain`: files of a lookup order under a hidden directory the checkout
 *    does not have ("`.pax/settings.json` (with `.clai/settings.json` fallback)"):
 *    each is read if the user has it, and that holds for every mention of the
 *    same path in the file.
 *  - `illustrative` also covers the derived side of a naming convention shown with
 *    an arrow ("Test location mirrors source: `pkg/cli/parser.py` →
 *    `tests/cli/test_parser.py`").
 *  - `other-repository` also covers a sentence that names the repository the path
 *    is in ("in the sentry-docs repo, add a row to `platforms/python/index.md`"),
 *    for a first directory this checkout does not have.
 *  - `other-repository` also covers a path beside a GitHub `Owner/repo` slug for
 *    another repository: in the same table row, on the same or a neighbouring line
 *    of the paragraph, or under a heading that names it (#436).
 *
 * Judging skills at nested skill locations (#553) showed one more:
 *
 *  - `external-directory`: a relative path in a table right under a line that ends in a colon
 *    and names an absolute directory outside the checkout ("Read the documentation directly
 *    from `/tmp/mcp-ext-apps/src/`:", then rows of `src/app.ts`, `src/styles.ts`): the rows
 *    list that directory's files, as of a repository the text clones there.
 *
 * A round on the fresh3 and fresh5 train sets (#436) added, largest first:
 *
 *  - `stated-absent` also covers a path the text says is gone ("`pkg/utils/yaml` no longer
 *    exists", "`run_workflow.py` and the schedules it served are gone", "the legacy
 *    `pkg/autogen` was deleted in #17710", "a deleted `lib/mcpcat.ts`", "There is no
 *    `pkg/background/dpol`", "#17713 deleted `api/v1`"). The sentence is a note about the
 *    past, and it is true: nothing in it sends the reader to the path. What the file says once
 *    holds for every mention of that path in the file and for paths under a directory it calls
 *    gone. The same goes for a table column headed "Former script", "Old path", "Removed".
 *  - `to-be-created` also covers a recipe step that makes something in a file ("Create handler
 *    in `src/newCommand.ts`", "Create test `__tests__/my_rule.spec.ts`:").
 *  - `output` also covers the object of a verb that only ever makes ("generates
 *    `formkitPlugin.mjs`", "persists `feature_columns.json` next to `model.pkl`") and a counted
 *    list of files a tool writes ("writes two files: `NAME-findings.json` (...) and
 *    `NAME-log.txt`").
 *  - `other-repository` also covers a slug whose owner is this project's own name in lower
 *    case (`netdata/learn` in netdata), when the checkout has no directory of that name.
 *
 * Every reading is narrow and some carry a condition the caller checks against
 * the repository: an output list holds only when none of the other paths in it
 * exists (a list of committed files a release tool rewrites is still read as
 * references), and a sibling-repository or installed-package reading holds only
 * when the path's first directory is not in the checkout.
 *
 * Built on the sentence and sentence-role layers (#412). Deterministic and
 * linear: each sentence is read a bounded number of times, and every regular
 * expression here is anchored or bounded so a hostile line cannot make it
 * backtrack.
 */

import { sentenceRoles } from './sentence-roles.js';
import type { Block } from './sentences.js';
import { withoutHashComment, withoutTrailing } from './linear-readers.js';

export type NotInCheckoutReason =
  | 'output'
  | 'other-repository'
  | 'installed-package'
  | 'archive-internal'
  | 'run-directory'
  | 'config-location'
  | 'to-be-created'
  | 'stated-absent'
  | 'illustrative'
  | 'probed'
  | 'fallback-chain'
  | 'external-directory';

export type NotInCheckout = {
  reason: NotInCheckoutReason;
  /** The reading holds only when none of these paths exists in the checkout. */
  unlessAnyExists?: string[];
  /** The reading holds only when this directory (the path's first segment) is not in the checkout. */
  unlessDirExists?: string;
};

/** Answers for one file: what, if anything, the text says about the code span `ref` on `line`. */
export type NotInCheckoutReader = (line: number, ref: string) => NotInCheckout | undefined;

/** Asks the repository whether a path, relative to the file or the root, exists. */
export type ExistsInCheckout = (relPath: string, asDir: boolean) => boolean;

/**
 * The reason a reference is not expected in this checkout, or `undefined` when
 * it should be judged as a reference. `exists` is asked only for the
 * conditions a reading carries.
 */
export function notInCheckoutReason(
  reader: NotInCheckoutReader,
  line: number,
  ref: string,
  exists: ExistsInCheckout,
): NotInCheckoutReason | undefined {
  const reading = reader(line, ref);
  if (reading === undefined) return undefined;
  if (reading.unlessDirExists !== undefined && exists(reading.unlessDirExists, true)) return undefined;
  if (reading.unlessAnyExists?.some((p) => exists(p, false))) return undefined;
  return reading.reason;
}

// ── Lexicon ──────────────────────────────────────────────────────────────────

/**
 * "writes the body to `x`": a verb that describes output, third person, so it describes. Only
 * with a destination ("to" / "into"): "The release tool writes `.release-manifest.json`" is
 * as often a committed file a tool rewrites as a run-time output, so it is still read as a
 * reference.
 */
const OUTPUT_VERB_RE = /\b(?:writes|creates|produces|generates|emits|outputs|saves|dumps)\b/gi;

/**
 * Between the verb and the span: an object and then "to" / "into" ("writes the
 * request body, but not the headers, to `x`"). No sentence or clause break and
 * no other code span in the gap; bounded in length.
 */
const DESTINATION_GAP_RE = /^[^.;:!?`]{0,80}\s(?:to|into)\s+(?:(?:the|a|an|its|their|each)\s+)?$/i;

/**
 * "saved to `x`", "written into `x`", "output to `x`", and what a build makes:
 * "bundled into one minified `x`", "compiled to a single `x`".
 */
const OUTPUT_PARTICIPLE_RE =
  /\b(?:written|saved|dumped|emitted|output|bundled|compiled|transpiled|packaged)\s+(?:to|into|as)\s+(?:(?:the|a|an|one)\s+)?(?:(?:single|minified|bundled|compiled|generated)\s+)?$/i;

/**
 * "generates `formkitPlugin.mjs`", "persists `feature_columns.json` next to `model.pkl`": verbs
 * that only make a file, so their object needs no destination ("writes `x`" does: see above).
 */
const MAKES_OBJECT_RE = /\b(?:generates|emits|produces|persists)\s+(?:(?:the|a|an|its|their)\s+)?$/i;

/** "writes two files: `a` (the report) and `b`": a counted list of what a tool writes. */
const OUTPUT_COUNT_RE =
  /\b(?:writes|creates|produces|generates|emits|outputs|saves)\s+(?:two|three|four|five|six|several|\d{1,2})\s+(?:[\w-]{1,30}\s+)?files?\s*:\s*$/i;

/** Verbs that ask the reader to make a file. "Add" and "write" also take an existing file, so they are not here. */
const CREATION_VERBS: ReadonlySet<string> = new Set(['create', 'scaffold', 'generate']);

/** "Create `x`", "create a new `x`", "create a file named `x`": the span is what the verb makes. */
const CREATION_OBJECT_RE =
  /\b(create|scaffold|generate)\s+(?:(?:a|an|the|new|your)\s+){0,2}(?:(?:file|directory|folder)\s+(?:named|called|at)\s+)?$/i;

/**
 * "Create handler in `src/newCommand.ts`", "Create test `__tests__/my_rule.spec.ts`": a recipe
 * step that makes something in a file. Read only for a file (never a directory, which a step
 * fills): a file cannot hold the new thing unless the step makes the file too, or it is there.
 */
const CREATION_PLACE_RE =
  /\b(create|scaffold|generate)\s+(?:(?:a|an|the|new|your)\s+){0,2}(?:(?!(?:from|with|using|for|to|of|by|per|like|via|after|before|and|or)\b)[\w-]{1,40}\s+){0,2}(?:(?:in|at|as|under)\s+)?$/i;
/** A file name with an extension, not a directory. */
const FILE_SPAN_RE = /[^/]\.[A-Za-z0-9]{1,12}$/;

/** "Do not create flat provider files such as `x`": the span names what not to make. */
const CREATION_INSTANCE_RE = /\b(create|scaffold|generate)\s[^.;:!?`]{0,80}\s(?:such\s+as|like|named|called)\s+$/i;

/**
 * After a span list: "(doesn't exist)", "does not exist", "would point at nothing", "would not
 * resolve". The text says the path is missing. Not "no longer exists": that names a file that
 * went away, and the mention of it is the stale reference to report.
 */
const STATED_ABSENT_RE =
  /^\s*(?:\(\s*)?(?:(?:which|that|it)\s+)?(?:(?:does\s+not|doesn['’]t|do\s+not|don['’]t)\s+exist\b|would\s+(?:point\s+(?:at|to)\s+nothing|not\s+(?:exist|resolve))\b)/i;

/**
 * After a span list, the text says the path is gone: "no longer exists", "(which) no longer
 * exist", "is gone", "and the schedules it served are gone", "itself (its only caller) was
 * deleted in #1". A note about the past: nothing in it sends the reader to the path. Read on at
 * most 120 characters, and every gap is bounded.
 */
const STATED_GONE_AFTER_RE =
  /^\s*(?:itself\s+)?(?:\([^()]{0,100}\)\s*)?(?:,?\s*(?:which|that|and)\s+)?(?:no\s+longer\s+exists?\b|(?:and\s+[^.;:!?]{0,80}?\s)?(?:is|are)\s+(?:now\s+|long\s+)?gone\b|(?:was|were|has\s+been|have\s+been|had\s+been|got)\s+(?:since\s+|now\s+|already\s+)?(?:deleted|removed|retired)\b)/i;

/**
 * Before a span list: "a deleted `x`", "the now-deleted `x`", "the old `x`"; and the object of a
 * past deletion, "#17713 deleted `x`", "deleted both registration sites (`x`". The object gap
 * holds no preposition, so "removed the handler from `src/x.ts`" still names a file that is there.
 */
const STATED_GONE_BEFORE_RE =
  /(?:\b(?:a|an|the|its|their)\s+(?:(?:now|since|long|already)[-\s])?(?:deleted|removed|retired|former|old)|\b(?:deleted|removed|retired)\s+(?:(?!(?:from|in|of|to|by|with|at|for|on|under|into|that|which|when|if)\b)[\w-]{1,40}\s+){0,6}\(?)\s*$/i;

/**
 * "There is no `x`", "It has no `x` and no `y`.": the span right after "no", and the clause ends
 * there or goes on with another "and no". "`a.md` has no `b.md` section" and "check that
 * `docs/x.md` has no broken links" still read the span as a reference.
 */
const STATED_NONE_BEFORE_RE = /\b(?:there\s+(?:is|are|was|were)|there['’]s|has|have|had|and|or)\s+no\s+$/i;
const STATED_NONE_AFTER_RE =
  /^\s*(?:$|[.,;:!?)]|(?:and|or|nor)\s+no\b|(?:files?|director(?:y|ies)|folders?|packages?|yet|any\s?more|here|there|at\s+all)\b)/i;

/** A table header cell that says its column lists what is gone: "Former script", "Old path", "Removed". */
const FORMER_COLUMN_RE = /^(?:former(?:ly)?|old|removed|deleted|previous(?:ly)?|retired)\b/i;
/** The longest path, and the most parent directories of it, looked up among the paths said to be gone. */
const MAX_GONE_PATH_CHARS = 1024;
const MAX_GONE_LEVELS = 32;
/** Rows of one table read for a "former" column, and the longest row read. */
const MAX_FORMER_TABLE_ROWS = 500;
const MAX_TABLE_ROW_CHARS = 4000;

/** A leading "Example:" / "Examples:" label: the sentence shows the form of a path. */
const EXAMPLE_LABEL_RE = /^examples?$/i;

/** "A `scripts/rotate_pdf.py` script would be helpful to store": an indefinite article before, a hypothetical after. */
const INDEFINITE_RE = /(?:^|[\s(])an?\s+$/i;
const HYPOTHETICAL_RE = /^\s+(?:[\w-]+\s+){0,8}?would\s+be\s+(?:helpful|useful|handy|worth)\b/i;

/** "a generated `x` file", "the auto-generated `x`". */
const GENERATED_ADJECTIVE_RE = /\b(?:a|an|the)\s+(?:auto-?)?generated\s+$/i;

/**
 * After a span list: "are gitignored build artifacts", "is generated by",
 * "are not committed". The text says the files are made, not kept.
 */
const GENERATED_PREDICATE_RE =
  /^\s*(?:\)\s*)?(?:is|are)\s+(?:(?:a|an|the)\s+)?(?:(?:auto-?)?generated\b|git-?ignored\b|ignored\s+by\s+git\b|not\s+(?:committed|checked\s+in|tracked)\b|(?:written|created|produced)\s+(?:by|at|when|during|on)\b|(?:generated|build|run-?time|untracked)\s+(?:artifacts?|artefacts?|outputs?|files?)\b)/i;

/** After a span list: "out of each ZIP", "inside the wheel": a path inside a built archive. */
const ARCHIVE_INTERNAL_RE =
  /^\s*(?:out\s+of|from|in|inside|within)\s+(?:(?:each|every|the|a|an|its|their|that|this)\s+)?(?:[\w-]+\s+){0,2}?(?:jar|zip|wheel|whl|tarball|archive|apk|aar|war|egg)s?\b/i;

/**
 * "ty's `x`": a possessive owner right before the span. Owners that name this
 * repository or a part of it ("the skill's `scripts/x.py`", "the package's
 * `src/x.ts`") do not count, nor does the checkout's own name.
 */
const POSSESSIVE_RE = /(?:^|[^\w`'’])([A-Za-z][\w.-]{0,40})['’]s\s+$/;
const SELF_OWNERS: ReadonlySet<string> = new Set([
  'skill', 'skills', 'repo', 'repository', 'project', 'package', 'module', 'plugin', 'workspace', 'codebase',
  'monorepo', 'crate', 'app', 'application', 'extension', 'library', 'lib', 'directory', 'folder', 'dir', 'file',
  'root', 'this', 'that', 'it', 'one', 'team', 'service', 'server', 'client', 'component', 'here', 'today',
  // A neighbour inside this repository: "the sibling's `docs/guide.md`".
  'sibling', 'parent', 'child', 'other', 'neighbour', 'neighbor', 'host',
]);

/**
 * "looks for `x`", "checks for a file named `x`": a tool tests whether the path is there.
 * Third person only: "Check for `docs/x.md`" asks the reader to open a file of this checkout.
 */
const PROBE_FOR_RE =
  /\b(?:looks|checks|searches|scans|probes|tests)\s+for\s+(?:(?:the|a|an|its|any|each)\s+)?(?:(?:files?|directory|directories|folders?)\s+(?:(?:named|called)\s+)?)?$/i;

/** "if `x` exists", "when `x` is present": the sentence is about the case where the path is there. */
const CONDITION_BEFORE_RE = /\b(?:if|whether|when|unless|where)\s+(?:(?:the|a|an)\s+)?$/i;
const CONDITION_AFTER_RE = /^\s+(?:exists?|is\s+(?:present|found|available|there))\b/i;

/**
 * "Scans Claude Desktop, Cursor, and `./mcp.json`": a list of places a tool searches. Read only
 * for an explicit `./name`, the working directory at run time.
 */
const SCAN_LIST_RE = /\b(?:scans|searches|discovers)\s[^.;:!?`]{0,120}$/i;
const CWD_FILE_RE = /^\.\/[^/\s]+$/;

/** "(with `y` fallback)", "or `y` as a fallback", "falls back to `y`": a lookup order. */
const FALLBACK_AFTER_RE = /^\s+(?:as\s+(?:a|the)\s+)?fall-?back\b/i;
const FALLBACK_WITH_RE = /(?:\bwith|\bor|\bthen|,)\s+(?:(?:the|a|an)\s+)?$/i;
const FALLBACK_BEFORE_RE =
  /\b(?:fall(?:s|ing)?\s+back\s+(?:to|on)|fall-?back\s+(?:to|is))\s+(?:(?:the|a|an)\s+)?$/i;

/** The longest text between two members of one lookup order. */
const FALLBACK_GAP = 60;

/** "mirrors source: `a` → `b`": the words that make an arrow a naming convention, and the arrow. */
const CONVENTION_RE = /\b(?:mirrors?|mirroring|conventions?|naming|pattern|maps?\s+to|corresponds?\s+to)\b/i;
const ARROW_GAP_RE = /^\s*(?:→|⇒|-{1,2}>|=>)\s*$/;

/**
 * "in the sentry-docs repo", "from the `acme/other` repository": the sentence names the
 * repository a path is in. `upstream` counts as a name: it is never this checkout.
 */
const NAMED_REPO_RE =
  /\b(?:in|from|of|into|to|under)\s+(?:the\s+)?(`?)((?:[\w.-]{1,60}\/)?[\w.-]{1,60})\1\s+(?:repo|repository)\b/gi;
const GENERIC_REPO_WORDS: ReadonlySet<string> = new Set([
  'the', 'a', 'an', 'this', 'that', 'same', 'current', 'main', 'our', 'your', 'their', 'my', 'mono', 'git',
  'github', 'source', 'code', 'root', 'another', 'other', 'new', 'whole', 'entire', 'target', 'remote', 'local',
  'each', 'every', 'any', 'private', 'public', 'own', 'single', 'one',
]);

/** Spans of one list: "`a`, `b`, and `c`", "`a` and\n`b`", "`a` + `b`", "`a`/`b`". */
const LIST_GLUE_RE = /^\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or|\+|&)\s+|\/\s*)$/i;

/** A paragraph that sends the reader to an installed copy of a package. */
const INSTALLED_RE =
  /\binstalled\s+(?:source|sources|package|packages|copy|version|distribution|module|library|code)\b|\b(?:site|dist)-packages\b|\bnode_modules\b/i;

/**
 * A link to a GitHub repository itself or to a file in it, not to an issue or
 * pull request (those are this repository's own pages as often as not).
 */
const GITHUB_REPO_RE = /\bgithub\.com\/([\w.-]{1,100})\/([\w.-]{1,100})(\/[\w.-]*)?/gi;

/** Placeholder run folders: `<runDir>`, `<dir>`, `<out-dir>`, `<work_dir>`. */
const RUN_PLACEHOLDER_WORD_RE = /run|out|dir|tmp|temp|work|cache|state|session|artifact|result|report|log/i;

/** `<runDir>/judge/...` or `<dir>/iai`: the segment after a placeholder at the start of a path. */
const PLACEHOLDER_ROOT_RE = /(?<![\w/.-])<([A-Za-z][\w-]{0,40})>\/([\w.-]{1,100})(\/)?/g;

/** `$BH_AGENT_WORKSPACE/agent_helpers.py`, `${OUT}/x.json`. */
const VARIABLE_ROOT_RE = /\$\{?([A-Za-z_]\w{0,60})\}?\/([\w./-]{1,200})/g;

/** A home-directory path in a code span: `~/...`, `$HOME/...`, `%USERPROFILE%\...`. */
const HOME_SPAN_RE = /`(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%)[\\/]([^`\s]{1,300})`/g;

/**
 * A code span that opens with a directory outside any checkout: the system's temporary folders
 * or the reader's home (`/tmp/mcp-ext-apps/src/`, `~/src/sdk/`, `$HOME/x/`, `$TMPDIR/x/`).
 */
const EXTERNAL_DIR_SPAN_RE = /`(?:\/tmp|\/var\/tmp|\/private\/tmp|~|\$HOME|\$\{HOME\}|\$TMPDIR|\$\{TMPDIR\})\/[^`\s]{1,300}`/;
/** Blank lines allowed between the line that names the directory and its table. */
const EXTERNAL_TABLE_GAP = 2;
/** Rows of one table read as that directory's files. */
const MAX_EXTERNAL_TABLE_ROWS = 200;

/** Lines either side of a project config path searched for its home twin. */
const CONFIG_TWIN_WINDOW = 3;

/** Most spans read per sentence and paths recorded per file: bounds what a hostile file can build. */
const MAX_SPANS_PER_SENTENCE = 64;
const MAX_RECORDED = 2000;

// ── Normalising ──────────────────────────────────────────────────────────────

/** A reference as both detectors write it, reduced to one form: no `@`, `./`, `:line` or trailing `/`. */
function norm(ref: string): string {
  const plain = ref
    .trim()
    .replace(/^@/, '')
    .replace(/^\.\//, '')
    .replace(/:\d+(?::\d+)?$/, '');
  return withoutTrailing(withoutHashComment(plain, 'nothing'), '/');
}

function firstSegment(ref: string): string | undefined {
  const n = norm(ref);
  const slash = n.indexOf('/');
  return slash > 0 ? n.slice(0, slash) : undefined;
}

function baseName(ref: string): string {
  const n = norm(ref);
  return n.slice(n.lastIndexOf('/') + 1);
}

/** Letters and digits only, lower case: `agent-workspace` and `BH_AGENT_WORKSPACE` compare by this. */
function squash(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isPathLike(span: string): boolean {
  return /^[^\s<>{}*?|"]+$/.test(span) && /[./]/.test(span);
}

// ── Reader ───────────────────────────────────────────────────────────────────

const memo = new Map<string, NotInCheckoutReader>();
const MEMO_LIMIT = 64;

/**
 * What the text of one file says about its code spans. `repoName` is the
 * checkout's directory name: an owner or a GitHub repository of that name is
 * this repository, not another one. Memoized per content and name.
 */
export function notInCheckoutReader(content: string, repoName = ''): NotInCheckoutReader {
  const key = `${repoName}\u0000${content}`;
  const known = memo.get(key);
  if (known) return known;
  const reader = buildReader(content, squash(repoName));
  if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value as string);
  memo.set(key, reader);
  return reader;
}

type Span = { text: string; start: number; end: number; line: number };

/**
 * A code span shaped like a GitHub repository, `PostHog/posthog-js`: an owner that starts with a
 * capital letter, a slash and a repository name, nothing more. The shape alone is not enough
 * (`Europe/Berlin`, `Settings/AccountSettings`, `META-INF/MANIFEST.MF`): see `REPO_CUE_RE`.
 */
const REPO_SLUG_SPAN_RE = /`([A-Z][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})`/g;
/**
 * The same shape with a lower-case owner (`netdata/learn`). It is also the shape of any two-part
 * path, so it is read only when the owner is this project's own name, and the reading holds only
 * while the checkout has no directory of that name.
 */
const LOWER_SLUG_SPAN_RE = /`([a-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})`/g;
/**
 * Words that make a slug a repository: on its line, in its table's header row, or in its heading.
 * An owner that is this project's own name (`PostHog/secrets` in posthog) needs none.
 */
/** A slug's name that is a file (`Docs/contract.md`): a capitalised directory, not a repository. */
const FILE_NAME_RE = /\.(?:md|mdx|txt|rst|json|jsonc|ya?ml|toml|ini|cfg|xml|lock|[cm]?[jt]sx?|py|rs|go|rb|java|kt|swift|cs|cpp|c|h|php|html|css|sh|mf)$/i;
const REPO_CUE_RE = /\b(?:repo|repos|repository|repositories|checkout|clone|fork|upstream|github|PRs?|pull request)\b/i;
/** "(this repo)", "this repository": the slug is the checkout itself. */
const THIS_REPO_RE = /\bthis\s+repo(?:sitory)?\b/i;
const HEADING_RE = /^#{1,6}\s/;

/**
 * #436: the lines (1-based) where a path belongs to another repository that a slug names: the
 * table row holding the slug, the slug's own line and the lines next to it in the same paragraph,
 * and every line under a heading that holds one, up to the next heading. A slug for this
 * repository (by name, or written beside "this repo") does not count. Fenced blocks are skipped.
 */
function otherRepoSlugLines(content: string, repo: string): Map<number, string> {
  // Line -> the directory that must not exist for the reading to hold ('' for none).
  const out = new Map<number, string>();
  if (!content.includes('/')) return out;
  const lines = content.split('\n');
  const namesOther = (text: string, cue: string): string | undefined => {
    if (THIS_REPO_RE.test(text)) return undefined;
    for (const m of text.matchAll(REPO_SLUG_SPAN_RE)) {
      const name = squash(m[2]!.replace(/\.git$/i, ''));
      if (name === '' || name === repo || FILE_NAME_RE.test(m[2]!)) continue;
      if ((repo !== '' && squash(m[1]!) === repo) || REPO_CUE_RE.test(cue)) return '';
    }
    if (repo === '' || text.length > MAX_TABLE_ROW_CHARS) return undefined;
    for (const m of text.matchAll(LOWER_SLUG_SPAN_RE)) {
      const name = squash(m[2]!.replace(/\.git$/i, ''));
      if (name === '' || name === repo || FILE_NAME_RE.test(m[2]!)) continue;
      if (squash(m[1]!) === repo) return m[1]!;
    }
    return undefined;
  };
  const add = (line: number, dir: string): void => {
    if (!out.has(line)) out.set(line, dir);
  };
  let tableHeader = '';
  let fence: string | undefined;
  let underSlugHeading: string | undefined;
  for (let i = 0; i < lines.length && out.size < MAX_RECORDED; i++) {
    const text = lines[i]!.trim();
    const marker = /^(`{3,}|~{3,})/.exec(text)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker[0]!;
      else if (marker[0] === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    if (HEADING_RE.test(text)) {
      // A heading that is the slug alone (`## \`Acme/sdk-js\``) is cue enough.
      const bare = /^#{1,6}\s+`[^`]+`\s*:?$/.test(text);
      underSlugHeading = namesOther(text, bare ? 'repo' : text);
      continue;
    }
    if (underSlugHeading !== undefined) add(i + 1, underSlugHeading);
    if (!text.startsWith('|')) tableHeader = '';
    else if (tableHeader === '') tableHeader = text;
    const named = text === '' ? undefined : namesOther(text, `${text} ${tableHeader}`);
    if (named === undefined) continue;
    add(i + 1, named);
    if (text.startsWith('|')) continue;
    const prev = lines[i - 1]?.trim() ?? '';
    const next = lines[i + 1]?.trim() ?? '';
    if (prev !== '' && !prev.startsWith('|') && !HEADING_RE.test(prev)) add(i, named);
    if (next !== '' && !next.startsWith('|') && !HEADING_RE.test(next)) add(i + 2, named);
  }
  return out;
}

function buildReader(content: string, repo: string): NotInCheckoutReader {
  const readings = new Map<string, NotInCheckout>();
  const record = (line: number, ref: string, reading: NotInCheckout): void => {
    if (readings.size >= MAX_RECORDED) return;
    const k = `${line}\u0000${norm(ref)}`;
    if (!readings.has(k)) readings.set(k, reading);
  };

  const lookupFiles = new Map<string, NotInCheckout>();
  // Paths the text says are gone: holds for every mention in the file, and for paths under them.
  const goneFiles = new Set<string>();

  const lineStarts = [0];
  for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const { layer, sentences } = sentenceRoles(content);
  const blockFlags = new Map<number, { otherRepo: boolean; installed: boolean }>();
  const flagsOf = (index: number, block: Block): { otherRepo: boolean; installed: boolean } => {
    let flags = blockFlags.get(index);
    if (flags === undefined) {
      const source = content.slice(block.start, block.end);
      flags = { otherRepo: linksOtherRepository(source, repo), installed: INSTALLED_RE.test(source) };
      blockFlags.set(index, flags);
    }
    return flags;
  };

  for (const sentence of sentences) {
    if (sentence.codeSpans.length === 0) continue;
    // A question asks, and a pointer to another document ("See `x.md`") refers: neither describes output.
    const describes = sentence.role !== 'question' && sentence.role !== 'reference';
    const text = sentence.text;
    // Each span's physical line: the source holds the span as written, in order.
    const spans: Span[] = [];
    let from = sentence.start;
    for (const [a, b] of sentence.codeSpans.slice(0, MAX_SPANS_PER_SENTENCE)) {
      const inner = text.slice(a + 1, b - 1);
      const at = content.indexOf(inner, from);
      const line = at === -1 || at > sentence.end ? sentence.startLine : lineOf(at);
      if (at !== -1 && at <= sentence.end) from = at + inner.length;
      spans.push({ text: inner, start: a, end: b, line });
    }
    // Runs of spans that form one list.
    const runs: Span[][] = [];
    for (const span of spans) {
      const last = runs[runs.length - 1];
      const prev = last?.[last.length - 1];
      if (last && prev && LIST_GLUE_RE.test(text.slice(prev.end, span.start))) last.push(span);
      else runs.push([span]);
    }
    const block = layer.blocks[sentence.block]!;
    const flags = flagsOf(sentence.block, block);
    const namedRepo = namesOtherRepository(text, repo);
    // A lookup order under a hidden directory: "`.pax/settings.json` (with `.clai/settings.json`
    // fallback)". The member the wording marks and the one right before it.
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i]!;
      if (!isPathLike(s.text)) continue;
      const lead = text.slice(Math.max(0, s.start - 60), s.start);
      const tail = text.slice(s.end, s.end + 40);
      if (!(FALLBACK_BEFORE_RE.test(lead) || (FALLBACK_AFTER_RE.test(tail) && FALLBACK_WITH_RE.test(lead)))) continue;
      const prev = spans[i - 1];
      const chain = prev !== undefined && isPathLike(prev.text) && s.start - prev.end <= FALLBACK_GAP ? [prev, s] : [s];
      for (const member of chain) {
        const dir = firstSegment(member.text);
        if (dir === undefined || !dir.startsWith('.') || dir === '..') continue;
        const reading: NotInCheckout = { reason: 'fallback-chain', unlessDirExists: dir };
        record(member.line, member.text, reading);
        // What the lookup order says about the file holds wherever the text names it again.
        if (lookupFiles.size < MAX_RECORDED) lookupFiles.set(norm(member.text), reading);
      }
    }
    // A naming convention shown with an arrow: "mirrors source: `pkg/cli/parser.py` →
    // `tests/cli/test_parser.py`". Only the derived side, and only when its name is built from
    // the other's: "Renamed `a.md` → `b.md`" and a convention between unrelated names stay references.
    for (let i = 1; i < spans.length; i++) {
      const from = spans[i - 1]!;
      const to = spans[i]!;
      if (!isPathLike(from.text) || !isPathLike(to.text)) continue;
      if (!ARROW_GAP_RE.test(text.slice(from.end, to.start))) continue;
      if (!CONVENTION_RE.test(text.slice(Math.max(0, from.start - 200), from.start))) continue;
      const stem = baseName(from.text).replace(/\.[^.]*$/, '').toLowerCase();
      if (stem.length < 3 || !baseName(to.text).toLowerCase().includes(stem)) continue;
      record(to.line, to.text, { reason: 'illustrative' });
    }
    // "**Examples**: `references/finance.md` for schemas, `references/mnda.md` for the NDA":
    // every path in a sentence labelled as an example, unless another of them is a real file.
    if (sentence.label !== undefined && EXAMPLE_LABEL_RE.test(sentence.label)) {
      const paths = spans.filter((s) => isPathLike(s.text));
      for (const s of paths) {
        const others = paths.filter((o) => o !== s).map((o) => norm(o.text));
        record(s.line, s.text, { reason: 'illustrative', ...(others.length > 0 ? { unlessAnyExists: others } : {}) });
      }
      continue;
    }
    const rule = sentence.directive;
    for (const run of runs) {
      const paths = run.filter((s) => isPathLike(s.text));
      if (paths.length === 0) continue;
      const before = text.slice(Math.max(0, run[0]!.start - 120), run[0]!.start);
      const after = text.slice(run[run.length - 1]!.end, run[run.length - 1]!.end + 120);

      // Sibling repository: "ty's `docs/x.md` and `docs/y.md`".
      const owner = POSSESSIVE_RE.exec(before)?.[1];
      if (owner !== undefined && !SELF_OWNERS.has(owner.toLowerCase()) && (repo === '' || squash(owner) !== repo)) {
        for (const s of paths) record(s.line, s.text, { reason: 'other-repository' });
        continue;
      }
      // Generated or gitignored, said outright: no condition.
      if (GENERATED_ADJECTIVE_RE.test(before) || GENERATED_PREDICATE_RE.test(after)) {
        for (const s of paths) record(s.line, s.text, { reason: 'output' });
        continue;
      }
      if (ARCHIVE_INTERNAL_RE.test(after)) {
        for (const s of paths) record(s.line, s.text, { reason: 'archive-internal' });
        continue;
      }
      // Said to be missing: "(doesn't exist)", "would point at nothing".
      if (STATED_ABSENT_RE.test(after)) {
        for (const s of paths) record(s.line, s.text, { reason: 'stated-absent' });
        continue;
      }
      // Said to be gone: "no longer exists", "was deleted in #1", "There is no `x`", "the old `x`".
      if (
        STATED_GONE_AFTER_RE.test(after) ||
        STATED_GONE_BEFORE_RE.test(before) ||
        (STATED_NONE_BEFORE_RE.test(before) && STATED_NONE_AFTER_RE.test(after))
      ) {
        for (const s of paths) {
          record(s.line, s.text, { reason: 'stated-absent' });
          if (goneFiles.size < MAX_RECORDED) goneFiles.add(norm(s.text));
        }
        continue;
      }
      // A rule to create the file, or not to: the directive's own verb, right before the list.
      if (rule !== undefined && CREATION_VERBS.has(rule.verb)) {
        const made = CREATION_OBJECT_RE.exec(before) ?? (rule.polarity === 'dont' ? CREATION_INSTANCE_RE.exec(before) : null);
        if (made !== null && made[1]!.toLowerCase() === rule.verb) {
          for (const s of paths) record(s.line, s.text, { reason: 'to-be-created' });
          continue;
        }
        // "Create handler in `src/newCommand.ts`": a step that makes something in a file.
        const placed = rule.polarity === 'dont' ? null : CREATION_PLACE_RE.exec(before);
        if (placed !== null && placed[1]!.toLowerCase() === rule.verb && paths.every((s) => FILE_SPAN_RE.test(norm(s.text)))) {
          for (const s of paths) record(s.line, s.text, { reason: 'to-be-created' });
          continue;
        }
      }
      // "A `scripts/x.py` script would be helpful": a file the text imagines.
      if (INDEFINITE_RE.test(before) && HYPOTHETICAL_RE.test(after)) {
        for (const s of paths) record(s.line, s.text, { reason: 'illustrative' });
        continue;
      }
      // A path a tool tests for: "looks for `x`", "if `x` exists".
      if ((describes && PROBE_FOR_RE.test(before)) || (CONDITION_BEFORE_RE.test(before) && CONDITION_AFTER_RE.test(after))) {
        for (const s of paths) record(s.line, s.text, { reason: 'probed' });
        continue;
      }
      // "Scans Claude Desktop, Cursor, and `./mcp.json`": the working directory at run time.
      if (describes && SCAN_LIST_RE.test(before) && paths.some((s) => CWD_FILE_RE.test(s.text.trim()))) {
        for (const s of paths) if (CWD_FILE_RE.test(s.text.trim())) record(s.line, s.text, { reason: 'probed' });
        continue;
      }
      // Output verbs: holds only when no other path in the list is a file of this checkout.
      if (describes && (isOutputObject(before) || MAKES_OBJECT_RE.test(before))) {
        for (const s of paths) {
          const siblings = paths.filter((o) => o !== s).map((o) => norm(o.text));
          record(s.line, s.text, { reason: 'output', ...(siblings.length > 0 ? { unlessAnyExists: siblings } : {}) });
        }
        continue;
      }
      // "writes two files: `a` (the report) and `b` (the log)": every path the sentence goes on to name.
      if (describes && OUTPUT_COUNT_RE.test(before)) {
        const listed = spans.filter((s) => s.start >= run[0]!.start && isPathLike(s.text));
        for (const s of listed) {
          const siblings = listed.filter((o) => o !== s).map((o) => norm(o.text));
          record(s.line, s.text, { reason: 'output', ...(siblings.length > 0 ? { unlessAnyExists: siblings } : {}) });
        }
        continue;
      }
      // Another repository linked from the paragraph or named in the sentence, or an
      // installed copy: only a path whose first directory this checkout does not have.
      if (flags.otherRepo || namedRepo || flags.installed) {
        for (const s of paths) {
          const dir = firstSegment(s.text);
          if (dir === undefined || dir.startsWith('.') || dir.startsWith('~') || dir.startsWith('$')) continue;
          record(s.line, s.text, {
            reason: flags.otherRepo || namedRepo ? 'other-repository' : 'installed-package',
            unlessDirExists: dir,
          });
        }
      }
    }
  }

  const runDirs = runDirectories(content);
  const variableTails = variableRootedTails(content);
  const homeTwins = homeTwinLines(content);
  const externalRows = externalDirectoryRows(content);
  const slugLines = otherRepoSlugLines(content, repo);
  const formerCells = formerColumnCells(content);

  return (line, ref) => {
    const n = norm(ref);
    const found = readings.get(`${line}\u0000${n}`);
    if (found) return found;
    const lookedUp = lookupFiles.get(n);
    if (lookedUp) return lookedUp;
    // Said to be gone somewhere in this file, or under a directory that is.
    if (goneFiles.size > 0 && n.length <= MAX_GONE_PATH_CHARS) {
      let path = n;
      for (let level = 0; path !== '' && level < MAX_GONE_LEVELS; level++) {
        if (goneFiles.has(path)) return { reason: 'stated-absent' };
        path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
      }
    }
    // `weather.sh` in the "Former script" column of a table.
    if (formerCells.has(`${line}\u0000${n}`)) return { reason: 'stated-absent' };
    // `src/app.ts` in a table under "Read the documentation directly from `/tmp/mcp-ext-apps/src/`:".
    if (externalRows.has(line) && /^[A-Za-z0-9_@]/.test(n)) return { reason: 'external-directory' };
    // `src/data/tools.ts` in the table row for `PostHog/posthog.com`.
    // Also `.github/workflows/ingest.yml` there: the other repository's own workflow.
    const slugDir = slugLines.get(line);
    if (slugDir !== undefined && /^\.?[A-Za-z0-9_@]/.test(n) && n.includes('/') && !n.startsWith('../')) {
      return { reason: 'other-repository', ...(slugDir !== '' ? { unlessDirExists: slugDir } : {}) };
    }
    const dir = firstSegment(n);
    if (dir !== undefined) {
      // `judge/blind-map.json` where the text writes `<runDir>/judge/...`.
      if (runDirs.has(dir)) return { reason: 'run-directory', unlessDirExists: dir };
      // `agent-workspace/agent_helpers.py` where the text writes `$BH_AGENT_WORKSPACE/agent_helpers.py`.
      const rest = n.slice(dir.length + 1);
      const squashedDir = squash(dir);
      if (squashedDir.length >= 3 && variableTails.get(rest)?.some((v) => v.endsWith(squashedDir))) {
        return { reason: 'run-directory', unlessDirExists: dir };
      }
      // `.clinerules/hooks/TaskStart` beside `~/Documents/Cline/Hooks/TaskStart`.
      if (dir.startsWith('.') && dir !== '.' && dir !== '..') {
        const base = n.slice(n.lastIndexOf('/') + 1);
        const twinLines = homeTwins.get(base);
        if (twinLines?.some((l) => Math.abs(l - line) <= CONFIG_TWIN_WINDOW)) return { reason: 'config-location' };
      }
    } else if (/^\.\/[^/\s]+$/.test(ref.trim())) {
      // An explicit `./opencode.json` beside `~/.config/opencode/opencode.json`: the project-level twin.
      if (homeTwins.get(n)?.some((l) => Math.abs(l - line) <= CONFIG_TWIN_WINDOW)) return { reason: 'config-location' };
    }
    return undefined;
  };
}

/** The text before a span list ends in an output verb, its object and a destination, or a participle ("saved to"). */
function isOutputObject(before: string): boolean {
  if (OUTPUT_PARTICIPLE_RE.test(before)) return true;
  // The last output verb in reach; the gap from it to the span decides.
  let last: RegExpExecArray | null = null;
  const re = new RegExp(OUTPUT_VERB_RE.source, OUTPUT_VERB_RE.flags);
  for (let m = re.exec(before); m; m = re.exec(before)) last = m;
  if (last === null) return false;
  const gap = before.slice(last.index + last[0].length);
  return DESTINATION_GAP_RE.test(gap);
}

/** The paragraph links to a GitHub repository other than this one (by name). */
function linksOtherRepository(source: string, repo: string): boolean {
  if (repo === '') return false;
  for (const m of source.matchAll(GITHUB_REPO_RE)) {
    const name = squash(m[2]!.replace(/\.git$/i, ''));
    const rest = m[3] ?? '';
    // An issue, pull request or other page of a repository is not a file of it.
    if (rest !== '' && rest !== '/' && !/^\/(?:tree|blob)$/i.test(rest)) continue;
    if (name !== '' && name !== repo) return true;
  }
  return false;
}

/** The sentence names a repository other than this one: "in the sentry-docs repo". */
function namesOtherRepository(text: string, repo: string): boolean {
  if (repo === '') return false;
  for (const m of text.matchAll(NAMED_REPO_RE)) {
    const raw = m[2]!.slice(m[2]!.lastIndexOf('/') + 1).replace(/\.git$/i, '');
    const word = raw.toLowerCase();
    if (GENERIC_REPO_WORDS.has(word) || SELF_OWNERS.has(word)) continue;
    const name = squash(raw);
    if (name !== '' && name !== repo) return true;
  }
  return false;
}

/** Directories the text places right under a run-time placeholder: `<runDir>/judge/`, `<dir>/iai`. */
function runDirectories(content: string): Set<string> {
  const out = new Set<string>();
  for (const m of content.matchAll(PLACEHOLDER_ROOT_RE)) {
    if (!RUN_PLACEHOLDER_WORD_RE.test(m[1]!)) continue;
    const segment = m[2]!;
    // `<dir>/live-url.txt` is a file, not a directory; `<dir>/iai` and `<runDir>/judge/x` are directories.
    if (m[3] === undefined && /\.[A-Za-z0-9]+$/.test(segment)) continue;
    if (segment === '.' || segment === '..') continue;
    out.add(segment);
    if (out.size >= MAX_RECORDED) break;
  }
  return out;
}

/**
 * The lines (1-based) of each table that sits right under a line naming an external directory.
 * That line is prose that ends in a colon and holds a code span of {@link EXTERNAL_DIR_SPAN_RE};
 * at most {@link EXTERNAL_TABLE_GAP} blank lines separate it from the table. A fenced block is
 * not read, and a table under any other line is not either.
 */
function externalDirectoryRows(content: string): Set<number> {
  const out = new Set<number>();
  // Cheap gate: no table, or no such directory, anywhere in the text.
  if (!content.includes('|') || !EXTERNAL_DIR_SPAN_RE.test(content)) return out;
  const lines = content.split('\n');
  const isRow = (text: string): boolean => text.trimStart().startsWith('|');
  let fence: string | undefined;
  for (let i = 0; i < lines.length && out.size < MAX_RECORDED; i++) {
    const text = lines[i]!.trim();
    const marker = /^(`{3,}|~{3,})/.exec(text)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker[0]!;
      else if (marker[0] === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined || text === '' || isRow(text) || !text.endsWith(':')) continue;
    if (text.length > 2000 || !EXTERNAL_DIR_SPAN_RE.test(text)) continue;
    let row = i + 1;
    while (row < lines.length && row <= i + EXTERNAL_TABLE_GAP && lines[row]!.trim() === '') row++;
    for (let n = 0; row < lines.length && n < MAX_EXTERNAL_TABLE_ROWS && isRow(lines[row]!); row++, n++) out.add(row + 1);
  }
  return out;
}

/** The cells of one table row, outer pipes dropped. A pipe inside a code span or after a backslash does not split. */
function tableCells(row: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let inCode = false;
  const text = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\\' && text[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '`') {
      inCode = !inCode;
      cell += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * `line\u0000path` for each code span in a table column whose header says the column lists what
 * is gone ("Former script", "Old path", "Removed"): the table records where each went. Only a
 * table with a delimiter row under its header is read; a fenced block is not.
 */
function formerColumnCells(content: string): Set<string> {
  const out = new Set<string>();
  if (!content.includes('|') || !/\b(?:former|old|removed|deleted|previous|retired)/i.test(content)) return out;
  const lines = content.split('\n');
  const isRow = (text: string): boolean => text.startsWith('|') && text.length <= MAX_TABLE_ROW_CHARS;
  let fence: string | undefined;
  for (let i = 0; i + 1 < lines.length && out.size < MAX_RECORDED; i++) {
    const text = lines[i]!.trim();
    const marker = /^(`{3,}|~{3,})/.exec(text)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker[0]!;
      else if (marker[0] === fence) fence = undefined;
      continue;
    }
    if (fence !== undefined || !isRow(text)) continue;
    const delimiter = lines[i + 1]!.trim();
    if (!isRow(delimiter) || !/^\|[\s:|-]{1,2000}$/.test(delimiter) || !delimiter.includes('-')) continue;
    const former = tableCells(text).map((cell) => FORMER_COLUMN_RE.test(cell.replace(/^[*_`\s]+/, '')));
    let row = i + 2;
    for (let n = 0; row < lines.length && n < MAX_FORMER_TABLE_ROWS && isRow(lines[row]!.trim()); row++, n++) {
      if (!former.includes(true)) continue;
      const cells = tableCells(lines[row]!);
      for (let c = 0; c < cells.length && c < former.length; c++) {
        if (!former[c]) continue;
        for (const m of cells[c]!.matchAll(/`([^`]{1,300})`/g)) {
          if (isPathLike(m[1]!.trim()) && out.size < MAX_RECORDED) out.add(`${row + 1}\u0000${norm(m[1]!)}`);
        }
      }
    }
    i = row - 1;
  }
  return out;
}

/** For `$VAR/rest`, the squashed variable names under which each `rest` is written. */
function variableRootedTails(content: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let count = 0;
  for (const m of content.matchAll(VARIABLE_ROOT_RE)) {
    const rest = norm(withoutTrailing(m[2]!, '.,;:)'));
    if (rest === '') continue;
    const names = out.get(rest) ?? [];
    names.push(squash(m[1]!));
    out.set(rest, names);
    if (++count >= MAX_RECORDED) break;
  }
  return out;
}

/** Base names of home-directory paths in code spans, with the lines they are on. */
function homeTwinLines(content: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  let line = 1;
  let scanned = 0;
  let count = 0;
  for (const m of content.matchAll(HOME_SPAN_RE)) {
    for (let i = content.indexOf('\n', scanned); i !== -1 && i < m.index; i = content.indexOf('\n', i + 1)) {
      line++;
      scanned = i + 1;
    }
    const rest = withoutTrailing(m[1]!.replace(/\\/g, '/'), '/');
    const base = rest.slice(rest.lastIndexOf('/') + 1);
    if (base === '') continue;
    const lines = out.get(base) ?? [];
    lines.push(line);
    out.set(base, lines);
    if (++count >= MAX_RECORDED) break;
  }
  return out;
}
