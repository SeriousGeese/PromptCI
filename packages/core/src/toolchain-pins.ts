/**
 * #471 (S1): a declared toolchain pin that disagrees with the instructions or with CI. Run as
 * part of manifest-consistency, as two checks:
 *
 * - `manifest-toolchain-pin-instruction` (S1-I): an instruction file states a toolchain version
 *   ("Node 18", "pnpm v11", `nvm use 20`, `npm i -g pnpm@11`) that disagrees with the nearest exact
 *   or floor pin at or above the file's directory. A floor statement ("Node 20+") disagrees only
 *   with a pin below it, a ceiling ("at most") only with one above it; a range or a list is not
 *   judged. Negated mentions, release facts ("added in Node 17", "On Python 3.11, …") and Rust
 *   MSRV lines are not read. A Node mention below `engines.node`, or a Python one below
 *   `requires-python`, is the existing version checks' finding and is not reported again.
 * - `manifest-toolchain-pin-ci` (S1-C): no CI step in a pin's scope sets up a version that
 *   satisfies it, and at least one sets up a version explicitly. A step's scope is the pin file it
 *   reads, else the nearest pin at or above the directories its job works in. A matrix that
 *   includes the pin, a step that reads the pin file, or one whose version cannot be read, keeps
 *   the pin quiet. Rust pins are never reported here: rustup lets `rust-toolchain.toml` override
 *   whatever CI installs.
 *
 * Compared at the precision that changes what an agent sees: the major for Node and the package
 * managers, major.minor for Python, Go, Rust and Bun.
 *
 * Unscored `info` hints until holdout precision supports scoring them (#471). Deterministic and
 * offline: pins are read through the scan's tree, CI from `workflows.sources`.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { RepoContext } from './repo-context.js';
import type { PromptCiIssue } from './types.js';
import type { RepoTree } from './repo-tree.js';
import { treeFor } from './repo-tree.js';
import { UNSCORED_TAG } from './health-score.js';
import { fileIdPath } from './finding-id.js';
import { MAX_MANIFEST_BYTES, nearestAtOrAbove, repoMapOf, type MapDir, type RepoMap } from './repo-map.js';
import { ciSetupSteps, type CiSetupStep } from './ci-alignment.js';
import { lineTester, negationTester } from './package-manager-hits.js';
import { isReleaseFact, numberInSamePhrase } from './version-mention.js';
import {
  TOOLCHAIN_PIN_SOURCES,
  TOOLCHAIN_PRECISION,
  compareVersionsAt,
  isBelowFloor,
  parseToolchainVersion,
  readNodeEngineVersion,
  readPythonVersion,
  readToolchainPins,
  satisfiesPin,
  type ToolchainPin,
  type ToolchainTool,
} from './manifest-versions.js';

const ALL_TOOLS: readonly ToolchainTool[] = ['node', 'python', 'go', 'rust', 'bun', 'pnpm', 'yarn', 'npm'];

const TOOL_LABELS: Readonly<Record<ToolchainTool, string>> = {
  node: 'Node.js', python: 'Python', go: 'Go', rust: 'Rust', bun: 'Bun', pnpm: 'pnpm', yarn: 'Yarn', npm: 'npm',
};

/** The tools a pin file can pin: an unreadable one leaves only these unknown. */
function toolsOf(fileName: string): readonly ToolchainTool[] {
  switch (fileName) {
    case '.nvmrc':
    case '.node-version':
      return ['node'];
    case '.python-version':
    case 'pyproject.toml':
      return ['python'];
    case '.go-version':
    case 'go.mod':
      return ['go'];
    case 'rust-toolchain':
    case 'rust-toolchain.toml':
      return ['rust'];
    case 'package.json':
      return ['pnpm', 'yarn', 'npm', 'bun'];
    default:
      return ALL_TOOLS;
  }
}

/** A pin with where it is: its directory (`.` = root) and repo-relative path. */
type LocatedPin = ToolchainPin & { dir: string; path: string };

type DirPins = { pins: LocatedPin[]; unknown: ReadonlySet<ToolchainTool> };

