#!/usr/bin/env node
/**
 * S1 prototype (#365): declared toolchain pins against the versions that instruction files state
 * and that CI uses, over the precision bench's TRAIN clones only.
 *
 *   node s1-scan.mjs <cacheDir> [outFile]
 *
 * <cacheDir> holds the clones as <cacheDir>/<set>/<name>, at the commits pinned in
 * benchmarks/precision/corpus/<set>/<name>.json. Only the train sets are read (audit, heldout,
 * fresh, fresh2): the holdout sets are never listed, opened or read, not even their corpus files.
 *
 * Plain Node, no dependencies, offline, read-only. No clock, randomness or environment in the
 * output: every directory listing is sorted, so two runs give byte-identical JSON.
 *
 * The output cites evidence as org/repo@sha12:path:line and carries no third-party text.
 *
 * This is a research prototype, not a detector. It also counts the three hint candidates the
 * issue lists (global installs, curl-pipe-sh setup, missing lockfiles) so their prevalence can
 * be cited.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRAIN_SETS = ['audit', 'heldout', 'fresh', 'fresh2'];
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = path.resolve(HERE, '../../../../benchmarks/precision/corpus');

// ── Walking the clone ────────────────────────────────────────────────────────

/** Never descended into: VCS and install output, and trees that are not the project (repo-map.ts). */
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'target', '.venv', 'venv', 'worktrees', '.worktrees',
  'fixtures', 'fixture', '__fixtures__', 'testdata', 'test-data', 'test_data',
  'docs', 'doc', 'documentation', 'vendor', 'vendored', 'third_party', 'third-party', 'thirdparty',
  'examples', 'example', 'samples', 'sample', 'snapshots', '__snapshots__',
]);
/** Directories a test suite keeps its inputs in: a pin there is test data (deno's tests/specs). */
const SKIP_PATH_RE = /(^|\/)(tests?\/(specs|data|packages|fixtures?)|crates\/[^/]+\/resources|crates\/[^/]+\/tests)(\/|$)/;

function walk(root) {
  const out = [];
  const visit = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const r = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || SKIP_PATH_RE.test(r)) continue;
        // .github is kept (workflows); other dot-directories only for agent rule folders.
        if (e.name.startsWith('.') && rel === '' && !KEEP_DOT_DIRS.has(e.name)) continue;
        if (e.name.startsWith('.') && rel !== '' && !(rel === '.github' || rel.startsWith('.github/'))) continue;
        visit(r);
      } else if (e.isFile()) {
        out.push(r);
      }
    }
  };
  visit('');
  return out;
}
const KEEP_DOT_DIRS = new Set(['.github', '.cursor', '.windsurf', '.devin', '.kiro', '.roo', '.amazonq', '.junie', '.clinerules', '.claude']);

/**
 * The clones have core.symlinks=false: a symlink is a small file holding its target's path.
 * Returns the target (repo-relative) when `rel` looks like such a stub, else null.
 */
function symlinkStubTarget(root, rel, text) {
  if (text.length === 0 || text.length > 200 || /[\r\n]/.test(text) || /\s/.test(text)) return null;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), text));
  if (target.startsWith('..')) return null;
  return fs.existsSync(path.join(root, target)) ? target : null;
}

function readText(root, rel) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, rel), 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return null;
  }
  const target = symlinkStubTarget(root, rel, text);
  if (target !== null) {
    try {
      return { text: fs.readFileSync(path.join(root, target), 'utf8'), stubOf: target };
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      return null;
    }
  }
  return { text, stubOf: null };
}

const lines = (text) => text.split(/\r?\n/);
const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
/** `a` is `b` or an ancestor of it ('' is the root). */
const isAncestorDir = (a, b) => a === '' || b === a || b.startsWith(a + '/');

// ── Versions ─────────────────────────────────────────────────────────────────

/** Components compared per tool: what changes behaviour an agent would see. */
const PRECISION = { node: 1, python: 2, go: 2, rust: 2, pnpm: 1, yarn: 1, npm: 1, bun: 2 };

/**
 * A version token: `20`, `v20.11.1`, `3.12`, `3.14t`, `1.24.x`, `go1.26.2`, `pnpm@10.33.4+sha512...`.
 * Returns { nums, wildcard } or null for a name (`lts/*`, `latest`, `stable`, `nightly-…`) or
 * anything with an operator: those need a registry or a resolver to read, and S1 stays offline.
 */
