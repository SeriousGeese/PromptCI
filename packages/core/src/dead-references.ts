/**
 * Dead-reference detector for PromptCI.
 *
 * Scans instruction files for references to other local files and flags
 * ones that don't exist on disk. Catches:
 *   - Markdown links:  [text](./path/to/file.md)
 *   - Reference-style links: [text][ref] with a `[ref]: path` definition
 *   - @-file refs:     @AGENTS.md  |  @docs/guide.md
 *
 *   - Directory / extension-less paths (pcic-2b6.8): links like
 *     [api](./src/api/) and code spans like `apps/admin/` or `src/payments`
 *
 * External URLs (http/https), anchor-only links (#section), and mailto:
 * are always skipped. File paths need a recognisable extension; a directory or
 * extension-less path in a code span is only checked when its FIRST segment
 * exists in the repository (so `owner/repo`, `origin/main`, `@scope/pkg` and
 * paths describing some other project stay silent); one three or more levels
 * below its first segment also needs its second segment to exist. A bare
 * filename in a code span (`ci.yml`) resolves against any committed file of
 * that name in the repository, and a longer code-span path also against the
 * package roots and `src/` trees it may be written relative to (#378, see
 * resolvesAsPackagePath). `@scope/name/...` is read inside the workspace
 * package of that name.
 *
 * Every lookup stays inside the scan root and matches names with exact case
 * (pcic-xhzb, see RepoTree): references that leave the root are not checked,
 * and a directory that cannot be listed leaves its references unchecked and
 * named in one "check incomplete" warning instead of reported as broken.
 *
 * When a dead reference's last segment names exactly one file (or directory)
 * in the repository, outside fixture, test, example and vendor trees, the
 * finding says so (pcic-1ik0.4). That is text only: only an inline markdown
 * link is ever rewritten, and never one in a fence, code span, indented code
 * block or HTML comment.
 *
 * A `file://` link whose path after the checkout folder exists here is reported with the others
 * of its file, as one finding that carries every edit (file-url-links.ts).
 *
 * When the scan has git history (#398, see git-history.ts), a missing FILE is
 * looked up by its exact resolved path: renamed to a path that exists now, the
 * finding names it (replacing the basename guess) and carries the edit when the
 * rename kept at least 90% of the file; removed, the finding adds the commit to
 * what it said before. A shallow clone, a scan root that
 * is not the top of a work tree, or no git leaves every finding as it was.
 *
 * Findings are heuristic — wording is intentionally cautious.
 */

import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { GENERIC_BARE_FILENAMES_TABLE, GITIGNORED_CREDENTIAL_PATHS_TABLE, compileTablePattern } from './data-tables.js';
import fg from 'fast-glob';
import type { FixEdit, InstructionFile, PromptCiIssue } from './types.js';
import { fencedBlocks, scanFencedLines } from './markdown-fences.js';
import { createGitIgnoreChecker } from './gitignore.js';
import type { IgnoreVerdict } from './gitignore.js';
import { isWithinRoot } from './path-containment.js';
import { htmlCommentRanges, indentedCodeLines, inRanges } from './sample-text.js';
import { liveImportLines, importingToolFor } from './mirror-import.js';
import { RepoTree, errorCode, incompleteCheckIssue, isAbsoluteAnywhere } from './repo-tree.js';
import type { Lookup } from './repo-tree.js';
import { forwardIndexOf } from './linear-text.js';
import { UNSCORED_TAG } from './health-score.js';
import { notInCheckoutReader, notInCheckoutReason } from './non-checkout-paths.js';
import { PACKAGE_MANIFESTS, dirsWith, repoMapOf } from './repo-map.js';
import { lineStructure } from './command-context.js';
import type { LineStructure } from './command-context.js';
import { directoryContext } from './dir-context.js';
import { countOccurrences } from './line-edits.js';
import { sentenceLayer } from './sentences.js';
import { fileUrlLinkEdits } from './file-url-links.js';
import type { FileUrlRepair, InlineLink } from './file-url-links.js';
import { EDIT_SIMILARITY } from './git-history.js';
import type { PathFate, PathHistory, RenameStep } from './git-history.js';
import {
  alternativeFileNames,
  denyListEntries,
  hasDotTwin,
  hasBracketPlaceholder,
  hasTemplateSegment,
  possessiveOwners,
  reusableWorkflowAddress,
  imperativeCreationTarget,
  imperativeRemovalTarget,
  isLinkLabelWithTarget,
  linkLabels,
  namesUnderTemplatedDir,
  recognisedNameListEntries,
  sentencePathSpans,
  statedAbsentNames,
} from './reference-context.js';
import { isBraceAlternation, layoutConnectorEntry, withoutHashComment, withoutTrailing } from './linear-readers.js';

// ── Patterns ──────────────────────────────────────────────────────────────────

// Markdown inline links, [label](target) with the target possibly carrying a title, are read by
// markdownLinks and nestedMarkdownLinks below, linear versions of the regexes they quote.

type LinkMatch = { index: number; text: string; target: string };

/**
 * The matches of /\[(?:[^\]]*)\]\(([^)]+)\)/g, in order, without its backtracking: the regex read
 * from every "[" to the end of the file when no "](" followed, minutes on a line of "[a](b"
 * (pcic-1ik0.25). A label ends at the first "]" after its "[" and a target at the first ")".
 */
export function markdownLinks(content: string): LinkMatch[] {
  const links: LinkMatch[] = [];
  const nextClose = forwardIndexOf(content, ']');
  const nextParen = forwardIndexOf(content, ')');
  for (let pos = 0; ; ) {
    const open = content.indexOf('[', pos);
    if (open === -1) break;
    const close = nextClose(open + 1);
    if (close === -1) break;
    if (content[close + 1] !== '(') {
      pos = open + 1;
      continue;
    }
    const end = nextParen(close + 2);
    if (end === -1) break;
    if (end === close + 2) {
      pos = open + 1;
      continue;
    }
    links.push({ index: open, text: content.slice(open, end + 1), target: content.slice(close + 2, end) });
    pos = end + 1;
  }
  return links;
}

/**
 * The matches of /\[(?:[^\]]|\]\([^)]*\))*\]\(([^)]+)\)/g, in order. The label runs over any
 * character but "]", and over a whole "](…)" link target; the regex took the furthest "](target)"
 * such a walk reaches from each "[". That walk is the same from every point on it, so the furthest
 * reachable end is worked out once, from the end of the file back (pcic-1ik0.25).
 */
export function nestedMarkdownLinks(content: string): LinkMatch[] {
  const n = content.length;
  const nextParen = new Int32Array(n + 2).fill(-1);
  for (let i = n - 1; i >= 0; i--) nextParen[i] = content[i] === ')' ? i : nextParen[i + 1]!;
  // furthest[x]: the "]" of the furthest "](target)" a label walk starting at x reaches, or -1.
  const furthest = new Int32Array(n + 2).fill(-1);
  for (let x = n - 1; x >= 0; x--) {
    if (content[x] !== ']') {
      furthest[x] = furthest[x + 1]!;
      continue;
    }
    if (content[x + 1] !== '(') continue;
    const end = nextParen[x + 2]!;
    if (end === -1) continue;
    const further = furthest[end + 1]!;
    furthest[x] = further !== -1 ? further : end >= x + 3 ? x : -1;
  }
  const links: LinkMatch[] = [];
  for (let pos = 0; ; ) {
    const open = content.indexOf('[', pos);
    if (open === -1) break;
    const close = furthest[open + 1]!;
    if (close === -1) {
      pos = open + 1;
      continue;
    }
    const end = nextParen[close + 2]!;
    links.push({ index: open, text: content.slice(open, end + 1), target: content.slice(close + 2, end) });
    pos = end + 1;
  }
  return links;
}

/** JavaScript's `\s`. */
const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);

/**
 * Markdown reference-style link definitions: `[ref]: path/to/file.md "Title"`. These are easy to
 * miss because the usage site `[text][ref]` never carries the path; only the definition line does.
 *
 * The matches of /^[ \t]{0,3}\[[^\]]+\]:\s*(\S+)/gm, in order: at a line start, up to three spaces
 * or tabs, a label to the first "]", a colon, any whitespace, and the first non-space run. The
 * regex sent a label with no "]" across the rest of the file from every such line (pcic-1ik0.25).
 */
export function linkReferenceDefinitions(content: string): Array<{ index: number; text: string; target: string }> {
  const defs: Array<{ index: number; text: string; target: string }> = [];
  const nextClose = forwardIndexOf(content, ']');
  for (let lineStart = 0; lineStart <= content.length; ) {
    let at = lineStart;
    while (at < lineStart + 3 && (content[at] === ' ' || content[at] === '\t')) at++;
    let resumeAt = -1;
    if (content[at] === '[') {
      const close = nextClose(at + 1);
      if (close > at + 1 && content[close + 1] === ':') {
        let target = close + 2;
        while (isSpace(content[target])) target++;
        let end = target;
        while (end < content.length && !isSpace(content[end])) end++;
        if (end > target) {
          defs.push({ index: lineStart, text: content.slice(lineStart, end), target: content.slice(target, end) });
          resumeAt = end;
        }
      }
    }
    // The next line start (the m flag's ^: after \n, \r, U+2028 or U+2029) at or after resumeAt.
    let next = Math.max(lineStart, resumeAt);
    for (; next < content.length; next++) {
      const c = content[next];
      if (c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') break;
    }
    if (next >= content.length) break;
    lineStart = next + 1;
  }
  return defs;
}

/**
 * Matches @-file references: @AGENTS.md, @./path/file.ts, @docs/guide.md
 * Only captures paths that have a recognisable file extension.
 *
 * #378: an `@` inside a path (`packages/@scope/db/AGENTS.md`, an npm scope
 * directory) does not start a reference, and the extension must end the
 * name, so `en.json` is never read as `en.js`.
 */
const AT_FILE_RE =
  /(?<![\w/\\.-])@((?:\.{1,2}\/)?[\w./\\-]+\.(?:md|ts|js|mjs|cjs|tsx|jsx|json|yml|yaml|toml|txt|sh|py|cs|go|rs))(?![\w-])/g;

/**
 * Matches backtick-enclosed file paths: `scripts/setup-dev.sh`, `Assets/Scripts/Foo.cs`
 * Only fires when the content looks like a file path:
 *   - No spaces (commands like `npm run build` are excluded)
 *   - Has a recognisable extension
 * This catches prose references like "see `docs/guide.md`" that aren't markdown links.
 * An optional trailing `:line` or `:line:col` suffix (e.g. `src/gone.ts:42`) is allowed
 * after the extension but excluded from the captured path.
 */
const BACKTICK_PATH_RE =
  /`([^\s`\n]+\.(?:md|sh|py|ts|js|tsx|jsx|mjs|cjs|json|yml|yaml|toml|cs|go|rs|txt|lock|env|png|jpg|jpeg|gif|svg|webp|pdf))(?::\d+(?::\d+)?)?`/g;

/**
 * pcic-k1t3.10: a code span naming a runtime's environment object (`process.env`,
 * `import.meta.env`, `Deno.env`, `Bun.env`) ends in `.env` but is code, not a
 * dotenv file, so it is never a file reference.
 */
const RUNTIME_ENV_ACCESSOR_RE = /^(?:process|import\.meta|Deno|Bun)\.env$/;

/**
 * pcic-2b6.8: code spans holding a directory or extension-less repo path —
 * `src/payments/`, `apps/admin`, `./src/api/`. Path characters only (Next.js
 * route segments like `(auth)` and `[id]` included); anything with a space,
 * colon, `$`, `*`, `~` or `<…>` is a command, URL, variable, glob or
 * placeholder and never matches. At least two segments are required: a lone
 * `docs/` or `./scripts` names no location specific enough to call stale.
 */
const BACKTICK_DIR_RE = /`((?:\.\/)?[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)+\/?)`/g;

/**
 * A line talking about git branches, HTTP routes or URLs: its slash-shaped
 * code spans (`docs/update-readme`, `api/v1/users`) are names, not paths.
 */
const NON_PATH_CONTEXT_RE =
  /\b(?:branch(?:es)?|checkout|rebase|merge|cherry-pick|route[sd]?|routing|endpoints?|urls?|uris?|http\s+(?:get|post|put|patch|delete))\b/i;

/**
 * Conventional git branch prefixes. A span starting with one of these that has
 * no trailing slash (`docs/update-readme`, `test/flaky-fix`) is more likely a
 * branch than a directory, so only the explicit directory form (`docs/guides/`)
 * is checked.
 */
const BRANCH_PREFIXES: ReadonlySet<string> = new Set([
  'feat', 'feature', 'features', 'fix', 'bugfix', 'hotfix', 'chore', 'docs', 'doc', 'refactor',
  'test', 'tests', 'ci', 'perf', 'build', 'release', 'releases', 'style', 'wip', 'dependabot',
]);

/**
 * Generated output and dependency directories: never committed, so a path
 * under one says nothing about the repository's current layout.
 */
const OUTPUT_DIRS: ReadonlySet<string> = new Set([
  'dist', 'build', 'out', '.next', 'coverage', 'target', 'bin', 'obj', 'node_modules', '.turbo',
]);

/**
 * How a reference is checked:
 *  - `file`          a path with a checkable extension (links, @refs, code spans, layouts)
 *  - `rootedSource`  a compiled-source file in a code span (`.ts`, `.go`, `.cs`, …) —
 *                    checked only when its first segment exists (pcic-2b6.8)
 *  - `rootedPath`    a directory / extension-less path in a code span — same rule
 *  - `linkPath`      a directory / extension-less markdown link target
 */
type RefKind = 'file' | 'rootedSource' | 'rootedPath' | 'linkPath';

/**
 * `codeSpan` marks a reference written in backticks. A code span names a file,
 * while a link or an @-ref is a location a tool follows from the instruction
 * file, so only a code span may resolve by name elsewhere in the tree.
 */
type CollectedRef = {
  ref: string;
  evidence: string;
  line: number;
  kind: RefKind;
  codeSpan?: boolean;
  /**
   * pcic-oonz: the raw target of an INLINE markdown link, exactly as written
   * between `](` and `)`. Set only there, because only there does the document
   * contain a `](<target>)` span that a mechanical fix can rewrite without
   * re-parsing anything. A reference-style definition, an @-ref, a code span
   * or a layout bullet carries no `linkRaw` and stays advisory.
   */
  linkRaw?: string;
  /**
   * pcic-oonz: the reference sits inside a fenced code block or an inline code
   * span. Such a link is sample text — markdown does not even render it — so it
   * is reported like any other broken reference but never rewritten: editing
   * documentation's example would change what the example says.
   */
  inCodeContext?: boolean;
  /**
   * A live `@path` import line in a file whose tool loads imports (CLAUDE.md,
   * GEMINI.md). The tool resolves it from the importing file's directory and
   * nowhere else, so it is judged only there: no repository-root fallback.
   */
  importLine?: boolean;
  /** Found by the @-file pattern: `ref` is the text after the `@`. */
  atRef?: boolean;
  /**
   * The other bare names a line offers in the same "the `a`, `b`, or `c` file"
   * list. The reference is not reported when one of them resolves: the line
   * describes whichever name a project uses.
   */
  alternatives?: string[];
  /**
   * #387: the path-shaped code spans of the sentence a bare code-span name sits
   * in. When one is a dependency or gitignored directory ("the docs in
   * `node_modules/pkg/docs/` (start with `agents.md` there)"), the name is a
   * file inside it, present only after install, and is not checked.
   */
  sentencePaths?: string[];
};

/**
 * BUG-004: Bullet-list bare file paths in Repository Layout / Project Structure sections.
 * Catches lines like:
 *   - docs/runbook.md
 *   * src/middleware/auth.rs
 * Requires at least one slash (directory component) to avoid false-positiving on
 * single-word filenames.
 */
const BULLET_PATH_RE =
  /^[ \t]*[-*+]\s+((?:[\w.-]+\/)+[\w.-]+\.(?:md|ts|js|tsx|jsx|mjs|cjs|json|yml|yaml|toml|sh|py|cs|go|rs|txt|png|jpg|jpeg|gif|svg|webp|pdf))\b/gm;

/**
 * BUG-004: ASCII/Unicode directory-tree listing paths.
 * Catches Unicode tree drawings:
 *   ├── docs/runbook.md
 *   └── rate-limiting.md
 * and their common ASCII-art equivalents:
 *   |-- docs/runbook.md
 *   `-- rate-limiting.md
 * The Unicode connector chars are unambiguous, so a bare space run after them is enough.
 * The ASCII fallback chars (`|`, `+`, backtick) are also ordinary punctuation elsewhere
 * (table pipes, code spans), so we require at least one dash in the connector to avoid
 * misreading a markdown table cell as a tree entry.
 */