/** Reads the pins of one map directory through the tree, once per directory. */
function pinReader(tree: RepoTree): (entry: MapDir) => DirPins {
  const cache = new Map<string, DirPins>();
  return (entry) => {
    const cached = cache.get(entry.dir);
    if (cached) return cached;
    const pins: LocatedPin[] = [];
    const unknown = new Set<ToolchainTool>();
    for (const name of [...entry.files, ...entry.linked].sort()) {
      if (!TOOLCHAIN_PIN_SOURCES.includes(name)) continue;
      const rel = entry.dir === '.' ? name : `${entry.dir}/${name}`;
      const read = tree.readText(path.join(tree.root, rel), { maxBytes: MAX_MANIFEST_BYTES });
      if (read.state === 'found') {
        for (const pin of readToolchainPins(name, read.content)) pins.push({ ...pin, dir: entry.dir, path: rel });
      } else if (read.state !== 'missing') {
        // Unfetched, unreadable, too large or a link out of the tree: what it pins is unknown.
        for (const tool of toolsOf(name)) unknown.add(tool);
      }
    }
    const result = { pins, unknown };
    cache.set(entry.dir, result);
    return result;
  };
}

type Kind = ToolchainPin['kind'];

/** The pins of `tool` (of `kinds`) in the nearest directory at or above `dir` that has any. */
function nearestPins(
  map: RepoMap,
  read: (entry: MapDir) => DirPins,
  tool: ToolchainTool,
  dir: string,
  kinds: readonly Kind[],
): LocatedPin[] | 'unknown' | null {
  const found = nearestAtOrAbove(map, dir, (entry) => {
    const here = read(entry);
    if (here.unknown.has(tool)) return 'unknown';
    const pins = here.pins.filter((p) => p.tool === tool && kinds.includes(p.kind));
    return pins.length > 0 ? pins : undefined;
  });
  return found === null || found === 'unknown' ? found : found.value;
}

function hashId(check: string, key: string): string {
  return `${check}-${crypto.createHash('sha1').update(key).digest('hex').slice(0, 12)}`;
}

