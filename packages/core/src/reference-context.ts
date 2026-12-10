/**
 * Line-level context that decides whether a path-shaped code span is a claim
 * that a file exists in this checkout. Shared by the dead-reference and skill
 * detectors so both read a line the same way.
 *
 * Each rule was added for a shape seen on real repositories (the detector
 * precision audit, Docs/research/detector-precision/), and each is narrow: it
 * drops only the span the shape describes, never every reference on the line.
 */

/**
 * The target of the markdown link whose LABEL contains `index` on `line`, or
 * `undefined` when `index` is not inside a link label.
 *
 * `[`crates/x/NOTES.md`](../../../crates/x/NOTES.md)` and
 * `[`reverse-changelog.py`](https://github.com/...)`: the label is display
 * text, often shortened, and the link target is what the reader follows.
 */
export type LinkLabel = { start: number; end: number; target: string };

/**
 * The link labels on one line, in order. Read once per line: a caller testing
 * many code spans on a long line checks each against this list rather than
 * re-reading the line per span.
 */
export function linkLabels(line: string): LinkLabel[] {
  // A label may hold code spans and plain text but no nested brackets.
  const re = /\[([^[\]]*)\]\(([^()\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;
  const out: LinkLabel[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    const start = m.index + 1;
    out.push({ start, end: start + m[1]!.length, target: m[2]!.replace(/^<|>$/g, '') });
  }
  return out;
}

/**
 * True when the code span at `index` is the label of a link whose target is a
 * URL or a path: the target, not the label, is the reference. A link to an
 * in-page anchor (`[`docs/x.md`](#setup)`) leaves the label as the only path
 * on offer, so it is still read. Pass the line's {@link linkLabels} when
 * checking several spans on it.
 */
export function isLinkLabelWithTarget(line: string, index: number, labels: LinkLabel[] = linkLabels(line)): boolean {
  for (const label of labels) {
    if (label.start > index) return false;
    if (index < label.end) return label.target !== '' && !label.target.startsWith('#');
  }
  return false;
}

/**
 * The file an imperative step on its own line asks the reader to write:
 * "Create `.github/workflows/security.yml`:", "2. Add `docs/notes.md`.".
 * Only a whole-line step whose single code span follows the verb counts, so
 * "See `docs/x.md` and create a branch" is not read as one.
 */
export function imperativeCreationTarget(line: string): string | undefined {
  const m = /^\s*(?:(?:\d+[.)]|[-*+])\s+)?(?:create|add|write|scaffold)\s+(?:a\s+|an\s+|the\s+|new\s+)*`([^`\s]+)`\s*(?:[:.]\s*)?$/i.exec(line);
  return m?.[1];
}

/**
 * The file a step tells the reader to remove: "**Remove `DRAFT.md` before
 * opening the PR**", "2. Delete `notes.tmp.md`.". The file is meant to be
 * absent, so its absence is not a broken reference. Only a code span that
 * directly follows the verb at the start of the line (after a list marker or
 * bold) counts, so "Do not remove `docs/x.md`" and "Remove the entry from
 * `docs/x.md`" are still read as references.
 */
export function imperativeRemovalTarget(line: string): string | undefined {
  const m = /^\s*(?:(?:\d+[.)]|[-*+])\s+)?(?:\*\*|__)?(?:remove|delete)\s+(?:the\s+)?`([^`\s]+)`/i.exec(line);
  return m?.[1];
}

/** Most names {@link alternativeFileNames} reads as one choice. */
const MAX_ALTERNATIVES = 6;

/**
 * Bare file names offered as alternatives for one file: "the `pyproject.toml`,
 * `tool.toml`, or `.tool.toml` file". The sentence describes whichever of the
 * names a project uses, not one file per name, so each group is returned for
 * the caller to judge as a whole. Only bare names (no directory) joined by "or"
 * and followed by the word "file" count.
 */
export function alternativeFileNames(line: string): string[][] {
  const groups: string[][] = [];
  // Find "or `last` file", then walk back over "`a`, `b`," by index: linear on
  // a hostile line of thousands of comma-joined code spans.
  for (const m of line.matchAll(/\bor\s+`([^`\s/\\]+)`\s+file\b/gi)) {
    const names = [m[1]!];
    let end = m.index; // exclusive end of the text still to read, backwards
    const skipSpace = (): void => {
      while (end > 0 && /\s/.test(line[end - 1]!)) end--;
    };
    skipSpace();
    if (line[end - 1] === ',') {
      end--;
      skipSpace();
    }
    // A choice of names for one file is short; a longer run is a list of
    // something else, and the cap keeps the caller's per-name lookups bounded.
    while (end > 0 && line[end - 1] === '`' && names.length <= MAX_ALTERNATIVES) {
      const open = line.lastIndexOf('`', end - 2);
      if (open < 0) break;
      const name = line.slice(open + 1, end - 1);
      if (!/^[^`\s/\\]+$/.test(name)) break;
      names.push(name); // read backwards; reversed below
      end = open;
      skipSpace();
      if (line[end - 1] !== ',') break;
      end--;
      skipSpace();
    }
    if (names.length >= 2 && names.length <= MAX_ALTERNATIVES) groups.push(names.reverse());
  }
  return groups;
}

/**
 * Paths a text writes under a shell variable: `$work_dir/report/diff.json`
 * yields `report/diff.json`. A skill that downloads a bundle into
 * `$work_dir/report` and later says "read `report/diff.json`" means the
 * run-time copy, not a file bundled with the skill.
 */
export function runtimeRootedPaths(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))\/([\w.\-/]+)/g)) {
    // `$REPO_ROOT/docs/x.md`, `$CLAUDE_PLUGIN_ROOT/scripts/x.py`, `$HOME/...`:
    // a variable that names the checkout, the skill or a home directory points
    // at files that should exist, not at a run-time download.
    if (namesCheckout(m[1] ?? m[2]!)) continue;
    const rel = m[3]!.replace(/[./]+$/, '');
    if (rel) out.push(rel);
    if (out.length >= MAX_RUNTIME_PATHS) break;
  }
  return out;
}

/** Words in a variable name that stand for the checkout, a plugin or skill directory, or a home directory. */
const CHECKOUT_VAR_WORDS: ReadonlySet<string> = new Set([
  'root', 'repo', 'repository', 'project', 'workspace', 'checkout', 'plugin', 'skill', 'skills', 'home', 'pwd', 'cwd',
]);

/** True for `REPO_ROOT`, `CLAUDE_PLUGIN_ROOT`, `GITHUB_WORKSPACE`, `projectDir`, `HOME`; false for `report_dir`. */
function namesCheckout(variable: string): boolean {
  return variable
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split('_')
    .some((word) => CHECKOUT_VAR_WORDS.has(word));
}

/** Most run-time paths read from one text: bounds the suffix set a hostile file can build. */
const MAX_RUNTIME_PATHS = 200;

/**
 * Every segment-boundary suffix of `paths`: `a/b/c.json` gives `a/b/c.json`,
 * `b/c.json` and `c.json`. A reference in the set ends one of the paths.
 */
export function segmentSuffixes(paths: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const p of paths) {
    for (let at = -1; ; at = p.indexOf('/', at + 1)) {
      const suffix = p.slice(at + 1);
      if (suffix) out.add(suffix);
      if (p.indexOf('/', at + 1) === -1) break;
    }
  }
  return out;
}

/**
 * Version and date placeholders: `changelogs/0.MINOR.x.md`,
 * `notes/YYYY-MM-DD.md`. A name counts only when it has several dot-, dash- or
 * underscore-separated parts and EVERY part is one of these tokens, a number
 * or a single lower-case letter, so `PATCH-NOTES.md`, `VERSION_HISTORY.md`,
 * `NAME.md` and `CLAUDE.local.md` are real names and still checked.
 */
const TEMPLATE_TOKENS: ReadonlySet<string> = new Set([
  'MAJOR', 'MINOR', 'PATCH', 'LATEST', 'YYYY', 'MM', 'DD',
]);

/** Example project roots, only as a path's first segment: `./my_project/pyproject.toml`. */
const EXAMPLE_ROOT_RE = /^(?:my|your)[-_]?(?:project|repo|workspace)$/i;

/** True when a path is a fill-in-the-blank template rather than a real name. */
export function hasTemplateSegment(ref: string): boolean {
  const segments = ref.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (segments.length > 1 && EXAMPLE_ROOT_RE.test(segments[0]!)) return true;
  return segments.some((segment, i) => {
    const stem = i === segments.length - 1 ? segment.replace(/\.[A-Za-z0-9]+$/, '') : segment;
    const tokens = stem.split(/[._-]/).filter(Boolean);
    return (
      tokens.length >= 2 &&
      tokens.some((t) => TEMPLATE_TOKENS.has(t)) &&
      tokens.every((t) => TEMPLATE_TOKENS.has(t) || /^\d+$/.test(t) || /^[a-z]$/.test(t))
    );
  });
}

/**
 * Bare file names a line lists as the contents of a templated directory:
 * "Artifacts in `runs/<run-name>/`: `report.md`, `run.json`". Each run writes
 * its own copy, so the names describe output, not files of this checkout.
 * Only names written AFTER the templated directory, with no path of their own,
 * are returned.
 */
export function namesUnderTemplatedDir(line: string): string[] {
  const spans = [...line.matchAll(/`([^`\n]+)`/g)];
  const dirAt = spans.findIndex((s) => {
    const text = s[1]!.trim();
    return text.endsWith('/') && /<[A-Za-z][\w-]*>|\{[A-Za-z][\w-]*\}/.test(text);
  });
  if (dirAt === -1) return [];
  return spans
    .slice(dirAt + 1)
    .map((s) => s[1]!.trim())
    .filter((name) => !/[\\/]/.test(name) && /\.[A-Za-z][A-Za-z0-9]*$/.test(name));
}
