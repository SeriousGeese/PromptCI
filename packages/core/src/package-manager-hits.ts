import * as path from 'node:path';
import type { InstructionFile } from './types.js';
import type { RepoContext } from './repo-context.js';
import type { PackageManagerHit } from './manifest-fix-edits.js';
import { lineStructure } from './command-context.js';
import type { LineStructure } from './command-context.js';
import { directoryContext, resolveCwd, resolveHintDirs } from './dir-context.js';
import { packageManagerRoot, packageRootOf, repoMapOf } from './repo-map.js';
import { treeFor } from './repo-tree.js';
import type { RepoTree } from './repo-tree.js';
import { lineNumberIndex, lineStartIndex } from './linear-text.js';

/**
 * The mentions of another package manager that manifest-consistency's
 * "package manager mismatch" finding counts against a file. Shared with
 * command-validity's CI contradiction (#399), which stands down for a manager this
 * finding already reports in that file, so one mismatch is never reported twice.
 */

/**
 * Returns true when a line (the one holding a match) reads as a negation or
 * advisory non-use (e.g. "do not use npm", "avoid npm", "don't use npm").
 * Used to avoid false-positives on correct guidance.
 */
export function isNegationContext(line: string): boolean {
  return /\b(?:do\s+not|don'?t|avoid|never|instead\s+of|not\s+use|refrain\s+from)\b/i.test(line);
}

/**
 * `test` applied to the line (without its "\n") holding an offset of `content`, each line tested
 * at most once. Testing the line afresh at every match was quadratic on a long line holding
 * thousands of matches, the shape a hostile instruction file takes.
 */
export function lineTester(content: string, test: (line: string) => boolean): (index: number) => boolean {
  const starts = [0];
  for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) starts.push(at + 1);
  const memo = new Map<number, boolean>();
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    let result = memo.get(lo);
    if (result === undefined) {
      const end = lo + 1 < starts.length ? starts[lo + 1]! - 1 : content.length;
      result = test(content.slice(starts[lo], end));
      memo.set(lo, result);
    }
    return result;
  };
}

/** {@link isNegationContext} for the line holding each offset of `content`. */
export function negationTester(content: string): (index: number) => boolean {
  return lineTester(content, isNegationContext);
}

const MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;

/**
 * The packages this repository publishes: the names its own manifests (the root's and each
 * workspace's) declare, less those marked `"private": true`, which are never published, so an
 * install of one (`yarn add @acme/utils` to link a sibling) is a contributor's command.
 */
export function ownPackageNames(context: RepoContext): ReadonlySet<string> {
  const names = new Set<string>();
  for (const ws of context.workspaces ?? []) if (ws.name && ws.private !== true) names.add(ws.name);
  return names;
}

/**
 * `name` from a registry spec: `pkg`, `pkg@1`, `@scope/pkg`, `@scope/pkg@^2`, with prose
 * punctuation around it dropped. Undefined for a spec that installs something else under the
 * name: an alias (`pkg@npm:other`), a URL, git or file spec.
 */
