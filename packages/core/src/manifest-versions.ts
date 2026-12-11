/**
 * pcic-1ik0.24: the version a manifest declares, as the version-mismatch checks in
 * manifest-consistency.ts and their rewrite recipes (pcic-k1t3.12) read it.
 *
 * A finding needs a FLOOR: a mention below it is stale. A rewrite needs more: one version every
 * declaration agrees on, from a source that states what the project runs. When the sources
 * disagree, or the only source is a compatibility claim or an extra, the finding stays and the
 * rewrite is refused (advisory):
 *
 * - package.json: `dependencies` and `devDependencies` are what the project installs;
 *   `peerDependencies` is a range the package claims to work with: it may lower the floor (a
 *   mention it supports is not stale), never set the version (it used to win, read last).
 * - pyproject.toml: `[project].dependencies` and `[tool.poetry.dependencies]` are the main
 *   dependencies; optional-dependencies, Poetry groups and optional entries, dependency groups
 *   and uv or PDM dev lists are extras, read only when no main dependency names the library (the
 *   first line naming it anywhere in the file used to win, comments and [build-system] included).
 * - requires-python and Poetry's `python` must both hold: the floor is the higher of them, and
 *   their disagreement refuses the rewrite. Two main entries for one library may be alternatives
 *   (environment markers), so they floor at the lower.
 * - An exclusive bound (`>3.8`, `>18`) excludes the version it names: a mention of exactly that
 *   version is below it, and no rewrite is offered (`>3.8` used to read as 3.8).
 * - Alternatives (`^18.18 || >=20`) floor at the lowest; a rewrite needs them all to agree (the
 *   last `>=` used to win, so `^18 || >=20` read as 20).
 * - A spec this cannot read (`catalog:`, `workspace:*`, a tag, a URL) refuses the rewrite.
 *
 * Exported so a consumer that re-checks a stored rewrite (the hosted fix PR) reads the manifest the
 * same way: a rewrite is core's answer only when it equals `rewriteTo`.
 */

/** The lowest version a declaration allows, at the precision of the check (major, or major.minor). */
export interface VersionFloor {
  /** `[major]` or `[major, minor]`. */
  version: number[];
  /** The bound excludes `version` itself (`>3.8`): a mention of exactly it is below the floor too. */
  exclusive: boolean;
}

export interface ManifestVersionReading {
  /** The least restrictive floor of every declaration read. */
  floor: VersionFloor;
  /** How the floor reads in a title: `≥3.11`, `>3.8`. */
  label: string;
  /** The version the main source declares (its floor), for wording; the floor's when there is none. */
  declared: number[];
  /**
   * What a rewrite may write: set only when a main source declares it, every declaration (extras
   * and peer ranges included) has the same inclusive floor, and none was unreadable.
   */
  rewriteTo?: number[];
}

interface Declaration {
  floor: VersionFloor;
  rewritable: boolean;
}

/** A source that names the package with a spec this file cannot read: it blocks a rewrite. */
const UNREADABLE = null;
type Read = Declaration | typeof UNREADABLE;

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Negative when floor `a` allows more than `b` (lower, or equal and inclusive). */
function compareFloors(a: VersionFloor, b: VersionFloor): number {
  return compareVersions(a.version, b.version) || Number(a.exclusive) - Number(b.exclusive);
}

/** Is `mention` (same precision as the floor) below the floor? */
export function isBelowFloor(mention: number[], floor: VersionFloor): boolean {
  const d = compareVersions(mention, floor.version);
  return d < 0 || (d === 0 && floor.exclusive);
}

export function formatVersion(version: number[]): string {
  return version.join('.');
}

const COMPARATOR_RE =
  /^(~=|===|==|!=|>=|<=|>|<|\^|~>|~|=)?v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:\.\d+)*(?:[-+.]?[0-9A-Za-z][0-9A-Za-z.+-]*)?$/;

