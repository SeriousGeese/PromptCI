#!/usr/bin/env node
/**
 * S3 / S4 research prototype (#364, part of #358). NOT a detector: nothing under
 * packages/ imports this, and its output is train-set evidence only.
 *
 *   node Docs/research/ai-signals/verify-loop/s3-s4-scan.mjs <cache-dir> > Docs/research/ai-signals/verify-loop/s3-s4-scan.json
 *
 * <cache-dir> holds read-only clones at <cache-dir>/<set>/<name> for the four
 * TRAIN sets only (audit, heldout, fresh, fresh2). The pinned commit of each comes
 * from benchmarks/precision/corpus/<set>/<name>.json. Holdout sets are never read:
 * the set list is fixed below and the script refuses anything else.
 *
 * Plain Node, no dependencies, offline, no clock, no randomness: two runs on the
 * same clones give byte-identical output (every list is sorted; no timestamps).
 *
 * Signals prototyped (definitions in ../verify-loop.md):
 *   S4  a gating CI job that runs the documented test command declares
 *       `services:` or `container:`, or starts `docker compose`, and no
 *       instruction file mentions the service, Docker or the database.
 *   S3  gating CI runs a test suite, and no instruction file documents a way to
 *       run one test or one package. Reads npm scripts and CI steps only (the
 *       repository map has no make/just/pyproject/cargo targets until #438); the
 *       `withMakeJust` variant reads Makefile/justfile targets too, to measure
 *       what S3 loses without them.
 * Plus the issue's other candidates, measured but not proposed as detectors here:
 * pre-commit hooks that need tools from PATH, CI checks the instructions never
 * mention, and the full-suite cost readable from CI config.
 *
 * Inputs mirrored from @promptci/core rather than imported (no dependencies):
 *   - instruction-file discovery: DEFAULT_INSTRUCTION_PATTERNS, NESTED_MEMORY_PATTERNS,
 *     NESTED_MEMORY_IGNORE_GLOBS, SCAN_IGNORE_DIRS (packages/core/src/discovery.ts),
 *     the skill/agent on-demand split (types.ts SEPARATELY_AUDITED_FILE_TYPES) and the
 *     reference-doc split (reference-docs.ts). The doc reports the mirror's agreement
 *     with the real scan on all 26 repos.
 *   - which workflows gate a change: ci-alignment.ts gatingWorkflows (#372).
 *   - which workflow files are read: top-level `.github/workflows/*.y(a)ml` (repo-context.ts).
 *
 * YAML: a small block-YAML subset parser (parseYaml below). Supported: block
 * mappings and sequences (a sequence may sit at its key's indent), `- key: v`
 * items, literal/folded block scalars (`|`, `>`, with chomping/indent indicators,
 * folded `>` approximated by joining lines with spaces), single-line and
 * multi-line flow `[...]`/`{...}`, single/double-quoted and plain scalars
 * (plain multi-line continuation joined with spaces), trailing ` #` comments.
 * NOT supported: anchors/aliases (`&a` is dropped, `*a` and `<<: *a` stay as the
 * literal string), tags, multiple documents (only the first is read), complex
 * keys (`? `), and escapes inside double quotes other than `\"` and `\\`.
 * A line it cannot read is skipped, never fatal.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRAIN_SETS = ['audit', 'heldout', 'fresh', 'fresh2'];
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROMPTCI_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const CORPUS_DIR = path.join(PROMPTCI_ROOT, 'benchmarks/precision/corpus');

// ── Small helpers ─────────────────────────────────────────────────────────────

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (xs) => [...new Set(xs)].sort(byStr);
const lines = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/);
const isEnoent = (error) => error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
function readText(abs) {
  try {
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 512).includes(0)) return null; // binary
    return buf.toString('utf8');
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}
const isFile = (abs) => {
  try { return fs.statSync(abs).isFile(); } catch (error) { if (isEnoent(error)) return false; throw error; }
};

/** Every file under root, repo-relative POSIX, sorted; `skipDir(name)` prunes. */
function walk(root, skipDir) {
  const out = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (error) {
      if (isEnoent(error)) continue;
      throw error;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skipDir(e.name)) stack.push(r);
      } else if (e.isFile()) out.push(r);
    }
  }
  return out.sort(byStr);
}

// ── Instruction-file discovery (mirror of packages/core/src/discovery.ts) ────

const DEFAULT_INSTRUCTION_PATTERNS = [
  'CLAUDE.md', 'AGENTS.md', 'AGENTS.override.md', 'AGENT.md', '.cursorrules', '.windsurfrules',
  '.windsurf/rules/*.md', '.devin/rules/*.md', '.devin/global_rules.md', '.kiro/steering/*.md',
  '.roo/rules/**/*.{md,mdc,txt}', '.roo/rules-*/**/*.{md,mdc,txt}', '.roorules', '.amazonq/rules/*.md',
  '.junie/AGENTS.md', '.junie/playbook.md', '.junie/rules/*.md', '.junie/guidelines.md', '.junie/guidelines/**/*.md',
  'GEMINI.md', '.clinerules', '.clinerules/**/*.md', 'SOUL.md', 'USER.md', 'TOOLS.md', '.cursor/rules/**',
  '.github/copilot-instructions.md', '.github/instructions/**/*.md', '.github/prompts/**/*.prompt.md',
  '.github/chatmodes/*.chatmode.md', '.github/agents/*.agent.md', '.claude/**/*.md', 'README.md', 'QA.md',
  'CONTRIBUTING.md', 'ARCHITECTURE.md', 'DEVELOPMENT.md', 'CODING_STANDARDS.md', 'CONVENTIONS.md',
  'GUIDELINES.md', 'ai/**/*.md', 'ai-instructions/**/*.md', 'prompts/**/*.md', 'system-prompts/**/*.md',
];
const NEGATED_PATTERNS = ['.clinerules/workflows/**'];

const NESTED_MEMORY_BASENAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md', 'GEMINI.md']);
const NESTED_MEMORY_IGNORE_DIRS = new Set(['examples', 'fixtures', '__fixtures__', 'testdata', 'test-fixtures', 'vendor', 'third_party', 'skills']);
const SCAN_IGNORE_DIRS = new Set(['.git', 'node_modules', 'Library', 'Temp', 'bin', 'obj', 'dist', 'build', 'worktrees', '.worktrees']);
const MAX_FILE_SIZE = 500 * 1024;
const REFERENCE_DOC_BASENAMES = new Set(['README.md', 'QA.md', 'CONTRIBUTING.md', 'ARCHITECTURE.md', 'DEVELOPMENT.md', 'CODING_STANDARDS.md', 'CONVENTIONS.md', 'GUIDELINES.md']);