/**
 * BUG-004: Headings that indicate a repository/file layout section.
 * When a file contains a heading matching this pattern, we also scan for
 * bare paths in bullet lists and directory tree listings.
 *
 * Matches both real markdown headings (`## Project Structure`) and bolded
 * pseudo-headings on their own line (`**Project Structure**`), since authors
 * commonly use bold text in lieu of a heading for this kind of section.
 */
const LAYOUT_KEYWORDS_SRC =
  'repository\\s+layout|project\\s+structure|file\\s+structure|folder\\s+structure|' +
  'directory\\s+(?:structure|layout|tree|overview)|project\\s+tree|repo\\s+(?:structure|layout|map)|' +
  'file\\s+tree|files?\\s+overview|codebase\\s+(?:map|overview|structure|layout)|layout';

const LAYOUT_SECTION_HEADING_RE = new RegExp(
  `^(?:#{1,4}\\s+.*\\b(?:${LAYOUT_KEYWORDS_SRC})\\b|\\*\\*[^*\\n]*\\b(?:${LAYOUT_KEYWORDS_SRC})\\b[^*\\n]*\\*\\*\\s*)`,
  'im',
);

/**
 * BUG-D1: Creation-intent phrasing. A reference introduced by an instruction to
 * CREATE a file ("Create a file named `.github/workflows/promptci.yml` in your
 * repository") is a template for the reader's own repo, not a claim that the
 * file exists here — so its absence must not be flagged as a broken reference.
 * Requires a creation verb + a file-ish noun + a connector, keeping it specific
 * enough to avoid suppressing ordinary "see `docs/guide.md`" references.
 *
 * The trailing group captures the introduced target path so ONLY that ref is
 * suppressed — an unrelated broken ref that merely shares the line (e.g.
 * "Create a file named `ci.yml`, like the one in `docs/other.md`") is still
 * flagged.
 */
//   /\b(?:create|…)\s+(?:a\s+|…)*(?:file|…)\b[^.\n]*?\b(?:named|…)\s+[`'"(]*([^\s`'"()]+)/i, read in two
// parts by creationTarget (pcic-1ik0.25: the lazy gap re-read the rest of a long line per verb).
const CREATION_VERB_RE =
  /\b(?:create|add|generate|scaffold|place|put|save|make)\s+(?:a\s+|an\s+|the\s+|your\s+|this\s+|new\s+)*(?:file|workflow|config(?:uration)?|script|action|manifest|template|module|component)\b/gi;