/**
 * The floor of one version spec, npm (semver ranges) or PEP 440 / Poetry, at `precision` components.
 * Poetry's `^`, `~` and `||` read as npm's.
 * Null when a part of it is not a version comparator, or when it has no lower bound at all
 * (`*`, `<2`): an upper bound alone does not say the project moved to anything.
 */
export type Dialect = 'npm' | 'pep440';

/**
 * A spec longer than this is not read (null, so it refuses a rewrite like any spec this cannot
 * read). Real ranges are a few dozen characters; the cap keeps {@link COMPARATOR_RE}, whose
 * optional groups backtrack quadratically on a long run of digits or dots, off a hostile manifest's
 * unbounded string.
 */
export const MAX_VERSION_SPEC_LENGTH = 256;

export function parseVersionSpec(spec: string, precision: 1 | 2, dialect: Dialect): Declaration | null {
  const trimmed = spec.trim();
  if (trimmed === '' || trimmed.length > MAX_VERSION_SPEC_LENGTH) return null;
  let lowest: Declaration | null = null;
  for (const alternative of trimmed.split(/\|\|?/)) {
    const normalized = alternative
      .trim()
      .replace(/^\((.*)\)$/, '$1')
      // npm hyphen range "18 - 20" is ">=18 <=20".
      .replace(/^(\S+)\s+-\s+(\S+)$/, '>=$1 <=$2')
      .replace(/(~=|===|==|!=|>=|<=|>|<|\^|~>|~|=)\s+/g, '$1');
    const comparators = normalized.split(/[\s,]+/).filter((c) => c !== '');
    if (comparators.length === 0) return null;
    let bound: Declaration | null = null;
    for (const comparator of comparators) {
      const m = COMPARATOR_RE.exec(comparator);
      if (!m) return null;
      const op = m[1] ?? '';
      if (op === '<' || op === '<=' || op === '!=') continue;
      const parts: number[] = [];
      for (const part of [m[2], m[3], m[4]]) {
        if (part === undefined || !/^\d+$/.test(part)) break;
        parts.push(parseInt(part, 10));
      }
      if (parts.length === 0) continue; // "*", "x": no lower bound
      const version = Array.from({ length: precision }, (_, i) => parts[i] ?? 0);
      let candidate: Declaration;
      if (op === '>') {
        // npm ">18" is ">=19.0.0", so it excludes 18; ">18.2" only says "18 or later". PEP 440 ">3.8"
        // lets 3.8.1 through, but on an interpreter line the author means "not 3.8", so it excludes
        // 3.8 too; a library's ">2" admits 2.1, so at major precision it excludes nothing.
        const exclusive = parts.length <= precision && (dialect === 'npm' || precision === 2);
        candidate = { floor: { version, exclusive }, rewritable: false };
      } else {
        candidate = { floor: { version, exclusive: false }, rewritable: parts.length >= precision };
      }
      if (bound === null || compareFloors(candidate.floor, bound.floor) > 0) bound = candidate;
    }
    if (bound === null) return null; // this alternative has no lower bound, so neither does the spec
    if (lowest === null) {
      lowest = bound;
    } else {
      const d = compareFloors(bound.floor, lowest.floor);
      const rewritable: boolean = lowest.rewritable && bound.rewritable && d === 0;
      lowest = { floor: d < 0 ? bound.floor : lowest.floor, rewritable };
    }
  }
  return lowest;
}

/**
 * One reading from what a manifest declares. `main` states what the project runs. When several
 * main declarations must all hold (`allHold`: requires-python and Poetry's `python`) the floor is
 * the highest of them; otherwise they may be alternatives (a library listed twice under different
 * environment markers, or in both dependencies and devDependencies) and the floor is the lowest.
 * `support` is a range the project claims to work
 * with (a peer range): it may lower the floor, never set the version. `fallback` (a pyproject.toml
 * extra) is read only when no main source declares it. Null when nothing readable declares it.
 */