function specName(token: string): string | undefined {
  const spec = token.replace(/^[("'[]+/, '').replace(/[.,;:)"'\]]+$/, '');
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  const name = at === -1 ? spec : spec.slice(0, at);
  if (at !== -1 && /[:/]/.test(spec.slice(at + 1))) return undefined;
  return name;
}

/**
 * #410: `npm install @scope/pkg` where every package named is one this repository
 * publishes is how a user of the published package installs it (a package README
 * says this), not a command for working in the repository: a workspace cannot add
 * itself as a dependency. A bare install, or one naming any other package, counts.
 */
function installsOnlyOwnPackages(content: string, from: number, own: ReadonlySet<string>): boolean {
  if (own.size === 0) return false;
  const rest = /^[^\n`;|&]*/.exec(content.slice(from, from + 400))![0];
  const specs = rest.split(/\s+/).filter((t) => t !== '' && !t.startsWith('-'));
  return specs.length > 0 && specs.every((t) => {
    const name = specName(t);
    return name !== undefined && own.has(name);
  });
}

/**
 * #437: the command a mention starts (up to the next `&&`, `||`, `;`, `|`, backtick or line end)
 * installs globally: `npm i -g corepack`, `npm install --global cline`, `bun add -g x`. A global
 * install puts a tool on the machine; it never reads or writes the project's lockfile, so it says
 * nothing about which manager installs the project.
 */
function installsGlobally(content: string, from: number): boolean {
  const rest = /^[^\n`;|&]*/.exec(content.slice(from, from + 400))![0];
  return /(?:^|\s)(?:-g|--global)(?=\s|$|=)/.test(rest);
}

const RTK_BLOCK_OPEN = '<!-- rtk-instructions';
const RTK_BLOCK_CLOSE = '<!-- /rtk-instructions -->';

/**
 * Is the command at `index` one RTK (Rust Token Killer, a wrapper that shortens command output) lists
 * for itself? `rtk init` writes the same `<!-- rtk-instructions -->` block into every repository's
 * CLAUDE.md, with a line for each tool it can wrap (`rtk npm run <script>`, `rtk jest`,
 * `rtk vitest`) whatever the project uses. Outside that block `rtk npm run build` is a command
 * someone wrote for this repository, and counts, unless its argument is a slot (`rtk npm run <script>`).
 */
export function rtkListingTester(content: string): (index: number, length: number) => boolean {
  if (!/\brtk\s/.test(content)) return () => false;
  const blocks: Array<[number, number]> = [];
  for (let at = content.indexOf(RTK_BLOCK_OPEN); at !== -1; at = content.indexOf(RTK_BLOCK_OPEN, at + 1)) {
    const close = content.indexOf(RTK_BLOCK_CLOSE, at);
    if (close === -1) break;
    blocks.push([at, close]);
    at = close;
  }
  return (index, length) => {
    if (!/(?:^|[^\w-])rtk[ \t]{1,8}$/.test(content.slice(Math.max(0, index - 12), index))) return false;
    return blocks.some(([open, close]) => index > open && index < close) ||
      /^[ \t]{1,8}<[\w -]{1,40}>/.test(content.slice(index + length, index + length + 60));
  };
}

/**
 * Every command-like mention in `content` of a package manager other than `preferred` that counts
 * against it. `own` (from {@link ownPackageNames}) leaves out installs of this repository's own packages.
 * Where the command runs is not read here: see {@link placedPackageManagerHits}.
 */
export function packageManagerHits(
  file: InstructionFile,
  content: string,
  preferred: string,
  own: ReadonlySet<string> = new Set(),
): PackageManagerHit[] {
  const hits: PackageManagerHit[] = [];
  const negated = negationTester(content);
  const rtkListing = rtkListingTester(content);
  const installsPnpm = lineTester(content, (line) => /\bnpm\s+(?:install|i)\s+-g\s+pnpm\b/i.test(line));
  for (const name of MANAGERS) {
    if (name === preferred) continue;
    // Match commands like "npm install", "yarn add", "bun run"
    const re = new RegExp(`\\b${name}\\s+(install|add|run|exec|dlx|i)\\b`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (preferred === 'pnpm' && installsPnpm(match.index)) continue;
      if (rtkListing(match.index, match[0].length)) continue;
      const verb = match[1]!.toLowerCase();
      const installs = verb === 'install' || verb === 'add' || verb === 'i';
      if (installs && installsOnlyOwnPackages(content, match.index + match[0].length, own)) continue;
      if (installs && installsGlobally(content, match.index + match[0].length)) continue;
      if (!negated(match.index)) hits.push({ file, index: match.index, text: match[0] });
    }
  }
  return hits;
}

// ── Where a mention runs (#437) ───────────────────────────────────────────────

/** `cd <dir>` or `pushd <dir>` at the end of the text before a command on its line. */
const LINE_CD_RE = /(?:^|[\s`(])(?:cd|pushd)\s+([^\s`;&|()]+)\s*$/;
/** A directory flag in the command itself: `npm install --prefix web`, `yarn --cwd web add x`. */
const DIR_FLAG_RE = /(?:^|\s)(?:--prefix|--cwd|--dir|-C)(?:\s+|=)([^\s`;&|()]+)/;

/**
 * A line split at `&&`, `||` and `;`, once per line: where each segment starts, and the target of
 * the nearest `cd` in segments 0..k. Splitting the text before each mention afresh was quadratic
 * on a long line of chained commands, the shape a hostile instruction file takes.
 */
interface LineSegments {
  starts: number[];
  cdThrough: (string | undefined)[];
}

function lineSegments(line: string): LineSegments {
  const starts = [0];
  const cdThrough: (string | undefined)[] = [];
  const sep = /&&|\|\||;/g;
  let nearest: string | undefined;
  for (let m = sep.exec(line); m !== null; m = sep.exec(line)) {
    nearest = LINE_CD_RE.exec(line.slice(starts[starts.length - 1], m.index))?.[1] ?? nearest;
    cdThrough.push(nearest);
    starts.push(m.index + m[0].length);
  }
  return { starts, cdThrough };
}

/**
 * The directory the command at [start, end) of `line` is placed in by its own line: a `cd <dir>`
 * chained before it, or a directory flag after it. `undefined` when the line places it nowhere;
 * `null` when it places it somewhere that cannot be known (`cd $DIR`, `cd ..` at the root).
 */
function lineDirectory(
  line: string,
  segments: LineSegments,
  start: number,
  end: number,
  fileDir: string,
  tree: RepoTree,
): string | null | undefined {
  const rest = /^[^\n`;|&]*/.exec(line.slice(end))![0];
  const flag = DIR_FLAG_RE.exec(rest);
  let target = flag?.[1];
  if (target === undefined) {
    // The segment holding the command: the last one that starts at or before it.
    let lo = 0;
    let hi = segments.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments.starts[mid]! <= start) lo = mid;
      else hi = mid - 1;
    }
    // The command starts its own segment; the nearest `cd` chained before it places it.
    if (lo === 0 || !/^[`$(\s]*$/.test(line.slice(segments.starts[lo], start))) return undefined;
    target = segments.cdThrough[lo - 1];
  }
  if (target === undefined) return undefined;
  const existing = resolveHintDirs([target], fileDir, tree);
  if (existing.length > 0) return existing[0]!;
  return resolveCwd('.', target);
}

// ── A project the reader scaffolds (pcic-3a6a yield check) ───────────────────

/**
 * A command that creates a new project from a template: `npm create octane my-app`,
 * `yarn create vite`, `npm init astro`, `npx create-next-app`, `pnpm dlx degit user/repo app`, a bare `degit user/repo app`.
 * The commands after it, once a `cd` moves into the new directory, run in the reader's own new
 * project, not in this repository (octanejs/octane's README: `npm create octane my-app`,
 * `cd my-app`, `npm run dev`). A bare `npm init` (or `npm init -y`) makes a package.json where it
 * stands and is no scaffold.
 */
const SCAFFOLD_RE =
  /(?:^|[\s`(;&|])(?:(?:npm|pnpm|yarn|bun)\s+create\s+[^\s`;&|]|npm\s+init\s+(?!-)[^\s`;&|]|(?:degit|tiged|giget)\s+(?:-\S*\s+)*[^\s`;&|-]|(?:npx|pnpx|bunx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec)\s+(?:-\S*\s+)*(?:create-[\w.-]+|@[\w.-]+\/create(?:-[\w.-]+)?|degit|tiged|giget)\b)/;

/**
 * The first line of each fenced block (by the line of its opening fence) that holds a scaffold
 * command, or 0 when none does. Read once per block, so a long block costs one pass.
 */
const SCAFFOLD_LINE = new WeakMap<LineStructure, Map<number, number>>();

function firstScaffoldLine(s: LineStructure, open: number): number {
  let blocks = SCAFFOLD_LINE.get(s);
  if (!blocks) SCAFFOLD_LINE.set(s, (blocks = new Map()));
  let first = blocks.get(open);
  if (first === undefined) {
    first = 0;
    for (let n = open + 1; s.opener.get(n) === open; n++) {
      if (SCAFFOLD_RE.test(s.lines[n - 1] ?? '')) {
        first = n;
        break;
      }
    }
    blocks.set(open, first);
  }
  return first;
}

/**
 * Was the command at column `start` of line `lineNo` placed in a project the reader has just
 * scaffolded: a scaffold command earlier on its line or earlier in its fenced block, and the
 * directory the command runs in (`dir`, from a `cd`) one this repository does not have?
 */
function inScaffoldedProject(
  s: LineStructure,
  lineNo: number,
  lineText: string,
  start: number,
  dir: string | null | undefined,
  fileDir: string,
  tree: RepoTree,
): boolean {
  if (dir === undefined || dir === null || dir === '.') return false;
  if (resolveHintDirs([dir], '.', tree).length > 0 || resolveHintDirs([dir], fileDir, tree).length > 0) return false;
  if (SCAFFOLD_RE.test(lineText.slice(0, start))) return true;
  const open = s.opener.get(lineNo);
  if (open === undefined) return false;
  const first = firstScaffoldLine(s, open);
  return first !== 0 && first < lineNo;
}

/**
 * #437: the mentions {@link packageManagerHits} finds, less those that run in a package the
 * repository's manager (`preferred`) does not install. The package manager is decided per package
 * from the repository map: the nearest directory at or above it with a lockfile or a
 * `packageManager` field decides, so a nested workspace with its own lockfile is kept apart from
 * the root's. A package with neither that the root's workspace does not include has no known manager.
 *
 * A mention is tied to the package it runs in by the directory-context reader: a `cd` or directory
 * flag on its own line, an earlier `cd` of its block, an earlier step of its procedure, then the
 * instruction file's own package. It counts only when that package is installed by `preferred`,
 * and no directory the text around it names is a package its own manager installs (`cd apps/desktop`
 * where `apps/desktop` keeps a yarn.lock, then `yarn install`). Text that says the command runs at the
 * repository root wins over the directories the text names.
 *
 * Returns the function that lists a file's counted mentions in `content` (the file's text, or an
 * edited copy of it).
 */
export function placedPackageManagerHits(
  context: RepoContext,
  preferred: string,
  own: ReadonlySet<string> = ownPackageNames(context),
): (file: InstructionFile, content: string) => PackageManagerHit[] {
  const tree = treeFor(context);
  const map = repoMapOf(tree);
  const members = new Set((context.workspaces ?? []).map((ws) => ws.dir));
  const managerFor = (dir: string): string => {
    const root = packageManagerRoot(map, dir);
    if (root && root.dir !== '.') return root.manager;
    const pkg = packageRootOf(map, dir, ['package.json']);
    return pkg !== '.' && !members.has(pkg) ? 'unknown' : preferred;
  };
  return (file, content) => {
    const hits = packageManagerHits(file, content, preferred, own);
    if (hits.length === 0) return hits;
    const rel = path.relative(context.repoRoot, path.dirname(file.path)).split(path.sep).join('/') || '.';
    const fileDir = rel.startsWith('..') || path.isAbsolute(rel) ? '.' : rel;
    let structure: LineStructure | undefined;
    let lineOf: ((offset: number) => number) | undefined;
    let startOf: ((offset: number) => number) | undefined;
    const contexts = new Map<number, ReturnType<typeof directoryContext>>();
    const segmentsByLine = new Map<number, LineSegments>();
    return hits.filter((hit) => {
      structure ??= lineStructure(content);
      lineOf ??= lineNumberIndex(content);
      startOf ??= lineStartIndex(content);
      const lineNo = lineOf(hit.index);
      const lineText = structure.lines[lineNo - 1] ?? '';
      const start = hit.index - startOf(hit.index);
      let segments = segmentsByLine.get(lineNo);
      if (!segments) segmentsByLine.set(lineNo, (segments = lineSegments(lineText)));
      const onLine = lineDirectory(lineText, segments, start, start + hit.text.length, fileDir, tree);
      if (onLine === null) return false;
      let dc = contexts.get(lineNo);
      if (!dc) contexts.set(lineNo, (dc = directoryContext(structure, lineNo, hit.text, tree, fileDir)));
      if (onLine === undefined && dc.blockCd.any && dc.blockCd.dir === null) return false;
      if (inScaffoldedProject(structure, lineNo, lineText, start, onLine ?? (dc.blockCd.any ? dc.blockCd.dir : undefined), fileDir, tree)) return false;
      const atRoot = onLine === undefined && dc.framing().explicitRoot;
      const candidates = atRoot ? [] : dc.candidates();
      const manager = hit.text.split(/\s+/)[0]!.toLowerCase();
      const places = [...(onLine !== undefined ? [onLine] : []), ...candidates.map((c) => c.dir)];
      if (places.some((dir) => managerFor(dir) === manager)) return false;
      const home =
        onLine ??
        (atRoot
          ? '.'
          : (candidates.find((c) => c.source === 'block-cd') ??
              candidates.filter((c) => c.source === 'earlier-step').at(-1) ??
              candidates.find((c) => c.source === 'file'))?.dir ?? '.');
      return managerFor(home) === preferred;
    });
  };
}