/** Glob (`*`, `**`, `{a,b}`; dot files matched, as fast-glob with dot:true) to an anchored RegExp. */
function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      re += `(?:${glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\?]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const DEFAULT_RES = DEFAULT_INSTRUCTION_PATTERNS.map(globToRe);
const NEGATED_RES = NEGATED_PATTERNS.map(globToRe);
/** discovery.ts SKILL_GLOBS: skills found outside the patterns, load-on-demand (repo-context.ts). */
const SKILL_RES = ['.claude/**/SKILL.md', '.agents/skills/**/SKILL.md', 'skills/*/SKILL.md', 'plugins/*/skills/*/SKILL.md'].map(globToRe);

/** scanner.ts deriveFileType, reduced to the distinctions this study uses. */
function fileKind(rel) {
  const norm = `/${rel}`;
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  if (norm.includes('/.claude/agents/')) return 'on-demand';
  if (norm.includes('/.claude/skills/')) return 'on-demand';
  if (base === 'SKILL.md' && SKILL_RES.some((re) => re.test(rel))) return 'on-demand';
  if (REFERENCE_DOC_BASENAMES.has(base) && !rel.startsWith('.') && !rel.includes('/.')) {
    // readme / unknown type at a non-tool path: a reference doc unless an agent file imports it.
    if (!/\/(?:docs|ai|prompts)\//.test(norm) || base === 'README.md') return 'reference';
  }
  return 'agent';
}

/**
 * A symlink committed on a checkout without link support is a small file holding
 * the target path (core.symlinks=false). Without reading the git index, a file is
 * taken as a stub when it is one short line with no spaces that names an existing
 * file relative to its own directory. That is the shape check scanner.ts uses;
 * the index oracle is left out, so a real one-line file naming a sibling would be
 * misread (none on train: see the doc's discovery agreement table).
 */
function stubTarget(repo, rel, text) {
  const t = text.trim();
  if (t.length === 0 || t.length > 255 || /\s/.test(t) || /\n/.test(text.trim())) return null;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), t));
  if (target.startsWith('..')) return null;
  return isFile(path.join(repo, target)) ? target : null;
}

function discoverInstructionFiles(repo, allFiles) {
  const picked = new Set();
  for (const rel of allFiles) {
    const segs = rel.split('/');
    if (segs.slice(0, -1).some((s) => SCAN_IGNORE_DIRS.has(s))) continue;
    if (DEFAULT_RES.some((re) => re.test(rel)) && !NEGATED_RES.some((re) => re.test(rel))) picked.add(rel);
    else if (SKILL_RES.some((re) => re.test(rel)) && !segs.slice(0, -1).some((s) => ['node_modules', '.git', 'dist', 'build', 'worktrees', '.worktrees'].includes(s))) picked.add(rel);
    else if (NESTED_MEMORY_BASENAMES.has(segs.at(-1))) {
      const dirs = segs.slice(0, -1);
      if (dirs.some((s) => NESTED_MEMORY_IGNORE_DIRS.has(s) || s.startsWith('.'))) continue;
      picked.add(rel);
    }
  }
  const files = [];
  const aliases = [];
  for (const rel of [...picked].sort(byStr)) {
    const abs = path.join(repo, rel);
    let size;
    try { size = fs.statSync(abs).size; } catch (error) { if (isEnoent(error)) continue; throw error; }
    if (size > MAX_FILE_SIZE) continue;
    const text = readText(abs);
    if (text === null) continue;
    const target = stubTarget(repo, rel, text);
    if (target) {
      if (picked.has(target)) { aliases.push(`${rel} -> ${target}`); continue; }
      const t = readText(path.join(repo, target));
      if (t !== null) files.push({ rel, kind: fileKind(rel), text: t, readAs: target });
      continue;
    }
    files.push({ rel, kind: fileKind(rel), text });
  }
  // reference-docs.ts: a README/CONTRIBUTING an agent file `@`-imports is loaded, not reference.
  const imported = new Set();
  for (const f of files) {
    if (f.kind !== 'agent') continue;
    for (const m of f.text.matchAll(/(?:^|\s)@((?:\\ |\S)+)/g)) {
      imported.add(path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), m[1].replace(/[),.;:]+$/, ''))));
    }
  }
  for (const f of files) if (f.kind === 'reference' && imported.has(f.rel)) f.kind = 'agent';
  return { files, aliases };
}

// ── A small block-YAML parser (limits in the header) ──────────────────────────

function parseYaml(text) {
  const raw = lines(text);
  const docEnd = raw.findIndex((l, i) => i > 0 && /^---\s*$/.test(l) && raw.slice(0, i).some((x) => x.trim() && !x.trim().startsWith('#') && x.trim() !== '---'));
  const L = docEnd === -1 ? raw : raw.slice(0, docEnd);
  let i = 0;
  const skippable = (l) => { const t = l.trim(); return t === '' || t.startsWith('#') || t === '---' || t === '...'; };
  const ind = (l) => /^ */.exec(l)[0].length;
  const next = (from) => { let j = from; while (j < L.length && skippable(L[j])) j++; return j; };
  const isDash = (t) => t === '-' || t.startsWith('- ');
  const stripComment = (v) => {
    let q = null;
    for (let k = 0; k < v.length; k++) {
      const c = v[k];
      if (q) { if (c === q) q = null; continue; }
      if ((c === '"' || c === "'") && (k === 0 || /[\s[{,:]/.test(v[k - 1]))) q = c;
      else if (c === '#' && (k === 0 || /\s/.test(v[k - 1]))) return v.slice(0, k).trimEnd();
    }
    return v.trimEnd();
  };
  const scalar = (v, line) => {
    v = v.replace(/^&\S+\s*/, '');
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\n/g, '\n');
    else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) v = v.slice(1, -1).replace(/''/g, "'");
    return { t: 'str', v, line };
  };
  function flow(src, line) {
    let k = 0;
    const ws = () => { while (k < src.length && /\s/.test(src[k])) k++; };
    function val() {
      ws();
      if (src[k] === '[') {
        k++; const items = [];
        for (;;) { ws(); if (src[k] === ']' || k >= src.length) { k++; break; } items.push(val()); ws(); if (src[k] === ',') k++; }
        return { t: 'seq', items, line };
      }
      if (src[k] === '{') {
        k++; const entries = [];
        for (;;) {
          ws(); if (src[k] === '}' || k >= src.length) { k++; break; }
          const key = atom(true).v; ws();
          let v = { t: 'str', v: '', line };
          if (src[k] === ':') { k++; v = val(); }
          entries.push([key, v, line]); ws(); if (src[k] === ',') k++;
        }
        return { t: 'map', entries, line };
      }
      return atom(false);
    }
    function atom(isKey) {
      ws();
      if (src[k] === '"' || src[k] === "'") {
        const q = src[k]; let s = ''; k++;
        while (k < src.length && src[k] !== q) { if (q === '"' && src[k] === '\\') k++; s += src[k++]; }
        k++; return { t: 'str', v: s, line };
      }
      let s = '';
      while (k < src.length && !(src[k] === ',' || src[k] === ']' || src[k] === '}' || (isKey && src[k] === ':' && /[\s]/.test(src[k + 1] ?? ' ')))) s += src[k++];
      return { t: 'str', v: s.trim(), line };
    }
    return val();
  }
  const balanced = (s) => {
    let d = 0, q = null;
    for (const c of s) { if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '[' || c === '{') d++; else if (c === ']' || c === '}') d--; }
    return d <= 0;
  };
  function value(v, keyIndent, line) {
    // `v` is the text after `key:` or `- ` on line index i (already advanced past).
    if (/^[|>]/.test(v)) {
      const folded = v[0] === '>';
      const body = [];
      let blockIndent = -1;
      while (i < L.length) {
        const l = L[i];
        if (l.trim() === '') { body.push(''); i++; continue; }
        const n = ind(l);
        if (n <= keyIndent) break;
        if (blockIndent === -1) blockIndent = n;
        if (n < blockIndent) break;
        body.push(l.slice(blockIndent));
        i++;
      }
      while (body.length && body.at(-1) === '') body.pop();
      return { t: 'str', v: folded ? body.join(' ') : body.join('\n'), line: line + 1, block: true };
    }
    if (v.startsWith('[') || v.startsWith('{')) {
      let src = v;
      while (!balanced(src) && i < L.length) src += ` ${stripComment(L[i++].trim())}`;
      return flow(src, line);
    }
    if ((v.startsWith('"') && !/"\s*$/.test(v.slice(1))) || (v.startsWith("'") && !/'\s*$/.test(v.slice(1)))) {
      let src = v;
      while (i < L.length && !new RegExp(`${v[0]}\\s*$`).test(L[i])) src += ` ${L[i++].trim()}`;
      if (i < L.length) src += ` ${L[i++].trim()}`;
      return scalar(src, line);
    }
    // plain multi-line continuation
    let src = v;
    while (i < L.length) {
      const j = next(i);
      if (j >= L.length || ind(L[j]) <= keyIndent) break;
      const t = L[j].trim();
      if (isDash(t) || /^[^\s'"][^:]*:(\s|$)/.test(t)) break;
      src += ` ${stripComment(t)}`;
      i = j + 1;
    }
    return scalar(src, line);
  }
  function node(minIndent) {
    const j = next(i);
    if (j >= L.length || ind(L[j]) < minIndent) return null;
    return isDash(L[j].slice(ind(L[j]))) ? seq(ind(L[j])) : map(ind(L[j]));
  }
  function seq(n) {
    const items = [];
    const startLine = next(i) + 1;
    for (;;) {
      const j = next(i);
      if (j >= L.length || ind(L[j]) !== n || !isDash(L[j].slice(n))) break;
      const t = L[j].slice(n);
      const rest = t.slice(1).trimStart();
      if (rest === '' || rest.startsWith('#')) { i = j + 1; items.push(node(n + 1) ?? { t: 'str', v: '', line: j + 1 }); continue; }
      const col = n + (t.length - rest.length);
      if (isDash(rest) || /^(?:"[^"]*"|'[^']*'|[^\s'"[{#][^#]*?)\s*:(?:\s|$)/.test(rest)) {
        L[j] = ' '.repeat(col) + rest; // re-read the item's content as a block at its own column
        i = j;
        items.push(node(col));
        continue;
      }
      i = j + 1;
      items.push(value(stripComment(rest), n, j + 1));
    }
    return { t: 'seq', items, line: startLine };
  }
  function map(n) {
    const entries = [];
    const startLine = next(i) + 1;
    for (;;) {
      const j = next(i);
      if (j >= L.length) break;
      const k = ind(L[j]);
      if (k < n) break;
      const t = L[j].slice(k);
      if (k > n) { i = j + 1; continue; } // stray deeper line: skip
      if (isDash(t)) break;
      const m = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s'"#][^#]*?)\s*:(?:\s+|$)(.*)$/.exec(t);
      if (!m) { i = j + 1; continue; }
      const key = m[1].replace(/^["']|["']$/g, '');
      const v = stripComment(m[2]).replace(/^&\S+\s*/, '');
      i = j + 1;
      if (v === '') {
        const c = next(i);
        let child = null;
        if (c < L.length && ind(L[c]) > n) child = node(n + 1);
        else if (c < L.length && ind(L[c]) === n && isDash(L[c].slice(n))) child = seq(n);
        entries.push([key, child ?? { t: 'str', v: '', line: j + 1 }, j + 1]);
      } else entries.push([key, value(v, n, j + 1), j + 1]);
    }
    return { t: 'map', entries, line: startLine };
  }
  try {
    return node(0) ?? { t: 'map', entries: [], line: 1 };
  } catch {
    return { t: 'map', entries: [], line: 1 };
  }
}
const get = (n, key) => (n && n.t === 'map' ? n.entries.find((e) => e[0] === key)?.[1] : undefined);
const getEntry = (n, key) => (n && n.t === 'map' ? n.entries.find((e) => e[0] === key) : undefined);
const str = (n) => (n && n.t === 'str' ? n.v : undefined);
const keys = (n) => (n && n.t === 'map' ? n.entries.map((e) => e[0]) : []);
const items = (n) => (n && n.t === 'seq' ? n.items : []);
const strList = (n) => (n?.t === 'seq' ? n.items.map(str).filter((x) => x !== undefined) : n?.t === 'str' && n.v ? [n.v] : []);

// ── Workflows ─────────────────────────────────────────────────────────────────

const GATE_EVENTS = ['pull_request', 'pull_request_target', 'merge_group', 'workflow_run'];

function readComposite(repo, uses, seen = new Set()) {
  // A local composite action (`uses: ./path`): its `runs.steps` run lines, one level of nesting more.
  const m = /^\.\/(.+?)\/?$/.exec(uses);
  if (!m || seen.has(m[1])) return null;
  seen.add(m[1]);
  for (const name of ['action.yml', 'action.yaml']) {
    const rel = `${m[1]}/${name}`;
    const text = readText(path.join(repo, rel));
    if (text === null) continue;
    const doc = parseYaml(text);
    const steps = items(get(get(doc, 'runs'), 'steps'));
    const runs = [];
    for (const s of steps) {
      const run = str(get(s, 'run'));
      if (run !== undefined) runs.push({ file: rel, line: get(s, 'run').line, run });
      const u = str(get(s, 'uses'));
      if (u) {
        runs.push({ file: rel, line: get(s, 'uses').line, uses: u });
        const inner = readComposite(repo, u, seen);
        if (inner) runs.push(...inner);
      }
    }
    return runs;
  }
  return null;
}

/** `secrets.X` names a job's YAML references, minus the ones every workflow has (GITHUB_TOKEN) or that only upload reports. */
function secretsIn(node, out = new Set()) {
  if (!node) return [...out].sort(byStr);
  if (node.t === 'str') for (const m of node.v.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) if (!/^(?:GITHUB_TOKEN|CODECOV_TOKEN|GH_TOKEN)$/.test(m[1])) out.add(m[1]);
  if (node.t === 'seq') node.items.forEach((n) => secretsIn(n, out));
  if (node.t === 'map') node.entries.forEach(([, n]) => secretsIn(n, out));
  return [...out].sort(byStr);
}

function readWorkflows(repo) {
  const dir = path.join(repo, '.github/workflows');
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name)).map((e) => e.name).sort(byStr);
  } catch { /* no workflows */ }
  const wfs = [];
  for (const name of names) {
    const rel = `.github/workflows/${name}`;
    const text = readText(path.join(repo, rel));
    if (text === null) continue;
    const doc = parseYaml(text);
    const on = get(doc, 'on') ?? get(doc, 'true') ?? get(doc, '"on"');
    let events = new Map();
    if (on?.t === 'str') for (const e of on.v.split(',')) events.set(e.trim(), undefined);
    else if (on?.t === 'seq') for (const e of strList(on)) events.set(e, undefined);
    else if (on?.t === 'map') for (const [k, v] of on.entries) events.set(k, v);
    const jobs = [];
    for (const [id, job, line] of get(doc, 'jobs')?.entries ?? []) {
      const steps = [];
      for (const s of items(get(job, 'steps'))) {
        const run = get(s, 'run');
        const uses = str(get(s, 'uses'));
        const step = { line: s.line, name: str(get(s, 'name')) };
        if (run) Object.assign(step, { run: str(run) ?? '', runLine: run.line });
        if (uses) {
          step.uses = uses;
          step.with = get(s, 'with');
          if (uses.startsWith('./') && !uses.startsWith('./.github/workflows/')) step.composite = readComposite(repo, uses) ?? undefined;
        }
        steps.push(step);
      }
      const matrix = get(get(job, 'strategy'), 'matrix');
      let matrixSize = 1;
      if (matrix?.t === 'str' || (matrix?.t === 'map' && matrix.entries.some(([, v]) => v.t === 'str' && v.v.includes('${{')))) matrixSize = NaN; // `${{ fromJSON(...) }}`: not readable statically
      else if (matrix?.t === 'map') {
        for (const [k, v] of matrix.entries) if (k !== 'include' && k !== 'exclude' && v.t === 'seq') matrixSize *= Math.max(1, v.items.length);
        matrixSize += items(get(matrix, 'include')).length > 0 && matrix.entries.every(([k]) => k === 'include' || k === 'exclude') ? items(get(matrix, 'include')).length - 1 : 0;
      }
      const containerNode = get(job, 'container');
      jobs.push({
        id,
        line,
        uses: str(get(job, 'uses')),
        container: containerNode ? { line: getEntry(job, 'container')[2], image: str(containerNode) ?? str(get(containerNode, 'image')) ?? '' } : undefined,
        services: (get(job, 'services')?.entries ?? []).map(([name, svc, l]) => ({ name, line: l, image: str(get(svc, 'image')) ?? str(svc) ?? '' })),
        steps,
        timeout: str(get(job, 'timeout-minutes')),
        matrixSize,
        secrets: secretsIn(job),
      });
    }
    wfs.push({ rel, name, events, jobs, text });
  }
  // Gating, as ci-alignment.ts gatingWorkflows (#372).
  const verdict = new Map();
  for (const wf of wfs) {
    if (wf.events.size === 0) { verdict.set(wf.name, true); continue; }
    let gate = GATE_EVENTS.some((e) => wf.events.has(e));
    if (!gate && wf.events.has('push')) {
      const push = wf.events.get('push');
      const tagsOnly = push?.t === 'map' && !get(push, 'branches') && !get(push, 'branches-ignore') && get(push, 'tags') !== undefined;
      gate = !tagsOnly;
    }
    verdict.set(wf.name, gate || (wf.events.has('workflow_call') ? 'called' : false));
  }
  const callers = new Map();
  for (const wf of wfs) {
    for (const j of wf.jobs) {
      const t = /^\.\/\.github\/workflows\/([\w.-]+)/.exec(j.uses ?? '')?.[1];
      if (t) callers.set(t, [...(callers.get(t) ?? []), wf.name]);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, v] of verdict) {
      if (v !== 'called') continue;
      const cs = callers.get(name) ?? [];
      const nv = cs.length === 0 || cs.some((c) => verdict.get(c) === true) ? true : cs.every((c) => verdict.get(c) === false) ? false : 'called';
      if (nv !== 'called') { verdict.set(name, nv); changed = true; }
    }
  }
  for (const wf of wfs) wf.gating = verdict.get(wf.name) !== false;
  return wfs;
}

/**
 * Shell commands in a `run:` script: lines (with `\` continuations joined) split at
 * && || ; | outside quotes, with `#` comments dropped. `offset` is the line within the
 * script where the command starts; `cd` is the directory an earlier `cd` on the same
 * line moved to, if any.
 */