function readDeclarations(
  main: Read[],
  { support = [], fallback = [], allHold = false }: { support?: Read[]; fallback?: Read[]; allHold?: boolean } = {},
): ManifestVersionReading | null {
  const readable = (ds: Read[]) => ds.filter((d): d is Declaration => d !== UNREADABLE);
  const least = (ds: Declaration[]) => ds.reduce((a, b) => (compareFloors(b.floor, a.floor) < 0 ? b : a)).floor;
  const most = (ds: Declaration[]) => ds.reduce((a, b) => (compareFloors(b.floor, a.floor) > 0 ? b : a)).floor;
  const mains = readable(main);
  const claims = readable(support);
  const extras = readable(fallback);
  let floor: VersionFloor;
  if (mains.length > 0) {
    floor = allHold ? most(mains) : least(mains);
    if (claims.length > 0) floor = least([{ floor, rewritable: false }, ...claims]);
  } else if (claims.length > 0 || extras.length > 0) {
    floor = least([...claims, ...extras]);
  } else {
    return null;
  }
  const agreed =
    mains.length > 0 &&
    [...main, ...support, ...fallback].every((d) => d !== UNREADABLE && d.rewritable && compareFloors(d.floor, floor) === 0);
  return {
    floor,
    label: (floor.exclusive ? '>' : '≥') + formatVersion(floor.version),
    declared: (mains.length > 0 ? (allHold ? most(mains) : least(mains)) : floor).version,
    ...(agreed ? { rewriteTo: floor.version } : {}),
  };
}

/** A declared spec: its floor, or UNREADABLE when present but not a readable range. */
function declaration(spec: unknown, dialect: Dialect): Read {
  if (typeof spec !== 'string') return UNREADABLE;
  return parseVersionSpec(spec, 1, dialect);
}

// ── package.json ──────────────────────────────────────────────────────────────

function jsonObject(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function block(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = obj[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** `engines.node` as a major-version reading. */
export function readNodeEngineVersion(enginesNode: string | undefined): ManifestVersionReading | null {
  if (enginesNode === undefined) return null;
  return readDeclarations([parseVersionSpec(enginesNode, 1, 'npm')]);
}

/** A package's major in package.json: dependencies and devDependencies over peerDependencies. */
export function readJsLibraryVersion(packageJsonContent: string, packageName: string): ManifestVersionReading | null {
  const obj = jsonObject(packageJsonContent);
  if (!obj) return null;
  const declared = (keys: string[]): Read[] =>
    keys.flatMap((key) => (Object.hasOwn(block(obj, key), packageName) ? [declaration(block(obj, key)[packageName], 'npm')] : []));
  return readDeclarations(declared(['dependencies', 'devDependencies']), { support: declared(['peerDependencies']) });
}

// ── pyproject.toml ────────────────────────────────────────────────────────────

interface Table {
  name: string;
  start: number;
  end: number;
}

/**
 * The file with every comment blanked to spaces, so offsets still line up and a commented-out
 * dependency is never read. Strings are skipped (a "#" inside one is not a comment).
 */
function blankComments(content: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') {
        out += ch + (content[i + 1] ?? '');
        i++;
        continue;
      }
      if (ch === quote || ch === '\n') quote = null;
      out += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === '#') {
      while (i < content.length && content[i] !== '\n' && content[i] !== '\r') {
        out += ' ';
        i++;
      }
      i--;
    } else {
      out += ch;
    }
  }
  return out;
}