const CREATION_NAME_RE = /\b(?:named|called|at|as|in|to|like)\s+[`'"(]*([^\s`'"()]+)/gi;

/**
 * The file a line asks the reader to create ("create a file named `x.yml`"): a creation verb and
 * noun, then, in the same sentence, "named", "called", "at"... and the name. The first verb whose
 * sentence names something wins, as with the single regex this replaces.
 */
export function creationTarget(lineText: string): string | undefined {
  const verbs = new RegExp(CREATION_VERB_RE.source, CREATION_VERB_RE.flags);
  const names = new RegExp(CREATION_NAME_RE.source, CREATION_NAME_RE.flags);
  let name: RegExpExecArray | null = null;
  let nameFrom = -1;
  let stop = -1;
  let stopFrom = -1;
  for (let start = 0; ; ) {
    verbs.lastIndex = start;
    const verb = verbs.exec(lineText);
    if (!verb) return undefined;
    const end = verb.index + verb[0].length;
    if (nameFrom === -1 || end < nameFrom || (name !== null && name.index < end)) {
      names.lastIndex = end;
      name = names.exec(lineText);
      nameFrom = end;
    }
    if (name === null) return undefined;
    if (stopFrom === -1 || end < stopFrom || (stop !== -1 && stop < end)) {
      const dot = lineText.indexOf('.', end);
      const newline = lineText.indexOf('\n', end);
      stop = dot === -1 ? newline : newline === -1 ? dot : Math.min(dot, newline);
      stopFrom = end;
    }
    if (stop === -1 || stop >= name.index) return name[1];
    start = verb.index + 1;
  }
}

/** Normalizes a ref for creation-target comparison (slashes, ./ prefix, case). */
function normalizeRefPath(ref: string): string {
  return stripFragment(ref).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

/** File extensions we consider worth checking. */
const CHECKABLE_EXTENSIONS = new Set([
  '.md', '.ts', '.js', '.mjs', '.cjs', '.tsx', '.jsx',
  '.json', '.yml', '.yaml', '.toml', '.txt', '.sh', '.py', '.cs', '.go', '.rs',
  // BUG-006: image and document links (e.g. [./docs/architecture.png]) were previously
  // ignored because their extensions weren't in this set.
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.pdf',
]);

// ── Helpers ───────────────────────────────────────────────────────────────────

function isExternalRef(ref: string): boolean {
  return /^https?:\/\/|^mailto:|^#|^data:/.test(ref.trimStart());
}

/**
 * Strips a markdown link title from a raw link target.
 * `docs/missing.md "The Guide"` → `docs/missing.md`
 * `docs/missing.md 'The Guide'` → `docs/missing.md`
 * Titles are only recognised when quoted, per the CommonMark link title grammar.
 */
function stripLinkTitle(raw: string): string {
  const trimmed = raw.trim();
  const angleMatch = /^<([^>]+)>(?:\s+(?:"[^"]*"|'[^']*'))?\s*$/.exec(trimmed);
  if (angleMatch) return angleMatch[1]!;
  const titleMatch = /^(\S+)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(trimmed);
  return titleMatch ? titleMatch[1]! : trimmed;
}

/**
 * BUG-009 / BUG-012: Placeholder / example filenames and template paths.
 *
 * Skipped cases:
 *   - Common placeholder stems: foo.ts, bar.go, example.py, sample.md
 *   - ComponentName-style templates: ComponentName.tsx, MyComponent.tsx
 *   - Angle-bracket templates: src/features/<domain>/slice.ts
 *   - Numeric-suffix patterns: file1.ts, file2.go
 */
const PLACEHOLDER_STEM_RE = /^(foo|bar|baz|qux|quux|example|sample|placeholder|stub|demo|test|your[-_]?file|my[-_]?file|filename|file[-_]?name)(\.\w+)?$/i;

/**
 * BUG-C2: Generic bare filenames that commonly appear as naming-convention examples
 * in instruction files (e.g. "name your files like `tokens.json`") rather than as
 * references to specific existing files. Only suppressed when the reference has NO
 * directory prefix — `src/tokens.json` is specific enough to check.
 */
const GENERIC_BARE_FILENAMES = new Set(GENERIC_BARE_FILENAMES_TABLE.entries);

/**
 * BUG-012: Component/entity name templates used in naming-convention examples.
 * Matches PascalCase names that are clearly "fill in the blank" placeholders.
 */
// Allow multiple extension segments so ComponentName.test.tsx is also caught
const COMPONENT_TEMPLATE_RE = /^(ComponentName|MyComponent|YourComponent|WidgetName|FeatureName|ModuleName|ServiceName|ModelName|EntityName|ResourceName|DomainName|ControllerName|ScreenName|PageName)(?:\.\w+)*$/i;

function isPlaceholderRef(ref: string): boolean {
  // BUG-012: Angle-bracket template placeholders: src/features/<domain>/slice.ts
  if (/<[A-Za-z][A-Za-z0-9_-]*>/.test(ref)) return true;

  // BUG-009: Curly-brace template variables: public/locales/{locale}/{namespace}.json
  // These are pattern descriptions, not real file paths.
  if (/\{[A-Za-z][A-Za-z0-9_-]*\}/.test(ref)) return true;

  // pcic-mh72: Brace alternation names several files at once, like a glob:
  // `translations/{de,en,ru}.json`. It is a pattern, not a single path.
  if (isBraceAlternation(ref)) return true;

  // BUG-006 (eval): Ellipsis segments ("...") are glob placeholders, not real path components.
  // e.g. "src/test/java/.../unit/" is a structural description, not a literal path.
  if (ref.split('/').includes('...')) return true;

  // `changelogs/0.MINOR.x.md`, `notes/YYYY-MM-DD.md`, `./my_project/pyproject.toml`.
  if (hasTemplateSegment(stripFragment(ref))) return true;

  const base = path.basename(stripFragment(ref));
  // "Real" directory means a path segment beyond a bare `./` or `.\` prefix.
  // `./sample.md` → dir = '.' → no real directory (still a bare ref)
  // `scripts/test.sh` → dir = 'scripts' → real directory
  const dir = path.dirname(stripFragment(ref));
  const hasRealDirectory = dir !== '.' && dir !== '' && dir !== '.\\' && dir !== './';

  // Common generic placeholder stems — only suppress when there is no real directory prefix.
  // A path like `scripts/test.sh` is a real reference even though "test" is a generic stem;
  // a bare `test.sh` or `./test.sh` is almost certainly a naming-convention example.
  if (!hasRealDirectory && PLACEHOLDER_STEM_RE.test(base)) return true;

  // BUG-012: PascalCase component/entity name templates
  if (COMPONENT_TEMPLATE_RE.test(base)) return true;
  const hasDirectoryComponent = hasRealDirectory;
  if (!hasDirectoryComponent && GENERIC_BARE_FILENAMES.has(base.toLowerCase())) return true;

  // BUG-005 (eval): Filenames whose stem literally contains a naming-convention term
  // (camelCase, PascalCase, kebab-case, snake_case) are almost certainly illustrative
  // examples in a naming-convention section, not references to real project files.
  // e.g. "useCamelCase.ts", "camelCase.types.ts", "my-kebab-case-component.tsx"
  if (/camelCase|CamelCase|PascalCase|pascalCase|kebab[-_]?[Cc]ase|snake_?[Cc]ase/.test(base)) return true;

  return false;
}

/**
 * BUG-008: Commonly gitignored credential and environment config files, plus
 * known tool output directories whose contents are never committed.
 *
 * These files/paths are intentionally absent from the repo. Flagging them as
 * dead references is a false positive; instruction files legitimately reference
 * them as "where to put your credentials / local config / tool output".
 *
 * Matched against the full ref path (not just basename) so that
 * `config/secrets.py` and `secrets.py` are both caught.
 */
const GITIGNORED_CREDENTIAL_PATTERNS: RegExp[] = GITIGNORED_CREDENTIAL_PATHS_TABLE.entries.map(compileTablePattern);

function isGitignored(ref: string): boolean {
  const normalised = ref.replace(/\\/g, '/');
  return GITIGNORED_CREDENTIAL_PATTERNS.some((re) => re.test(normalised));
}

/**
 * pcic-2b6.12: Paths rooted in the reader's home or profile directory —
 * `~/.config/x/settings.json`, `$HOME/.claude/settings.json`,
 * `%USERPROFILE%\.claude.json`. They live outside the repository by definition,
 * so their absence from the checkout says nothing about the reference.
 */
const HOME_ROOTED_RE =
  /^(?:~(?:[/\\]|$)|\$\{?(?:HOME|USERPROFILE|XDG_CONFIG_HOME|XDG_DATA_HOME)\}?(?:[/\\]|$)|\$env:(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA)(?:[/\\]|$)|%(?:USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA)%(?:[/\\]|$))/i;

/**
 * #345: Paths that start with something the shell or OS fills in at run time: a variable
 * (`$RUN/session.log`, `${OUT}/x.json`, `$env:TEMP\x.log`, `%TEMP%\x.log`), a positional or special
 * parameter (`$1/x.txt`), a command substitution (`$(mktemp -d)/x.log`) or another user's home
 * (`~alice/x.md`). Where they point is decided when the command runs, not by the checkout. Only a
 * LEADING expansion counts: `docs/$weird.md` is a literal repo path and is still checked.
 */
const RUNTIME_ROOTED_RE =
  /^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$[0-9@*#?!$-]|\$\{[^{}]{1,80}\}|\$\([^()]{1,200}\)|\$env:[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|~[A-Za-z_][A-Za-z0-9_.-]*)(?:[/\\]|$)/;

/** A path rooted in the reader's home directory or in a run-time expansion: not a file of this checkout. */
export function isRuntimeRooted(ref: string): boolean {
  const r = ref.trim();
  return HOME_ROOTED_RE.test(r) || RUNTIME_ROOTED_RE.test(r);
}

function hasCheckableExtension(ref: string): boolean {
  const ext = path.extname(ref.split('#')[0] ?? '').toLowerCase();
  return CHECKABLE_EXTENSIONS.has(ext);
}

/**
 * pcic-2b6.8: a markdown link target naming a directory or an extension-less
 * file (`./src/api/`, `docs/`, `LICENSE`). Site-absolute (`/pricing`) and
 * scheme-qualified targets, and anything with characters a repo path would not
 * carry, are left alone.
 */
function isExtensionlessPathRef(ref: string): boolean {
  if (!ref || /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('/')) return false;
  if (/[\s*?$%<>{}|"'`~\\]/.test(ref)) return false;
  if (!/[A-Za-z]/.test(ref)) return false; // `./`, `../`, `..`
  // Path-shaped only: a separator or a leading dot (`./x`, `.github`). A bare
  // word (`[WARNING]: Never …`, `[x](payload)`) is too ambiguous to judge.
  if (!ref.includes('/') && !ref.startsWith('.')) return false;
  const last = withoutTrailing(ref, '/').split('/').pop() ?? '';
  return ref.endsWith('/') || path.extname(last) === '';
}

/** Strip query strings and anchor fragments from a path reference. */
function stripFragment(ref: string): string {
  return ref.split('#')[0].split('?')[0].trim();
}

/**
 * BUG-C1: Source-code file extensions. When a path has one of these extensions
 * and its parent directory exists (but the file itself doesn't), the reference
 * is likely architecture documentation — reduce confidence accordingly.
 */
const SOURCE_CODE_EXTENSIONS = new Set([
  '.go', '.cs', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rs', '.sh', '.java', '.kt', '.swift',
]);

/**
 * BUG-002 / pcic-2b6.8: Compiled/native source extensions that, as backtick
 * inline spans (NOT markdown links or @-refs), are often architecture
 * documentation — `internal/client/errors.go`, `PlayerController.cs` — or
 * examples from some other project. They are no longer skipped outright: a
 * missing one is reported (at reduced confidence) only when its first path
 * segment exists in this repository, i.e. it names a real part of THIS tree.
 *
 * NOTE: .sh, .py, .js are intentionally excluded — shell/Python/JS scripts are often
 * legitimately referenced by name in instruction files (e.g. `scripts/setup-dev.sh`)
 * and are checked like any other file.
 */
const BACKTICK_SKIP_SOURCE_EXTENSIONS = new Set([
  '.go', '.rs', '.cs', '.java', '.kt', '.swift',
  '.ts', '.tsx',  // TypeScript source — not config/test scripts
]);

/**
 * Backtick source paths are usually architecture descriptions, but explicit
 * legacy/old/deprecated/archive examples are often stale file references that
 * should be checked.
 */
const STALE_SOURCE_REF_RE = /(?:^|[/\\])(?:legacy|old|deprecated|archive|archived)(?:[/\\]|[-_.])/i;

/**
 * File types whose backtick-enclosed compiled/native source paths and
 * directory paths get the first-segment rule above. All instruction file types
 * are included because architecture descriptions appear in all of them.
 *
 * BUG-002: Expanded from readme-only to all instruction file types.
 */
export const SKIP_SOURCE_BACKTICK_FILE_TYPES = new Set([
  'readme', 'claude', 'agents', 'cursor', 'windsurf', 'copilot', 'gemini', 'cline', 'kiro', 'roo', 'amazonq', 'junie', 'persona',
  'docs', 'prompt', 'command', 'unknown',
]);

/**
 * pcic-mh72: how many missing levels a code-span path may have below a first
 * segment that is the only part of it present in this repository. Deeper than
 * this, the first segment alone does not show the path belongs to this tree.
 */
const MAX_UNANCHORED_DEPTH = 2;

/** Minimum confidence to emit a dead-reference issue. Below this the signal is too noisy. */
const MIN_CONFIDENCE = 0.45;

function issueId(normRef: string): string {
  const key = `dead-ref:${normRef}`;
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `dead-ref-${hash}`;
}

// ── Line-number tracking ────────────────────────────────────────────────────

/** Offsets (into `content`) at which each line starts. `lineOffsets[i]` is line `i + 1`. */
function buildLineOffsets(content: string): number[] {
  const offsets = [0];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') offsets.push(i + 1);
  }
  return offsets;
}

/** 1-indexed line number containing the given character offset. */
function lineForOffset(lineOffsets: number[], offset: number): number {
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineOffsets[mid]! <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/**
 * BUG-002 (eval): Extract implied documentation paths from fenced code blocks inside
 * Repository Layout sections. Handles listings where a parent directory line
 * ("docs/") is followed by indented child file entries ("  runbook.md").
 *
 * Only extracts .md files — source code file references in layout blocks are
 * intentionally skipped to avoid false positives in test/instruction-only repos
 * where no source files are present on disk.
 *
 * Called only when the file is known to have a layout section heading.
 */
const CODE_BLOCK_LAYOUT_EXT_RE = /\.(?:md|png|jpg|jpeg|gif|svg|webp|pdf)$/i;

type LayoutEntry = {
  entry: string;
  indent: number;
  hasConnector: boolean;
};

function parseLayoutEntry(rawLine: string): LayoutEntry | null {
  const withoutComment = withoutHashComment(rawLine, 'any space');
  const verticalPrefix = withoutComment.match(/^[ \t│|]*/)?.[0] ?? '';
  const indent = verticalPrefix.replace(/[│|]/g, '    ').length;
  const trimmed = withoutComment.trim();
  if (!trimmed) return null;

  const afterConnector = layoutConnectorEntry(trimmed);
  const entry = (afterConnector ?? trimmed).trim();
  if (!entry) return null;
  if (afterConnector === undefined && /\s/.test(entry)) return null;

  return {
    entry,
    indent,
    hasConnector: afterConnector !== undefined,
  };
}

function collectLayoutEntryPaths(
  lines: string[],
  lineOffsets: number[],
  startOffset: number,
): Array<{ ref: string; evidence: string; line: number }> {
  const results: Array<{ ref: string; evidence: string; line: number }> = [];
  const stack: Array<{ indent: number; path: string; plain: boolean }> = [];
  let lineOffset = startOffset;

  for (const rawLine of lines) {
    const thisLineOffset = lineOffset;
    lineOffset += rawLine.length + 1;

    const parsed = parseLayoutEntry(rawLine);
    if (!parsed) continue;

    const entry = parsed.entry;
    const isDir = /\/$/.test(entry);
    if (isDir) {
      const parent = [...stack].reverse().find(
        (item) => item.indent < parsed.indent || (item.indent === parsed.indent && item.plain),
      );
      const dirPath = `${parent?.path ?? ''}${entry}`;
      while (stack.length > 0 && stack[stack.length - 1]!.indent >= parsed.indent) {
        stack.pop();
      }
      stack.push({ indent: parsed.indent, path: dirPath, plain: !parsed.hasConnector });
      continue;
    }

    if (!CODE_BLOCK_LAYOUT_EXT_RE.test(entry)) continue;
    const parent = [...stack].reverse().find(
      (item) => item.indent < parsed.indent || (item.indent === parsed.indent && item.plain),
    );
    const ref = /[/\\]/.test(entry) ? entry : `${parent?.path ?? ''}${entry}`;
    results.push({
      ref,
      evidence: rawLine.trim(),
      line: lineForOffset(lineOffsets, thisLineOffset),
    });
  }

  return results;
}

function extractCodeBlockLayoutPaths(
  content: string,
  lineOffsets: number[],
): Array<{ ref: string; evidence: string; line: number }> {
  const results: Array<{ ref: string; evidence: string; line: number }> = [];

  // Closed blocks only — the same requirement the previous ``` -only regex
  // enforced by needing a closing fence to match at all. Going through the
  // shared scanner is what gives this check ~~~ fences and indented fences,
  // which the regex silently skipped.
  for (const block of fencedBlocks(content)) {
    if (!block.closed) continue;
    const startOffset = lineOffsets[block.contentStartLine - 1] ?? content.length;
    for (const entry of collectLayoutEntryPaths(block.lines, lineOffsets, startOffset)) results.push(entry);
  }

  return results;
}

function extractLayoutTreePaths(
  content: string,
  lineOffsets: number[],
): Array<{ ref: string; evidence: string; line: number }> {
  return collectLayoutEntryPaths(content.split('\n'), lineOffsets, 0);
}

/** #387: fence info strings that mark the block as a sample Markdown document. */
const MARKDOWN_FENCE_LANGS: ReadonlySet<string> = new Set(['markdown', 'md', 'mdx']);

export function collectRefs(
  content: string,
  opts: { skipSourceBackticks?: boolean; importFile?: boolean } = {},
): CollectedRef[] {
  const found: CollectedRef[] = [];
  const lineOffsets = buildLineOffsets(content);
  const fenceLines = scanFencedLines(content);
  const indentedLines = indentedCodeLines(content);
  const commentRanges = htmlCommentRanges(content);
  // `handlers[type](payload)` in a code fence or `a[i](b)` in a code span has
  // the shape of a link without being one. Checkable-extension targets keep
  // their historical behavior; the extension-less check only reads real prose.
  // Backticks before each offset, so a code-span check is a subtraction, not a re-read of the line
  // (pcic-1ik0.25: quadratic on one long line of links).
  let backticks: Int32Array | undefined;
  const backticksBefore = (offset: number): number => {
    if (!backticks) {
      backticks = new Int32Array(content.length + 1);
      for (let i = 0; i < content.length; i++) backticks[i + 1] = backticks[i]! + (content[i] === '`' ? 1 : 0);
    }
    return backticks[offset]!;
  };
  const inCode = (index: number): boolean => {
    const line = lineForOffset(lineOffsets, index);
    if (fenceLines[line - 1]?.inFence) return true;
    return (backticksBefore(index) - backticksBefore(lineOffsets[line - 1] ?? 0)) % 2 === 1;
  };
  /** #387: the code span closing at `end` holds nothing but one `[label](target)`. */
  const isBareLinkSpan = (end: number): boolean => {
    const open = content.lastIndexOf('`', end - 1);
    return open !== -1 && /^\[[^\]`\n]*\]\([^)`\s]+\)$/.test(content.slice(open + 1, end));
  };
  const pushLink = (ref: string, evidence: string, index: number, linkRaw?: string, linkEnd?: number): void => {
    if (!ref || isExternalRef(ref)) return;
    const line = lineForOffset(lineOffsets, index);
    // pcic-oonz: a link written inside a fence or a code span is sample text.
    // It is still CHECKED (a stale example is worth reporting), but the
    // mechanical fix must leave it alone. So is a link on an indented code
    // line or inside an HTML comment (pcic-1ik0.4 review): sample-text.ts.
    const fence = fenceLines[line - 1];
    const inCodeContext =
      fence?.inFence === true ||
      inCode(index) ||
      indentedLines[line - 1] === true ||
      inRanges(commentRanges, index);
    // #387: link SYNTAX shown as an example of Markdown, in a ```markdown fence or
    // as a code span holding nothing but `[label](./x.md)`, belongs to the page
    // it is an example of. A lone page name behind one `./` or `../` is relative
    // to that page, whose directory the instruction file does not say, so it
    // cannot be judged from here. A target that spells out directories
    // (`./docs/runbook.md`, `../../x.md`, `docs/guide.md`) names this
    // repository's layout and is still checked (pcic-oonz), as is a link in any
    // other fence or inside a longer code span.
    if (
      /^\.\.?\/[^/\\]+$/.test(ref) &&
      (fence?.inFence === true
        ? MARKDOWN_FENCE_LANGS.has(fence.lang)
        : linkEnd !== undefined && content[linkEnd] === '`' && inCode(index) && isBareLinkSpan(linkEnd))
    ) {
      return;
    }
    if (hasCheckableExtension(ref)) found.push({ ref, evidence, line, kind: 'file', linkRaw, inCodeContext });
    else if (isExtensionlessPathRef(ref) && !inCode(index)) {
      found.push({ ref, evidence, line, kind: 'linkPath', linkRaw, inCodeContext });
    }
  };

  // Markdown links: [label](target) or [label](target "Title")
  let m: RegExpExecArray | null;
  for (const link of markdownLinks(content)) {
    if (link.index >= 2 && content[link.index - 2] === '[' && content[link.index - 1] === '!') continue;
    const raw = link.target;
    pushLink(stripFragment(stripLinkTitle(raw)), `[...](${raw})`, link.index, raw, link.index + link.text.length);
  }

  for (const link of nestedMarkdownLinks(content)) {
    const labelPart = link.text.slice(0, link.text.lastIndexOf(']('));
    if (!labelPart.includes('](')) continue;
    const raw = link.target;
    // pcic-1ik0.7: this pattern can start at an EARLIER link and run, through
    // that link's own `](…)` and any prose between, to the last link in the
    // file. `m.index` is then the first link's position while `raw` is the last
    // link's target, which put the finding on the wrong line and starved the
    // moved-link recipe of the `](target)` it looks for. The captured target
    // belongs to the final `](`, so that is where the reference lives.
    pushLink(
      stripFragment(stripLinkTitle(raw)),
      `[...](${raw})`,
      link.index + link.text.lastIndexOf(']('),
      raw,
      link.index + link.text.length,
    );
  }

  // Reference-style link definitions: [ref]: docs/missing.md "Title"
  for (const def of linkReferenceDefinitions(content)) {
    const raw = def.target;
    // `[^1]: Footnote text` is a footnote, not a link definition.
    if (/^[ \t]*\[\^/.test(def.text)) continue;
    pushLink(stripFragment(raw), def.text.trim(), def.index);
  }

  // Live `@path` import lines of a file whose tool loads imports are imports,
  // not mentions: checked from the file's own directory (#204). Any other `@`
  // text goes through the @-file pattern below.
  const importLineNumbers = new Set<number>();
  if (opts.importFile) {
    for (const { line, target } of liveImportLines(content)) {
      importLineNumbers.add(line);
      // `@README`, `@types/node` and `@octocat` are mentions or package names, not paths: like the
      // @-file pattern, only a target ending in a file extension is checked (`@types/node` is a package).
      if (target && /\.[A-Za-z0-9]+$/.test(target) && !isExternalRef(target)) {
        found.push({ ref: target, evidence: `@${target}`, line, kind: 'file', importLine: true });
      }
    }
  }

  // @-file refs
  const atRe = new RegExp(AT_FILE_RE.source, AT_FILE_RE.flags);
  while ((m = atRe.exec(content)) !== null) {
    const ref = m[1] ?? '';
    if (importLineNumbers.has(lineForOffset(lineOffsets, m.index))) continue;
    if (ref && !isExternalRef(ref)) {
      found.push({ ref, evidence: `@${ref}`, line: lineForOffset(lineOffsets, m.index), kind: 'file', atRef: true });
    }
  }

  // Backtick file paths: `scripts/setup-dev.sh`, `Assets/Scripts/Foo.cs`
  // No spaces = file path not a command; must have a recognisable extension.
  // Skip glob patterns (contain * or ?) — those are pattern documentation, not file refs.
  // BUG-002 / pcic-2b6.8: In all instruction file types (CLAUDE.md, AGENTS.md, .cursorrules,
  // copilot, etc.) backtick-quoted compiled/native source files are often architecture
  // descriptions or examples from another project, so they are checked under the
  // first-segment rule (`rootedSource`). Shell (.sh), Python (.py), and JS files are
  // checked like any other file because they are usually real script refs.
  const btRe = new RegExp(BACKTICK_PATH_RE.source, BACKTICK_PATH_RE.flags);
  // Link labels per line, read once however many code spans the line holds.
  const labelsByLine = new Map<number, ReturnType<typeof linkLabels>>();
  let sentenceSpans: ReturnType<typeof sentencePathSpans> | undefined;
  while ((m = btRe.exec(content)) !== null) {
    // #204: `@AGENTS.md` in a code span is the import syntax written down; the
    // file it names is what exists or not, so the leading `@` is not part of it.
    const written = m[1] ?? '';
    const ref = written.startsWith('@') ? written.slice(1) : written;
    // `[`x.py`](https://…)`: the link target is the reference, and the link pass judges it.
    const spanLine = lineForOffset(lineOffsets, m.index);
    const spanLineStart = lineOffsets[spanLine - 1] ?? 0;
    let labels = labelsByLine.get(spanLine);
    if (labels === undefined) {
      const spanLineText = content.slice(spanLineStart, lineOffsets[spanLine] ?? content.length);
      labels = linkLabels(spanLineText);
      labelsByLine.set(spanLine, labels);
    }
    if (isLinkLabelWithTarget('', m.index - spanLineStart, labels)) continue;
    if (ref && !isExternalRef(ref) && !ref.includes('*') && !ref.includes('?') && !RUNTIME_ENV_ACCESSOR_RE.test(ref)) {
      const ext = path.extname(ref).toLowerCase();
      const rooted =
        opts.skipSourceBackticks && BACKTICK_SKIP_SOURCE_EXTENSIONS.has(ext) && !STALE_SOURCE_REF_RE.test(ref);
      const bare = !/[\\/]/.test(ref);
      if (bare) sentenceSpans ??= sentencePathSpans(content, lineOffsets, fenceLines.map((l) => l.inFence));
      const sentencePaths = bare ? sentenceSpans!(m.index, spanLine) : [];
      found.push({
        ref,
        evidence: `\`${written}\``,
        line: lineForOffset(lineOffsets, m.index),
        kind: rooted ? 'rootedSource' : 'file',
        codeSpan: true,
        ...(sentencePaths.length > 0 ? { sentencePaths } : {}),
      });
    }
  }

  // pcic-2b6.8: backtick directory / extension-less paths: `src/payments/`, `apps/admin`.
  const btDirRe = new RegExp(BACKTICK_DIR_RE.source, BACKTICK_DIR_RE.flags);
  // One answer per line, not per code span on it (pcic-1ik0.25).
  const nonPathLines = new Map<number, boolean>();
  while ((m = btDirRe.exec(content)) !== null) {
    const ref = m[1] ?? '';
    const last = withoutTrailing(ref, '/').split('/').pop() ?? '';
    if (!ref.endsWith('/') && path.extname(last) !== '') continue; // a file: BACKTICK_PATH_RE's job
    // Slash-shaped names that are not paths: git branches, HTTP routes, URLs.
    const lineNo = lineForOffset(lineOffsets, m.index);
    let nonPath = nonPathLines.get(lineNo);
    if (nonPath === undefined) {
      nonPath = NON_PATH_CONTEXT_RE.test(content.slice(lineOffsets[lineNo - 1] ?? 0, lineOffsets[lineNo] ?? content.length));
      nonPathLines.set(lineNo, nonPath);
    }
    if (nonPath) continue;
    found.push({ ref, evidence: `\`${ref}\``, line: lineForOffset(lineOffsets, m.index), kind: 'rootedPath' });
  }

  // BUG-004: Bare paths in Repository Layout / Project Structure sections.
  // These appear as bullet list items or ASCII tree lines without backticks.
  if (LAYOUT_SECTION_HEADING_RE.test(content)) {
    const bulletRe = new RegExp(BULLET_PATH_RE.source, BULLET_PATH_RE.flags);
    while ((m = bulletRe.exec(content)) !== null) {
      const ref = m[1] ?? '';
      if (ref && !isExternalRef(ref)) {
        found.push({ ref, evidence: m[0].trim(), line: lineForOffset(lineOffsets, m.index), kind: 'file' });
      }
    }

    for (const item of extractLayoutTreePaths(content, lineOffsets)) {
      found.push({ ...item, kind: 'file' });
    }

    // BUG-002 (eval): Fenced code blocks in layout sections may list documentation
    // files as indented children under a parent directory line ("docs/\n  runbook.md").
    for (const item of extractCodeBlockLayoutPaths(content, lineOffsets)) {
      found.push({ ...item, kind: 'file' });
    }
  }

  // BUG-D1: Drop only the reference the line instructs the reader to CREATE
  // (a template for their repo), not every ref that happens to share the line.
  const contentLines = content.split('\n');
  // Bare names a line lists under a templated directory ("Artifacts in
  // `runs/<run-name>/`: `run.json`") are per-run output; the same bare name
  // elsewhere in the file ("check `run.json`") is that output too.
  const templatedOutputs = new Set<string>();
  for (const lineText of contentLines) {
    for (const name of namesUnderTemplatedDir(lineText)) templatedOutputs.add(name);
  }
  // One reading per line, not per reference on it (pcic-1ik0.25).
  const creationTargets = new Map<number, string | undefined>();
  // "The `a.toml`, `b.toml`, or `.b.toml` file": each bare code-span name in the
  // list carries the others, judged together at resolution.
  // Keyed by name, so a line of many lists is one lookup per reference.
  const alternativesByLine = new Map<number, Map<string, string[]>>();
  for (const item of found) {
    if (!item.codeSpan || /[\\/]/.test(item.ref)) continue;
    let byName = alternativesByLine.get(item.line);
    if (byName === undefined) {
      byName = new Map();
      for (const group of alternativeFileNames(contentLines[item.line - 1] ?? '')) {
        for (const name of group) if (!byName.has(name)) byName.set(name, group);
      }
      alternativesByLine.set(item.line, byName);
    }
    const group = byName.get(item.ref);
    // Only a name whose hidden-file twin is in the same list (`.x.toml` beside
    // `x.toml`): a list of config names for one tool, not of separate files.
    if (group && hasDotTwin(item.ref, group)) item.alternatives = group.filter((name) => name !== item.ref);
  }
  // #378: "the repo has no `CLAUDE.md`" says the file is absent; read once per line.
  const absentByLine = new Map<number, string[]>();
  // #387: per occurrence, never file-wide: the same name cited elsewhere is still checked.
  const inFenceByLine = fenceLines.map((l) => l.inFence);
  const denyEntries = denyListEntries(contentLines, inFenceByLine);
  const recognisedNames = recognisedNameListEntries(contentLines, inFenceByLine);
  return found.filter(({ ref, line, codeSpan }) => {
    if (templatedOutputs.has(ref)) return false;
    // A file under a "Do Not Modify" / "Out of scope" heading is one to leave
    // alone; when it is absent, no agent is sent to look for it.
    if (codeSpan && denyEntries.has(`${line}:${ref}`)) return false;
    // A bare list of tool instruction-file names says which files a tool reads.
    if (codeSpan && recognisedNames.has(`${line}:${ref.replace(/^\.\//, '')}`)) return false;
    if (codeSpan) {
      let absent = absentByLine.get(line);
      if (absent === undefined) {
        absent = statedAbsentNames(contentLines[line - 1] ?? '');
        absentByLine.set(line, absent);
      }
      if (absent.includes(ref.replace(/^\.\//, ''))) return false;
    }
    if (!creationTargets.has(line)) {
      const lineText = contentLines[line - 1] ?? '';
      // "add a file named\n  `X.md` to the change": a wrapped paragraph puts the
      // name on the line after the verb, so the previous line is read with it.
      // Only a true continuation counts: the previous line stops on the connector
      // ("named", "called", "at"…) and this line opens with the code span.
      const prev = contentLines[line - 2] ?? '';
      const wrapped =
        /\b(?:named|called|at|as|in|to|like)\s*$/i.test(prev) && /^\s*`/.test(lineText)
          ? `${prev.trimEnd()} ${lineText.trimStart()}`
          : undefined;
      creationTargets.set(
        line,
        creationTarget(lineText) ??
          imperativeCreationTarget(lineText) ??
          // "Remove `DRAFT.md` before opening the PR": the file is meant to be gone.
          imperativeRemovalTarget(lineText) ??
          (wrapped ? creationTarget(wrapped) : undefined),
      );
    }
    const created = creationTargets.get(line);
    if (created === undefined) return true;
    const target = normalizeRefPath(created);
    if (!target) return true;
    const refNorm = normalizeRefPath(ref);
    // Suppress the ref that IS the creation target (allow basename-level match so
    // a `path/to/x.yml` ref matches a captured `x.yml` and vice-versa).
    const isTarget =
      refNorm === target ||
      refNorm.endsWith(`/${target}`) ||
      target.endsWith(`/${refNorm}`);
    return !isTarget;
  });
}

/**
 * The inline `file://` links of `content` that a recipe may rewrite: none in a fence, a code
 * span, an indented code block or an HTML comment, as for the moved-link recipe. A deeply
 * indented line under a list item is text here, not code: these links are often in nested lists.
 */
function fileUrlLinks(content: string): InlineLink[] {
  if (!/\]\(file:\/\//i.test(content)) return [];
  const lineOffsets = buildLineOffsets(content);
  const lines = content.split(/\r?\n/);
  const fenceLines = scanFencedLines(content);
  const codeLines = new Set<number>();
  for (const { kind, startLine, endLine } of sentenceLayer(content).blocks) {
    if (kind === 'code') for (let n = startLine; n <= endLine; n++) codeLines.add(n);
  }
  const commentRanges = htmlCommentRanges(content);
  const links: InlineLink[] = [];
  let spanLine = 0;
  let spanAt = 0;
  let inSpan = false;
  for (const { index, text, target } of markdownLinks(content)) {
    // Where the target is: a label can start on an earlier line.
    const line = lineForOffset(lineOffsets, index + text.length - target.length - 1);
    const openLine = lineForOffset(lineOffsets, index);
    if (openLine !== spanLine) {
      spanLine = openLine;
      spanAt = lineOffsets[openLine - 1] ?? 0;
      inSpan = false;
    }
    for (; spanAt < index; spanAt++) if (content[spanAt] === '`') inSpan = !inSpan;
    if (!/^file:\/\//i.test(target) || inSpan) continue;
    if (fenceLines[line - 1]?.inFence || codeLines.has(line) || inRanges(commentRanges, index)) continue;
    links.push({ line, lineText: lines[line - 1] ?? '', label: text.slice(1, text.length - target.length - 3), linkRaw: target });
  }
  return links;
}

/** The finding for one file's repairable `file://` links: one id per file, so one fix covers them all. */
function fileUrlFinding(file: InstructionFile, { edits, links }: FileUrlRepair, root: string): PromptCiIssue {
  const rel = path.relative(root, file.path).split(path.sep).join('/');
  const many = links.length > 1;
  const shown = edits.slice(0, 5).map((e) => `\`${e.find}\` -> \`${e.replace}\``);
  const rest = edits.length - shown.length;
  return {
    id: issueId(`(file-url-links) ${rel}`),
    severity: 'warning',
    category: 'structure',
    title: `Broken file:// link${many ? 's' : ''}`,
    summary:
      `${many ? `${links.length} links in this instruction file use` : 'A link in this instruction file uses'} a file:// address, ` +
      `which is a location on one computer and may not open anywhere else. The repository holds what ${many ? 'each of them names' : 'it names'}.`,
    filePaths: [file.path],
    locations: [...new Set(edits.map((e) => e.line))].map((startLine) => ({ filePath: file.path, startLine })),
    evidence: [...new Set(links.map((l) => `Reference: [...](${l.linkRaw})`))],
    recommendation: `Write ${many ? 'the links' : 'the link'} relative to the instruction file, so ${many ? 'they open' : 'it opens'} in every checkout.`,
    fixRecipe: `Make the link${many ? 's' : ''} relative: ${shown.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}.`,
    autoApplySafe: true,
    fixEdits: edits,
    confidence: 0.85,
    // Unscored with the rest of the check (#395).
    tags: [UNSCORED_TAG],
  };
}

// ── Resolution ───────────────────────────────────────────────────────────────

/** Path segments of a reference, without `.` / empty segments. */
function segmentsOf(ref: string): string[] {
  return stripFragment(ref).replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
}

function underOutputDir(ref: string): boolean {
  return segmentsOf(ref).some((s) => OUTPUT_DIRS.has(s.toLowerCase()));
}

/** Trees never searched for an abbreviated path (dependencies, VCS, worktrees, engine caches). */
export const SUFFIX_SEARCH_IGNORED_DIRS: ReadonlySet<string> = new Set([
  ...OUTPUT_DIRS, '.git', 'worktrees', '.worktrees', 'Library', 'Temp', 'Logs', 'vendor',
  '.venv', 'venv', '__pycache__', 'Pods', '.gradle', '.cache', '.idea',
]);
const SUFFIX_SEARCH_IGNORE = [...SUFFIX_SEARCH_IGNORED_DIRS].map((d) => `**/${d}/**`);

/**
 * Runs one repository walk. `complete` is false when any directory could not
 * be listed: what the walk did not find may still exist (pcic-xhzb).
 */
export function walk(tree: RepoTree, patterns: string[], onlyFiles: boolean): { entries: string[]; complete: boolean } {
  let complete = true;
  let entries: string[] = [];
  try {
    entries = fg.sync(patterns, {
      cwd: tree.root,
      dot: true,
      onlyFiles,
      followSymbolicLinks: false,
      // Errors are recorded by walkFs and the walk goes on past them.
      suppressErrors: true,
      ignore: SUFFIX_SEARCH_IGNORE,
      fs: tree.walkFs(() => { complete = false; }),
    });
  } catch (err) {
    tree.noteUnreadable('.', errorCode(err) ?? 'walk failed');
    complete = false;
  }
  return { entries, complete };
}

/**
 * True when the path exists somewhere below the repo root as a suffix — an
 * abbreviated reference such as `Scripts/Interfaces/` for Unity's
 * `Assets/Scripts/Interfaces/`, or a package-relative `src/lib/db.ts` in a
 * monorepo's root instructions. Such a path is imprecise, not stale.
 * `unknown` when it was not found but the walk could not list everything.
 */
function existsAsSuffix(
  tree: RepoTree,
  segments: string[],
  moduleStyle: boolean,
  cache: Map<string, boolean | 'unknown'>,
): boolean | 'unknown' {
  const rel = segments.join('/');
  const key = `${moduleStyle ? 'm' : 'x'}:${rel}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const escaped = fg.escapePath(rel);
  const patterns = [`**/${escaped}`];
  if (moduleStyle) patterns.push(`**/${escaped}.*`);
  const { entries, complete } = walk(tree, patterns, false);
  const found = entries.length > 0 ? true : complete ? false : 'unknown';
  cache.set(key, found);
  return found;
}

/**
 * #378: repo-relative directories ('' = root) holding a package manifest: a
 * package root that its own documentation writes paths relative to (npm/pnpm/yarn
 * workspaces, Python projects, Cargo crates, Go modules). Read from the
 * repository map (#411); trees the suffix search never enters are left out.
 */
export function buildManifestDirs(tree: RepoTree): Set<string> {
  const dirs = new Set<string>();
  for (const dir of dirsWith(repoMapOf(tree), PACKAGE_MANIFESTS)) {
    if (dir === '.') dirs.add('');
    else if (!dir.split('/').some((segment) => SUFFIX_SEARCH_IGNORED_DIRS.has(segment))) dirs.add(dir);
  }
  return dirs;
}

/** #436: `target` ends a committed path below a nested instruction file's own directory. */
function resolvesBelowFileDir(target: string, fileDir: string, ctx: JudgeContext): boolean {
  const fileRel = path.relative(ctx.tree.root, fileDir).split(path.sep).join('/');
  if (fileRel === '' || fileRel.startsWith('..')) return false;
  const segments = segmentsOf(target);
  if (segments.length < 2 || segments.includes('..') || segments.includes('.')) return false;
  const rel = `${fg.escapePath(fileRel)}/**/${fg.escapePath(segments.join('/'))}`;
  const key = `below:${rel}`;
  const cached = ctx.suffixCache.get(key);
  if (cached !== undefined) return cached === true;
  const { entries } = walk(ctx.tree, [rel], false);
  const found = entries.length > 0;
  ctx.suffixCache.set(key, found);
  return found;
}

/**
 * #378: whether a multi-segment code-span file path is written relative to the
 * instruction file's OWN package rather than to the file or the repository
 * root. The package is the nearest directory at or above the file with a
 * manifest (the root when there is none). The path resolves when the
 * repository commits `<base>/<path>`, `<base>` belongs to that same package
 * (no nested package lies between them), and `<base>` is:
 *
 *  - the instruction file's directory or one directory below it, or the
 *    package root or one directory below it (the import package of a flat
 *    layout): `plugins/loader.py` in `pkg/AGENTS.md` for
 *    `pkg/pkg/plugins/loader.py`;
 *  - the package's `src/` directory, or, for a package below the root, any
 *    directory inside it (namespace packages): `log/x.py` in
 *    `providers/es/AGENTS.md` for `providers/es/src/ns/es/log/x.py`;
 *  - the `src/` directory of a Python project the package's own
 *    pyproject.toml declares as a uv workspace member: `airflow/cli/parser.py`
 *    in the root AGENTS.md for `core/src/airflow/cli/parser.py`.
 *
 * #411: so is a path that exactly one package holds right at its root
 * (`scripts/x.mjs` for `apps/vscode/scripts/x.mjs`). A file deeper in a sibling
 * package, or one found only by searching the whole tree (`deploy.sh` under
 * `tools/ci/scripts/`), is not one of these: it is still reported, with its hint
 * when it is the only candidate. The WHOLE
 * written path must match, so `tests/x.py` is never resolved by
 * `tests/pax/x.py`. A copy under a fixture, test, example or vendor tree the
 * path does not name, or an ignored one, does not count. Read from the name
 * index: one walk per scan, not one per reference. A walk that could not list
 * everything only loses this leniency: the path as written was already looked
 * up directly, so the reference is judged as before rather than left unchecked.
 */
function resolvesAsPackagePath(ref: string, fileDir: string, ctx: JudgeContext): boolean {
  const raw = ref.replace(/\\/g, '/');
  if (raw.startsWith('./') || raw.startsWith('../')) return false;
  const segments = segmentsOf(raw);
  if (segments.length < 2 || segments.includes('..')) return false;
  const fileRel = path.relative(ctx.tree.root, fileDir).split(path.sep).join('/');
  if (fileRel.startsWith('..') || path.isAbsolute(fileRel)) return false;
  const written = segments.join('/');
  // Per written path, not per occurrence: a common name (`index.ts`) can carry many files.
  let hits = ctx.packagePathHits.get(written);
  if (hits === undefined) {
    hits = (ctx.nameIndex().paths.get(segments[segments.length - 1]!) ?? []).filter(
      (rel) => rel.endsWith(`/${written}`) && isCandidatePath(rel, raw, ctx, false),
    );
    ctx.packagePathHits.set(written, hits);
  }
  if (hits.length === 0) return false;
  const manifestDirs = ctx.manifestDirs();
  /** The nearest directory at or above `dir` holding a manifest; '' (the root) when none. */
  const packageOf = (dir: string): string => {
    for (let d = dir; d !== '' && d !== '.'; d = path.posix.dirname(d)) if (manifestDirs.has(d)) return d;
    return '';
  };
  const below = (dir: string, scope: string): boolean => scope === '' || dir === scope || dir.startsWith(`${scope}/`);
  const own = packageOf(fileRel);
  const ownSrc = own === '' ? 'src' : `${own}/src`;
  // #387: the instruction file's own package declares its import package
  // (`packages = ["src/pkg"]`): `lib/x.py` in the root CLAUDE.md for
  // `src/pkg/lib/x.py`. Only that package's declared directories count, never
  // a nested or sibling package's, and only when exactly one of them has the
  // whole written path.
  const declared = ctx.declaredSources(own);
  if (declared.dirs.size > 0 || declared.parents.size > 0) {
    const inDeclared = hits.filter((rel) => {
      const base = rel.slice(0, rel.length - written.length - 1);
      if (packageOf(base) !== own) return false;
      if (declared.dirs.has(base)) return true;
      // Below a declared source root, only a regular package (one with an
      // `__init__.py`) is a package that root ships.
      return (
        declared.parents.has(path.posix.dirname(base)) &&
        ctx.tree.lookup(path.join(ctx.tree.root, base, '__init__.py')).state === 'found'
      );
    });
    if (inDeclared.length === 1) return true;
  }
  for (const rel of hits) {
    const base = rel.slice(0, rel.length - written.length - 1);
    const pkg = packageOf(base);
    if (pkg === own) {
      const near = (scope: string): boolean => base === scope || path.posix.dirname(base) === scope;
      if (fileRel !== '' && near(fileRel)) return true;
      if (own !== '' && near(own)) return true;
      if (base === ownSrc || (own !== '' && below(base, ownSrc))) return true;
    } else if (below(pkg, own) && base === `${pkg}/src` && ctx.declaredMembers(own).has(pkg)) {
      return true;
    }
  }
  // #411: a path written relative to another package's root (`scripts/package-standalone.mjs`
  // for `apps/vscode/scripts/package-standalone.mjs`), when exactly one package holds it right
  // at its root: instructions about a package write paths from there. Two such packages, or
  // a copy deeper inside one, stay reported: only the author knows which was meant.
  // An incomplete walk may have missed a second holder: then this leniency is lost.
  return hits.length === 1 && ctx.nameIndex().complete && manifestDirs.has(hits[0]!.slice(0, hits[0]!.length - written.length - 1));
}

/**
 * #378: the Python projects a package's pyproject.toml declares as uv workspace
 * members (`[tool.uv.workspace] members = [...]`), as repo-relative directories
 * holding a manifest. A `*` matches one path segment. Read once per package.
 */
function readDeclaredMembers(tree: RepoTree, pkg: string, manifestDirs: ReadonlySet<string>): Set<string> {
  const members = new Set<string>();
  const read = tree.readText(path.join(tree.root, pkg, 'pyproject.toml'), { maxBytes: 1024 * 1024 });
  if (read.state !== 'found') return members;
  const section = /^\[tool\.uv\.workspace\][^\n]*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(read.content)?.[1] ?? '';
  const list = /^\s*members\s*=\s*\[([^\]]*)\]/m.exec(section)?.[1] ?? '';
  const globs = [...list.matchAll(/["']([^"'\n]+)["']/g)].map((m) => m[1]!.replace(/^\.\//, '').replace(/\/+$/, ''));
  const patterns = globs
    .filter((g) => g !== '.' && g !== '' && !g.includes('..'))
    .map((g) => {
      const full = pkg === '' ? g : `${pkg}/${g}`;
      return new RegExp(`^${full.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}$`);
    });
  if (patterns.length === 0) return members;
  for (const dir of manifestDirs) if (dir !== pkg && patterns.some((re) => re.test(dir))) members.add(dir);
  return members;
}

/**
 * #378: `@scope/name/rest` split at a workspace package named `@scope/name`:
 * that package's repo-relative directory and the rest of the path, or
 * `undefined` when no workspace package has that name or the rest climbs out.
 */
function workspacePackagePath(
  ref: string,
  packageDirs: ReadonlyMap<string, string>,
): { dir: string; rest: string } | undefined {
  const segments = segmentsOf(ref);
  if (segments.length < 3 || !segments[0]!.startsWith('@') || segments.includes('..')) return undefined;
  const dir = packageDirs.get(`${segments[0]}/${segments[1]}`);
  return dir === undefined ? undefined : { dir, rest: segments.slice(2).join('/') };
}

/**
 * pcic-mh72: every file name in the repository, mapped to the repo-relative
 * paths that carry it. Built from one walk (same ignore list as the suffix
 * search), only when a bare filename does not resolve directly, so a scan pays
 * for at most one walk however many bare names it checks. `complete` is false
 * when part of the tree could not be listed (pcic-xhzb).
 */
type NameIndex = { paths: Map<string, string[]>; complete: boolean };

function buildNameIndex(tree: RepoTree): NameIndex {
  const paths = new Map<string, string[]>();
  const { entries, complete } = walk(tree, ['**'], true);
  for (const rel of entries) {
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    const list = paths.get(name);
    if (list) list.push(rel);
    else paths.set(name, [rel]);
  }
  return { paths, complete };
}

/** Probe name used to ask the gitignore matcher whether a DIRECTORY is ignored. */
const DIR_PROBE = '__promptci_dir_probe__';

/** What one scan shares across every reference it judges. */
type JudgeContext = {
  tree: RepoTree;
  isIgnored: (repoRelativePath: string) => IgnoreVerdict;
  suffixCache: Map<string, boolean | 'unknown'>;
  nameIndex: () => NameIndex;
  /** pcic-1ik0.4: directory name -> repo-relative directories of that name (built from the name index). */
  dirIndex: () => Map<string, string[]>;
  /** #378: repo-relative directories holding a package manifest (built from the name index). */
  manifestDirs: () => Set<string>;
  /** #378: written path -> the candidate files that end with it (resolvesAsPackagePath). */
  packagePathHits: Map<string, string[]>;
  /** #378: the uv workspace members a package's pyproject.toml declares (read once per package). */
  declaredMembers: (pkg: string) => Set<string>;
  /** #387: the import-package directories a package's pyproject.toml declares (read once per package). */
  declaredSources: (pkg: string) => DeclaredSources;
};

/**
 * pcic-1ik0.4: every directory that holds at least one indexed file, keyed by
 * its own name. Derived from the file index, so it shares that walk's ignore
 * list and its completeness, and a directory with no committed file in it is
 * not a candidate (git tracks none).
 */
function buildDirIndex(index: NameIndex): Map<string, string[]> {
  const dirs = new Set<string>();
  for (const list of index.paths.values()) {
    for (const rel of list) {
      for (let at = rel.indexOf('/'); at !== -1; at = rel.indexOf('/', at + 1)) dirs.add(rel.slice(0, at));
    }
  }
  const byName = new Map<string, string[]>();
  for (const dir of [...dirs].sort()) {
    const name = dir.slice(dir.lastIndexOf('/') + 1);
    const list = byName.get(name);
    if (list) list.push(dir);
    else byName.set(name, [dir]);
  }
  return byName;
}

/**
 * #387: whether a directory a sentence names exists only after install or a
 * build: it has a `node_modules` segment, or it is written as a directory
 * (trailing `/`) that the repository's own ignore rules cover (read from the
 * instruction file's directory and from the root). A committed directory, a
 * file path, or one that climbs out of the tree, is not one.
 */
function isInstallTimeDir(dir: string, fileDir: string, ctx: JudgeContext): boolean {
  const segments = segmentsOf(dir);
  if (segments.includes('node_modules')) return true;
  if (!dir.endsWith('/') || segments.length === 0 || segments.includes('..') || isAbsoluteAnywhere(dir) || dir.startsWith('~')) return false;
  for (const base of new Set([fileDir, ctx.tree.root])) {
    const abs = path.resolve(base, ...segments);
    if (!isWithinRoot(ctx.tree.root, abs)) continue;
    const rel = path.relative(ctx.tree.root, abs).replace(/\\/g, '/');
    if (rel && ctx.isIgnored(`${rel}/${DIR_PROBE}`) === true) return true;
  }
  return false;
}

/**
 * #387: the import-package directories a package's own pyproject.toml declares,
 * repo-relative: `dirs` are packages named outright (hatch `packages =
 * ["src/pkg"]`, poetry `{ include = "pkg", from = "src" }`), `parents` are
 * directories whose child directories are the packages (setuptools
 * `package-dir = {"" = "src"}` or `packages.find` `where = ["src"]`). Read once
 * per package; empty when the manifest declares none.
 */
type DeclaredSources = { dirs: Set<string>; parents: Set<string> };

function readDeclaredSources(tree: RepoTree, pkg: string): DeclaredSources {
  const out: DeclaredSources = { dirs: new Set(), parents: new Set() };
  const read = tree.readText(path.join(tree.root, pkg, 'pyproject.toml'), { maxBytes: 1024 * 1024 });
  if (read.state !== 'found') return out;
  // Comments dropped line by line (a `#` outside a quoted string), so a quoted
  // path in a comment is never read as a declaration.
  const text = read.content
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      let quote = '';
      for (let i = 0; i < line.length; i++) {
        const c = line[i]!;
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '#') return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
  const sections = new Map<string, string>();
  // A table header: `[tool.x]` alone on its line, not an array element such as `["a"]`.
  const headerRe = /^\[([A-Za-z_][\w.\-" ]*)\][ \t]*$/gm;
  const headers = [...text.matchAll(headerRe)];
  headers.forEach((h, i) => {
    const start = h.index! + h[0].length;
    const end = i + 1 < headers.length ? headers[i + 1]!.index! : text.length;
    sections.set(h[1]!.trim(), text.slice(start, end));
  });
  const strings = (s: string): string[] => [...s.matchAll(/["']([^"'\n]*)["']/g)].map((m) => m[1]!);
  const arrayOf = (body: string | undefined, key: string): string | undefined =>
    body === undefined ? undefined : new RegExp(`^\\s*${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, 'm').exec(body)?.[1];
  const clean = (p: string): string | undefined => {
    const rel = p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (rel === '' || rel === '.' || rel.split('/').includes('..') || rel.startsWith('/')) return undefined;
    return pkg === '' ? rel : `${pkg}/${rel}`;
  };
  const addDir = (p: string): void => {
    const d = clean(p);
    if (d) out.dirs.add(d);
  };
  const addParent = (p: string): void => {
    const d = clean(p);
    if (d) out.parents.add(d);
  };
  // Hatch: `packages = ["src/pkg"]` under the wheel target or the build table.
  for (const name of ['tool.hatch.build.targets.wheel', 'tool.hatch.build']) {
    const list = arrayOf(sections.get(name), 'packages');
    if (list !== undefined) for (const p of strings(list)) addDir(p);
  }
  // Poetry: `packages = [{ include = "pkg", from = "src" }]`.
  const poetry = arrayOf(sections.get('tool.poetry'), 'packages');
  if (poetry !== undefined) {
    for (const entry of poetry.matchAll(/\{([^}]*)\}/g)) {
      const include = /\binclude\s*=\s*["']([^"'\n]+)["']/.exec(entry[1]!)?.[1];
      const from = /\bfrom\s*=\s*["']([^"'\n]+)["']/.exec(entry[1]!)?.[1];
      if (include && !/[*?[]/.test(include)) addDir(from ? `${from}/${include}` : include);
    }
  }
  // Setuptools: `packages.find` `where = ["src"]`, `package-dir = {"" = "src"}`.
  const where = arrayOf(sections.get('tool.setuptools.packages.find'), 'where');
  if (where !== undefined) for (const p of strings(where)) addParent(p);
  const inline = /^\s*package-dir\s*=\s*\{([^}]*)\}/m.exec(sections.get('tool.setuptools') ?? '')?.[1] ?? '';
  const table = sections.get('tool.setuptools.package-dir') ?? '';
  for (const body of [inline, table]) {
    const root = /(?:^|[,\s])["']{2}\s*=\s*["']([^"'\n]+)["']/.exec(body)?.[1];
    if (root !== undefined) addParent(root);
  }
  return out;
}

/**
 * Returned when part of the tree the verdict depends on could not be read: the
 * reference is neither resolved nor reported, and the scan says what it skipped.
 */
const UNJUDGED = 'unjudged';

/**
 * Confidence that `ref` is a dead reference; `null` when it resolves, is
 * expected to be absent (gitignored, generated output), lies outside the scan
 * root, or is not specific enough to judge; {@link UNJUDGED} when the answer
 * depends on a directory that could not be listed.
 */
/**
 * #411: whether the repository holds `ref` resolved from `dir`: inside the root, not
 * absolute, and found (a file, or for a path kind a file or directory). Never a leniency.
 */
/** #411: directory-context lookups per instruction file (each reads the text around one line). */
const MAX_CONTEXT_LOOKUPS_PER_FILE = 200;

function foundFrom(tree: RepoTree, dir: string, ref: string, kind: RefKind): boolean {
  const target = kind === 'rootedPath' || kind === 'linkPath' ? stripFragment(ref) : ref;
  if (target === '' || isAbsoluteAnywhere(target) || target.startsWith('~')) return false;
  const abs = path.resolve(dir, target.replace(/\\/g, '/'));
  if (!isWithinRoot(tree.root, abs)) return false;
  const found = tree.lookup(abs);
  return found.state === 'found' && (kind === 'file' ? !found.isDir : true);
}

/** #436: the path's parent, read from one of `bases`, is a file: `LMFit/lmmin.h/cpp`. */
function runsThroughFile(tree: RepoTree, bases: readonly string[], ref: string): boolean {
  // Trailing slashes are cut with a loop, not /\/+$/: that regex is quadratic on a run of "/".
  const whole = stripFragment(ref).replace(/\\/g, '/');
  let end = whole.length;
  while (end > 0 && whole.charCodeAt(end - 1) === 47) end--;
  const target = whole.slice(0, end);
  const slash = target.lastIndexOf('/');
  if (slash <= 0 || isAbsoluteAnywhere(target) || target.startsWith('~')) return false;
  const parent = target.slice(0, slash);
  // The last part is the shorthand: a bare word (`cpp`), never a file name of its own.
  if (!/\.[A-Za-z0-9]+$/.test(parent) || target.slice(slash + 1).includes('.')) return false;
  return bases.some((base) => {
    const abs = path.resolve(base, parent);
    if (!isWithinRoot(tree.root, abs)) return false;
    const found = tree.lookup(abs);
    return found.state === 'found' && !found.isDir;
  });
}

/** #436: one of `owners` (paths the text names, read from `bases`) holds `ref`, in its directory when it is a file. */
function ownerHolds(tree: RepoTree, bases: readonly string[], owners: readonly string[], ref: string, kind: RefKind): boolean {
  for (const owner of owners) {
    if (isAbsoluteAnywhere(owner) || owner.startsWith('~')) continue;
    for (const base of bases) {
      const abs = path.resolve(base, owner.replace(/\\/g, '/'));
      if (!isWithinRoot(tree.root, abs)) continue;
      const found = tree.lookup(abs);
      if (found.state !== 'found') continue;
      if (foundFrom(tree, found.isDir ? abs : path.dirname(abs), ref, kind)) return true;
    }
  }
  return false;
}

/** The judge's view of one scan's tree, with its lookups built on first need. */
function createJudgeContext(tree: RepoTree): JudgeContext {
  let nameIndexCache: NameIndex | undefined;
  const nameIndex = (): NameIndex => (nameIndexCache ??= buildNameIndex(tree));
  let dirIndexCache: Map<string, string[]> | undefined;
  let manifestDirsCache: Set<string> | undefined;
  const declaredMembersCache = new Map<string, Set<string>>();
  const declaredSourcesCache = new Map<string, DeclaredSources>();
  return {
    tree,
    isIgnored: createGitIgnoreChecker(tree),
    suffixCache: new Map(),
    nameIndex,
    dirIndex: () => (dirIndexCache ??= buildDirIndex(nameIndex())),
    manifestDirs: () => (manifestDirsCache ??= buildManifestDirs(tree)),
    packagePathHits: new Map(),
    declaredMembers: (pkg) => {
      let members = declaredMembersCache.get(pkg);
      if (members === undefined) {
        members = readDeclaredMembers(tree, pkg, manifestDirsCache ??= buildManifestDirs(tree));
        declaredMembersCache.set(pkg, members);
      }
      return members;
    },
    declaredSources: (pkg) => {
      let sources = declaredSourcesCache.get(pkg);
      if (sources === undefined) {
        sources = readDeclaredSources(tree, pkg);
        declaredSourcesCache.set(pkg, sources);
      }
      return sources;
    },
  };
}

/** What the `file://` recipe asks of the repository, from the same lookups and rules as every other reference. */
function fileUrlContext(ctx: JudgeContext): Parameters<typeof fileUrlLinkEdits>[2] {
  return {
    tree: ctx.tree,
    isIgnored: ctx.isIgnored,
    onlyFileNamed: (name) => {
      const index = ctx.nameIndex();
      const named = index.complete ? (index.paths.get(name) ?? []) : [];
      return named.length === 1 ? named[0] : undefined;
    },
  };
}

/**
 * #609: an `@` import target the broken-reference rules never check: a
 * placeholder (`docs/<name>.md`, `foo.md`), a credential or local-config file
 * kept out of the repository, a home or run-time path (`~/x.md`, `$HOME/x.md`),
 * or a URL.
 */
export function isUncheckedImportTarget(ref: string): boolean {
  return isExternalRef(ref) || isPlaceholderRef(ref) || isGitignored(ref) || isRuntimeRooted(ref);
}

/**
 * #609: what the repository holds at an `@` import target, read from the
 * importing file's directory only, by the same judge (containment, exact case,
 * gitignore rules, unreadable directories) as a dead-reference import line:
 * `resolves` also covers a target that is gitignored, outside the root or
 * absolute (not judged, so never reported), `unjudged` a target the scan could
 * not look for. Bind one judge per scan: its lookups are cached.
 */
export function createImportJudge(tree: RepoTree): (target: string, fromDir: string) => 'resolves' | 'missing' | 'unjudged' {
  const ctx = createJudgeContext(tree);
  return (target, fromDir) => {
    const verdict = judgeReference(target, 'file', false, fromDir, ctx, true);
    return verdict === null ? 'resolves' : verdict === UNJUDGED ? 'unjudged' : 'missing';
  };
}

/**
 * #609: the key {@link detectDeadReferences} records for each occurrence it
 * reports and the missing-import check looks up: the file, the line, and the
 * path the reference names read from the file's directory.
 */
export function occurrenceKey(filePath: string, line: number, ref: string): string {
  return `${path.resolve(filePath)}\u0000${line}\u0000${path.resolve(path.dirname(filePath), ref.replace(/\\/g, '/'))}`;
}

function judgeReference(
  ref: string,
  kind: RefKind,
  codeSpan: boolean,
  fileDir: string,
  ctx: JudgeContext,
  fromFileDirOnly = false,
): number | null | typeof UNJUDGED {
  const { tree, isIgnored } = ctx;
  // `.git/…` is a directory in one checkout and a file in a worktree.
  if (segmentsOf(ref)[0] === '.git') return null;
  // pcic-2b6.8 kinds: generated output / dependency trees are never committed.
  // (File references keep their historical behavior: a committed `bin/setup.sh`
  // or `scripts/build/x.sh` is still checked.)
  if (kind !== 'file' && underOutputDir(ref)) return null;

  const pathLike = kind === 'rootedPath' || kind === 'linkPath';
  const target = pathLike ? stripFragment(ref) : ref;

  // pcic-xhzb: only candidates inside the scan root are looked up. One that
  // leaves it — `../../etc/x.md`, `/etc/x.md`, `C:\x.md`, `\\host\share\x.md`,
  // or a path through a committed link out of the tree — is dropped before
  // any filesystem access, and a reference with no candidate left is not
  // judged at all: not resolved, not reported. Reporting it would claim a
  // file is missing without having looked; a monorepo package scanned on its
  // own legitimately points at `../../AGENTS.md`. Skipping is also what the
  // directory kinds below and home-rooted paths (`~/…`) already did.
  // An absolute path is skipped even when it happens to point into the root:
  // its verdict would depend on where the repository is checked out, and the
  // same input must give the same report. Both platforms' forms count (`/x`,
  // `C:\x`, `\\host\share\x`), so a Windows and a Linux scan agree, and a
  // Windows scan never opens an SMB connection for `\\host\…`.
  // A drive-relative `C:notes.md` is skipped too: Windows resolves it against
  // that drive's working directory, Linux reads it as a file name.
  if (isAbsoluteAnywhere(target)) return null;
  const lookups: Array<{ abs: string; found: Lookup }> = [];
  const bases = fromFileDirOnly ? [path.resolve(fileDir, target)] : [path.resolve(fileDir, target), path.resolve(tree.root, target)];
  for (const abs of new Set(bases)) {
    if (!isWithinRoot(tree.root, abs)) continue;
    const found = tree.lookup(abs);
    if (found.state !== 'outside') lookups.push({ abs, found });
  }
  if (lookups.length === 0) return null;

  // The repository's own ignore rules say the path is local state (pcic-2b6.8,
  // same matcher the skills detector uses). When those rules are not available
  // the reference may well BE ignored local state, so it is never reported
  // broken on the strength of rules nobody read: a `.gitignore` a caller's
  // inventory listed without fetching (pcic-csf) is silent, and one the scan
  // genuinely could not read is left unjudged and named in the notice below,
  // the same way an unlistable directory is.
  let ignoreRulesUnreadable = false;
  for (const { abs } of lookups) {
    const rel = path.relative(tree.root, abs).replace(/\\/g, '/');
    if (!rel) continue;
    for (const verdict of [isIgnored(rel), ...(pathLike ? [isIgnored(`${rel}/${DIR_PROBE}`)] : [])]) {
      if (verdict === true || verdict === 'unfetched') return null;
      if (verdict === 'unreadable') ignoreRulesUnreadable = true;
    }
  }
  if (ignoreRulesUnreadable) return UNJUDGED;

  const moduleStyle = pathLike && !target.endsWith('/');
  if (lookups.some(({ abs, found }) => found.state === 'found' || (moduleStyle && tree.hasStemSibling(abs)))) {
    return null;
  }
  if (lookups.some(({ found }) => found.state === 'unreadable')) return UNJUDGED;

  if (kind === 'file') {
    // pcic-mh72: a bare filename in a code span (`deploy_pr.yml`,
    // `verify-release.mjs`) names a file, not a location. Prose says "`ci.yml`
    // runs the tests" about `.github/workflows/ci.yml`, so the name resolves
    // wherever the repository commits a file by that exact name (case
    // included, on every platform: pcic-xhzb). A name that exists nowhere, or
    // only under a dependency or output tree or a gitignored path, is still
    // reported. The trade-off: a bare name stays silent while ANY file carries
    // it, so a stale `ci.yml` goes unreported if another `ci.yml` exists.
    // Names too generic to judge (`index.ts`, `package.json`) were already
    // skipped by isPlaceholderRef.
    if (codeSpan && !/[/\\]/.test(target)) {
      const index = ctx.nameIndex();
      if (index.paths.get(target)?.some((rel) => isIgnored(rel) !== true)) return null;
      // pcic-xhzb: a walk that could not list everything is no evidence of absence.
      if (!index.complete) return UNJUDGED;
    }
    // #378: a code-span path written relative to a package, not to the file or
    // the root: `plugins/loader.py` in a nested AGENTS.md for
    // `<pkg>/<import_pkg>/plugins/loader.py`, `airflow/cli/parser.py` for a
    // `src/` layout's `<project>/src/airflow/cli/parser.py`.
    if (codeSpan && resolvesAsPackagePath(target, fileDir, ctx)) return null;
    // #436: in a nested instruction file, a code-span path of two or more
    // segments that ends a committed path below that file's own directory is
    // shorthand relative to a subdirectory the text has in mind
    // (`pipeline_v3/pipeline.py` in `posthog/temporal/data_imports/AGENTS.md`
    // for `pipelines/pipeline_v3/pipeline.py`). A root file's shorthand, or a
    // path that only ends one elsewhere in the tree, is still reported (with a
    // moved hint where there is one candidate).
    if (codeSpan && resolvesBelowFileDir(target, fileDir, ctx)) return null;
    // BUG-C1: Source-code paths whose parent directory exists → lower confidence
    // (likely documentation references, not broken links).
    const ext = path.extname(ref.split('#')[0] ?? '').toLowerCase();
    const isSourceCodeRef = SOURCE_CODE_EXTENSIONS.has(ext);
    const anyParentExists = lookups.some(({ abs }) => tree.isDir(path.dirname(abs)));
    return isSourceCodeRef && anyParentExists ? 0.5 : 0.85;
  }

  if (kind === 'linkPath') return 0.8;

  // Code-span paths: report only when the path's FIRST segment exists here, so
  // the reference demonstrably names part of THIS repository — `owner/repo`,
  // `origin/main`, `@scope/pkg` and another project's `internal/x/y.go` stay silent.
  // A `..` anywhere (`../shared/`, `src/../x/`) is not a path into this tree.
  const segments = segmentsOf(ref);
  if (segments.length < 2 || segments.includes('..')) return null;
  // The first segment must be a DIRECTORY here (`package.json/scripts` is not a path).
  const anchorBases = [fileDir, tree.root].filter((base) => tree.isDir(path.join(base, segments[0]!)));
  if (anchorBases.length === 0) return null;
  // pcic-mh72: a lone top-level match is a weak anchor. Almost every project has
  // a `src/`, so `src/main/java/edu/harvard/iq/dataverse/api/` (another
  // project's layout, described in prose) matches here on `src` alone. When the
  // second segment is not a directory here and the path continues three or more
  // levels below the first segment, it is treated as describing some other tree.
  // A shorter tail (`src/payments/`, `src/services/billing.ts`) is still checked.
  // The trade-off: a deep path under a removed intermediate directory
  // (`src/features/auth/components/` with `src/features/` gone) is not reported.
  if (
    segments.length - 1 > MAX_UNANCHORED_DEPTH &&
    !anchorBases.some((base) => tree.isDir(path.join(base, segments[0]!, segments[1]!)))
  ) {
    return null;
  }
  if (kind === 'rootedPath') {
    // `docs/update-readme`, `test/flaky-fix`: a branch name unless written as a directory.
    if (BRANCH_PREFIXES.has(segments[0]!.toLowerCase()) && !target.endsWith('/')) return null;
    // `client/server`, `public/private`: alternatives when both halves exist side by side.
    if (segments.length === 2 && anchorBases.some((base) => tree.lookup(path.join(base, segments[1]!)).state === 'found')) {
      return null;
    }
  }
  const suffix = existsAsSuffix(tree, segments, moduleStyle, ctx.suffixCache);
  if (suffix === true) return null;
  if (suffix === 'unknown') return UNJUDGED;
  return 0.6;
}

// ── Mechanical fix: a link whose target moved (pcic-oonz) ────────────────────

/**
 * pcic-oonz: the substitution that re-points a broken inline markdown link at
 * the file it names, or `undefined` when the move is not unambiguous.
 *
 * Every condition below has to hold, and each one is there to keep the rewrite
 * a fact rather than a guess:
 *
 *  - The reference is an INLINE markdown link, outside any fence or code span,
 *    naming a FILE (a checkable extension, no trailing slash), whose raw target
 *    is a plain path (no angle brackets, no link title, no surrounding
 *    whitespace). The other forms are rewritable in principle, but each needs
 *    its own reassembly rule, and a recipe that is only sometimes right is worse
 *    than none.
 *  - The path it would be rewritten TO needs no escaping, and does not point at
 *    the linking file itself.
 *  - The repository holds EXACTLY ONE non-ignored file with that basename,
 *    found in the name index the detector already builds — one walk, inside the
 *    scan root, dependency and output trees excluded (see
 *    {@link SUFFIX_SEARCH_IGNORE}). Two candidates, or none, stay advisory:
 *    only the author knows which `README.md` was meant.
 *  - That walk was COMPLETE. A tree the scan could not list fully is no
 *    evidence that a basename is unique in it.
 *  - It is not a `file://` address. Those name a path on one computer, perhaps in
 *    another repository, so a shared file name says too little: file-url-links.ts
 *    rewrites the ones whose path this repository holds.
 *  - The `](target)` span occurs exactly once on the line, so the edit cannot
 *    land on a second link that happens to share the target text.
 *
 * The new target is the path from the linking file's own directory, with
 * forward slashes and an explicit `./` when it does not already start with a
 * `.` — the form the repository's own links use. A `#fragment` is carried over
 * verbatim.
 */
function movedLinkEdit(
  filePath: string,
  line: number,
  lineText: string,
  linkRaw: string,
  kind: RefKind,
  ctx: JudgeContext,
): FixEdit | undefined {
  // Only a link to a FILE — one with a checkable extension and no trailing
  // slash. A directory link resolves to a tree, not to a name the file index
  // can identify, and an extension-less target could match a same-named file
  // that is not what the link meant.
  if (kind !== 'file' || !isPlainLinkTarget(linkRaw) || /^file:\/\//i.test(linkRaw)) return undefined;

  const hash = linkRaw.indexOf('#');
  const targetPath = hash === -1 ? linkRaw : linkRaw.slice(0, hash);
  const base = path.basename(targetPath.replace(/\\/g, '/').replace(/\/+$/, ''));
  if (!base) return undefined;

  const index = ctx.nameIndex();
  if (!index.complete) return undefined;
  // Same candidate rule as the hint: positively not ignored, and not a copy under a fixture,
  // test, example or vendor tree (pcic-1ik0.4 review).
  const candidates = (index.paths.get(base) ?? []).filter((rel) => isCandidatePath(rel, targetPath, ctx, false));
  if (candidates.length !== 1) return undefined;

  return linkEditTo(filePath, line, lineText, linkRaw, path.resolve(ctx.tree.root, candidates[0]!));
}

/**
 * A raw inline-link target that can be rewritten in place: a file (no trailing
 * slash), no angle brackets, no title, no surrounding whitespace, and plain path
 * characters only. The nested-link pattern can capture a target that still
 * carries the shape of the link around it — seen live as
 * `([detail](docs/agents/ci-and-deploys.md` — and splicing a replacement into
 * the `](` of a DIFFERENT link would corrupt both. Brackets, parentheses,
 * whitespace and backticks are rejected outright, and a target that needs them
 * stays advisory.
 */
function isPlainLinkTarget(linkRaw: string): boolean {
  if (linkRaw.endsWith('/')) return false;
  if (linkRaw !== linkRaw.trim() || linkRaw.startsWith('<')) return false;
  if (stripLinkTitle(linkRaw) !== linkRaw) return false; // carries a title
  return !/[()[\]\s`]/.test(linkRaw);
}

/** The `](target)` substitution re-pointing an inline link at `absTarget`, or `undefined` (pcic-oonz, #398). */
function linkEditTo(filePath: string, line: number, lineText: string, linkRaw: string, absTarget: string): FixEdit | undefined {
  if (!isPlainLinkTarget(linkRaw)) return undefined;
  const hash = linkRaw.indexOf('#');
  const fragment = hash === -1 ? '' : linkRaw.slice(hash);
  // A file cannot be the fix for a link inside itself.
  if (absTarget === path.resolve(filePath)) return undefined;
  const relative = path.relative(path.dirname(filePath), absTarget).split(path.sep).join('/');
  if (!relative) return undefined;
  // The new target is written into `](…)` as-is, so it must need no escaping.
  // A repository file whose path holds a space, a bracket, a parenthesis, `#`,
  // `%`, `<`, `>`, `?` or a backtick would produce a link that renders as
  // literal text or points somewhere else entirely — `](my docs/notes.md)` is
  // not a link to `my docs/notes.md`. Percent-encoding it would be a second
  // guess about the author's markdown flavour, so such a move stays advisory.
  if (/[()[\]\s`#%<>?]/.test(relative)) return undefined;
  const newTarget = `${relative.startsWith('.') ? relative : `./${relative}`}${fragment}`;
  if (newTarget === linkRaw) return undefined;

  const find = `](${linkRaw})`;
  let occurrences = 0;
  for (let at = lineText.indexOf(find); at !== -1; at = lineText.indexOf(find, at + find.length)) occurrences++;
  if (occurrences !== 1) return undefined;

  return { filePath, line, find, replace: `](${newTarget})` };
}

// ── Candidate for a reference that names something that moved (pcic-1ik0.4) ──

/**
 * Directories whose contents are fixtures, samples or someone else's code: a
 * file of the same name in one of them is a copy used by tests or a vendored
 * dependency, not where the real file moved to. Matched as whole path segments.
 */
const NON_CANDIDATE_DIRS: ReadonlySet<string> = new Set([
  'test', 'tests', '__tests__', 'fixtures', 'fixture', '__fixtures__', 'testdata',
  'example', 'examples', 'sample', 'samples', 'vendor', 'vendors', 'third_party', 'third-party', 'external',
]);

/** #411: whether a repo-relative directory lies in a test, fixture, example or vendored tree. */
export function inNonCandidateTree(dir: string): boolean {
  return dir.split('/').some((s) => NON_CANDIDATE_DIRS.has(s.toLowerCase()));
}

/**
 * Can `rel` (a repo-relative file or directory) be named as where `ref` went?
 *
 *  - It must be positively NOT ignored. `isIgnored` answers `'unfetched'` for a
 *    file the caller never fetched and `'unreadable'` when the rules could not
 *    be read; judgeReference treats the first as ignored and the second as
 *    unjudged, so neither can be offered as a candidate here.
 *  - It must not sit under a fixture, test, example or vendor directory,
 *    unless the reference itself already points into one by that name.
 */
function isCandidatePath(rel: string, ref: string, ctx: JudgeContext, asDir: boolean): boolean {
  const written = new Set(segmentsOf(ref).map((s) => s.toLowerCase()));
  const parents = rel.split('/').slice(0, asDir ? undefined : -1);
  if (parents.some((s) => NON_CANDIDATE_DIRS.has(s.toLowerCase()) && !written.has(s.toLowerCase()))) return false;
  return ctx.isIgnored(asDir ? `${rel}/${DIR_PROBE}` : rel) === false;
}

/**
 * pcic-1ik0.4: the ONE file (or, for a directory reference, the one directory)
 * in the repository that carries the last segment of a dead reference, or
 * `undefined` when there are none, several, or the walk behind the answer was
 * incomplete. It is only ever used as TEXT in the finding ("the only file named
 * x is y"): a basename match says where the thing may have gone, not what the
 * author meant, so it is never turned into an edit by itself. (A code-span path
 * is not rewritten at all: it is prose, it may be relative to a directory the
 * text `cd`s into or to a package, and the detector's own suffix rule already
 * treats a path that ends a longer one as imprecise rather than stale.)
 */
function uniqueNameCandidate(ref: string, kind: RefKind, ctx: JudgeContext): string | undefined {
  const index = ctx.nameIndex();
  if (!index.complete) return undefined;
  const segments = segmentsOf(ref);
  const name = segments[segments.length - 1];
  if (!name || segments.includes('..')) return undefined;
  const written = segments.join('/');
  const isDir = kind === 'rootedPath' || kind === 'linkPath';
  const hits = (isDir ? (ctx.dirIndex().get(name) ?? []) : (index.paths.get(name) ?? [])).filter((rel) =>
    isCandidatePath(rel, ref, ctx, isDir),
  );
  return hits.length === 1 && hits[0] !== written ? hits[0] : undefined;
}

// ── What git history says about a missing target (#398) ──────────────────────

/** One place a reference was written, kept so the history lookup can run after grouping. */
type Occurrence = {
  filePath: string;
  line: number;
  lineText: string;
  ref: string;
  linkRaw?: string;
  inCodeContext?: boolean;
  importLine?: boolean;
};

type HistoryVerdict = { fate: PathFate; base: string };

/** Stable identity of a fate, so occurrences that agree can be told from ones that do not. */
function fateKey(fate: PathFate): string {
  return fate.kind === 'renamed' ? `renamed:${fate.to}` : `deleted:${fate.path}:${fate.commit}`;
}

/**
 * #398: the fate git history records for the EXACT path one occurrence resolves
 * to (from its file's directory, then from the root, as the judge resolves it),
 * `undefined` when history says nothing, `'ambiguous'` when the two resolutions
 * have different histories.
 */
function occurrenceFate(
  occ: Occurrence,
  kind: RefKind,
  ctx: JudgeContext,
  history: PathHistory,
): HistoryVerdict | undefined | 'ambiguous' {
  const pathLike = kind === 'rootedPath' || kind === 'linkPath';
  const target = pathLike ? stripFragment(occ.ref) : occ.ref;
  if (isAbsoluteAnywhere(target)) return undefined;
  const root = ctx.tree.root;
  const fileDir = path.dirname(occ.filePath);
  // A file that is here now, inside the root and not ignored (git renames files, so a directory is not one).
  const exists = (rel: string): boolean => {
    const abs = path.resolve(root, rel);
    return isWithinRoot(root, abs) && ctx.tree.lookup(abs).state === 'found' && !ctx.tree.isDir(abs) && ctx.isIgnored(rel) === false;
  };
  const verdicts: HistoryVerdict[] = [];
  for (const base of new Set(occ.importLine ? [fileDir] : [fileDir, root])) {
    const abs = path.resolve(base, target);
    if (!isWithinRoot(root, abs)) continue;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (!rel || rel.startsWith('../')) continue;
    const fate = history.fate(rel, exists);
    if (fate) verdicts.push({ fate, base });
  }
  if (verdicts.length === 0) return undefined;
  return new Set(verdicts.map((v) => fateKey(v.fate))).size === 1 ? verdicts[0] : 'ambiguous';
}

/**
 * #398: the substitution that re-points one occurrence at the path a rename
 * moved it to, or `undefined`. An inline link is rewritten like pcic-oonz's
 * moved-link edit (from the linking file's directory). Any other form (a code
 * span, a bare path in prose, a reference definition, an `@` import) has the
 * written path replaced by the new path from the same base the old one was
 * read from, when the written path occurs once on its line with no path
 * character on either side. A reference inside a fence or code sample is never
 * rewritten.
 */
function historyEdit(occ: Occurrence, kind: RefKind, verdict: HistoryVerdict, to: string, root: string): FixEdit | undefined {
  if (occ.inCodeContext === true) return undefined;
  const absTarget = path.resolve(root, to);
  if (occ.linkRaw !== undefined) return linkEditTo(occ.filePath, occ.line, occ.lineText, occ.linkRaw, absTarget);
  const pathLike = kind === 'rootedPath' || kind === 'linkPath';
  const written = pathLike ? stripFragment(occ.ref) : occ.ref;
  if (!written || /[\s`\\]/.test(written)) return undefined;
  let replacement = path.relative(verdict.base, absTarget).split(path.sep).join('/');
  if (!replacement || /[\s`]/.test(replacement)) return undefined;
  if (written.startsWith('./') && !replacement.startsWith('.')) replacement = `./${replacement}`;
  if (replacement === written) return undefined;
  if (!occursOnceStandalone(occ.lineText, written)) return undefined;
  return { filePath: occ.filePath, line: occ.line, find: written, replace: replacement };
}

/**
 * #398: `written` occurs exactly once in `lineText`, and that occurrence is a
 * whole path: no path character before it, and none after it. A `.` after it
 * ends a sentence (`see docs/a.md.`) unless a path character follows, which
 * makes it part of a longer name (`docs/a.md.bak`, `config.v1.2`): then the
 * text is only a prefix of another path and must not be rewritten.
 */
export function occursOnceStandalone(lineText: string, written: string): boolean {
  const at = lineText.indexOf(written);
  if (at === -1 || countOccurrences(lineText, written) !== 1) return false;
  const before = lineText[at - 1] ?? '';
  const after = lineText.slice(at + written.length, at + written.length + 2);
  return !/[\w./\\-]/.test(before) && !/^(?:[\w/\\-]|\.[\w/\\-])/.test(after);
}

/** A rename chain as text: `"a" -> "b" (in 0123456789ab, 2024-05-01)`. */
function describeSteps(steps: readonly RenameStep[]): string {
  return steps
    .map((s) => `"${s.from}" moved to "${s.to}" in commit ${s.commit} (${s.date}${s.similarity < 100 ? `, ${s.similarity}% similar` : ''})`)
    .join(', then ');
}

/**
 * #398: the history part of a dead-reference finding. Every occurrence has to
 * agree on one fate (an occurrence history says nothing about, or two that
 * resolve to different histories, give no history text at all). A rename whose
 * last name exists now carries an edit per occurrence, all or nothing, when
 * every hop is at least {@link EDIT_SIMILARITY}% similar; a looser rename, and a
 * deletion, are text only.
 */
function historyFinding(
  occurrences: readonly Occurrence[],
  kind: RefKind,
  ctx: JudgeContext,
  history: PathHistory,
): { kind: PathFate['kind']; text: string; edits?: FixEdit[] } | undefined {
  const verdicts: HistoryVerdict[] = [];
  for (const occ of occurrences) {
    const verdict = occurrenceFate(occ, kind, ctx, history);
    if (verdict === undefined || verdict === 'ambiguous') return undefined;
    verdicts.push(verdict);
  }
  if (verdicts.length === 0 || new Set(verdicts.map((v) => fateKey(v.fate))).size !== 1) return undefined;
  const { fate } = verdicts[0]!;
  if (fate.kind === 'deleted') {
    const removed = `"${fate.path}" was removed in commit ${fate.commit} (${fate.date})`;
    // A partial clone detects only unedited moves (git-history.ts): say so rather than imply a deletion.
    const caveat = history.exactRenamesOnly ? '; in a partial clone a move with edits also reads as a removal' : '';
    return { kind: 'deleted', text: ` Git history shows ${fate.steps.length > 0 ? `${describeSteps(fate.steps)}, and ${removed}` : removed}${caveat}.` };
  }
  const text = ` Git history shows ${describeSteps(fate.steps)}; "${fate.to}" exists now.`;
  if (fate.steps.some((s) => s.similarity < EDIT_SIMILARITY)) return { kind: 'renamed', text };
  const edits: FixEdit[] = [];
  for (let i = 0; i < occurrences.length; i++) {
    const edit = historyEdit(occurrences[i]!, kind, verdicts[i]!, fate.to, ctx.tree.root);
    if (edit === undefined) return { kind: 'renamed', text };
    if (!edits.some((e) => e.filePath === edit.filePath && e.line === edit.line && e.find === edit.find)) edits.push(edit);
  }
  return { kind: 'renamed', text, edits };
}

// ── Detector ─────────────────────────────────────────────────────────────────

/**
 * Detect broken file references across all instruction files.
 *
 * @param files     Instruction files to scan.
 * @param repoRoot  Absolute path to repo root — used as a second resolution base.
 */
/**
 * BUG-004 / BUG-005: Group all unresolved references by their normalised path so
 * that the same dead reference appearing in multiple instruction files produces ONE
 * consolidated issue (listing all referencing files) instead of N separate issues.
 *
 * Previously each (filePath, ref) pair produced its own issue — a single dead path
 * referenced in both CLAUDE.md and AGENTS.md would fire twice, inflating issue counts
 * and health-score penalties.
 */
export function detectDeadReferences(
  files: InstructionFile[],
  repoRoot: string,
  /**
   * The scan's view of the repository. Pass `context.tree` so the listings and
   * any caller-supplied file inventory (pcic-csf) are shared with every other
   * detector; omitted, a plain filesystem-backed tree over `repoRoot` is used.
   */
  sharedTree?: RepoTree,
  /**
   * #378: the workspace packages the scan found (npm/yarn `workspaces`,
   * `pnpm-workspace.yaml`), so `@scope/name/src/x.ts` is read inside the
   * package of that name. Omitted, scope-qualified paths are judged as written.
   */
  workspaces?: ReadonlyArray<{ dir: string; name?: string }>,
  /**
   * #398: the repository's git history, read on first call (so a scan with no
   * dead reference never runs git). Omitted, or answering `undefined`, every
   * finding reads as it did before.
   */
  readHistory?: () => PathHistory | undefined,
  /**
   * #609: filled with the {@link occurrenceKey} of every occurrence a reported
   * finding covers, so the missing-import check does not report the same
   * import a second time.
   */
  reportedOccurrences?: Set<string>,
): PromptCiIssue[] {
  const packageDirs = new Map<string, string>();
  for (const pkg of workspaces ?? []) if (pkg.name?.startsWith('@') && !packageDirs.has(pkg.name)) packageDirs.set(pkg.name, pkg.dir);
  // normRef → { displayRef, filePaths, fileLines, evidenceLines, minConfidence }
  const byRef = new Map<string, {
    displayRef: string;
    kind: RefKind;
    filePaths: Set<string>;
    fileLines: Map<string, number>;
    evidenceLines: string[];
    minConfidence: number;
    /** pcic-oonz: the rewrite for each occurrence, when every one of them has one. */
    edits: FixEdit[];
    /**
     * pcic-oonz: false as soon as ONE occurrence of this reference cannot be
     * rewritten mechanically (a code span, a reference-style definition, an
     * ambiguous basename). The recipe is all-or-nothing: re-pointing the links
     * and leaving a prose mention of the old path behind would report the
     * finding as fixed while half of it is still wrong.
     */
    allRewritable: boolean;
    /** #398: every place the reference was written, for the history lookup. */
    occurrences: Occurrence[];
  }>();

  const tree = sharedTree ?? new RepoTree(repoRoot);
  let ctx: JudgeContext | undefined;
  // #436: whether no file or directory here is named with a bracket; read on first need.
  let noBracketNames: boolean | undefined;
  // pcic-xhzb: references left unjudged because part of the tree could not be listed.
  const unjudged = new Map<string, { filePaths: Set<string>; fileLines: Map<string, number>; evidence: string }>();
  const fileUrlFindings: PromptCiIssue[] = [];

  for (const file of files) {
    const fileDir = path.dirname(file.path);
    // #411: a link scanned under its own name (`CONTRIBUTING.md` -> `docs/contributing.md`)
    // holds text written from the real file's directory: a reference that resolves from
    // there is not broken either.
    const realDirAbs = file.realRelativePath !== undefined ? path.resolve(tree.root, path.posix.dirname(file.realRelativePath)) : undefined;
    const realDir = realDirAbs !== undefined && realDirAbs !== fileDir && isWithinRoot(tree.root, realDirAbs) ? realDirAbs : undefined;
    const fileRelRaw = path.relative(tree.root, fileDir).split(path.sep).join('/');
    const fileRel = fileRelRaw === '' || fileRelRaw === '..' || fileRelRaw.startsWith('../') || path.isAbsolute(fileRelRaw) ? '.' : fileRelRaw;
    let structure: LineStructure | undefined;
    const contextPlaced = new Map<string, boolean>();
    const refs = collectRefs(file.content, {
      skipSourceBackticks: SKIP_SOURCE_BACKTICK_FILE_TYPES.has(file.fileType),
      importFile: importingToolFor(file.path) !== undefined,
    });
    // pcic-oonz: the file's own lines, so a rewrite can be confirmed
    // unambiguous on the line it would edit.
    const fileLineTexts = file.content.split(/\r?\n/);
    // `file://` links the repository can answer are one finding for the file; the rest are judged below.
    const urlLinks = fileUrlLinks(file.content);
    const urls = urlLinks.length === 0 ? undefined : fileUrlLinkEdits(file.path, urlLinks, fileUrlContext(ctx ??= createJudgeContext(tree)));
    if (urls && urls.edits.length > 0) fileUrlFindings.push(fileUrlFinding(file, urls, tree.root));
    const repairedUrls = new Set(urls?.links.map((l) => `${l.line}\u0000${l.linkRaw}`));
    // #436: what the text says about paths that are not part of this checkout, read on first need.
    let notInCheckout: ReturnType<typeof notInCheckoutReader> | undefined;

    for (const { ref, evidence, line, kind, codeSpan, linkRaw, inCodeContext, importLine, atRef, alternatives, sentencePaths } of refs) {
      if (linkRaw !== undefined && repairedUrls.has(`${line}\u0000${linkRaw}`)) continue;
      // BUG-009: Skip obvious placeholder/example filenames (foo.ts, bar.go, etc.)
      if (isPlaceholderRef(ref)) continue;

      // BUG-008: Skip intentionally gitignored credential/config files.
      if (isGitignored(ref)) continue;

      // pcic-2b6.12, #345: Skip home-directory and run-time paths (`~/…`, `$HOME/…`, `$RUN/…`, `%TEMP%\…`).
      if (isRuntimeRooted(ref)) continue;

      // #378: `@scope/name/...` where `@scope/name` is a workspace package of this
      // repository. An extension-less tail (`@scope/ui/legacy`) is an import
      // specifier or a lint rule name, not a path; a file or a directory
      // (`@scope/ui/src/x.ts`, `@scope/ui/src/parts/`) is read inside that
      // package and still reported when the package does not have it.
      if (atRef || (kind === 'rootedPath' && ref.startsWith('@'))) {
        const scoped = workspacePackagePath(atRef ? `@${ref}` : ref, packageDirs);
        if (scoped !== undefined) {
          if (kind === 'rootedPath' && !ref.endsWith('/')) continue;
          if (tree.lookup(path.resolve(tree.root, scoped.dir, scoped.rest)).state === 'found') continue;
        }
      }

      // Resolve relative to the instruction file first, then repo root.
      ctx ??= createJudgeContext(tree);
      // #387: a bare name in the same sentence as a dependency or gitignored
      // directory is a file inside it, there only after install or a build.
      if (sentencePaths?.some((dir) => isInstallTimeDir(dir, fileDir, ctx!))) continue;
      const confidence = judgeReference(ref, kind, codeSpan ?? false, fileDir, ctx, importLine === true);
      if (confidence === null) continue;
      // The judge's null also means "not judged" (ignored, outside the root, no anchor): only a
      // path the repository holds from there counts.
      if (realDir !== undefined && foundFrom(tree, realDir, ref, kind)) continue;
      if (confidence !== UNJUDGED) {
        // #436: `LMFit/lmmin.h/cpp` names `lmmin.h` and `lmmin.cpp`: nothing can lie under a file,
        // so a path that runs through one the repository holds is shorthand, not a missing path.
        if (runsThroughFile(tree, [fileDir, tree.root], ref)) continue;
        // #436: `src/inputs/[name].ts` is a placeholder where no file is named with brackets.
        if (hasBracketPlaceholder(ref)) {
          noBracketNames ??= ctx.nameIndex().complete && ![...ctx.nameIndex().paths.keys()].some((name) => name.includes('['));
          if (noBracketNames) continue;
        }
        // #436: `owner/repo/.github/workflows/x.yml` is how a workflow calls a reusable one: this
        // repository's own file when it has it, another repository's when the name is not ours.
        const workflow = reusableWorkflowAddress(ref);
        if (
          workflow !== undefined &&
          (foundFrom(tree, tree.root, workflow.path, 'file') || workflow.repo.toLowerCase() !== path.basename(tree.root).toLowerCase())
        ) {
          continue;
        }
        // #436: "Read [the placement skill](../x/SKILL.md). Its `scripts/split.py` ...": read
        // from what the text has just named, when the repository holds the file there.
        if (codeSpan === true && linkRaw === undefined && ownerHolds(tree, [fileDir, tree.root], possessiveOwners(fileLineTexts, line, ref), ref, kind)) {
          continue;
        }
      }
      // #411: a path in a code span is read from the directory the text around it points at
      // ("4. **CLI** — `packages/@n8n/cli/`" above "`docs/commands/package.md`"): the
      // directory-context reader proposes, the repository confirms. A link is written
      // relative to its file, so it is never moved.
      if (confidence !== UNJUDGED && codeSpan === true && linkRaw === undefined && (kind === 'file' || kind === 'rootedPath')) {
        const key = `${line}\u0000${ref}`;
        let placed = contextPlaced.get(key);
        // Bounded per file: past the budget a reference only loses this leniency.
        if (placed === undefined && contextPlaced.size < MAX_CONTEXT_LOOKUPS_PER_FILE) {
          structure ??= lineStructure(file.content);
          const candidates = directoryContext(structure, line, ref, tree, fileRel).candidates();
          // Found from the candidate, or written relative to the package holding it (the
          // `src/<namespace>/` layout): both read real files, never the judge's other nulls.
          placed = candidates.some((c) => {
            const dir = path.resolve(tree.root, c.dir);
            return foundFrom(tree, dir, ref, kind) || (kind === 'file' && resolvesAsPackagePath(ref, dir, ctx!));
          });
          contextPlaced.set(key, placed);
        }
        if (placed === true) continue;
      }
      // A name the line offers in its place exists where this one would be (the
      // file's directory or the root, never "anywhere by name": not a code span
      // to the judge): the line describes one file. A list where no name
      // resolves there is still reported.
      if (
        confidence !== UNJUDGED &&
        alternatives?.some((alt) => judgeReference(alt, 'file', false, fileDir, ctx!) === null)
      ) {
        continue;
      }
      // #436: a code span the text describes as output, as another repository's or an
      // installed package's file, as a path inside an archive or a run-time folder, or as a
      // config location a tool reads when the user creates it: not a claim that it is here.
      if (confidence !== UNJUDGED && linkRaw === undefined && !atRef && importLine !== true && (codeSpan === true || kind === 'rootedPath')) {
        notInCheckout ??= notInCheckoutReader(file.content, path.basename(tree.root));
        const exists = (rel: string, asDir: boolean): boolean =>
          [fileDir, tree.root].some((base) => {
            const found = tree.lookup(path.resolve(base, rel));
            return found.state === 'found' && (!asDir || found.isDir);
          });
        if (notInCheckoutReason(notInCheckout, line, ref, exists) !== undefined) continue;
      }
      if (confidence === UNJUDGED) {
        const evidenceText = `Not checked: ${evidence}`;
        const entry = unjudged.get(evidenceText) ?? { filePaths: new Set(), fileLines: new Map(), evidence: evidenceText };
        entry.filePaths.add(file.path);
        const seen = entry.fileLines.get(file.path);
        if (seen === undefined || line < seen) entry.fileLines.set(file.path, line);
        unjudged.set(evidenceText, entry);
        continue;
      }

      // Normalise for deduplication (case-insensitive, forward slashes). Directory
      // forms also drop `./` and the trailing slash, so `src/api/`, `./src/api`
      // and a link to `./src/api/` are one finding.
      const normalized = ref.toLowerCase().replace(/\\/g, '/');
      const normRef = kind === 'rootedPath' || kind === 'linkPath'
        ? withoutTrailing(normalized.replace(/^\.\//, ''), '/')
        : normalized;
      const evidenceLine = `Reference: ${evidence}`;

      if (!byRef.has(normRef)) {
        byRef.set(normRef, {
          displayRef: ref,
          kind,
          filePaths: new Set(),
          fileLines: new Map(),
          evidenceLines: [],
          minConfidence: confidence,
          edits: [],
          allRewritable: true,
          occurrences: [],
        });
      }
      const entry = byRef.get(normRef)!;
      entry.occurrences.push({ filePath: file.path, line, lineText: fileLineTexts[line - 1] ?? '', ref, linkRaw, inCodeContext, importLine });

      // pcic-oonz: can THIS occurrence be re-pointed at the file it names?
      const edit =
        linkRaw === undefined || inCodeContext === true
          ? undefined
          : movedLinkEdit(file.path, line, fileLineTexts[line - 1] ?? '', linkRaw, kind, ctx);
      if (edit === undefined) entry.allRewritable = false;
      else if (!entry.edits.some((e) => e.filePath === edit.filePath && e.line === edit.line && e.find === edit.find)) {
        entry.edits.push(edit);
      }

      entry.filePaths.add(file.path);
      const existingLine = entry.fileLines.get(file.path);
      if (existingLine === undefined || line < existingLine) {
        entry.fileLines.set(file.path, line);
      }
      if (!entry.evidenceLines.includes(evidenceLine)) {
        entry.evidenceLines.push(evidenceLine);
      }
      entry.minConfidence = Math.min(entry.minConfidence, confidence);
    }
  }

  const issues: PromptCiIssue[] = [...fileUrlFindings];
  const MIN_CONFIDENCE_THRESHOLD = MIN_CONFIDENCE;

  // #398: one history pass per scan, read only once a finding needs it.
  let historyCache: PathHistory | undefined | null = null;
  const history = (): PathHistory | undefined => (historyCache === null ? (historyCache = readHistory?.()) : historyCache);

  for (const [normRef, { displayRef, kind, filePaths, fileLines, evidenceLines: refEvidence, minConfidence, edits: nameEdits, allRewritable: nameRewritable, occurrences }] of byRef) {
    // BUG-002: Skip findings below the minimum confidence threshold.
    // Low-confidence source-code path references are almost certainly architecture docs.
    if (minConfidence < MIN_CONFIDENCE_THRESHOLD) continue;
    for (const occ of occurrences) reportedOccurrences?.add(occurrenceKey(occ.filePath, occ.line, occ.ref));

    const allFilePaths = [...filePaths];
    const pathLike = kind === 'rootedPath' || kind === 'linkPath';
    const isDir = pathLike && stripFragment(displayRef).endsWith('/');
    const noun = isDir ? 'directory' : pathLike ? 'path' : 'file';
    const name = path.basename(withoutTrailing(stripFragment(displayRef), '/'));

    // #398: what git history says happened to the exact path. Files only: git
    // records files, and a directory reference has no one path to look up.
    const repoHistory = ctx && !isDir && readHistory ? history() : undefined;
    const fromHistory = repoHistory && ctx ? historyFinding(occurrences, kind, ctx, repoHistory) : undefined;
    let evidenceLines = refEvidence;
    if (repoHistory?.capped && !fromHistory && occurrences.every((occ) => occurrenceFate(occ, kind, ctx!, repoHistory) === undefined)) {
      evidenceLines = [...refEvidence, `Git history: only the most recent ${repoHistory.limit} commits were searched; no rename or removal of this path was found there.`];
    }
    // A rename replaces the basename guess and its edit (pcic-oonz): it names the
    // new path itself. A removal is added to them instead: a move with edits, or
    // a delete and an add in separate commits, also reads as a removal, and the
    // one file of that name may still be where the content went.
    const renamed = fromHistory?.kind === 'renamed' ? fromHistory : undefined;
    const edits = renamed ? (renamed.edits ?? []) : nameEdits;
    const allRewritable = renamed ? renamed.edits !== undefined : nameRewritable;

    // pcic-1ik0.4: when the repository holds exactly one thing of that name, say so.
    // Text only, worded as a possibility: the name matching is evidence of where
    // it may have gone, not of what the author meant.
    const candidate = ctx && !renamed ? uniqueNameCandidate(displayRef, kind, ctx) : undefined;
    const candidateHint =
      (fromHistory?.text ?? '') +
      (candidate
        ? ` The only ${noun === 'directory' ? 'directory' : 'file'} named "${name}" in the repository is "${candidate}${isDir ? '/' : ''}"; it may be what was meant.`
        : '');

    issues.push({
      id: issueId(normRef),
      severity: 'warning',
      category: 'structure',
      title: `Broken ${noun} reference: ${name}${isDir ? '/' : ''}`,
      summary:
        `This instruction file references "${displayRef}" which does not appear to exist. ` +
        `The ${noun} may have been renamed, moved, or deleted.` +
        candidateHint,
      filePaths: allFilePaths,
      locations: allFilePaths.map((fp) => {
        const startLine = fileLines.get(fp);
        return startLine !== undefined ? { filePath: fp, startLine } : { filePath: fp };
      }),
      evidence: evidenceLines,
      recommendation:
        'Verify the path is correct relative to the instruction file location, ' +
        'or remove the reference if the file no longer exists.' +
        candidateHint,
      ...(allRewritable && edits.length > 0
        ? {
            fixRecipe:
              (renamed
                ? `Re-point the reference${edits.length > 1 ? 's' : ''} at where git history shows the file moved: `
                : `Re-point the link${edits.length > 1 ? 's' : ''} at the one file of that name in the repository: `) +
              `${[...new Set(edits.map((e) => `\`${e.find}\` -> \`${e.replace}\``))].join(', ')}.`,
            // `applyFixRecipe` rewrites exactly those `](target)` spans.
            autoApplySafe: true,
            fixEdits: edits,
          }
        : {}),
      confidence: minConfidence,
      // #395: an unscored hint until the check is about 80% right on repositories it was not tuned on.
      tags: [UNSCORED_TAG],
    });
  }

  if (unjudged.size > 0) {
    // Stands in for dead-reference findings, so it is unscored like them (#395).
    issues.push({ ...incompleteCheckIssue(tree, [...unjudged.values()], {
      id: issueId('(dead-reference check incomplete)'),
      category: 'structure',
      title: 'Dead-reference check incomplete: part of the repository could not be read',
      unit: 'reference',
      unknown: 'They may or may not exist',
      finding: 'broken-reference',
    }), tags: [UNSCORED_TAG] });
  }

  return issues;
}