function parseVersion(raw) {
  if (raw === undefined || raw === null) return null;
  let s = String(raw).trim().replace(/^['"]|['"]$/g, '');
  s = s.replace(/^(go|v|V)(?=\d)/, '').replace(/\+.*$/, '');
  const m = /^(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:t|-[0-9A-Za-z.]+)?$/.exec(s);
  if (!m) return null;
  const nums = [];
  let wildcard = false;
  for (const p of [m[1], m[2], m[3]]) {
    if (p === undefined) break;
    if (p === 'x' || p === '*') {
      wildcard = true;
      break;
    }
    nums.push(parseInt(p, 10));
  }
  return { nums, wildcard };
}

function cmp(a, b, k) {
  for (let i = 0; i < k; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
const fmt = (nums) => nums.join('.');

/**
 * A pin: { tool, kind, nums, raw, path, line }. kind:
 *  - exact: .nvmrc, .node-version, .python-version, .tool-versions, mise.toml, rust-toolchain,
 *    .go-version, go.mod `toolchain`, packageManager. What a developer is told to run.
 *  - floor: go.mod `go`, the minimum toolchain (go.dev/ref/mod#go-mod-file-go).
 *  - range: requires-python, compared with CI only (instruction mentions of it are
 *    manifest-consistency's python-version check).
 */
/** Does `other` (a single version) disagree with `pin`? Compared at the shorter of the two. */
function disagreesWithPin(pin, nums, otherKind = 'exact') {
  const p = PRECISION[pin.tool];
  const k = Math.min(p, nums.length, pin.kind === 'range' ? p : pin.nums.length);
  if (k === 0) return false;
  if (pin.kind === 'floor') return cmp(nums, pin.nums, k) < 0; // below the minimum
  if (pin.kind === 'range') return !inPythonRange(pin.spec, nums);
  // exact pin
  if (otherKind === 'floor') return cmp(pin.nums, nums, k) < 0; // "Node 22+" and the pin is 20
  if (otherKind === 'ceiling') return cmp(pin.nums, nums, k) > 0;
  return cmp(pin.nums, nums, k) !== 0;
}

/** PEP 440 specifier set, at major.minor: `>=3.11,!=3.15.*`, `>=3.11.5,<3.15`, `>= 3.10`. */
function parsePythonSpec(spec) {
  const parts = spec.split(',').map((s) => s.trim()).filter(Boolean);
  const clauses = [];
  for (const part of parts) {
    const m = /^(~=|===|==|!=|>=|<=|>|<)\s*(\d+)(?:\.(\d+|\*))?(?:\.(\d+|\*))?/.exec(part);
    if (!m) return null;
    const nums = [parseInt(m[2], 10)];
    if (m[3] !== undefined && m[3] !== '*') nums.push(parseInt(m[3], 10));
    const patch = m[4] !== undefined && m[4] !== '*' ? parseInt(m[4], 10) : undefined;
    clauses.push({ op: m[1], nums, patch, star: /\*/.test(part) });
  }
  return clauses;
}
/** Is interpreter line `nums` (major.minor) allowed by the spec? A line counts as allowed if any patch of it is. */
function inPythonRange(clauses, nums) {
  const v = [nums[0], nums[1] ?? 0];
  for (const c of clauses) {
    const d = cmp(v, c.nums, 2);
    switch (c.op) {
      case '>=':
      case '~=':
        if (d < 0) return false;
        break;
      case '>':
        if (d < 0 || (d === 0 && c.patch === undefined)) return false;
        break;
      case '<':
        if (d > 0 || (d === 0 && (c.patch === undefined || c.patch === 0))) return false;
        break;
      case '<=':
        if (d > 0) return false;
        break;
      case '==':
      case '===':
        if (c.nums.length >= 2 && d !== 0) return false;
        break;
      case '!=':
        if (c.star && c.nums.length >= 2 && d === 0) return false;
        break;
    }
  }
  return true;
}

// ── Pins ─────────────────────────────────────────────────────────────────────

const TOOL_VERSIONS_NAMES = { nodejs: 'node', node: 'node', python: 'python', golang: 'go', go: 'go', rust: 'rust', bun: 'bun', pnpm: 'pnpm', yarn: 'yarn' };

function firstValueLine(text) {
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) {
    const t = ls[i].replace(/#.*$/, '').trim();
    if (t !== '') return { value: t.split(/\s+/)[0], line: i + 1 };
  }
  return null;
}

/** Read every pin file among `files`. */
/** A pin under a test or evaluation tree is an input of the test suite, not the project's toolchain. */
const TEST_TREE_RE = /(^|\/)(tests?|truth|resources|benches)\//;

function readPins(root, files) {
  const pins = [];
  const unreadable = [];
  const add = (tool, kind, raw, rel, line, extra = {}) => {
    const v = parseVersion(raw);
    if (!v || v.nums.length === 0) {
      unreadable.push({ tool, raw: String(raw), path: rel, line });
      return;
    }
    pins.push({ tool, kind, nums: v.nums, raw: String(raw), path: rel, line, dir: dirOf(rel), ...extra });
  };
  for (const rel of files) {
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    if (TEST_TREE_RE.test(rel)) continue;
    if (!/^(\.nvmrc|\.node-version|\.python-version|\.tool-versions|\.?mise\.toml|rust-toolchain(\.toml)?|go\.mod|\.go-version|package\.json|pyproject\.toml)$/.test(base)) continue;
    const r = readText(root, rel);
    if (!r) continue;
    const text = r.text;
    if (base === '.nvmrc' || base === '.node-version') {
      const f = firstValueLine(text);
      if (f) add('node', 'exact', f.value, rel, f.line);
    } else if (base === '.python-version') {
      const f = firstValueLine(text);
      if (f) add('python', 'exact', f.value, rel, f.line);
    } else if (base === '.go-version') {
      const f = firstValueLine(text);
      if (f) add('go', 'exact', f.value, rel, f.line);
    } else if (base === '.tool-versions') {
      lines(text).forEach((l, i) => {
        const m = /^\s*([A-Za-z0-9_-]+)\s+(\S+)/.exec(l.replace(/#.*$/, ''));
        if (m && TOOL_VERSIONS_NAMES[m[1]]) add(TOOL_VERSIONS_NAMES[m[1]], 'exact', m[2], rel, i + 1);
      });
    } else if (base === 'mise.toml' || base === '.mise.toml') {
      let inTools = false;
      lines(text).forEach((l, i) => {
        const h = /^\s*\[([^\]]+)\]/.exec(l);
        if (h) inTools = h[1].trim() === 'tools';
        const m = inTools && /^\s*"?([A-Za-z0-9_-]+)"?\s*=\s*["']([^"']+)["']/.exec(l);
        if (m && TOOL_VERSIONS_NAMES[m[1]]) add(TOOL_VERSIONS_NAMES[m[1]], 'exact', m[2], rel, i + 1);
      });
    } else if (base === 'rust-toolchain.toml' || base === 'rust-toolchain') {
      const ls = lines(text);
      let found = false;
      ls.forEach((l, i) => {
        const m = /^\s*channel\s*=\s*["']([^"']+)["']/.exec(l);
        if (m) {
          found = true;
          add('rust', 'exact', m[1], rel, i + 1);
        }
      });
      if (!found && base === 'rust-toolchain') {
        const f = firstValueLine(text);
        if (f && !f.value.startsWith('[')) add('rust', 'exact', f.value, rel, f.line);
      }
    } else if (base === 'go.mod') {
      lines(text).forEach((l, i) => {
        const g = /^go\s+(\S+)/.exec(l);
        if (g) add('go', 'floor', g[1], rel, i + 1);
        const t = /^toolchain\s+(\S+)/.exec(l);
        if (t) add('go', 'exact', t[1], rel, i + 1);
      });
    } else if (base === 'package.json') {
      let obj;
      try {
        obj = JSON.parse(text);
      } catch (error) {
        throw new Error(`Invalid JSON in ${rel}`, { cause: error });
      }
      if (typeof obj?.packageManager === 'string') {
        const m = /^(pnpm|yarn|npm|bun)@(.+)$/.exec(obj.packageManager);
        const line = lines(text).findIndex((l) => l.includes('"packageManager"')) + 1;
        if (m) add(m[1], 'exact', m[2], rel, line);
      }
      if (typeof obj?.engines?.node === 'string') {
        // Not an S1 pin: read only so a mention manifest-consistency already reports is not re-reported.
        const line = lines(text).findIndex((l) => /"node"\s*:/.test(l)) + 1;
        pins.push({ tool: 'node', kind: 'engines', raw: obj.engines.node, nums: [], path: rel, line, dir: dirOf(rel) });
      }
    } else if (base === 'pyproject.toml') {
      lines(text).forEach((l, i) => {
        const m = /^\s*requires-python\s*=\s*["']([^"']+)["']/.exec(l);
        if (!m) return;
        const spec = parsePythonSpec(m[1]);
        if (spec) pins.push({ tool: 'python', kind: 'range', raw: m[1], nums: [], spec, path: rel, line: i + 1, dir: dirOf(rel) });
        else unreadable.push({ tool: 'python', raw: m[1], path: rel, line: i + 1 });
      });
    }
  }
  return { pins, unreadable };
}

/** The engines.node floor (lowest major any alternative allows), for de-duplication only. */
function enginesFloor(raw) {
  let lowest = null;
  for (const alt of raw.split('||')) {
    const m = /(\d+)/.exec(alt);
    if (m && /^\s*(>=|\^|~|>)?\s*v?\d/.test(alt.trim())) {
      const n = parseInt(m[1], 10) + (/^\s*>\s*v?\d+\s*$/.test(alt) ? 1 : 0);
      if (lowest === null || n < lowest) lowest = n;
    }
  }
  return lowest;
}

/** The pin of `tool` nearest at or above `dir` (a nested pin governs its subtree). */
function nearestPins(pins, tool, dir, kinds) {
  let best = null;
  for (const p of pins) {
    if (p.tool !== tool || !kinds.includes(p.kind) || !isAncestorDir(p.dir, dir)) continue;
    if (best === null || p.dir.length > best[0].dir.length) best = [p];
    else if (p.dir === best[0].dir) best.push(p);
  }
  return best ?? [];
}

// ── A small YAML reader (workflow subset) ────────────────────────────────────

/**
 * Enough YAML for GitHub workflows and composite actions: block maps and sequences, flow
 * sequences, quoted and plain scalars, block scalars. Anchors and multi-document files are read
 * as plain text. Each map and sequence carries `$line` (1-based) per key/item, and `$comment`
 * per key for a trailing comment (a SHA-pinned action's version comment).
 */
function parseYaml(text) {
  const raw = lines(text);
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i];
    if (/^\s*(#|$)/.test(l) || /^(---|\.\.\.)\s*$/.test(l)) continue;
    const indent = l.length - l.trimStart().length;
    rows.push({ i, indent, text: l.trimStart() });
  }
  let pos = 0;

  const stripComment = (s) => {
    let q = null;
    for (let j = 0; j < s.length; j++) {
      const ch = s[j];
      if (q) {
        if (ch === q) q = null;
      } else if (ch === '"' || ch === "'") {
        if (j === 0 || /[\s:[{,]/.test(s[j - 1])) q = ch;
      } else if (ch === '#' && (j === 0 || /\s/.test(s[j - 1]))) {
        return [s.slice(0, j).trimEnd(), s.slice(j + 1).trim()];
      }
    }
    return [s.trimEnd(), null];
  };
  const scalar = (s) => {
    const t = s.trim();
    if (/^".*"$/.test(t)) return t.slice(1, -1).replace(/\\"/g, '"');
    if (/^'.*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
    return t;
  };
  const splitFlow = (inner) => {
    const items = [];
    let depth = 0;
    let q = null;
    let cur = '';
    for (const ch of inner) {
      if (q) {
        if (ch === q) q = null;
        cur += ch;
      } else if (ch === '"' || ch === "'") {
        q = ch;
        cur += ch;
      } else if (ch === '[' || ch === '{') {
        depth++;
        cur += ch;
      } else if (ch === ']' || ch === '}') {
        depth--;
        cur += ch;
      } else if (ch === ',' && depth === 0) {
        items.push(cur);
        cur = '';
      } else cur += ch;
    }
    if (cur.trim() !== '') items.push(cur);
    return items.map((x) => x.trim());
  };
  const flowValue = (s) => {
    const t = s.trim();
    if (t.startsWith('[') && t.endsWith(']')) return splitFlow(t.slice(1, -1)).map(flowValue);
    if (t.startsWith('{') && t.endsWith('}') && !t.startsWith('{{')) {
      const obj = {};
      for (const part of splitFlow(t.slice(1, -1))) {
        const m = /^("[^"]*"|'[^']*'|[^:]+):\s*(.*)$/.exec(part);
        if (m) obj[scalar(m[1])] = flowValue(m[2]);
      }
      return obj;
    }
    return scalar(t);
  };
  /** A value written after `key:` on the same line, continuing an unbalanced flow collection. */
  const inlineValue = (first) => {
    let s = first;
    const balance = (x) => (x.match(/[[{]/g) || []).length - (x.match(/[\]}]/g) || []).length;
    if (/^[[{]/.test(s.trim()) && !s.trim().startsWith('${{')) {
      while (balance(s) > 0 && pos < rows.length) {
        s += ' ' + stripComment(rows[pos].text)[0];
        pos++;
      }
    }
    return flowValue(s);
  };
  const blockScalar = (parentIndent) => {
    const out = [];
    const start = rows[pos - 1].i + 1;
    let j = start;
    while (j < raw.length) {
      const l = raw[j];
      if (l.trim() !== '' && l.length - l.trimStart().length <= parentIndent) break;
      out.push(l.trim());
      j++;
    }
    while (pos < rows.length && rows[pos].i < j) pos++;
    return out.join('\n');
  };

  const KEY_RE = /^("[^"]*"|'[^']*'|[^\s"'#][^:#]*?)\s*:(?:\s+(.*)|\s*)$/;

  function parseMapEntries(obj, indent, firstText, firstLine) {
    // firstText: an entry already split off a "- " item, or null.
    const lineOf = (obj.$line ??= {});
    const commentOf = (obj.$comment ??= {});
    const entry = (text, line, ind) => {
      const [body, comment] = stripComment(text);
      const m = KEY_RE.exec(body);
      if (!m) return false;
      const key = scalar(m[1]);
      lineOf[key] = line;
      if (comment) commentOf[key] = comment;
      const rest = m[2];
      if (rest !== undefined && rest !== '') {
        if (/^[|>][-+0-9]*$/.test(rest)) obj[key] = blockScalar(ind);
        else obj[key] = inlineValue(rest);
      } else if (pos < rows.length && (rows[pos].indent > ind || (rows[pos].indent === ind && rows[pos].text.startsWith('- ')))) {
        obj[key] = parseNode(rows[pos].indent);
      } else {
        obj[key] = null;
      }
      return true;
    };
    if (firstText !== null) entry(firstText, firstLine, indent);
    while (pos < rows.length && rows[pos].indent === indent && !rows[pos].text.startsWith('- ') && rows[pos].text !== '-') {
      const r = rows[pos];
      pos++;
      if (!entry(r.text, r.i + 1, indent)) break;
    }
    return obj;
  }

  function parseNode(indent) {
    if (pos >= rows.length) return null;
    const r = rows[pos];
    if (r.text.startsWith('- ') || r.text === '-') {
      const list = [];
      list.$line = [];
      while (pos < rows.length && rows[pos].indent === indent && (rows[pos].text.startsWith('- ') || rows[pos].text === '-')) {
        const item = rows[pos];
        pos++;
        const rest = item.text === '-' ? '' : item.text.slice(2);
        const itemIndent = indent + 2 + (rest.length - rest.trimStart().length);
        list.$line.push(item.i + 1);
        if (rest.trim() === '') {
          list.push(pos < rows.length && rows[pos].indent > indent ? parseNode(rows[pos].indent) : null);
        } else if (KEY_RE.test(stripComment(rest.trim())[0]) && !/^[[{"']/.test(rest.trim())) {
          list.push(parseMapEntries({}, itemIndent, rest.trim(), item.i + 1));
        } else {
          list.push(inlineValue(stripComment(rest)[0]));
        }
      }
      return list;
    }
    return parseMapEntries({}, indent, null, 0);
  }
  try {
    return rows.length === 0 ? null : parseNode(rows[0].indent);
  } catch {
    return null;
  }
}

// ── CI ───────────────────────────────────────────────────────────────────────

/** Setup actions and the inputs that carry a toolchain version (or a file to read it from). */
const SETUP_ACTIONS = {
  'actions/setup-node': { tool: 'node', inputs: ['node-version'], fileInput: 'node-version-file' },
  'actions/setup-python': { tool: 'python', inputs: ['python-version'], fileInput: 'python-version-file' },
  'astral-sh/setup-uv': { tool: 'python', inputs: ['python-version'] },
  'actions/setup-go': { tool: 'go', inputs: ['go-version'], fileInput: 'go-version-file' },
  'oven-sh/setup-bun': { tool: 'bun', inputs: ['bun-version'], fileInput: 'bun-version-file' },
  'pnpm/action-setup': { tool: 'pnpm', inputs: ['version'], fileInput: 'package_json_file' },
  'pnpm/setup': { tool: 'pnpm', inputs: ['version'], fileInput: 'package_json_file' },
  'dtolnay/rust-toolchain': { tool: 'rust', inputs: ['toolchain'], refIsVersion: true },
  'actions-rust-lang/setup-rust-toolchain': { tool: 'rust', inputs: ['toolchain'] },
  'moonrepo/setup-rust': { tool: 'rust', inputs: ['channel'] },
};
/** Actions that, given no version input, set up the version the repo pins. */
const READS_PIN_BY_DEFAULT = { 'moonrepo/setup-rust': true, 'pnpm/action-setup': true, 'astral-sh/setup-uv': true };
const CONTAINER_TOOLS = { node: 'node', python: 'python', golang: 'go', rust: 'rust', 'oven/bun': 'bun' };

const isMap = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * Resolve a workflow value to literal version strings: a literal, `${{ matrix.k }}` (the job's
 * matrix list and include entries), `${{ env.K }}` (step, job, workflow env), `${{ inputs.k }}`
 * (a composite action's or reusable workflow's input default). Anything else is unresolved.
 */
function resolveValue(value, scope) {
  if (value === null || value === undefined) return { values: [], unresolved: null };
  if (Array.isArray(value)) {
    const vs = value.flatMap((v) => resolveValue(v, scope).values);
    return { values: vs, unresolved: null, matrix: true };
  }
  const s = String(value).trim();
  const expr = /^\$\{\{\s*([A-Za-z_]+)\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(s);
  if (!expr) {
    if (s.includes('${{')) return { values: [], unresolved: s };
    return { values: [s], unresolved: null };
  }
  const [, ns, key] = expr;
  if (ns === 'matrix' && isMap(scope.matrix)) {
    const vals = [];
    const direct = scope.matrix[key];
    if (Array.isArray(direct)) vals.push(...direct.filter((v) => typeof v === 'string'));
    else if (typeof direct === 'string' && !direct.includes('${{')) vals.push(direct);
    if (Array.isArray(scope.matrix.include)) {
      for (const inc of scope.matrix.include) if (isMap(inc) && typeof inc[key] === 'string') vals.push(inc[key]);
    }
    return vals.length > 0 ? { values: vals, unresolved: null, matrix: true } : { values: [], unresolved: s };
  }
  if (ns === 'env') {
    for (const env of [scope.stepEnv, scope.jobEnv, scope.workflowEnv]) {
      if (isMap(env) && typeof env[key] === 'string' && !env[key].includes('${{')) return { values: [env[key]], unresolved: null };
    }
  }
  if (ns === 'inputs' && isMap(scope.inputs) && isMap(scope.inputs[key])) {
    const d = scope.inputs[key].default;
    if (typeof d === 'string' && d !== '' && !d.includes('${{')) return { values: [d], unresolved: null, fromDefault: true };
  }
  return { values: [], unresolved: s };
}

/** Every toolchain version a workflow or composite action asks for. */
function readCi(root, files) {
  const uses = [];
  const ciFiles = files.filter((f) => /^\.github\/(workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/.test(f));
  for (const rel of ciFiles) {
    const r = readText(root, rel);
    if (!r) continue;
    const doc = parseYaml(r.text);
    if (!isMap(doc)) continue;
    const composite = rel.startsWith('.github/actions/');
    const inputs = composite ? doc.inputs : doc.on?.workflow_call?.inputs;
    const jobs = composite ? { '(composite)': { steps: doc.runs?.steps } } : isMap(doc.jobs) ? doc.jobs : {};
    for (const jobId of Object.keys(jobs)) {
      const job = jobs[jobId];
      if (!isMap(job)) continue;
      const scope = { matrix: job.strategy?.matrix, jobEnv: job.env, workflowEnv: doc.env, inputs };
      const wd = typeof job.defaults?.run?.['working-directory'] === 'string' ? job.defaults.run['working-directory'] : null;
      const jobLine = jobs.$line?.[jobId] ?? 0;
      // A job container image (not services: those are databases, not the toolchain).
      const container = typeof job.container === 'string' ? job.container : isMap(job.container) ? job.container.image : null;
      if (typeof container === 'string' && !container.includes('${{')) {
        const m = /^(?:docker\.io\/)?(?:library\/)?(node|python|golang|rust|oven\/bun):([^\s@]+)/.exec(container);
        if (m) {
          const tag = /^v?\d+(?:\.\d+)*/.exec(m[2]);
          uses.push({
            path: rel, line: job.$line?.container ?? jobLine, job: jobId, action: 'container', tool: CONTAINER_TOOLS[m[1]],
            values: tag ? [tag[0]] : [], unresolved: tag ? null : container, matrix: false, file: null, dirs: wd ? [wd] : [],
          });
        }
      }
      const steps = Array.isArray(job.steps) ? job.steps : [];
      // The directories the job works in: working-directory (job default or per step), every
      // step's cache-dependency-path, and a `cd <dir>` that starts a run line. A setup step itself
      // has no directory; the job's work says which package's pin governs it.
      const stepDirs = [];
      for (const st of steps) {
        if (!isMap(st)) continue;
        if (typeof st['working-directory'] === 'string') stepDirs.push(st['working-directory']);
        const cache = isMap(st.with) ? st.with['cache-dependency-path'] : undefined;
        if (typeof cache === 'string') for (const p of cache.split(/\n/)) if (p.trim() && !p.includes('*')) stepDirs.push(dirOf(p.trim().replace(/^\.\//, '')));
        if (typeof st.run === 'string') {
          for (const l of st.run.split('\n')) {
            const cd = /^\s*cd\s+([\w./@-]+)\s*(?:&&|;|$)/.exec(l);
            if (cd && !cd[1].startsWith('/') && !cd[1].startsWith('..') && cd[1] !== '-') stepDirs.push(cd[1]);
          }
        }
      }
      steps.forEach((step, idx) => {
        if (!isMap(step) || typeof step.uses !== 'string') return;
        const [name, ref = ''] = step.uses.split('@');
        const spec = SETUP_ACTIONS[name.toLowerCase()];
        if (!spec) return;
        const w = isMap(step.with) ? step.with : {};
        const stepScope = { ...scope, stepEnv: step.env };
        const line = steps.$line?.[idx] ?? 0;
        let values = [];
        let unresolved = null;
        let matrix = false;
        let source = null;
        for (const key of spec.inputs) {
          if (w[key] === undefined || w[key] === null || w[key] === '') continue;
          const res = resolveValue(w[key], stepScope);
          values = res.values;
          unresolved = res.unresolved;
          matrix = Boolean(res.matrix);
          source = res.fromDefault ? `inputs default` : `with.${key}`;
          break;
        }
        // dtolnay/rust-toolchain: the ref names the toolchain (@1.89.0, @stable); a SHA-pinned ref
        // says it in the trailing comment ("# stable branch", "# 1.89.0").
        if (values.length === 0 && unresolved === null && spec.refIsVersion) {
          const comment = (step.$comment?.uses ?? '').split(/\s+/)[0];
          const named = /^[0-9a-f]{40}$/.test(ref) ? comment : ref;
          if (named && named !== 'master') {
            values = [named];
            source = /^[0-9a-f]{40}$/.test(ref) ? 'ref comment' : 'ref';
          }
        }
        let file = null;
        if (spec.fileInput && typeof w[spec.fileInput] === 'string') file = w[spec.fileInput].replace(/^\.\//, '');
        const dirs = [...new Set([...(wd ? [wd] : []), ...stepDirs].map((d) => d.replace(/^\.\//, '').replace(/\/$/, '')).filter((d) => !d.includes('$')))].sort();
        uses.push({ path: rel, line, job: jobId, action: name.toLowerCase(), tool: spec.tool, values, unresolved, matrix, source, file, dirs });
      });
    }
  }
  return uses;
}

// ── Instruction files ────────────────────────────────────────────────────────

/** What PromptCI scans by default (discovery.ts): agent files at any depth, the rest at the root. */
function instructionTier(rel) {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  if (/^(CLAUDE|CLAUDE\.local|AGENTS|AGENTS\.override|GEMINI)\.md$/.test(base)) return 'agent';
  if (rel === 'AGENT.md' || rel === '.cursorrules' || rel === '.windsurfrules' || rel === '.clinerules' || rel === '.roorules') return 'agent';
  if (/^(\.cursor\/rules\/|\.clinerules\/|\.windsurf\/rules\/|\.devin\/|\.kiro\/steering\/|\.roo\/rules|\.amazonq\/rules\/|\.junie\/|\.claude\/rules\/)/.test(rel)) return 'agent';
  if (rel === '.github/copilot-instructions.md' || /^\.github\/instructions\/.+\.instructions\.md$/.test(rel)) return 'agent';
  if (/^(README|CONTRIBUTING|DEVELOPMENT|ARCHITECTURE|QA|CODING_STANDARDS|CONVENTIONS|GUIDELINES)\.md$/.test(rel)) return 'doc';
  return null;
}

/**
 * Toolchain version statements. Each regex's last group is the version; the match must not sit
 * inside a longer token (`python3.12/site-packages`, `node_modules`).
 */
const MENTION_RES = [
  ['node', /\b(?:Node(?:\.js|JS)?|node)(?:\s+version)?\s*(?:v|@|>=|≥|\^|~)?\s*v?(\d+(?:\.(?:\d+|x)){0,2})(?![\w.-]*\/)/g],
  ['node', /\b(?:nvm|fnm)\s+(?:install|use)\s+v?(\d+(?:\.\d+){0,2})/g],
  ['python', /\bPython\s*(?:version\s*)?(?:>=|≥)?\s*(3\.\d+)(?![\w/])/gi],
  ['python', /\b(?:uv\s+python\s+(?:install|pin)|pyenv\s+(?:install|local|global)|--python[=\s]|-p\s)\s*(3\.\d+)/g],
  ['go', /\b(?:Go|Golang|golang)(?:\s+version)?\s*(?:>=|≥)?\s*v?(1\.\d+(?:\.(?:\d+|x))?)(?![\w/])/g],
  ['go', /\bgo(1\.\d+(?:\.\d+)?)\b/g],
  ['rust', /\b(?:Rust|rustc)(?:\s+version)?\s*(?:>=|≥)?\s*v?(1\.\d+(?:\.\d+)?)(?![\w/])/g],
  ['rust', /\brustup\s+(?:toolchain\s+install|default|override\s+set|install)\s+(1\.\d+(?:\.\d+)?)/g],
  ['pnpm', /\bpnpm(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/gi],
  ['yarn', /\b[Yy]arn(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/g],
  ['bun', /\b[Bb]un(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+\.\d+(?:\.\d+)?)(?![\w/])/g],
  ['npm', /\bnpm(?:\s+version)?\s*(?:@|v|>=)?\s*v?(\d+(?:\.\d+){0,2})(?![\w/])/g],
];

/** Words before a mention that make it a fact about the release, not the version to use. */
const RELEASE_FACT_RE = /\b(?:added|introduced|new|available|built(?:\s+into)?|between|deprecated|removed|dropped|drop|since|as of|starting|before|prior to|until|older than|newer than|below|above|on|under|from|with|for|in|like|e\.g\.|compat(?:ible|ibility)?(?: with)?|support(?:s|ed|ing)?(?: for)?|tested(?: on| with)?)\s+(?:the\s+)?$/i;
const NEGATION_RE = /\b(?:not|never|don'?t|do not|avoid|no longer|instead of|rather than|unlike)\b[^.;:]{0,40}$/i;
const FLOOR_AFTER_RE = /^(?:\.x)?(?:\s*\([^)]{0,20}\))?\s*(?:\+|\s*or\s+(?:later|newer|higher|above|greater)|\s*and\s+(?:up|above|later|newer)|\s*(?:LTS\s+)?or\s+(?:later|newer|higher))/i;
const FLOOR_BEFORE_RE = /(?:>=|≥|\bat\s+least|\bminimum|\bmin\.?|\brequires?|\bv?\d+\s*\+?\s*$)[^.;]{0,30}$/i;
const CEILING_BEFORE_RE = /\b(?:maximum|max\.?|at\s+most|up\s+to)\b[^.;]{0,30}$/i;
const RANGE_AFTER_RE = /^\s*(?:-|–|—|to|through|thru|\.\.)\s*(?:[A-Za-z.]+\s*)?v?(\d+(?:\.\d+)?)/;
const LIST_AFTER_RE = /^\s*(?:,|\/|or|and)\s*(?:v?\d+(?:\.\d+)?)/;
const MSRV_RE = /\bMSRV\b|minimum supported rust|rust-version/i;

function readMentions(root, files) {
  const mentions = [];
  const stubs = [];
  const scanned = new Set(files.filter((f) => instructionTier(f)));
  for (const rel of files) {
    const tier = instructionTier(rel);
    if (!tier) continue;
    const r = readText(root, rel);
    if (!r) continue;
    if (r.stubOf) {
      stubs.push({ path: rel, target: r.stubOf });
      // The target is read under its own path when it is an instruction file itself; otherwise
      // (CONTRIBUTING.md -> docs/contributing.md) it is read here, under the link's path.
      if (scanned.has(r.stubOf)) continue;
    }
    lines(r.text).forEach((text, i) => {
      for (const [tool, re] of MENTION_RES) {
        re.lastIndex = 0;
        for (let m = re.exec(text); m !== null; m = re.exec(text)) {
          const value = m[m.length - 1];
          const start = m.index;
          const end = m.index + m[0].length;
          const before = text.slice(0, start);
          const after = text.slice(end);
          const v = parseVersion(value);
          if (!v || v.nums.length === 0) continue;
          let form = 'exact';
          let excluded = null;
          if (tool === 'python' && v.nums[0] !== 3) continue;
          if (tool === 'go' && v.nums[0] !== 1) continue;
          if ((tool === 'pnpm' || tool === 'yarn' || tool === 'npm') && v.nums[0] > 30) continue; // a count, not a version
          if (/\.\d/.test(after.slice(0, 2)) || /^[\w-]/.test(after)) continue; // part of a longer token
          if (NEGATION_RE.test(before)) excluded = 'negated';
          else if (tool === 'rust' && MSRV_RE.test(text)) excluded = 'msrv';
          else if (RELEASE_FACT_RE.test(before.replace(/\b(?:Node(?:\.js)?|Python|Go|Golang|Rust|pnpm|[Yy]arn|[Bb]un|npm)\s*$/, ''))) excluded = 'release-fact-or-context';
          let other = null;
          const range = RANGE_AFTER_RE.exec(after);
          if (!excluded && range) {
            form = 'range';
            other = parseVersion(range[1])?.nums ?? null;
          } else if (!excluded && LIST_AFTER_RE.test(after)) {
            form = 'list';
          } else if (FLOOR_AFTER_RE.test(after) || /(?:>=|≥)\s*v?$/.test(text.slice(0, m.index + m[0].length - value.length))) {
            form = 'floor';
          } else if (FLOOR_BEFORE_RE.test(before) && /\b(at least|minimum|min\.?|requires?)\b|>=|≥/i.test(before.slice(-40))) {
            form = 'floor';
          } else if (CEILING_BEFORE_RE.test(before)) {
            form = 'ceiling';
          }
          mentions.push({ tool, nums: v.nums, raw: value, form, other, excluded, tier, path: rel, line: i + 1, dir: dirOf(rel), text: text.trim().slice(0, 160) });
        }
      }
    });
  }
  // One mention per (file, line, tool, value): two regexes may read the same text.
  const seen = new Set();
  return {
    stubs,
    mentions: mentions.filter((m) => {
      const k = `${m.path}:${m.line}:${m.tool}:${fmt(m.nums)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }),
  };
}

// ── Comparing ────────────────────────────────────────────────────────────────

function compareRepo(repo, pins, ci, mentions) {
  const findings = [];
  const suppressed = [];
  const consistent = [];
  const ev = (p, l) => `${repo.slug}@${repo.sha12}:${p}${l ? `:${l}` : ''}`;

  // Instruction side: nearest exact pin or go.mod floor at or above the instruction file.
  for (const m of mentions) {
    const pinsHere = nearestPins(pins, m.tool, m.dir, ['exact', 'floor']);
    if (pinsHere.length === 0) continue;
    if (m.excluded) {
      suppressed.push({ reason: m.excluded, mention: ev(m.path, m.line), tool: m.tool, stated: m.raw });
      continue;
    }
    // Owned by manifest-consistency: a Node mention below the root engines.node floor.
    if (m.tool === 'node') {
      const eng = pins.find((p) => p.kind === 'engines' && p.dir === '');
      const floor = eng ? enginesFloor(eng.raw) : null;
      if (floor !== null && m.nums[0] < floor) {
        suppressed.push({ reason: 'owned-by:manifest-node-version-mismatch', mention: ev(m.path, m.line), tool: m.tool, stated: m.raw });
        continue;
      }
    }
    if (m.tool === 'python') {
      const req = pins.find((p) => p.kind === 'range' && p.dir === '');
      if (req && req.spec.some((c) => (c.op === '>=' || c.op === '~=') && cmp(m.nums, c.nums, 2) < 0)) {
        suppressed.push({ reason: 'owned-by:manifest-python-version-mismatch', mention: ev(m.path, m.line), tool: m.tool, stated: m.raw });
        continue;
      }
    }
    for (const pin of pinsHere) {
      let bad;
      if (m.form === 'list') bad = false; // a list of supported versions: not judged in the prototype
      else if (m.form === 'range' && m.other) bad = disagreesWithPin(pin, m.nums, 'floor') || disagreesWithPin(pin, m.other, 'ceiling');
      else bad = disagreesWithPin(pin, m.nums, m.form === 'range' ? 'floor' : m.form);
      const rec = {
        side: 'instruction', tool: m.tool, tier: m.tier, form: m.form, stated: m.raw,
        pin: `${pin.path}=${pin.raw.replace(/\+sha\d+\..*$/, '')}`, pinKind: pin.kind,
        pinEvidence: ev(pin.path, pin.line), otherEvidence: ev(m.path, m.line),
      };
      (bad ? findings : consistent).push(rec);
    }
  }

  // CI side. Every CI step that sets up a tool is matched to the pins that govern it: the file
  // it reads, else the pin nearest the directories its job works in, else the root pin. A test
  // matrix, or separate jobs on several versions, is normal; what S1 reports is a pin that NO CI
  // step in its scope runs ("the pinned version is never exercised"), with every disagreeing step
  // as evidence. Per-step disagreements are kept as `stepDisagreements`, not reported.
  const exists = (rel) => pins.some((p) => p.path === rel);
  const scopeOf = new Map(); // pin -> { exercised, steps: [] }
  const touch = (pin) => {
    if (!scopeOf.has(pin)) scopeOf.set(pin, { exercised: false, how: null, steps: [] });
    return scopeOf.get(pin);
  };
  const stepDisagreements = [];
  for (const u of ci) {
    const kinds = u.tool === 'python' ? ['exact', 'range'] : ['exact', 'floor'];
    const dirs = u.dirs.length > 0 ? u.dirs : [''];
    const governing = [];
    for (const d of dirs) for (const p of nearestPins(pins, u.tool, d, kinds)) if (!governing.includes(p)) governing.push(p);
    if (u.file && exists(u.file)) {
      // Reads the pin itself: consistent by construction.
      for (const p of pins.filter((x) => x.path === u.file && x.tool === u.tool)) Object.assign(touch(p), { exercised: true, how: `${u.action} reads ${u.file}` });
      consistent.push({ side: 'ci', tool: u.tool, ci: `${u.action} ${u.file}`, otherEvidence: ev(u.path, u.line), byConstruction: true });
      continue;
    }
    if (u.values.length === 0) {
      // No version input: some actions then read the pin themselves (moonrepo/setup-rust reads
      // rust-toolchain.toml; pnpm/action-setup reads the root packageManager; setup-uv lets uv
      // read .python-version / requires-python).
      if (u.unresolved === null && READS_PIN_BY_DEFAULT[u.action]) {
        // pnpm/action-setup reads the ROOT package.json unless package_json_file says otherwise.
        const reads = u.tool === 'pnpm' ? governing.filter((p) => p.path === 'package.json') : governing;
        for (const p of reads) Object.assign(touch(p), { exercised: true, how: `${u.action} with no version input` });
      }
      continue;
    }
    const parsed = u.values.map((raw) => ({ raw, v: parseVersion(raw) })).filter((x) => x.v && x.v.nums.length > 0);
    if (parsed.length === 0) continue;
    for (const pin of governing) {
      const scope = touch(pin);
      const bad = parsed.filter((x) => disagreesWithPin(pin, x.v.nums)).map((x) => x.raw);
      const rec = {
        tool: u.tool, action: u.action, job: u.job, source: u.source ?? null, matrix: u.matrix,
        ci: u.values.join(','), pin: `${pin.path}=${pin.raw.replace(/\+sha\d+\..*$/, '')}`, pinKind: pin.kind, evidence: ev(u.path, u.line),
      };
      scope.steps.push(rec);
      if (bad.length < parsed.length) Object.assign(scope, { exercised: true, how: scope.how ?? `${u.action} ${u.values.join(',')} at ${ev(u.path, u.line)}` });
      // A matrix that includes the pin is not a step disagreement either.
      if (bad.length > 0 && !(u.matrix && bad.length < parsed.length)) stepDisagreements.push({ ...rec, disagreeing: bad.join(',') });
    }
  }
  for (const [pin, scope] of scopeOf) {
    if (scope.steps.length === 0 && !scope.exercised) continue;
    const rec = { side: 'ci', tool: pin.tool, pin: `${pin.path}=${pin.raw.replace(/\+sha\d+\..*$/, '')}`, pinKind: pin.kind, pinEvidence: ev(pin.path, pin.line) };
    if (scope.exercised) {
      consistent.push({ ...rec, exercisedBy: scope.how });
    } else if (pin.tool === 'rust') {
      // rustup: a rust-toolchain file overrides the default toolchain a CI step installs
      // (rust-lang.github.io/rustup/overrides.html), so the step's version is nominal.
      suppressed.push({ ...rec, reason: 'rustup-toolchain-file-overrides-ci', ciSteps: scope.steps.map((s) => `${s.action} ${s.ci} at ${s.evidence}`) });
    } else {
      findings.push({ ...rec, ciVersions: [...new Set(scope.steps.map((s) => s.ci))].sort().join(','), ciEvidence: scope.steps.map((s) => s.evidence) });
    }
  }
  // Pin against pin in one directory (.nvmrc and .node-version, .go-version and go.mod): not S1's
  // trigger, recorded to size it as an extension.
  const pinConflicts = [];
  const comparable = pins.filter((p) => p.kind === 'exact' || p.kind === 'floor');
  for (let i = 0; i < comparable.length; i++) {
    for (let j = i + 1; j < comparable.length; j++) {
      const [a, b] = [comparable[i], comparable[j]];
      if (a.tool !== b.tool || a.dir !== b.dir || a.path === b.path) continue;
      const exact = a.kind === 'exact' ? a : b.kind === 'exact' ? b : null;
      const other = exact === a ? b : a;
      if (!exact) continue;
      const bad = other.kind === 'floor' ? disagreesWithPin(other, exact.nums) : disagreesWithPin(exact, other.nums);
      if (bad) pinConflicts.push({ tool: a.tool, a: `${a.path}=${a.raw}`, b: `${b.path}=${b.raw}`, evidence: [ev(a.path, a.line), ev(b.path, b.line)] });
    }
  }
  return { findings, suppressed, consistent, stepDisagreements, pinConflicts };
}

// ── Hint candidates ──────────────────────────────────────────────────────────

const CURL_PIPE_RE = /\b(?:curl|wget)\b[^|\n`]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?)\b|\b(?:sh|bash)\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|\b(?:sh|bash)\s+<\(\s*(?:curl|wget)\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]*\|\s*iex\b/;
const GLOBAL_INSTALL_RES = [
  ['npm -g', /\bnpm\s+(?:i|install|add)\b[^\n`|;&]*\s(?:-g|--global)\b|\bnpm\s+(?:-g|--global)\s+(?:i|install)\b/],
  ['pnpm -g', /\bpnpm\s+(?:add|i|install)\b[^\n`|;&]*\s(?:-g|--global)\b/],
  ['yarn global', /\byarn\s+global\s+add\b/],
  ['bun -g', /\bbun\s+(?:add|i|install)\b[^\n`|;&]*\s(?:-g|--global)\b/],
  ['cargo install', /\bcargo\s+install\s+(?!--path\b)(?!\.)[\w-]/],
  ['go install', /\bgo\s+install\s+[\w.-]+\/[^\s`]*@/],
  ['uv tool install', /\buv\s+tool\s+install\b/],
  ['pipx install', /\bpipx\s+install\b/],
  ['pip --user', /\bpip3?\s+install\b[^\n`]*--user\b|\bsudo\s+pip3?\s+install\b/],
  ['gem install', /\bgem\s+install\b/],
  ['brew install', /\bbrew\s+install\b/],
  ['apt install', /\b(?:apt|apt-get)\s+install\b/],
];

function readHints(root, files) {
  const curl = [];
  const global = [];
  for (const rel of files) {
    const tier = instructionTier(rel);
    if (!tier) continue;
    const r = readText(root, rel);
    if (!r || r.stubOf) continue;
    lines(r.text).forEach((text, i) => {
      if (CURL_PIPE_RE.test(text)) curl.push({ tier, path: rel, line: i + 1, text: text.trim().slice(0, 160) });
      for (const [kind, re] of GLOBAL_INSTALL_RES) {
        if (re.test(text)) global.push({ kind, tier, path: rel, line: i + 1, text: text.trim().slice(0, 160) });
      }
    });
  }
  return { curl, global };
}

const LOCKFILES = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'],
  python: ['uv.lock', 'poetry.lock', 'pdm.lock', 'Pipfile.lock', 'pylock.toml'],
  cargo: ['Cargo.lock'],
  go: ['go.sum'],
};

/** Package roots whose dependencies no lockfile at or above them pins. */
function readMissingLockfiles(root, files) {
  const fileSet = new Set(files);
  const has = (dir, names, upward) => {
    for (let d = dir; ; d = dirOf(d)) {
      for (const n of names) if (fileSet.has(d === '' ? n : `${d}/${n}`)) return true;
      if (!upward || d === '') return false;
    }
  };
  const out = [];
  for (const rel of files) {
    if (TEST_TREE_RE.test(rel)) continue;
    const base = rel.slice(rel.lastIndexOf('/') + 1);
    const dir = dirOf(rel);
    if (base === 'package.json') {
      const r = readText(root, rel);
      let obj;
      try {
        obj = JSON.parse(r?.text ?? '');
      } catch (error) {
        throw new Error(`Invalid JSON in ${rel}`, { cause: error });
      }
      const deps = Object.keys(obj?.dependencies ?? {}).length + Object.keys(obj?.devDependencies ?? {}).length;
      if (deps > 0 && !has(dir, LOCKFILES.npm, true)) out.push({ ecosystem: 'npm', path: rel, deps, private: obj?.private === true });
    } else if (base === 'pyproject.toml') {
      const t = readText(root, rel)?.text ?? '';
      const deps = /^\s*dependencies\s*=\s*\[\s*["']/m.test(t) || /^\[tool\.poetry\.dependencies\]/m.test(t);
      const reqs = files.some((f) => dirOf(f) === dir && /^requirements[^/]*\.txt$/.test(f.slice(f.lastIndexOf('/') + 1)));
      if (deps && !has(dir, LOCKFILES.python, true)) out.push({ ecosystem: 'python', path: rel, requirementsTxt: reqs });
    } else if (base === 'Cargo.toml') {
      const t = readText(root, rel)?.text ?? '';
      if (/^\[(?:workspace|package)\]/m.test(t) && !has(dir, LOCKFILES.cargo, true)) {
        // A workspace member is locked by its workspace root's Cargo.lock.
        out.push({ ecosystem: 'cargo', path: rel, workspaceRoot: /^\[workspace\]/m.test(t) });
      }
    } else if (base === 'go.mod') {
      const t = readText(root, rel)?.text ?? '';
      if (/^require\b/m.test(t) && !has(dir, LOCKFILES.go, false)) out.push({ ecosystem: 'go', path: rel });
    }
  }
  return out;
}

function groupPins(pins, ev) {
  const groups = new Map();
  for (const p of pins) {
    const value = p.raw.replace(/\+sha\d+\..*$/, '');
    const key = `${p.tool}\u0000${p.kind}\u0000${value}`;
    if (!groups.has(key)) groups.set(key, { tool: p.tool, kind: p.kind, value, count: 0, evidence: [] });
    const g = groups.get(key);
    g.count++;
    if (g.evidence.length < 3) g.evidence.push(ev(p.path, p.line));
  }
  return [...groups.values()];
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const [cacheDir, outFile] = process.argv.slice(2);
  if (!cacheDir) {
    process.stderr.write('usage: node s1-scan.mjs <cacheDir> [outFile]\n');
    process.exit(2);
  }
  const repos = [];
  for (const set of TRAIN_SETS) {
    const names = fs.readdirSync(path.join(CORPUS_DIR, set)).filter((f) => f.endsWith('.json')).sort();
    for (const file of names) {
      const meta = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, set, file), 'utf8'));
      const slug = meta.url.replace(/^https:\/\/github\.com\//, '');
      repos.push({ set, name: meta.name, slug, sha12: meta.commit.slice(0, 12), commit: meta.commit, root: path.join(cacheDir, set, meta.name) });
    }
  }

  const results = [];
  for (const repo of repos) {
    if (!fs.existsSync(repo.root)) {
      results.push({ set: repo.set, name: repo.name, repo: repo.slug, commit: repo.commit, missing: true });
      continue;
    }
    const files = walk(repo.root);
    const { pins, unreadable } = readPins(repo.root, files);
    const ci = readCi(repo.root, files);
    const { mentions, stubs } = readMentions(repo.root, files);
    const { findings, suppressed, consistent, stepDisagreements, pinConflicts } = compareRepo(repo, pins, ci, mentions);
    const hints = readHints(repo.root, files);
    const missingLockfiles = readMissingLockfiles(repo.root, files);
    const ev = (p, l) => `${repo.slug}@${repo.sha12}:${p}${l ? `:${l}` : ''}`;
    results.push({
      set: repo.set,
      name: repo.name,
      repo: repo.slug,
      commit: repo.commit,
      // Grouped: airflow has ~100 provider pyproject.toml files with the same requires-python.
      pins: groupPins(pins.filter((p) => p.kind !== 'engines'), ev),
      unreadablePins: unreadable.map((u) => ({ tool: u.tool, value: u.raw, evidence: ev(u.path, u.line) })),
      ciSetupSteps: ci.length,
      ciNoVersionInput: ci.filter((u) => u.values.length === 0 && !u.file && u.unresolved === null).length,
      ciUnresolvedExpression: ci.filter((u) => u.values.length === 0 && !u.file && u.unresolved !== null).length,
      instructionMentions: mentions.length,
      symlinkStubs: stubs.map((s) => `${s.path} -> ${s.target}`),
      s1: {
        fires: findings.length > 0,
        findings,
        suppressed,
        consistentComparisons: consistent.length,
        stepDisagreements,
        pinConflicts,
      },
      hints: {
        curlPipeSh: hints.curl.map((h) => ({ tier: h.tier, evidence: ev(h.path, h.line) })),
        globalInstalls: hints.global.map((h) => ({ kind: h.kind, tier: h.tier, evidence: ev(h.path, h.line) })),
        missingLockfiles: missingLockfiles.map((m) => ({ ...m, path: undefined, evidence: ev(m.path) })),
      },
    });
  }

  const present = results.filter((r) => !r.missing);
  const withPin = present.filter((r) => r.pins.some((p) => p.kind === 'exact' || p.kind === 'floor' || p.kind === 'range'));
  const fires = present.filter((r) => r.s1.fires);
  const byRepo = (pred) => present.filter(pred).map((r) => `${r.set}/${r.name}`);
  const summary = {
    note: 'Train sets only (audit, heldout, fresh, fresh2). Prevalence for design, never precision.',
    repos: present.length,
    missing: results.filter((r) => r.missing).map((r) => `${r.set}/${r.name}`),
    reposWithAnyPin: withPin.length,
    reposWithExactOrFloorPin: present.filter((r) => r.pins.some((p) => p.kind === 'exact' || p.kind === 'floor')).length,
    s1: {
      reposFiring: fires.length,
      reposFiringList: fires.map((r) => `${r.set}/${r.name}`),
      reposFiringCiSide: byRepo((r) => r.s1.findings.some((f) => f.side === 'ci')),
      reposFiringInstructionSide: byRepo((r) => r.s1.findings.some((f) => f.side === 'instruction')),
      reposFiringAuditSet: fires.filter((r) => r.set === 'audit').length,
      findings: present.reduce((n, r) => n + r.s1.findings.length, 0),
      suppressed: present.reduce((n, r) => n + r.s1.suppressed.length, 0),
      stepDisagreementsNotReported: present.reduce((n, r) => n + r.s1.stepDisagreements.length, 0),
      reposWithStepDisagreements: byRepo((r) => r.s1.stepDisagreements.length > 0),
      reposWithPinConflicts: byRepo((r) => r.s1.pinConflicts.length > 0),
    },
    hints: {
      curlPipeSh: { repos: byRepo((r) => r.hints.curlPipeSh.length > 0), agentFileRepos: byRepo((r) => r.hints.curlPipeSh.some((h) => h.tier === 'agent')) },
      globalInstalls: { repos: byRepo((r) => r.hints.globalInstalls.length > 0), agentFileRepos: byRepo((r) => r.hints.globalInstalls.some((h) => h.tier === 'agent')) },
      missingLockfiles: { repos: byRepo((r) => r.hints.missingLockfiles.length > 0) },
    },
  };
  const json = JSON.stringify({ summary, repos: results }, null, 2) + '\n';
  if (outFile) fs.writeFileSync(outFile, json);
  else process.stdout.write(json);
}

main();