/** The span of `spans` (in order, disjoint) holding `index`, found by binary search. */
function spanAt<T>(spans: readonly T[], index: number, start: (s: T) => number, end: (s: T) => number): T | undefined {
  let lo = 0;
  let hi = spans.length - 1;
  let found: T | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (start(spans[mid]!) <= index) {
      found = spans[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found !== undefined && index < end(found) ? found : undefined;
}

/** A character that ends a line for a multiline `^`/`$`: \n, \r, U+2028, U+2029. */
function isLineTerminator(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

/** A bare-key character of a table header, or the whitespace around a dotted key's parts. */
function isHeaderKeyChar(ch: string): boolean {
  return /^[A-Za-z0-9_.\- \t]$/.test(ch);
}

/**
 * The name of the table a TOML header line opens (`[tool.poetry]`, `[[tool.x]]`, `[ "a.b" . c ]`),
 * whitespace and quotes removed, or null when the line is not a header. A hand-written scan, linear
 * in the line: the regex it replaces backtracked cubically on a `[` followed by thousands of spaces
 * and no `]`, so a hostile pyproject.toml hung a scan. It accepts what that regex did: optional
 * indentation, `[` or `[[`, a non-empty run of bare-key characters, spaces, tabs and quoted keys
 * (a quoted key may hold `]`), then `]` or `]]` and only trailing spaces or tabs.
 */
function tomlHeaderName(line: string): string | null {
  let i = 0;
  while (line[i] === ' ' || line[i] === '\t') i++;
  if (line[i] !== '[') return null;
  i++;
  if (line[i] === '[') i++;
  const nameStart = i;
  while (i < line.length && line[i] !== ']') {
    const ch = line[i]!;
    if (ch === '"' || ch === "'") {
      const close = line.indexOf(ch, i + 1);
      if (close === -1) return null;
      i = close + 1;
    } else if (isHeaderKeyChar(ch)) {
      i++;
    } else {
      return null;
    }
  }
  if (i >= line.length || i === nameStart) return null;
  const name = line.slice(nameStart, i).replace(/["'\s]/g, '');
  i++;
  if (line[i] === ']') i++;
  while (line[i] === ' ' || line[i] === '\t') i++;
  return i === line.length ? name : null;
}

/** Top-level tables of a TOML file by name, with body offsets. Content before any header is table "". Exported for tests. */
export function tomlTables(content: string): Table[] {
  const tables: Table[] = [];
  let current: Table = { name: '', start: 0, end: content.length };
  for (let lineStart = 0; lineStart <= content.length; ) {
    let lineEnd = lineStart;
    while (lineEnd < content.length && !isLineTerminator(content.charCodeAt(lineEnd))) lineEnd++;
    const name = tomlHeaderName(content.slice(lineStart, lineEnd));
    if (name !== null) {
      current.end = lineStart;
      tables.push(current);
      current = { name, start: lineEnd, end: content.length };
    }
    lineStart = lineEnd + 1;
  }
  tables.push(current);
  return tables;
}

/** The span of the array value of `key = [ ... ]` inside `table` (comments already blanked). */
function arraySpan(content: string, table: Table, key: string): [number, number] | null {
  const body = content.slice(table.start, table.end);
  const m = new RegExp(`^[ \\t]*["']?${key}["']?[ \\t]*=[ \\t]*\\[`, 'm').exec(body);
  if (!m) return null;
  const open = table.start + m.index + m[0].length - 1;
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < table.end; i++) {
    const ch = content[i]!;
    if (quote) {
      if (ch === '\\' && quote === '"') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return [open, i + 1];
    }
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The `python` or library key of a Poetry table line: a string, or an inline table's `version`.
 * The inline table stops at every character the `m` flag reads as a line end, not only "\n": a
 * `^` after each of thousands of "\r" would otherwise rescan to the end of the file.
 */
function poetryKeyRe(name: string): RegExp {
  return new RegExp(
    `^[ \\t]*["']?${escapeRegExp(name)}["']?[ \\t]*=[ \\t]*(?:["']([^"']*)["']|(\\{[^\\r\\n\\u2028\\u2029}]*\\}))`,
    'gim',
  );
}

function inlineVersion(inline: string): string | undefined {
  return /\bversion[ \t]*=[ \t]*["']([^"']*)["']/.exec(inline)?.[1];
}

/** Poetry's main dependency table, under either of its names. */
function isPoetryMainTable(name: string): boolean {
  return name === 'tool.poetry.dependencies' || name === 'tool.poetry.group.main.dependencies';
}

/** Tables whose entries are a pyproject.toml extra: optional, a dependency group, a dev list. */
const EXTRA_TABLE_RE =
  /^(?:project\.optional-dependencies|dependency-groups|tool\.poetry\.group\.[^.]+\.dependencies|tool\.poetry\.dev-dependencies|tool\.uv|tool\.pdm\.dev-dependencies)$/;

/** Requires-python and Poetry's `python` constraint, as a major.minor reading. Both must hold. */
export function readPythonVersion(pyprojectContent: string): ManifestVersionReading | null {
  const content = blankComments(pyprojectContent);
  const decls: Read[] = [];
  for (const table of tomlTables(content)) {
    const body = content.slice(table.start, table.end);
    if (table.name === 'project' || table.name === '') {
      const m = /^[ \t]*requires-python[ \t]*=[ \t]*["']([^"']*)["']/m.exec(body);
      if (m) decls.push(parseVersionSpec(m[1]!, 2, 'pep440'));
    }
    if (isPoetryMainTable(table.name) || table.name === '') {
      const m = poetryKeyRe('python').exec(body);
      if (m) decls.push(parseVersionSpec(m[1] ?? inlineVersion(m[2] ?? '') ?? '', 2, 'pep440'));
    }
  }
  return readDeclarations(decls, { allHold: true });
}

/**
 * A library's major in pyproject.toml: the main dependencies (`[project].dependencies`, and
 * Poetry's main table, entries marked optional aside) over the extras (optional-dependencies,
 * Poetry groups and optional entries, dependency groups, a uv or PDM dev list), which are read only
 * when no main dependency names it. A mention anywhere else ([build-system], a tool's own table) is
 * not the project's version and is not read.
 */
export function readPythonLibraryVersion(pyprojectContent: string, library: string): ManifestVersionReading | null {
  const content = blankComments(pyprojectContent);
  const tables = tomlTables(content);
  const mainSpans: Array<[number, number]> = [];
  for (const table of tables) {
    if (table.name === 'project' || table.name === '') {
      const span = arraySpan(content, table, 'dependencies');
      if (span) mainSpans.push(span);
    }
    if (isPoetryMainTable(table.name)) mainSpans.push([table.start, table.end]);
  }
  // Both lists are in file order and disjoint, so a lookup is a binary search: a linear one per
  // match was quadratic on a hostile file of thousands of tables, each naming the library.
  const inMain = (index: number) => spanAt(mainSpans, index, (s) => s[0], (s) => s[1]) !== undefined;
  // Tested once per table: a header name can be as long as the file.
  const extraTables = new Map<Table, boolean>();
  const inExtra = (index: number) => {
    const table = spanAt(tables, index, (t) => t.start, (t) => t.end);
    if (table === undefined) return false;
    let extra = extraTables.get(table);
    if (extra === undefined) extraTables.set(table, (extra = EXTRA_TABLE_RE.test(table.name)));
    return extra;
  };
  const main: Read[] = [];
  const extras: Read[] = [];
  const sort = (index: number, read: Read, optional = false) => {
    if (inMain(index) && !optional) main.push(read);
    else if (inMain(index) || inExtra(index)) extras.push(read);
  };

  const poetry = poetryKeyRe(library);
  for (let m = poetry.exec(content); m !== null; m = poetry.exec(content)) {
    const optional = m[2] !== undefined && /\boptional[ \t]*=[ \t]*true\b/.test(m[2]);
    const spec = m[1] ?? (m[2] !== undefined ? inlineVersion(m[2]) : undefined);
    sort(m.index, declaration(spec, 'pep440'), optional);
  }
  // PEP 508 strings: "pandas>=2.1", "pandas[performance] (>=2.1,<3) ; python_version >= '3.9'".
  // The whitespace after the "(" is inside the optional group: two `[ \t]*` side by side would
  // backtrack quadratically on a long run of spaces.
  const pep508 = new RegExp(`["']${escapeRegExp(library)}(?:\\[[^\\]"']*\\])?[ \\t]*(?:\\([ \\t]*)?([~^=<>!][^"';)]*)`, 'gi');
  for (let m = pep508.exec(content); m !== null; m = pep508.exec(content)) {
    sort(m.index, declaration(m[1], 'pep440'));
  }
  return readDeclarations(main, { fallback: extras });
}

// ── Toolchain pins (#471) ─────────────────────────────────────────────────────

/**
 * #471: the toolchain a pin file names, read for the toolchain-pin checks (toolchain-pins.ts).
 * A pin is what a developer is told to run (`.nvmrc`, `packageManager`), a floor (go.mod `go`,
 * the minimum toolchain), or, for Python, the `requires-python` range CI is compared with.
 * Cargo's `rust-version` is the minimum supported Rust, not the toolchain to run, and is never read.
 */
export type ToolchainTool = 'node' | 'python' | 'go' | 'rust' | 'bun' | 'pnpm' | 'yarn' | 'npm';

/** Components compared per tool: the part that changes what an agent sees. */
export const TOOLCHAIN_PRECISION: Readonly<Record<ToolchainTool, 1 | 2>> = {
  node: 1, pnpm: 1, yarn: 1, npm: 1, python: 2, go: 2, rust: 2, bun: 2,
};

/** Files that hold nothing but toolchain pins. go.mod, package.json and pyproject.toml are read too. */
export const TOOLCHAIN_PIN_FILES: readonly string[] = [
  '.nvmrc', '.node-version', '.python-version', '.go-version', '.tool-versions',
  'mise.toml', '.mise.toml', 'rust-toolchain', 'rust-toolchain.toml',
];

/** Every file name {@link readToolchainPins} reads. */
export const TOOLCHAIN_PIN_SOURCES: readonly string[] = [...TOOLCHAIN_PIN_FILES, 'go.mod', 'package.json', 'pyproject.toml'];

export type ToolchainPin = {
  tool: ToolchainTool;
  /** `exact`: the version to run; `floor`: go.mod `go`; `range`: requires-python (CI side only). */
  kind: 'exact' | 'floor' | 'range';
  /**
   * The version, as many components as written. Null for a name only a registry resolves
   * (`lts/*`, `stable`, `nightly-…`) or a range: such a pin is not compared, but it is still the
   * nearest pin, so one further up does not stand in for it.
   */
  version: number[] | null;
  /** The `requires-python` spec, for a `range` pin. */
  spec?: string;
  /** How the pin reads in a finding: `20`, `pnpm@12.14.0`, `>=3.10`. */
  display: string;
  /** The file name (no directory). */
  file: string;
  /** 1-based line. */
  line: number;
};

/**
 * A version as a pin or a CI step writes it: `20`, `v20.11.1`, `3.12`, `3.14t`, `1.24.x`,
 * `go1.26.2`, `12.14.0+sha512.…`. The components before any wildcard; null for a name
 * (`lts/*`, `latest`, `stable`) or anything with an operator.
 */
export function parseToolchainVersion(raw: string): number[] | null {
  const s = raw.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/^(?:go|v|V)(?=\d)/, '').replace(/\+.*$/, '');
  if (s.length > 64) return null;
  const m = /^(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:t|-[0-9A-Za-z.]+)?$/.exec(s);
  if (!m) return null;
  const nums: number[] = [];
  for (const part of [m[1], m[2], m[3]]) {
    if (part === undefined || !/^\d+$/.test(part)) break;
    nums.push(parseInt(part, 10));
  }
  return nums;
}

/** `a` against `b` on the first `k` components. */
export function compareVersionsAt(a: readonly number[], b: readonly number[], k: number): number {
  for (let i = 0; i < k; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** A value safe to show in a finding: version characters only, else a placeholder. */
function shownVersion(raw: string): string {
  const s = raw.trim().replace(/\+.*$/, '');
  return /^[\w.@*/~^<>=!, -]{1,64}$/.test(s) ? s : '(unreadable)';
}

/** Names `.tool-versions` and mise.toml give the tools S1 compares. */
const TOOL_NAMES: Readonly<Record<string, ToolchainTool>> = {
  nodejs: 'node', node: 'node', python: 'python', golang: 'go', go: 'go', rust: 'rust', bun: 'bun', pnpm: 'pnpm', yarn: 'yarn', npm: 'npm',
};

function textLines(content: string): string[] {
  return content.split(/\r?\n/);
}

/** The first value on the first line that is not blank or a comment, with its 1-based line. */
function firstValue(content: string): { value: string; line: number } | null {
  const lines = textLines(content);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.replace(/#.*$/, '').trim();
    if (t !== '') return { value: t.split(/\s+/)[0]!, line: i + 1 };
  }
  return null;
}

function pinOf(tool: ToolchainTool, kind: 'exact' | 'floor', raw: string, file: string, line: number, display?: string): ToolchainPin {
  const version = parseToolchainVersion(raw);
  return { tool, kind, version: version && version.length > 0 ? version : null, display: display ?? shownVersion(raw), file, line };
}

/**
 * Every toolchain pin in one file, by its name (`.nvmrc`, `go.mod`, `package.json`, …). Pure:
 * the caller reads the file. A file this cannot parse (corrupt JSON) gives no pins.
 */
export function readToolchainPins(fileName: string, content: string): ToolchainPin[] {
  const pins: ToolchainPin[] = [];
  switch (fileName) {
    case '.nvmrc':
    case '.node-version':
    case '.python-version':
    case '.go-version': {
      const tool: ToolchainTool = fileName === '.python-version' ? 'python' : fileName === '.go-version' ? 'go' : 'node';
      const first = firstValue(content);
      if (first) pins.push(pinOf(tool, 'exact', first.value, fileName, first.line));
      break;
    }
    case '.tool-versions':
      textLines(content).forEach((l, i) => {
        const m = /^\s*([A-Za-z0-9_-]+)\s+(\S+)/.exec(l.replace(/#.*$/, ''));
        const tool = m ? TOOL_NAMES[m[1]!] : undefined;
        if (m && tool) pins.push(pinOf(tool, 'exact', m[2]!, fileName, i + 1));
      });
      break;
    case 'mise.toml':
    case '.mise.toml': {
      let inTools = false;
      textLines(content).forEach((l, i) => {
        const header = /^\s*\[([^\]]*)\]/.exec(l);
        if (header) {
          inTools = header[1]!.trim() === 'tools';
          return;
        }
        if (!inTools) return;
        // `node = "20"`, `node = ["20", "18"]` (the first is the default).
        const m = /^\s*["']?([A-Za-z0-9_-]+)["']?\s*=\s*\[?\s*["']([^"']+)["']/.exec(l);
        const tool = m ? TOOL_NAMES[m[1]!] : undefined;
        if (m && tool) pins.push(pinOf(tool, 'exact', m[2]!, fileName, i + 1));
      });
      break;
    }
    case 'rust-toolchain':
    case 'rust-toolchain.toml': {
      const lines = textLines(content);
      let found = false;
      lines.forEach((l, i) => {
        const m = /^\s*channel\s*=\s*["']([^"']+)["']/.exec(l);
        if (m) {
          found = true;
          pins.push(pinOf('rust', 'exact', m[1]!, fileName, i + 1));
        }
      });
      // The legacy file holds the toolchain name alone.
      if (!found && fileName === 'rust-toolchain') {
        const first = firstValue(content);
        if (first && !first.value.startsWith('[')) pins.push(pinOf('rust', 'exact', first.value, fileName, first.line));
      }
      break;
    }
    case 'go.mod':
      textLines(content).forEach((l, i) => {
        const go = /^go\s+(\S+)\s*(?:\/\/.*)?$/.exec(l);
        if (go) pins.push(pinOf('go', 'floor', go[1]!, fileName, i + 1, `go ${shownVersion(go[1]!)}`));
        const toolchain = /^toolchain\s+(\S+)\s*(?:\/\/.*)?$/.exec(l);
        if (toolchain) pins.push(pinOf('go', 'exact', toolchain[1]!, fileName, i + 1, `toolchain ${shownVersion(toolchain[1]!)}`));
      });
      break;
    case 'package.json': {
      const obj = jsonObject(content);
      const pm = obj?.packageManager;
      if (typeof pm !== 'string') break;
      const m = /^(pnpm|yarn|npm|bun)@(.+)$/.exec(pm.trim());
      if (!m) break;
      const line = textLines(content).findIndex((l) => /"packageManager"\s*:/.test(l)) + 1;
      pins.push(pinOf(m[1] as ToolchainTool, 'exact', m[2]!, fileName, line || 1, `${m[1]}@${shownVersion(m[2]!)}`));
      break;
    }
    case 'pyproject.toml': {
      const blanked = blankComments(content);
      for (const table of tomlTables(blanked)) {
        if (table.name !== 'project') continue;
        const body = blanked.slice(table.start, table.end);
        const m = /^[ \t]*requires-python[ \t]*=[ \t]*["']([^"'\r\n]*)["']/m.exec(body);
        if (!m) continue;
        const line = blanked.slice(0, table.start + m.index).split('\n').length;
        pins.push({ tool: 'python', kind: 'range', version: null, spec: m[1]!, display: shownVersion(m[1]!), file: fileName, line });
      }
      break;
    }
  }
  return pins;
}

/**
 * Whether interpreter line `version` (major.minor) is allowed by a PEP 440 specifier set
 * (`>=3.11,!=3.15.*`, `>=3.11.5,<3.15`): a line is allowed if any patch of it is. Null when a
 * part of the spec is not a comparator this reads (a marker, `||`), so it is not compared.
 */
export function pythonSpecAllows(spec: string, version: readonly number[]): boolean | null {
  if (spec.length > MAX_VERSION_SPEC_LENGTH) return null;
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const v = [version[0] ?? 0, version[1] ?? 0];
  let allowed = true;
  for (const part of parts) {
    const m = /^(~=|===|==|!=|>=|<=|>|<)\s*(\d+)(?:\.(\d+|\*))?(?:\.(\d+|\*))?(?:\.\d+)*$/.exec(part);
    if (!m) return null;
    const nums = [parseInt(m[2]!, 10), m[3] !== undefined && m[3] !== '*' ? parseInt(m[3], 10) : 0];
    const minorGiven = m[3] !== undefined && m[3] !== '*';
    const patch = m[4] !== undefined && m[4] !== '*' ? parseInt(m[4], 10) : undefined;
    const d = compareVersionsAt(v, nums, minorGiven ? 2 : 1);
    switch (m[1]) {
      case '>=':
      case '~=':
        if (d < 0) allowed = false;
        break;
      case '>':
        if (d < 0 || (d === 0 && patch === undefined)) allowed = false;
        break;
      case '<':
        if (d > 0 || (d === 0 && (patch === undefined || patch === 0))) allowed = false;
        break;
      case '<=':
        if (d > 0) allowed = false;
        break;
      case '==':
      case '===':
        if (d !== 0) allowed = false;
        break;
      case '!=':
        if (/\*/.test(part) && minorGiven && d === 0) allowed = false;
        break;
    }
  }
  return allowed;
}

/**
 * Whether a version (`nums`, as many components as written) satisfies a pin at the tool's
 * precision: equal to an exact pin, at or above a floor, inside a range. Null when the pin cannot
 * be compared (no version, or a range this cannot read).
 */
export function satisfiesPin(pin: ToolchainPin, nums: readonly number[]): boolean | null {
  if (pin.kind === 'range') return pin.spec === undefined ? null : pythonSpecAllows(pin.spec, nums);
  if (pin.version === null) return null;
  const k = Math.min(TOOLCHAIN_PRECISION[pin.tool], nums.length, pin.version.length);
  if (k === 0) return true;
  const d = compareVersionsAt(nums, pin.version, k);
  return pin.kind === 'floor' ? d >= 0 : d === 0;
}