/** A repo-relative path safe inside a Markdown code span. */
function shownPath(rel: string): string {
  return rel.replace(/[`\r\n]/g, '');
}

// ── S1-I: instructions ───────────────────────────────────────────────────────

type Form = 'exact' | 'floor' | 'ceiling';

type Mention = {
  tool: ToolchainTool;
  nums: number[];
  /** As written: `18`, `3.12`. */
  stated: string;
  form: Form;
  index: number;
  line: number;
};

/**
 * Toolchain version statements; group 1 is the version. Lowercase `node` counts only before
 * `v` or `@` (`node v20`, `node@20`): "node 2" is as often a graph or cluster node.
 */
const MENTION_RES: ReadonlyArray<[ToolchainTool, RegExp]> = [
  ['node', /\b(?:Node(?:\.js|JS)?|node\.js|nodejs)(?:\s+version)?\s*(?:v|@|>=|≥|\^|~)?\s*v?(\d+(?:\.(?:\d+|x)){0,2})(?![\w.-]*\/)/g],
  ['node', /\bnode(?:\s*v|@)(\d+(?:\.(?:\d+|x)){0,2})(?![\w.-]*\/)/g],
  ['node', /\b(?:nvm|fnm)\s+(?:install|use)\s+v?(\d+(?:\.\d+){0,2})/g],
  ['python', /\bPython\s*(?:version\s*)?(?:>=|≥)?\s*(3\.\d+)(?![\w/])/gi],
  ['python', /\b(?:uv\s+python\s+(?:install|pin)|pyenv\s+(?:install|local|global))\s+(3\.\d+)/g],
  ['go', /\b(?:Go|Golang|golang)(?:\s+version)?\s*(?:>=|≥)?\s*v?(1\.\d+(?:\.(?:\d+|x))?)(?![\w/])/g],
  ['go', /\bgo(1\.\d+(?:\.\d+)?)\b/g],
  ['rust', /\b(?:Rust|rustc)(?:\s+version)?\s*(?:>=|≥)?\s*v?(1\.\d+(?:\.\d+)?)(?![\w/])/g],
  ['rust', /\brustup\s+(?:toolchain\s+install|default|override\s+set|install)\s+(1\.\d+(?:\.\d+)?)/g],
  ['pnpm', /\bpnpm(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/gi],
  ['yarn', /\b[Yy]arn(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/g],
  ['bun', /\b[Bb]un(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+\.\d+(?:\.\d+)?)(?![\w/])/g],
  ['npm', /\bnpm(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/g],
];

/**
 * Words right before the tool name that make the mention a fact about a release or a context,
 * not the version to use: "added in", "on Python 3.11, …", "compatible with", "tested on".
 */
const CONTEXT_BEFORE_RE =
  /\b(?:added|introduced|new|available|built(?:\s+into)?|between|deprecated|removed|dropped|drop|since|as\s+of|starting|before|after|prior\s+to|until|older\s+than|newer\s+than|below|above|on|under|from|with|for|in|like|e\.g\.|compat(?:ible|ibility)?(?:\s+with)?|support(?:s|ed|ing)?(?:\s+for)?|tested(?:\s+(?:on|with))?)\s+(?:the\s+)?$/i;
/** Negation shortly before the mention, beyond what the line-level tester reads. */
const NEGATION_BEFORE_RE = /\b(?:not|never|don'?t|do\s+not|avoid|no\s+longer|instead\s+of|rather\s+than|unlike)\b[^.;:]{0,40}$/i;
/** Rust lines about the minimum supported version, which is not the toolchain to run. */
const MSRV_RE = /\bMSRV\b|minimum\s+supported\s+rust|rust-version/i;
const TOOL_NAME_TAIL_RE = /\b(?:Node(?:\.js|JS)?|node(?:\.js|js)?|Python|Go|Golang|golang|Rust|rustc|pnpm|[Yy]arn|[Bb]un|npm)\s*$/i;

const FLOOR_AFTER_RE = /^(?:\.x)?(?:\s*\([^)]{0,20}\))?\s*(?:\+|or\s+(?:later|newer|higher|above|greater)|and\s+(?:up|above|later|newer)|\(?LTS\)?\s+or\s+(?:later|newer|higher))/i;
const FLOOR_BEFORE_RE = /(?:>=|≥|\bat\s+least\b|\bminimum\b|\bmin\.|\brequires?\b|\brequired\b)[^.;]{0,30}$/i;
const CEILING_BEFORE_RE = /\b(?:maximum|max\.|at\s+most|up\s+to)\b[^.;]{0,30}$/i;
const RANGE_AFTER_RE = /^\s*(?:-|–|—|to|through|thru|\.\.)\s*(?:[A-Za-z.]+\s*)?v?\d/;
const LIST_AFTER_RE = /^\s*(?:,|\/|or|and)\s*(?:[A-Za-z.]+\s*)?v?\d/;

/** Characters read on each side of a mention for its context. */
const WINDOW = 80;

/** Every toolchain version statement an instruction file makes that S1 judges. */
export function toolchainMentions(content: string): Mention[] {
  const negated = negationTester(content);
  const msrvLine = lineTester(content, (line) => MSRV_RE.test(line));
  const out: Mention[] = [];
  const seen = new Set<string>();
  const lineStarts = [0];
  for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) lineStarts.push(at + 1);
  /** 0-based index of the line holding `index`. */
  const lineIndexOf = (index: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  for (const [tool, source] of MENTION_RES) {
    const re = new RegExp(source.source, source.flags);
    for (let m = re.exec(content); m !== null; m = re.exec(content)) {
      const value = m[1]!;
      const end = m.index + m[0].length;
      const line = lineIndexOf(m.index);
      const lineStart = lineStarts[line]!;
      const lineEnd = line + 1 < lineStarts.length ? lineStarts[line + 1]! - 1 : content.length;
      // Bounded windows: every test below reads at most this much, so one long line stays linear.
      const before = content.slice(Math.max(lineStart, m.index - WINDOW), m.index);
      const after = content.slice(end, Math.min(lineEnd, end + WINDOW));
      const nums = parseToolchainVersion(value);
      if (!nums || nums.length === 0) continue;
      if (tool === 'python' && nums[0] !== 3) continue;
      if (tool === 'go' && nums[0] !== 1) continue;
      if ((tool === 'pnpm' || tool === 'yarn' || tool === 'npm') && nums[0]! > 30) continue; // a count, not a version
      if (/^\.\d/.test(after) || /^[\w-]/.test(after)) continue; // part of a longer token
      if (negated(m.index) || NEGATION_BEFORE_RE.test(before) || isReleaseFact(content, m.index)) continue;
      if (!numberInSamePhrase(content, m)) continue;
      if (CONTEXT_BEFORE_RE.test(before.replace(TOOL_NAME_TAIL_RE, ''))) continue;
      if (tool === 'rust' && msrvLine(m.index)) continue;
      if (RANGE_AFTER_RE.test(after) || LIST_AFTER_RE.test(after)) continue; // a range or a list: not judged
      let form: Form = 'exact';
      const head = content.slice(Math.max(lineStart, end - value.length - WINDOW), end - value.length);
      if (FLOOR_AFTER_RE.test(after) || /(?:>=|≥)\s*v?$/.test(head) || FLOOR_BEFORE_RE.test(before)) form = 'floor';
      else if (CEILING_BEFORE_RE.test(before)) form = 'ceiling';
      const key = `${line}:${tool}:${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ tool, nums, stated: value, form, index: m.index, line: line + 1 });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Does a stated version (in `form`) disagree with `pin`? Compared at the shorter of the two, at most the tool's precision. */
function mentionDisagrees(pin: ToolchainPin, nums: readonly number[], form: Form): boolean {
  if (pin.version === null) return false;
  const k = Math.min(TOOLCHAIN_PRECISION[pin.tool], nums.length, pin.version.length);
  if (k === 0) return false;
  const d = compareVersionsAt(pin.version, nums, k);
  if (pin.kind === 'floor') return form !== 'ceiling' && d > 0; // a statement below the minimum
  if (form === 'floor') return d < 0;
  if (form === 'ceiling') return d > 0;
  return d !== 0;
}

function statedText(m: Mention): string {
  return m.form === 'floor' ? `${m.stated}+` : m.form === 'ceiling' ? `at most ${m.stated}` : m.stated;
}

function checkInstructions(context: RepoContext, map: RepoMap, read: (entry: MapDir) => DirPins): PromptCiIssue[] {
  // Owned by the existing version checks: a mention below the root engines.node or requires-python.
  const engines = readNodeEngineVersion(context.packageJson.enginesNode);
  const requiresPython = context.manifests.pyproject ? readPythonVersion(context.manifests.pyproject) : null;

  const issues: PromptCiIssue[] = [];
  for (const file of context.files) {
    if (file.aliasOf) continue;
    const rel = fileIdPath(file);
    const dir = path.posix.dirname(rel);
    const groups = new Map<string, { mention: Mention; pin: LocatedPin; lines: number[] }>();
    for (const mention of toolchainMentions(file.content)) {
      if (mention.tool === 'node' && engines && isBelowFloor([mention.nums[0]!], engines.floor)) continue;
      if (mention.tool === 'python' && requiresPython && isBelowFloor([mention.nums[0]!, mention.nums[1] ?? 0], requiresPython.floor)) continue;
      const pins = nearestPins(map, read, mention.tool, dir, ['exact', 'floor']);
      if (pins === null || pins === 'unknown') continue;
      for (const pin of pins) {
        if (!mentionDisagrees(pin, mention.nums, mention.form)) continue;
        const key = `${mention.tool}:${statedText(mention)}:${pin.path}:${pin.line}`;
        const group = groups.get(key);
        if (group) group.lines.push(mention.line);
        else groups.set(key, { mention, pin, lines: [mention.line] });
      }
    }
    for (const { mention, pin, lines } of groups.values()) {
      const tool = TOOL_LABELS[mention.tool];
      const stated = statedText(mention);
      const pinAbs = path.join(context.repoRoot, pin.path);
      const shownFile = shownPath(rel);
      const shownPin = shownPath(pin.path);
      const where = lines.map((l) => `${shownFile}:${l}`).join(', ');
      issues.push({
        id: hashId('manifest-toolchain-pin-instruction', `${rel}:${mention.tool}:${stated}:${pin.path}:${pin.kind}`),
        severity: 'info',
        category: 'conflict',
        title: `Possible toolchain mismatch: \`${shownFile}\` says ${tool} ${stated}, but \`${shownPin}\` pins \`${pin.display}\``,
        summary:
          `\`${shownFile}\` states ${tool} ${stated} (${where}), but \`${shownPin}\` (line ${pin.line}), the nearest ${tool} ` +
          `pin at or above it, ${pin.kind === 'floor' ? 'requires at least' : 'pins'} \`${pin.display}\`. An agent following ` +
          `the instruction may install or run a different ${tool} version from the one the project pins, and see ` +
          `different install, lockfile or lint behaviour. This finding does not count toward the health score.`,
        filePaths: [file.path, pinAbs],
        locations: [
          ...lines.map((startLine) => ({ filePath: file.path, startLine })),
          { filePath: pinAbs, startLine: pin.line },
        ],
        evidence: [
          `${shownFile}:${lines[0]} says ${tool} ${stated}`,
          `${shownPin}:${pin.line} ${pin.kind === 'floor' ? 'sets the minimum' : 'pins'} ${pin.display}`,
        ],
        recommendation:
          `Consider aligning them: update the instruction to ${tool} ${pin.version ? pin.version.join('.') : pin.display}, or ` +
          `point the agent at \`${shownPin}\` instead of repeating the version (for example \`nvm use\` reads \`.nvmrc\`, ` +
          `and Corepack reads \`packageManager\`).`,
        confidence: 0.6,
        tags: [UNSCORED_TAG],
      });
    }
  }
  return issues;
}

// ── S1-C: CI ─────────────────────────────────────────────────────────────────

/** The input that makes a setup step read the pin file instead, per tool. */
const READ_THE_PIN: Partial<Record<ToolchainTool, string>> = {
  node: '`actions/setup-node` with `node-version-file`',
  python: '`actions/setup-python` with `python-version-file`',
  go: '`actions/setup-go` with `go-version-file`',
  bun: '`oven-sh/setup-bun` with `bun-version-file`',
  pnpm: '`pnpm/action-setup` with `package_json_file`',
};

function pinKey(pin: LocatedPin): string {
  return `${pin.path}:${pin.line}:${pin.tool}:${pin.kind}`;
}

function shownValues(values: readonly string[]): string {
  const shown = [...new Set(values.map((v) => (/^[\w.*-]{1,32}$/.test(v) ? v : '(unreadable)')))].sort();
  return shown.join(', ');
}

function checkCi(context: RepoContext, map: RepoMap, read: (entry: MapDir) => DirPins): PromptCiIssue[] {
  const steps = ciSetupSteps(context);
  if (steps.length === 0) return [];
  type State = { pin: LocatedPin; exercised: boolean; disagreeing: CiSetupStep[] };
  const states = new Map<string, State>();
  const stateOf = (pin: LocatedPin): State => {
    const key = pinKey(pin);
    let state = states.get(key);
    if (!state) states.set(key, (state = { pin, exercised: false, disagreeing: [] }));
    return state;
  };
  const pinsInFile = (rel: string): LocatedPin[] => {
    const entry = map.dirs.get(path.posix.dirname(rel));
    return entry ? read(entry).pins.filter((p) => p.path === rel) : [];
  };

  for (const step of steps) {
    if (step.reads.length > 0) {
      // Reads the pin itself: consistent by construction.
      for (const file of step.reads) {
        for (const pin of pinsInFile(file)) if (step.tool === null || pin.tool === step.tool) stateOf(pin).exercised = true;
      }
      continue;
    }
    if (step.tool === null) continue;
    const tool = step.tool;
    const kinds: Kind[] = tool === 'python' ? ['exact', 'range'] : ['exact', 'floor'];
    const governing = new Map<string, LocatedPin>();
    for (const dir of step.dirs) {
      const pins = nearestPins(map, read, tool, dir, kinds);
      if (pins === null || pins === 'unknown') continue;
      for (const pin of pins) governing.set(pinKey(pin), pin);
    }
    if (governing.size === 0) continue;
    const parsed = step.values.map(parseToolchainVersion).filter((v): v is number[] => v !== null && v.length > 0);
    // A version this cannot read, or one the step takes from the pin: the pin may well be what it runs.
    if (step.unresolved || step.readsGoverningPin || parsed.length < step.values.length) {
      for (const pin of governing.values()) stateOf(pin).exercised = true;
      continue;
    }
    if (parsed.length === 0) continue; // no explicit version: whatever the runner has
    for (const pin of governing.values()) {
      const state = stateOf(pin);
      if (parsed.some((v) => satisfiesPin(pin, v) !== false)) state.exercised = true;
      else state.disagreeing.push(step);
    }
  }

  const issues: PromptCiIssue[] = [];
  for (const { pin, exercised, disagreeing } of states.values()) {
    if (exercised || disagreeing.length === 0) continue;
    // rustup: a rust-toolchain file overrides the toolchain a CI step installs.
    if (pin.tool === 'rust') continue;
    if (pin.version === null && pin.kind !== 'range') continue;
    const tool = TOOL_LABELS[pin.tool];
    const ci = shownValues(disagreeing.flatMap((s) => s.values));
    const shownPin = shownPath(pin.path);
    const pinAbs = path.join(context.repoRoot, pin.path);
    const sites = disagreeing.map((s) => `${shownPath(s.filePath)}:${s.line}`);
    const workflowAbs = [...new Set(disagreeing.map((s) => path.join(context.repoRoot, s.filePath)))];
    const reading = READ_THE_PIN[pin.tool];
    const verb = pin.kind === 'range' ? 'requires' : pin.kind === 'floor' ? 'requires at least' : 'pins';
    issues.push({
      id: hashId('manifest-toolchain-pin-ci', `${pin.path}:${pin.tool}:${pin.kind}`),
      severity: 'info',
      category: 'conflict',
      title: `Possible toolchain mismatch: CI sets up ${tool} ${ci}, but \`${shownPin}\` ${verb} \`${pin.display}\``,
      summary:
        `No CI step that works under \`${pin.dir === '.' ? '.' : shownPath(pin.dir)}\` sets up a ${tool} version matching ` +
        `\`${shownPin}\` (line ${pin.line}); ${disagreeing.length === 1 ? 'the step that sets one up is' : 'the steps that set one up are'} ` +
        `${sites.join(', ')}. An agent that follows the pin may see different install, lockfile or lint behaviour from CI. ` +
        `This finding does not count toward the health score.`,
      filePaths: [pinAbs, ...workflowAbs],
      locations: [
        { filePath: pinAbs, startLine: pin.line },
        ...disagreeing.map((s) => ({ filePath: path.join(context.repoRoot, s.filePath), startLine: s.line })),
      ],
      evidence: [
        `${shownPin}:${pin.line} ${verb} ${pin.display}`,
        ...disagreeing.map((s) => `${shownPath(s.filePath)}:${s.line} ${s.action} sets up ${tool} ${shownValues(s.values)}`),
      ],
      recommendation:
        `Consider aligning them, or reading the version from the pin file` +
        (reading ? ` (for example ${reading})` : '') +
        '.',
      confidence: 0.6,
      tags: [UNSCORED_TAG],
    });
  }
  return issues;
}

/** #471: both S1 checks. Silent when nothing disagrees. */
export function checkToolchainPins(context: RepoContext): PromptCiIssue[] {
  const tree = treeFor(context);
  const map = repoMapOf(tree);
  const read = pinReader(tree);
  return [...checkInstructions(context, map, read), ...checkCi(context, map, read)];
}