function shellCommands(script) {
  const out = [];
  const src = script.split('\n');
  for (let idx = 0; idx < src.length; idx++) {
    const start = idx;
    let t = src[idx].replace(/\r$/, '');
    while (/\\\s*$/.test(t) && idx + 1 < src.length) t = `${t.replace(/\\\s*$/, ' ')}${src[++idx].trim()}`;
    t = t.trim();
    if (!t || t.startsWith('#')) continue;
    let cur = '', q = null, cd;
    const push = () => {
      const c = cur.trim();
      cur = '';
      if (!c) return;
      const dir = /^cd\s+(\S+)$/.exec(c)?.[1];
      if (dir) { cd = dir; return; }
      out.push({ cmd: c, offset: start, cd });
    };
    for (let k = 0; k < t.length; k++) {
      const c = t[k];
      if (q) { if (c === q) q = null; cur += c; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '#' && (k === 0 || /\s/.test(t[k - 1]))) break;
      if ((c === '&' && t[k + 1] === '&') || (c === '|' && t[k + 1] === '|')) { push(); k++; continue; }
      if (c === ';' || c === '|') { push(); continue; }
      cur += c;
    }
    push();
  }
  return out.filter((c) => !/^(?:echo|printf|cat|if|then|else|fi|for|do|done|export|set|test|\[)\b/.test(c.cmd));
}

// ── Test commands ─────────────────────────────────────────────────────────────

/**
 * A command that runs tests, reduced to a key two commands share when they run the
 * same suite the same way: `pytest`, `cargo test`, `go test`, `make test`,
 * `npm-script:test`, `tox`, ... The key ignores arguments and the wrapper
 * (`uv run`, `poetry run`, `python -m`, `npx`, `pnpm exec`), so `uv run pytest -x`
 * in CI and `pytest tests/` in AGENTS.md share `pytest`.
 */
function testKey(cmd, ctx) {
  const key = testKeyOnce(cmd, ctx);
  if (key) return key;
  // A wrapper script that runs the real command: `./develop/monitor_test.sh make integration-test`.
  const wrapped = /^(?:\.{0,2}\/)?[\w./-]+\.(?:sh|py|bash)\s+(.+)$/.exec(cmd.trim());
  return wrapped ? testKeyOnce(wrapped[1], ctx) : null;
}

/** Flags of `uv run`, `pnpm` and friends that take a value; any other flag is bare. */
const VALUE_FLAGS = new Set(['--project', '--with', '--env-file', '--python', '-p', '--group', '--extra', '--package', '--directory', '--filter', '-F', '-C', '--dir', '--prefix', '-w', '--workspace', '--cwd', '--only-group', '--index']);
function stripFlags(c) {
  const toks = c.split(/\s+/);
  let k = 0;
  // flags, and shell-expanded words (`"${TOX_ENV[@]}"`) that can only hold more flags
  while (k < toks.length && (toks[k].startsWith('-') || /^"?\$/.test(toks[k]))) k += VALUE_FLAGS.has(toks[k]) ? 2 : 1;
  return toks.slice(k).join(' ');
}
/** Make/just target names that run tests: a `test`/`tests` word, and no word that marks a helper. */
function testTargetName(target) {
  const words = target.toLowerCase().split(/[-_.:]+/);
  if (!words.some((w) => w === 'test' || w === 'tests' || w === 'e2e' || w === 'pytest')) return false;
  return !words.some((w) => ['generate', 'summary', 'report', 'build', 'clean', 'install', 'deps', 'tools', 'list', 'parallelize', 'setup', 'prepare', 'compile', 'crash', 'lint', 'pre', 'image', 'docker', 'fixtures', 'snapshot'].includes(w));
}

function testKeyOnce(cmd, ctx) {
  let c = cmd.replace(/^(?:sudo\s+|env\s+(?:\S+=\S+\s+)+|(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+)/, '').trim();
  c = c.replace(/^(?:exec|time|timeout\s+\S+|xvfb-run(?:\s+-a)?|dbus-run-session(?:\s+--)?)\s+/, '');
  let r = /^(?:uv|poetry|pdm|rye|pipenv|hatch)\s+run\s+(.*)$/.exec(c);
  if (r) c = stripFlags(r[1]);
  c = c.replace(/^(?:npx|pnpx|bunx|pnpm\s+exec|pnpm\s+dlx|yarn\s+dlx|npm\s+exec)\s+(?:--\s+)?/, '');
  c = c.replace(/^python[\d.]*\s+-m\s+/, '');
  const B = '(?![\\w.-])';
  let m;
  if (new RegExp(`^(?:pytest|py\\.test)${B}`).test(c)) return 'pytest';
  if ((m = /^cargo\s+(?:\+\S+\s+)?(?:--\S+\s+)*(test|nextest|insta\s+test)(?![\w.-])/.exec(c))) return `cargo ${m[1].replace(/\s+/g, ' ')}`;
  if (new RegExp(`^go\\s+test${B}`).test(c)) return 'go test';
  if (new RegExp(`^gotestsum${B}`).test(c)) return 'gotestsum';
  if (new RegExp(`^tox${B}`).test(c)) return /\s-e\s*\S*(?:lint|docs|mypy|type|format|style|fmt|generate|pre-commit|build|release)/.test(c) || /\s-l\b|\s--list/.test(c) ? null : 'tox';
  if (new RegExp(`^nox${B}`).test(c)) return /\s-s\s*\S*(?:lint|docs|mypy|type|format)/.test(c) ? null : 'nox';
  if (/^hatch\s+test(?![\w.-])/.test(c)) return 'hatch test';
  if (/^bun\s+test(?![\w.-])/.test(c)) return 'bun test';
  if (/^deno\s+test(?![\w.-])/.test(c)) return 'deno test';
  if ((m = new RegExp(`^(vitest|jest|mocha|ava|playwright\\s+test)${B}`).exec(c))) return m[1].replace(/\s+/g, ' ');
  if ((m = new RegExp(`^(ctest|phpunit|rspec)${B}`).exec(c)) || /^unittest(?:\s|$)/.test(c)) return m ? m[1] : 'unittest';
  if (/^dotnet\s+test\b/.test(c)) return 'dotnet test';
  if (/^(?:\.\/)?gradlew?\s+.*\btest\b/.test(c)) return 'gradle test';
  // package scripts: `pnpm test`, `npm run test:unit`, `yarn workspace x test`, `pnpm -F x test`
  if ((m = /^(pnpm|npm|yarn|bun)\s+(.*)$/.exec(c))) {
    let rest = stripFlags(m[2]);
    rest = rest.replace(/^(?:workspace\s+\S+|workspaces\s+foreach(?:\s+-\S+)*|-r|--recursive)\s+/, '');
    rest = stripFlags(rest).replace(/^run\s+/, '');
    rest = stripFlags(rest);
    if (/^(?:turbo|nx)\s/.test(rest)) return testKeyOnce(rest, ctx); // `pnpm turbo run test`
    const script = /^([\w:.-]+)/.exec(rest)?.[1];
    if (!script || ['install', 'i', 'ci', 'add', 'exec', 'dlx', 'publish', 'pack', 'version', 'config', 'cache', 'store', 'audit', 'outdated', 'link', 'x', 'create', 'init'].includes(script)) return null;
    if (/^test(?:$|[:_-])|(?:^|:)test$|^e2e(?:$|[:-])|(?:^|:)e2e$/.test(script)) return `npm-script:${script}`;
    const body = ctx.npmScripts.get(script);
    if (body && (ctx.depth ?? 0) < 3 && body.some((b) => testKey(b, { ...ctx, depth: (ctx.depth ?? 0) + 1 }))) return `npm-script:${script}`;
    return null;
  }
  if ((m = /^(?:turbo|nx)\s+(?:run\s+|run-many\s+(?:-t|--target)[= ])?([\w:.-]*test[\w:.-]*)/.exec(c))) return `npm-script:${m[1]}`;
  if ((m = /^make\s+(?:-\w+(?:\s+(?!-)\S+)?\s+)*([\w.-]+)/.exec(c))) {
    const target = m[1];
    if (testTargetName(target)) return `make ${target}`;
    if (ctx.makeTargets && (ctx.depth ?? 0) < 3 && ctx.makeTargets.get(target)?.some((b) => testKey(b, { ...ctx, depth: (ctx.depth ?? 0) + 1 }))) return `make ${target}`;
    return null;
  }
  if ((m = /^just\s+(?:--?[\w-]+\s+)*([\w.-]+)/.exec(c))) {
    const target = m[1];
    if (testTargetName(target)) return `just ${target}`;
    if (ctx.justRecipes && (ctx.depth ?? 0) < 3 && ctx.justRecipes.get(target)?.some((b) => testKey(b, { ...ctx, depth: (ctx.depth ?? 0) + 1 }))) return `just ${target}`;
    return null;
  }
  // A repository script named for tests: `./scripts/test`, `scripts/runtox.sh`, `./test.sh`.
  if ((m = /^(?:bash\s+|sh\s+)?((?:\.{0,2}\/)?(?:[\w.-]+\/)*([\w.-]+))(?:\s|$)/.exec(c)) && (m[1].includes('/') || /\.sh$/.test(m[2]))) {
    const base = m[2].replace(/\.(?:sh|bash|py)$/, '');
    if (/^(?:run)?(?:tests?|tox|unit[-_]?tests?|ci[-_]tests?|run[-_]tests?)$/.test(base)) return `script:${m[1].replace(/^\.\//, '')}`;
  }
  return null;
}

// ── npm scripts, Makefile and justfile targets ───────────────────────────────

/**
 * Root package.json scripts with their body commands. A script whose name is not
 * test-like counts as a test command only when its body runs one. Nested manifests
 * are not merged: a `dev` script in one package says nothing about `pnpm dev` at the root.
 */
function npmScriptsOf(repo) {
  const scripts = new Map();
  for (const rel of ['package.json']) {
    try {
      const j = JSON.parse(readText(path.join(repo, rel)) ?? '');
      for (const [k, v] of Object.entries(j.scripts ?? {})) if (typeof v === 'string') scripts.set(k, [...(scripts.get(k) ?? []), ...shellCommands(v).map((c) => c.cmd)]);
    } catch { /* corrupt */ }
  }
  return scripts;
}

/** Root Makefile targets with their recipe commands (no includes, no variable expansion). */
function makeTargetsOf(repo, dir = '.') {
  const out = new Map();
  for (const name of ['GNUmakefile', 'makefile', 'Makefile']) {
    const text = readText(path.join(repo, dir, name));
    if (text === null) continue;
    let cur = [];
    for (const l of lines(text)) {
      const m = /^([\w./%-]+(?:\s+[\w./%-]+)*)\s*:(?!=)\s*(.*)$/.exec(l);
      if (m && !l.startsWith('\t')) {
        cur = m[1].split(/\s+/).filter((t) => !t.startsWith('.'));
        for (const t of cur) out.set(t, out.get(t) ?? []);
        // prerequisites are targets run first: record them as `make <dep>`
        for (const dep of m[2].split(/\s+/).filter((d) => /^[\w.-]+$/.test(d))) for (const t of cur) out.get(t).push(`make ${dep}`);
      } else if (l.startsWith('\t')) {
        for (const t of cur) out.get(t).push(...shellCommands(l.slice(1).replace(/^[@-]+/, '')).map((c) => c.cmd.replace(/\$\(MAKE\)/g, 'make')));
      } else if (l.trim() && !l.startsWith('#')) cur = [];
    }
    break;
  }
  return out;
}

/** Root justfile recipes, with their body commands and whether they take parameters. */
function justRecipesOf(repo) {
  const out = new Map();
  const params = new Map();
  for (const name of ['justfile', 'Justfile', '.justfile']) {
    const text = readText(path.join(repo, name));
    if (text === null) continue;
    let cur = null;
    for (const l of lines(text)) {
      const m = /^@?([\w-]+)((?:\s+[*+$]?[\w-]+(?:=\S+)?)*)\s*:(?!=)\s*(.*)$/.exec(l);
      if (m && !/^\s/.test(l)) {
        cur = m[1];
        out.set(cur, m[3].split(/\s+/).filter((d) => /^[\w-]+$/.test(d)).map((d) => `just ${d}`));
        params.set(cur, m[2].trim());
      } else if (/^\s+\S/.test(l) && cur) out.get(cur).push(...shellCommands(l.trim().replace(/^[@-]+/, '')).map((c) => c.cmd));
      else if (l.trim() && !l.trim().startsWith('#')) cur = null;
    }
    break;
  }
  return { recipes: out, params };
}

// ── Instruction text: commands, targeted runs, mentions ───────────────────────

/**
 * Command-like snippets in a markdown file, with line numbers: inline code spans,
 * lines of fenced blocks (any info string, `$ ` prompts stripped), and indented
 * code. HTML comments are dropped. The same places command-validity reads
 * commands from, minus its prose "run <pm> <script>" form.
 */
function commandSnippets(text) {
  const out = [];
  let inFence = null;
  let fenceCd;
  let afterClone = false; // a `cd` right after `git clone` enters the clone, not a package
  let inComment = false;
  lines(text).forEach((l, idx) => {
    const n = idx + 1;
    if (inComment) { if (/--!?>/.test(l)) inComment = false; return; }
    if (!inFence && /<!--/.test(l) && !/--!?>/.test(l)) { inComment = true; return; }
    const fence = /^\s*(`{3,}|~{3,})/.exec(l);
    if (fence) {
      if (!inFence) { inFence = fence[1][0]; fenceCd = undefined; afterClone = false; }
      else if (fence[1][0] === inFence) inFence = null;
      return;
    }
    if (inFence) {
      const t = l.trim().replace(/^[$>]\s+/, '');
      if (!t || t.startsWith('#') || t.startsWith('//')) return;
      if (/\bgit\s+clone\b/.test(t)) { afterClone = true; return; }
      const alone = /^cd\s+(\S+)\s*$/.exec(t);
      if (alone) { if (afterClone) afterClone = false; else fenceCd = alone[1]; return; }
      for (const c of shellCommands(t)) out.push({ line: n, cmd: c.cmd, cd: c.cd ?? fenceCd, fenced: true });
      return;
    }
    for (const m of l.matchAll(/`([^`\n]+)`/g)) for (const c of shellCommands(m[1].replace(/^\$\s+/, ''))) out.push({ line: n, cmd: c.cmd, cd: c.cd, fenced: false });
  });
  return out;
}

/** #435's placeholder shapes: they stand for "your test", which is exactly a targeted run. */
const PLACEHOLDER = String.raw`(?:<[^>]+>|\{[^}]+\}|\[[^\]]+\]|\$\{?\w+\}?|\.\.\.|[A-Z][A-Z_]{2,}\b|(?:path|some|my|your)/[\w/.-]*)`;
/** An environment variable that selects tests: `TEST=`, `TESTPATH=`, `FILTER=`, `PYTEST_ADDOPTS=` (svelte, langgraph, sentry-python). */
const FILTER_ENV = /(?:^|\s)(?:[A-Z]+_)*(?:TEST|TESTS|TESTPATH|TEST_?FILE|TEST_?NAME|TEST_?FILTER|FILTER|TEST_?PATTERN|ONLY|PYTEST_ADDOPTS|TEST_?ARGS|TESTARGS)=(?!(?:0|1|true|false)(?:\s|$))(?:"[^"]+"|'[^']+'|\S+)/;

/**
 * Whether a documented test command runs ONE test, file or package rather than the
 * full suite, and the form it takes. Arguments after the test key decide it, plus
 * two structural forms: a `cd <dir>` before the command, and an env var that
 * selects tests. A placeholder argument (#435's shapes) counts: it is how docs say
 * "your test file here".
 */
function targetedForm(cmd, key, justParams, cd, isDir, ciText = '') {
  // `cd <dir>` first, where <dir> is a directory of this repository below the root (not the clone's own name).
  if (cd && !/^(?:\.|\.\.|~|\/|\$)/.test(cd) && isDir(cd.replace(/\/$/, ''))) return 'cd into a package directory';
  if (FILTER_ENV.test(cmd)) return 'env var selects tests';
  const has = (re) => re.test(cmd);
  // Text after the runner (and its subcommand), flags with values removed.
  const after = (re) => { const m = re.exec(cmd); return m ? cmd.slice(m.index + m[0].length) : ''; };
  const positional = (rest, valueFlags) => {
    const toks = rest.trim().split(/\s+/).filter(Boolean);
    const out = [];
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t === '--') continue;
      if (t.startsWith('-')) { if (valueFlags.test(t) && !t.includes('=')) k++; continue; }
      out.push(t);
    }
    return out;
  };
  if (key === 'pytest' || key === 'tox' || key === 'nox' || key === 'hatch test') {
    if (has(/\s-k[\s=]/)) return 'name filter (-k)';
    if (has(/::/)) return 'node id (::)';
    const tail = key === 'pytest' ? after(/\b(?:pytest|py\.test)\b/) : after(/\s--\s/);
    const pos = positional(tail, /^(?:-m|-n|-p|--cov|--cov-report|--tb|--maxfail|--durations|--log-cli-level|--record-mode|--anyio-backend|-c|--rootdir|-W|-o)$/);
    if (pos.some((a) => new RegExp(`^${PLACEHOLDER}$`).test(a))) return 'placeholder argument';
    // `pytest tests/` is the whole suite; a deeper path or a file is one part of it.
    // A path CI itself passes (`pytest tests/ci` in browser-use) is the suite CI runs, not a part of it.
    const parts = pos.filter((a) => /\.py$/.test(a) || /^(?:\.\/)?[\w.-]+\/[\w.-]+/.test(a.replace(/\/$/, '')));
    if (parts.length && !parts.every((a) => ciText.includes(a.replace(/\/$/, '')))) return 'file or directory argument';
    return null;
  }
  if (key.startsWith('cargo')) {
    if (has(/\s(?:-p|--package)[\s=]\S+/)) return 'package (-p)';
    if (has(/\s--(?:test|bin|example|bench)[\s=]\S+/)) return 'target (--test/--bin)';
    if (has(/\s-E\s/)) return 'filterset (-E)';
    const tail = after(/\b(?:test|nextest\s+run|nextest|insta\s+test)\b/).replace(/\s--\s.*$/, (m) => ` ${m.replace(/^\s--\s+/, '').split(/\s+/).filter((a) => !a.startsWith('-')).join(' ')}`);
    const pos = positional(tail, /^(?:--features|-F|--target|--profile|--manifest-path|--config|-j|--jobs|--test-runner|--color|--message-format)$/);
    if (pos.length) return 'test name filter';
    return null;
  }
  if (key === 'go test' || key === 'gotestsum') {
    if (has(/\s-run[\s=]/)) return 'name filter (-run)';
    const pos = positional(after(/\b(?:go\s+test|gotestsum)\b/), /^(?:-tags|-timeout|-count|-p|-parallel|-coverprofile|-covermode|-coverpkg|-json|--format|-o)$/);
    if (pos.some((a) => a !== './...' && a !== '.' && (/^\.\//.test(a) || /^[\w.-]+\/[\w./-]+$/.test(a) || new RegExp(`^${PLACEHOLDER}$`).test(a)))) return 'package path';
    return null;
  }
  if (key.startsWith('npm-script:') || ['vitest', 'jest', 'mocha', 'bun test', 'deno test', 'playwright test', 'ava'].includes(key)) {
    if (has(/\s(?:-t|--testNamePattern|--grep|-g|--test-name-pattern|--test-pattern)[\s=]/)) return 'name filter';
    if (has(/\s(?:--filter|-F|--scope|--project|-w|--workspace)[\s=]\S+/) || has(/\bworkspace\s+\S+/)) return 'package filter';
    // vitest/jest/bun/deno/mocha read a positional argument as a file filter.
    const script = key.startsWith('npm-script:') ? key.slice(11) : null;
    const tail = script ? after(new RegExp(`(?:^|\\s)(?:run\\s+)?${script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`)) : after(/\b(?:vitest|jest|mocha|ava|bun\s+test|deno\s+test|playwright\s+test)\b/);
    const pos = positional(tail, /^(?:--maxWorkers|-c|--config|--reporter|--shard|--project|--environment|--pool|--outputFile)$/).filter((a) => !['run', 'watch', 'related', 'bench'].includes(a));
    if (pos.length) return new RegExp(`^${PLACEHOLDER}$`).test(pos[0]) ? 'placeholder argument' : 'file or name argument';
    return null;
  }
  if (key.startsWith('make ')) {
    if (has(/\s[A-Z_]+=\S+/)) return 'make variable';
    return null;
  }
  if (key.startsWith('just ')) {
    const recipe = key.slice(5);
    const argv = after(new RegExp(`\\bjust\\s+(?:--?[\\w-]+\\s+)*${recipe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)).trim();
    if (argv && justParams?.get(recipe)) return 'recipe argument';
    return null;
  }
  if (key === 'dotnet test' && has(/--filter/)) return 'name filter';
  if (key === 'gradle test' && has(/--tests/)) return 'name filter';
  return null;
}

/**
 * Prose about running one test or one package. Reported for case reading only: on
 * train, prose like "Run targeted tests" (graphify) or "Run the narrowest relevant
 * tests first" (biome) tells the agent to do it without saying how, so prose alone
 * does not count as documenting a way (see the doc's error table).
 */
const TARGETED_PROSE = /\b(?:run(?:ning)?|execute|invoke)\s+(?:a|one|the|an?\s+)?(?:single|individual|specific|particular|one|targeted|focused|subset\s+of)\s+(?:test|tests|test\s+file|spec|package|crate|module)s?\b|\b(?:single|individual|specific|one)\s+test(?:\s+file)?\s+(?:with|via|using|by)\b/i;

/**
 * S4's mention terms for a service need: the service's own names, then Docker.
 * Matching is case-insensitive at word boundaries over each instruction file's whole
 * text (prose and code). "database" alone is reported as a separate, weaker term.
 */
const SERVICE_SYNONYMS = [
  [/postgres|postgis|pgvector|timescale/, ['postgres', 'postgresql', 'psql', 'pgvector', 'postgis']],
  [/mysql|percona/, ['mysql']],
  [/mariadb/, ['mariadb', 'mysql']],
  [/redis|valkey/, ['redis', 'valkey']],
  [/mongo/, ['mongo', 'mongodb']],
  [/elasticsearch|elastic\//, ['elasticsearch']],
  [/opensearch/, ['opensearch']],
  [/rabbitmq/, ['rabbitmq', 'amqp']],
  [/kafka|redpanda/, ['kafka', 'redpanda']],
  [/clickhouse/, ['clickhouse']],
  [/mssql|sql-server|sqlserver/, ['mssql', 'sql server', 'sqlserver']],
  [/minio/, ['minio', 's3']],
  [/localstack/, ['localstack']],
  [/memcached/, ['memcached']],
  [/cassandra|scylla/, ['cassandra', 'scylla']],
  [/dind|docker:/, ['docker-in-docker', 'dind']],
  [/nats/, ['nats']],
  [/etcd/, ['etcd']],
];
/** Prose that scopes the documented test commands to one package: "run these from within a package directory". */
const PACKAGE_DIR_PROSE = /\b(?:from|within|inside|in)\s+(?:a|the|each|any|that|its|your)\s+(?:package|crate|module|workspace)(?:'s)?\s+(?:directory|folder|dir)\b/i;
const DOCKER_TERMS = ['docker', 'docker compose', 'docker-compose', 'podman', 'testcontainers', 'devcontainer', 'container'];
/** A job `container:` that only supplies a language toolchain or a base OS is where the job runs, not a service the tests need. */
const TOOLCHAIN_IMAGE = /^(?:[\w.-]+\/)*(?:python|node|rust|golang|go|ubuntu|debian|alpine|fedora|centos|buildpack-deps|openjdk|eclipse-temurin|gradle|maven|ruby|php|dotnet\/sdk|sdk|swift|denoland\/deno|oven\/bun|ghcr\.io\/astral-sh\/uv|quay\.io\/pypa\/manylinux[\w_]*|rockylinux|archlinux|amazonlinux|pyston)(?::|@|$)/i;
const DB_IMAGE = /postgres|mysql|mariadb|mongo|redis|valkey|elasticsearch|opensearch|clickhouse|mssql|cassandra|scylla|timescale|cockroach|sqlserver/;

function serviceTerms(need) {
  const id = `${need.name ?? ''} ${need.image ?? ''}`.toLowerCase();
  const terms = new Set();
  for (const [re, syn] of SERVICE_SYNONYMS) if (re.test(id)) syn.forEach((s) => terms.add(s));
  if (need.name && need.name.length >= 4 && !/^(?:db|database|service|server|app|main|test|tests|docker|container)$/i.test(need.name)) terms.add(need.name.toLowerCase());
  return [...terms].sort(byStr);
}
const wordRe = (term) => new RegExp(`(?<![\\w-])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]')}(?![\\w])`, 'i');

function findMentions(files, terms) {
  const hits = [];
  for (const f of files) {
    const ls = lines(f.text);
    for (const term of terms) {
      const re = wordRe(term);
      const at = ls.findIndex((l) => re.test(l));
      if (at !== -1) hits.push({ file: f.rel, line: at + 1, term, kind: f.kind, text: ls[at].trim().slice(0, 140) });
    }
  }
  return hits.sort((a, b) => byStr(`${a.file}:${String(a.line).padStart(6, '0')}:${a.term}`, `${b.file}:${String(b.line).padStart(6, '0')}:${b.term}`));
}

// ── Other candidates: hooks, CI checks not mentioned, suite cost ─────────────

/** Hook managers the agent's `git commit` will trigger, and local hooks that need a tool on PATH. */
function hooksOf(repo) {
  const out = { managers: [], systemHooks: [] };
  const pc = readText(path.join(repo, '.pre-commit-config.yaml'));
  if (pc !== null) {
    out.managers.push('.pre-commit-config.yaml');
    const doc = parseYaml(pc);
    for (const r of items(get(doc, 'repos'))) {
      const repoUrl = str(get(r, 'repo'));
      for (const h of items(get(r, 'hooks'))) {
        const lang = str(get(h, 'language'));
        if ((repoUrl === 'local' || repoUrl === 'meta') && (lang === 'system' || lang === 'unsupported' || lang === 'script')) {
          out.systemHooks.push({ file: '.pre-commit-config.yaml', line: h.line, id: str(get(h, 'id')), entry: (str(get(h, 'entry')) ?? '').split(/\s+/)[0], language: lang });
        }
      }
    }
  }
  for (const name of ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml']) {
    const t = readText(path.join(repo, name));
    if (t === null) continue;
    out.managers.push(name);
    const doc = parseYaml(t);
    for (const [hook, body] of doc.entries ?? []) {
      for (const [cmdName, c] of get(body, 'commands')?.entries ?? []) {
        const run = str(get(c, 'run'));
        if (run) out.systemHooks.push({ file: name, line: get(c, 'run').line, id: `${hook}:${cmdName}`, entry: run.trim().split(/\s+/)[0], language: 'lefthook' });
      }
    }
  }
  try {
    for (const h of fs.readdirSync(path.join(repo, '.husky')).sort(byStr)) {
      if (h.startsWith('_') || h.startsWith('.')) continue;
      const t = readText(path.join(repo, '.husky', h));
      if (t === null || !/^(?:pre-commit|pre-push|commit-msg|post-checkout|post-merge|post-rewrite|prepare-commit-msg)$/.test(h)) continue;
      out.managers.push(`.husky/${h}`);
      lines(t).forEach((l, k) => {
        const c = l.trim();
        if (c && !c.startsWith('#') && !/^(?:\.|source|if|fi|then|else|exit|echo)\b/.test(c)) out.systemHooks.push({ file: `.husky/${h}`, line: k + 1, id: h, entry: c.split(/\s+/)[0], language: 'husky' });
      });
    }
  } catch { /* no husky */ }
  return out;
}

/** Lint/format/typecheck tools a CI step runs, by tool name (ecosystems beyond ci-alignment's JS list). */
const CHECK_TOOLS = [
  ['ruff', /\bruff\s+(?:check|format)\b/], ['black', /\bblack\b/], ['mypy', /\bmypy\b/], ['pyright', /\bpyright\b/],
  ['flake8', /\bflake8\b/], ['pylint', /\bpylint\b/], ['isort', /\bisort\b/], ['clippy', /\bcargo\s+(?:\+\S+\s+)?clippy\b/],
  ['rustfmt', /\bcargo\s+(?:\+\S+\s+)?fmt\b|\brustfmt\b/], ['golangci-lint', /\bgolangci-lint\b/], ['gofmt', /\bgofmt\b/],
  ['go vet', /\bgo\s+vet\b/], ['eslint', /\beslint\b/], ['prettier', /\bprettier\b/], ['biome', /\bbiome\s+(?:check|lint|ci|format)\b/],
  ['tsc', /\btsc\b/], ['pre-commit', /\bpre-commit\s+run\b|\bprek\s+run\b/], ['shellcheck', /\bshellcheck\b/],
  ['typos', /\btypos\b/], ['markdownlint', /\bmarkdownlint/], ['codespell', /\bcodespell\b/], ['buf', /\bbuf\s+(?:lint|format|breaking)\b/],
  ['actionlint', /\bactionlint\b/], ['zizmor', /\bzizmor\b/], ['knip', /\bknip\b/], ['ty', /\bty\s+check\b/], ['deno lint', /\bdeno\s+(?:lint|fmt)\b/],
];

// ── Per repo ─────────────────────────────────────────────────────────────────

function cite(slug, sha12, file, line) {
  return `${slug}@${sha12}:${file}${line ? `:${line}` : ''}`;
}

function scanRepo(set, name, cacheDir) {
  const corpus = JSON.parse(fs.readFileSync(path.join(CORPUS_DIR, set, `${name}.json`), 'utf8'));
  const slug = corpus.url.replace(/^https:\/\/github\.com\//, '');
  const sha12 = corpus.commit.slice(0, 12);
  const repo = path.join(cacheDir, set, name);
  const allFiles = walk(repo, (d) => SCAN_IGNORE_DIRS.has(d));
  const { files: instr, aliases } = discoverInstructionFiles(repo, allFiles);
  const agentFiles = instr.filter((f) => f.kind === 'agent');
  const scanFiles = instr.filter((f) => f.kind !== 'on-demand');
  const npm = npmScriptsOf(repo);
  const dirs = new Set(allFiles.flatMap((f) => f.split('/').slice(0, -1).map((_, k, a) => a.slice(0, k + 1).join('/'))));
  const isDir = (d) => dirs.has(path.posix.normalize(d));
  const make = makeTargetsOf(repo);
  /** A `script:<path>` key's own test keys: what the repository script runs (one level). */
  const scriptKeys = (k) => {
    if (!k.startsWith('script:')) return [];
    const body = readText(path.join(repo, k.slice(7)));
    if (body === null || body.length > 64 * 1024) return [];
    return uniqSorted(shellCommands(body).map((c) => testKeyOnce(c.cmd, ctxBase)).filter((x) => x && !x.startsWith('script:')));
  };
  const just = justRecipesOf(repo);
  const ctxBase = { npmScripts: npm };
  const ctxMake = { npmScripts: npm, makeTargets: make, justRecipes: just.recipes };
  const wfs = readWorkflows(repo);
  const C = (file, line) => cite(slug, sha12, file, line);

  // CI test steps per job (gating workflows only), under both target readers.
  const testJobs = { base: [], withMakeJust: [] };
  for (const wf of wfs) {
    if (!wf.gating) continue;
    for (const job of wf.jobs) {
      for (const [variant, ctx] of [['base', ctxBase], ['withMakeJust', ctxMake]]) {
        const tests = [];
        const dockerStarts = [];
        const scan = (run, file, line) => {
          for (const c of shellCommands(run)) {
            const k = testKey(c.cmd, ctx);
            if (k && !/--help\b|--version\b|--collect-only\b|--no-run\b|--list\b/.test(c.cmd)) {
              tests.push({ key: k, cmd: c.cmd.slice(0, 160), at: C(file, line + c.offset) });
              for (const inner of scriptKeys(k)) tests.push({ key: inner, cmd: c.cmd.slice(0, 160), at: C(file, line + c.offset), via: k });
            }
            if (/\bdocker[\s-]compose\b.*\b(?:up|run|start)\b|\bdocker\s+compose\b.*\b(?:up|run|start)\b/.test(c.cmd)) dockerStarts.push({ cmd: c.cmd.slice(0, 160), at: C(file, line + c.offset) });
            else if (/\bdocker\s+run\b/.test(c.cmd)) dockerStarts.push({ cmd: c.cmd.slice(0, 160), at: C(file, line + c.offset), dockerRun: true });
          }
        };
        for (const s of job.steps) {
          if (s.run !== undefined) scan(s.run, wf.rel, s.runLine + (s.run.includes('\n') || s.runLine !== s.line ? 0 : 0));
          for (const r of s.composite ?? []) {
            if (r.run !== undefined) scan(r.run, r.file, r.line);
            if (r.uses && /compose|docker-compose/i.test(r.uses)) dockerStarts.push({ cmd: `uses: ${r.uses}`, at: C(r.file, r.line) });
          }
          if (s.uses && /compose-action|docker-compose|setup-(?:postgres|mysql|mongodb|redis)|(?:postgres|mysql|redis|mongo|elasticsearch|rabbitmq|kafka)[\w-]*-action/i.test(s.uses)) dockerStarts.push({ cmd: `uses: ${s.uses}`, at: C(wf.rel, s.line) });
          if (s.uses && /docker-compose/.test(s.uses ?? '')) dockerStarts.push({ cmd: `uses: ${s.uses}`, at: C(wf.rel, s.line) });
        }
        if (tests.length === 0) continue;
        testJobs[variant].push({
          workflow: wf.rel,
          job: job.id,
          at: C(wf.rel, job.line),
          keys: uniqSorted(tests.map((t) => t.key)),
          tests,
          services: job.services.map((s) => ({ name: s.name, image: s.image, at: C(wf.rel, s.line) })),
          container: job.container ? { image: job.container.image, at: C(wf.rel, job.container.line) } : undefined,
          dockerStarts: uniqSorted(dockerStarts.map((d) => JSON.stringify(d))).map((d) => JSON.parse(d)),
          timeout: job.timeout,
          matrixSize: Number.isNaN(job.matrixSize) ? 'dynamic' : job.matrixSize,
          secrets: job.secrets,
        });
      }
    }
  }

  const docAll = scanFiles.flatMap((f) => commandSnippets(f.text).map((x) => ({ ...x, file: f.rel })));
  const LINT_RE = /^(?:(?:uv|poetry|pdm|hatch)\s+run\s+(?:--\S+\s+)*)?(?:ruff\s+check|eslint|oxlint|biome\s+(?:check|lint|ci)|cargo\s+(?:\+\S+\s+)?clippy|golangci-lint|pre-commit\s+run|prek\s+run|(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?lint\b|make\s+lint\b|just\s+lint\b|flake8|pylint|\.\/script\/clippy|tox\s+-e\s+\S*lint|deno\s+lint|mypy|pyright|tsc\s+--noEmit)(?![.\w-])/;
  const BUILD_RE = /^(?:cargo\s+(?:\+\S+\s+)?build|go\s+build|(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?build\b|make(?:\s+build\b|\s*$)|just\s+build\b|uv\s+build|python\s+-m\s+build|tsc(?!\s+--noEmit)\b)/;
  const firstAt = (re) => { const d = docAll.find((x) => re.test(x.cmd)); return d ? `${d.file}:${d.line} \`${d.cmd.slice(0, 60)}\`` : null; };
  const documentedCommands = { lint: firstAt(LINT_RE), build: firstAt(BUILD_RE) };
  const ciText = testJobs.base.flatMap((j) => j.tests.map((t) => t.cmd)).join('\n');
  // Documented test commands and targeted forms, from every scanned (non-on-demand) instruction file.
  const docTests = { base: [], withMakeJust: [], skills: [] };
  const onDemand = instr.filter((f) => f.kind === 'on-demand');
  for (const f of [...scanFiles, ...onDemand]) {
    const nested = f.kind !== 'on-demand' && f.rel.includes('/') && !f.rel.startsWith('.');
    const fileLines = lines(f.text);
    // Package-directory prose scopes the commands in the 20 lines after it.
    const pkgProseAt = fileLines.map((l, k) => (PACKAGE_DIR_PROSE.test(l) ? k + 1 : 0)).filter(Boolean);
    for (const s of commandSnippets(f.text)) {
      for (const [variant, ctx] of [['base', ctxBase], ['withMakeJust', ctxMake]]) {
        const k = testKey(s.cmd, ctx);
        if (!k) continue;
        let targeted = targetedForm(s.cmd, k, variant === 'withMakeJust' ? just.params : undefined, s.cd, isDir, ciText);
        // A test command in a nested memory file runs where that file lives: one package.
        if (!targeted && nested && f.kind === 'agent') targeted = `in nested ${f.rel.slice(f.rel.lastIndexOf('/') + 1)} (one package)`;
        if (!targeted && pkgProseAt.some((at) => at <= s.line && s.line - at <= 20)) targeted = 'prose above says to run it in a package directory';
        const row = { key: k, cmd: s.cmd.slice(0, 160), file: f.rel, kind: f.kind, at: C(f.rel, s.line), targeted };
        if (f.kind === 'on-demand') { if (variant === 'base') docTests.skills.push(row); } else docTests[variant].push(row);
      }
    }
  }
  const prose = [];
  for (const f of scanFiles) lines(f.text).forEach((l, k) => { if (TARGETED_PROSE.test(l)) prose.push({ file: f.rel, kind: f.kind, at: C(f.rel, k + 1), text: l.trim().slice(0, 160) }); });

  // ── S3 ──
  const s3 = {};
  for (const variant of ['base', 'withMakeJust']) {
    const ciKeys = uniqSorted(testJobs[variant].flatMap((j) => j.keys));
    const targeted = docTests[variant].filter((d) => d.targeted);
    const docKeys = uniqSorted(docTests[variant].map((d) => d.key));
    s3[variant] = {
      ciRunsTests: ciKeys.length > 0,
      ciTestKeys: ciKeys,
      documentedTestKeys: docKeys,
      targetedCount: targeted.length,
      // The evidence a detector would cite: the first targeted command in an agent-loaded file, else the first anywhere.
      firstTargeted: (({ at, cmd, targeted: form, kind } = {}) => (at ? { at, cmd, form, kind } : null))(targeted.find((d) => d.kind === 'agent') ?? targeted[0]),
      targetedProse: prose.slice(0, 5).map((p) => ({ at: p.at, text: p.text, kind: p.kind })),
      // Trigger: CI runs tests, and no scanned instruction file has a targeted test command.
      fires: ciKeys.length > 0 && targeted.length === 0,
      // Sensitivity: agent-loaded files only (README/CONTRIBUTING not counted).
      firesAgentFilesOnly: ciKeys.length > 0 && !targeted.some((d) => d.kind === 'agent'),
      // Sensitivity: targeted prose also counts as documenting a way.
      firesProseCounts: ciKeys.length > 0 && targeted.length === 0 && prose.length === 0,
      // Sensitivity: skills (on-demand) also count.
      firesSkillsCount: ciKeys.length > 0 && targeted.length === 0 && !docTests.skills.some((d) => d.targeted),
      // Split: whether some full-suite test command is documented (else ci-alignment's missing-task case).
      fullSuiteDocumented: docKeys.length > 0,
    };
  }

  // ── S4 ──
  const docKeysBase = new Set(docTests.base.flatMap((d) => [d.key, ...scriptKeys(d.key)]));
  // The CI key runs the documented command when it is the same key, or the documented make/just
  // target with a suffix (npm scripts must match exactly: `test` does not run `test:smoke`) (`make integration-test` -> `make integration-test-coverage`).
  const runsDocumented = (ciKey) => docKeysBase.has(ciKey) || [...docKeysBase].some((d) => /^(?:make|just) /.test(d) && ciKey.startsWith(d) && /^[-:_]/.test(ciKey.slice(d.length)));
  const needsOf = (j) => [
    ...j.services.map((s) => ({ source: 'services', name: s.name, image: s.image, at: s.at })),
    ...(j.container && j.container.image && !/^\$\{\{[\s\S]*\}\}$/.test(j.container.image.trim()) ? [{ source: TOOLCHAIN_IMAGE.test(j.container.image) ? 'container-toolchain' : 'container', image: j.container.image, at: j.container.at }] : []),
    ...(j.container && /^\$\{\{[\s\S]*\}\}$/.test(j.container.image.trim()) ? [{ source: 'container-expression', image: j.container.image, at: j.container.at }] : []),
    ...j.dockerStarts.map((d) => ({ source: d.dockerRun ? 'docker-run' : 'docker-compose', image: d.cmd, at: d.at })),
  ];
  const s4Jobs = [];
  for (const j of testJobs.base) {
    const needs = needsOf(j);
    if (needs.length === 0) continue;
    const matched = j.keys.filter(runsDocumented);
    const termsPerNeed = needs.map((n) => {
      const svc = n.source === 'services' || n.source.startsWith('docker') ? serviceTerms(n) : serviceTerms({ image: n.image });
      return { ...n, terms: svc, isDatabase: DB_IMAGE.test(`${n.name ?? ''} ${n.image}`.toLowerCase()) };
    });
    s4Jobs.push({ workflow: j.workflow, job: j.job, at: j.at, keys: j.keys, matchedDocumentedKeys: matched, needs: termsPerNeed });
  }
  const allTerms = uniqSorted(s4Jobs.flatMap((j) => j.needs.flatMap((n) => n.terms)));
  const mentionsScan = findMentions(scanFiles, [...allTerms, ...DOCKER_TERMS]);
  const mentionsDb = findMentions(scanFiles, ['database']);
  const isMentioned = (job, pool, includeContainerWord) => job.needs.every((n) => pool.some((m) => n.terms.includes(m.term) || (DOCKER_TERMS.includes(m.term) && (includeContainerWord || m.term !== 'container'))));
  const variants = {
    // primary: job runs a documented test command; needs = services / literal container / docker compose; mentions anywhere in scanned files, `container` word not counted
    primary: (j) => j.matchedDocumentedKeys.length > 0 && j.needs.some((n) => ['services', 'container', 'docker-compose'].includes(n.source)) && !isMentioned({ needs: j.needs.filter((n) => ['services', 'container', 'docker-compose'].includes(n.source)) }, mentionsScan, false),
    anyTestJob: (j) => j.needs.some((n) => ['services', 'container', 'docker-compose'].includes(n.source)) && !isMentioned({ needs: j.needs.filter((n) => ['services', 'container', 'docker-compose'].includes(n.source)) }, mentionsScan, false),
    servicesOnly: (j) => j.matchedDocumentedKeys.length > 0 && j.needs.some((n) => n.source === 'services' || n.source === 'docker-compose') && !isMentioned({ needs: j.needs.filter((n) => n.source === 'services' || n.source === 'docker-compose') }, mentionsScan, false),
    agentFilesOnly: (j) => j.matchedDocumentedKeys.length > 0 && j.needs.some((n) => ['services', 'container', 'docker-compose'].includes(n.source)) && !isMentioned({ needs: j.needs.filter((n) => ['services', 'container', 'docker-compose'].includes(n.source)) }, mentionsScan.filter((m) => m.kind === 'agent'), false),
  };
  // #438-dependent: a documented `make <target>` whose recipe (any Makefile in the repository,
  // prerequisites followed three deep) starts Docker itself, with no CI `services:` involved.
  const makeDocker = [];
  const docMake = uniqSorted(docTests.base.filter((d) => d.key.startsWith('make ')).map((d) => d.key.slice(5)));
  if (docMake.length) {
    const makeDirs = uniqSorted(allFiles.filter((f) => /(?:^|\/)(?:GNUmakefile|makefile|Makefile)$/.test(f) && !f.split('/').some((x) => NESTED_MEMORY_IGNORE_DIRS.has(x))).map((f) => path.posix.dirname(f)));
    for (const dir of makeDirs) {
      const targets = makeTargetsOf(repo, dir);
      const dockerIn = (t, depth) => (targets.get(t) ?? []).some((c) => /\bdocker[\s-]compose\b.*\b(?:up|run|start)\b|\bdocker\s+compose\b.*\b(?:up|run|start)\b|\bdocker\s+run\b/.test(c) || (depth < 3 && /^make\s+(?:-\S+\s+)*([\w.-]+)/.test(c) && dockerIn(/^make\s+(?:-\S+\s+)*([\w.-]+)/.exec(c)[1], depth + 1)));
      for (const t of docMake) if (dockerIn(t, 0)) makeDocker.push(`${dir === '.' ? '' : `${dir}/`}Makefile:${t}`);
    }
  }
  const dockerMentioned = mentionsScan.some((m) => DOCKER_TERMS.includes(m.term) && m.term !== 'container');
  variants.makeRecipeStartsDocker = () => makeDocker.length > 0 && !dockerMentioned;
  const s4 = {
    makeRecipesStartingDocker: makeDocker,
    candidateJobs: s4Jobs,
    mentions: mentionsScan.slice(0, 30),
    mentionCount: mentionsScan.length,
    databaseWordMentions: mentionsDb.slice(0, 3),
  };
  for (const [v, pred] of Object.entries(variants)) {
    if (v === 'makeRecipeStartsDocker') { s4[v] = { fires: pred(), recipes: makeDocker }; continue; }
    const firing = s4Jobs.filter(pred);
    s4[v] = { fires: firing.length > 0, jobs: firing.map((j) => j.at) };
  }

  // ── Other candidates ──
  const hooks = hooksOf(repo);
  const hookMentioned = findMentions(scanFiles, ['pre-commit', 'prek', 'lefthook', 'husky', 'hook', 'hooks']).map((m) => m.term);
  const toolMentions = (tool) => findMentions(scanFiles, [tool]).length > 0;
  // A hook entry is provided by the project when it goes through the project's own toolchain
  // (uv, npm/pnpm/yarn/bun, a wrapper script in the repository, make, cargo, go) or is a shell builtin.
  const PROJECT_RUNNERS = /^(?:uv|uvx|poetry|pdm|hatch|npm|npx|pnpm|pnpx|yarn|bun|bunx|node|deno|make|just|cargo|go|python3?|bash|sh|\.|cd|set|rm|echo|exit|if|fi|then|else|\[|test|source|export|git|printf|grep|cut|xargs|sed|awk|tr|cat|head|tail|sort|uniq|command|return|true|false|mkdir|cp|mv|touch|read|local|shift|wait|trap|[A-Za-z_]\w*=.*|\.\/.*|[\w-]+\/[\w./-]+|\}|\{|for|do|done|while|case|esac)$/;
  const systemHooks = hooks.systemHooks.map((h) => {
    const external = !!h.entry && !PROJECT_RUNNERS.test(h.entry);
    return { ...h, at: C(h.file, h.line), external, toolMentioned: external ? toolMentions(h.entry.replace(/^.*\//, '')) : null };
  });

  // CI checks: a check counts as covered when an instruction file names the tool, or names a
  // command whose body runs it (root npm script, root Makefile target, root justfile recipe), or
  // names pre-commit/prek while the tool is one of the pre-commit hooks.
  const docCmds = scanFiles.flatMap((f) => commandSnippets(f.text).map((x) => x.cmd));
  const expand = (cmd, depth = 0) => {
    const out = [cmd];
    if (depth > 2) return out;
    const npmS = /^(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)/.exec(cmd)?.[1];
    const mk = /^make\s+(?:-\S+\s+)*([\w.-]+)/.exec(cmd)?.[1];
    const jr = /^just\s+(?:-\S+\s+)*([\w.-]+)/.exec(cmd)?.[1];
    for (const b of [...(npmS ? npm.get(npmS) ?? [] : []), ...(mk ? make.get(mk) ?? [] : []), ...(jr ? just.recipes.get(jr) ?? [] : [])]) out.push(...expand(b, depth + 1));
    return out;
  };
  const docBodies = docCmds.flatMap((c) => expand(c)).join('\n');
  const preCommitText = readText(path.join(repo, '.pre-commit-config.yaml')) ?? '';
  const preCommitDocumented = findMentions(scanFiles, ['pre-commit', 'prek']).length > 0;
  const ciChecks = new Map();
  for (const wf of wfs) {
    if (!wf.gating) continue;
    for (const job of wf.jobs) {
      for (const s of job.steps) {
        const runs = [...(s.run !== undefined ? [{ run: s.run, file: wf.rel, line: s.runLine }] : []), ...(s.composite ?? []).filter((r) => r.run !== undefined)];
        for (const r of runs) {
          for (const c of shellCommands(r.run)) {
            for (const [tool, re] of CHECK_TOOLS) if (re.test(c.cmd) && !ciChecks.has(tool)) ciChecks.set(tool, C(r.file, r.line + c.offset));
          }
        }
        if (s.uses && /pre-commit\/action|j178\/prek-action/.test(s.uses) && !ciChecks.has('pre-commit')) ciChecks.set('pre-commit', C(wf.rel, s.line));
      }
    }
  }
  const checks = [...ciChecks.entries()].map(([tool, at]) => {
    const re = CHECK_TOOLS.find(([t]) => t === tool)[1];
    const named = findMentions(scanFiles, [tool === 'rustfmt' ? 'rustfmt' : tool]).length > 0 || (tool === 'rustfmt' && /\bcargo\s+fmt\b/.test(docCmds.join('\n'))) || (tool === 'pre-commit' && preCommitDocumented);
    const viaBody = !named && re.test(docBodies);
    const toolWord = tool === 'rustfmt' ? '(?:rustfmt|fmt)' : tool === 'clippy' ? 'clippy' : tool.replace(/\s+/g, '\\s+');
    const viaPreCommit = !named && !viaBody && preCommitDocumented && new RegExp(`\\b${toolWord}\\b`).test(preCommitText);
    return { tool, at, covered: named ? 'named' : viaBody ? 'documented command runs it' : viaPreCommit ? 'documented pre-commit runs it' : null };
  }).sort((a, b) => byStr(a.tool, b.tool));
  const checksNotMentioned = checks.filter((c) => !c.covered).map(({ tool, at }) => ({ tool, at }));
  const checksNameOnly = checks.filter((c) => c.covered !== 'named').map(({ tool, at }) => ({ tool, at }));

  const testJobCost = testJobs.base.map((j) => ({ at: j.at, timeoutMinutes: j.timeout ?? null, matrixSize: j.matrixSize }));

  return {
    repo: `${set}/${name}`,
    slug,
    sha12,
    instructionFiles: instr.map((f) => `${f.rel} [${f.kind}]${f.readAs ? ` (read as ${f.readAs})` : ''}`),
    aliases,
    workflows: { total: wfs.length, gating: wfs.filter((w) => w.gating).length },
    ciTestJobs: testJobs.base.map((j) => ({ at: j.at, keys: j.keys, firstTest: j.tests[0], secrets: j.secrets })),
    ciTestJobsWithMakeJustOnly: testJobs.withMakeJust.filter((j) => !testJobs.base.some((b) => b.at === j.at)).map((j) => ({ at: j.at, keys: j.keys, firstTest: j.tests[0] })),
    documentedCommands,
    skillTargetedTests: docTests.skills.filter((d) => d.targeted).slice(0, 5).map((d) => ({ at: d.at, key: d.key, cmd: d.cmd, targeted: d.targeted })),
    // All targeted test commands (first 15) and the first 10 full-suite ones.
    documentedTests: [...docTests.base.filter((d) => d.targeted).slice(0, 15), ...docTests.base.filter((d) => !d.targeted).slice(0, 10)].map((d) => ({ at: d.at, key: d.key, cmd: d.cmd, targeted: d.targeted })),
    documentedTestCount: docTests.base.length,
    documentedTestsWithMakeJustOnly: docTests.withMakeJust.filter((d) => !docTests.base.some((b) => b.at === d.at && b.cmd === d.cmd && b.targeted === d.targeted)).map((d) => ({ at: d.at, key: d.key, cmd: d.cmd, targeted: d.targeted })),
    s3,
    s4,
    other: {
      hooks: { managers: hooks.managers, mentionedTerms: uniqSorted(hookMentioned), localHookCount: systemHooks.length, externalToolHooks: systemHooks.filter((h) => h.external) },
      ciChecks: checks,
      ciChecksNotMentioned: checksNotMentioned,
      ciChecksToolNameNotMentioned: checksNameOnly,
      testJobCost: {
        jobs: testJobCost.length,
        literalTimeouts: testJobCost.filter((c) => /^\d+$/.test(c.timeoutMinutes ?? '')).length,
        maxTimeoutMinutes: Math.max(0, ...testJobCost.map((c) => (/^\d+$/.test(c.timeoutMinutes ?? '') ? Number(c.timeoutMinutes) : 0))),
        dynamicMatrix: testJobCost.filter((c) => c.matrixSize === 'dynamic').length,
        maxMatrix: Math.max(1, ...testJobCost.map((c) => (typeof c.matrixSize === 'number' ? c.matrixSize : 1))),
      },
    },
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const cacheDir = process.argv[2];
  if (!cacheDir) {
    process.stderr.write('usage: node s3-s4-scan.mjs <cache-dir>\n');
    process.exit(2);
  }
  const repos = [];
  for (const set of TRAIN_SETS) {
    let names = [];
    try { names = fs.readdirSync(path.join(cacheDir, set)).sort(byStr); } catch { continue; }
    for (const name of names) {
      if (!fs.existsSync(path.join(CORPUS_DIR, set, `${name}.json`))) continue;
      repos.push(scanRepo(set, name, cacheDir));
    }
  }
  const count = (f) => repos.filter(f).map((r) => r.repo);
  const summary = {
    repos: repos.length,
    s4: Object.fromEntries(['primary', 'anyTestJob', 'servicesOnly', 'agentFilesOnly', 'makeRecipeStartsDocker'].map((v) => [v, count((r) => r.s4[v].fires)])),
    s4CandidateRepos: count((r) => r.s4.candidateJobs.length > 0),
    s3: {
      ciRunsTests: count((r) => r.s3.base.ciRunsTests),
      fires: count((r) => r.s3.base.fires),
      firesAgentFilesOnly: count((r) => r.s3.base.firesAgentFilesOnly),
      firesProseCounts: count((r) => r.s3.base.firesProseCounts),
      firesSkillsCount: count((r) => r.s3.base.firesSkillsCount),
      firesWithoutFullSuiteDoc: count((r) => r.s3.base.fires && !r.s3.base.fullSuiteDocumented),
      withMakeJust: {
        ciRunsTests: count((r) => r.s3.withMakeJust.ciRunsTests),
        fires: count((r) => r.s3.withMakeJust.fires),
      },
    },
    other: {
      hookManagers: count((r) => r.other.hooks.managers.length > 0),
      hooksNeedingExternalTool: count((r) => r.other.hooks.externalToolHooks.length > 0),
      hooksNeedingExternalToolNotMentioned: count((r) => r.other.hooks.externalToolHooks.some((h) => !h.toolMentioned)),
      ciChecksToolNameNotMentioned: count((r) => r.other.ciChecksToolNameNotMentioned.length > 0),
      ciChecksNotMentioned: count((r) => r.other.ciChecksNotMentioned.length > 0),
      testJobs: repos.reduce((n, r) => n + r.other.testJobCost.jobs, 0),
      testJobsWithLiteralTimeout: repos.reduce((n, r) => n + r.other.testJobCost.literalTimeouts, 0),
      testJobsWithDynamicMatrix: repos.reduce((n, r) => n + r.other.testJobCost.dynamicMatrix, 0),
      reposWithTestJobUsingSecrets: count((r) => r.ciTestJobs.some((j) => j.secrets.length > 0)),
    },
  };
  process.stdout.write(`${JSON.stringify({ note: 'Generated by s3-s4-scan.mjs over the four train sets. Train data only: not a precision claim.', summary, repos }, null, 1)}\n`);
}

main();
