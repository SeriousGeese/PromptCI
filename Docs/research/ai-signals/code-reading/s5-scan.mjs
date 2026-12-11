#!/usr/bin/env node
// S5 prototype (#362): large generated or vendored trees that a target agent's documented
// ignore mechanism does not exclude, plus the code-reading measurements in code-reading.md.
//
// Usage: node Docs/research/ai-signals/code-reading/s5-scan.mjs <cache-dir> > s5-scan.out.json
//
// Plain Node, no dependencies, offline. It reads the precision benchmark's pinned clones under
// <cache-dir>/<set>/<name> (the TRAIN sets only) and the pins in
// benchmarks/precision/corpus/<set>/<name>.json. It runs `git ls-files`, `git check-attr` and
// `git check-ignore` inside each clone, read-only. Output is deterministic: lists are sorted,
// there is no clock, randomness or absolute path in it, and two runs give byte-identical output.
//
// Holdout sets (fresh3, fresh4) are refused: this script never opens them.

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const TRAIN_SETS = ['audit', 'heldout', 'fresh', 'fresh2'];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

// ── Threshold (code-reading.md, "Threshold") ─────────────────────────────────────────────────
// A unit is "large" when it holds at least this share of the repository's known tracked bytes.
// Set from the pooled train + fresh3 distribution of #359's per-repo marked-byte shares, which
// has its widest gap between 1.3% and 5.3%; 2.5% is the gap's geometric midpoint (2.6%) rounded
// down. Applied to a unit's TEXT bytes. Not fitted to the audit repos.
const S5_MIN_SHARE = 0.025;

// ── #358: the benchmark's target agent for each audit repo ───────────────────────────────────
const BENCH_TARGET = {
  graphify: 'agy', ruff: 'claude-code', biome: 'codex', compose: 'claude-code', elysia: 'claude-code',
  'gemini-cli': 'agy', headscale: 'codex', sqlfluff: 'claude-code', svelte: 'codex', strix: 'codex',
};

// ── Harness ignore semantics: PR #451 (#360) loader-table.ts contentIgnore rows, head 74d10f18b43f ──
// honoured: the row says the mechanism keeps content out of some agent path.
// undocumented: the pages are silent; if such a file matches a unit, the result is unknown.
// eligible: the harness has at least one honoured mechanism that lives in a repository file at a
// documented path. Otherwise every S5 result for it is unknown, never a finding.
const HARNESSES = [
  {
    id: 'claude-code', eligible: true,
    honoured: ['.gitignore', 'claude-read-deny'],
    notHonoured: ['.claudeignore'],
    undocumented: ['.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'],
    scope: '.gitignore: the @ picker and Grep (Glob does not respect it by default); Read deny: Read, best effort for Grep, Glob and recognised Bash reads',
  },
  {
    id: 'codex', eligible: true,
    honoured: ['codex-permissions-deny'],
    notHonoured: [],
    undocumented: ['.gitignore', '.codexignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'],
    scope: '[permissions] deny (beta): local commands Codex runs; whether it limits Codex\'s own file reading is not stated',
  },
  {
    id: 'copilot', eligible: false,
    reason: 'its honoured mechanism, content exclusion, lives in GitHub repository or organization settings, not in a file',
    honoured: [], notHonoured: [],
    undocumented: ['.gitignore', '.copilotignore', '.aiignore', '.geminiignore', '.cursorignore', '.codeiumignore'],
  },
  {
    id: 'gemini-cli', eligible: true,
    honoured: ['.gitignore', '.geminiignore'],
    notHonoured: [],
    undocumented: ['.aiignore', '.cursorignore', '.codeiumignore'],
    scope: '.gitignore: searching (respectGitIgnore, default true); .geminiignore: tools that support it (default true)',
  },
  {
    id: 'agy', eligible: false,
    reason: 'read_file deny is honoured, but the project file that would hold it is undocumented',
    honoured: [], notHonoured: [],
    undocumented: ['.gitignore', '.geminiignore', '.aiignore', '.cursorignore', '.codeiumignore'],
  },
  {
    id: 'cursor', eligible: true,
    honoured: ['.gitignore', '.cursorignore'],
    notHonoured: [],
    undocumented: ['.cursorindexingignore', '.aiignore', '.geminiignore', '.codeiumignore'],
    scope: '.cursorignore: Agent, Tab and @ mentions (not terminal or MCP tools); .gitignore: "automatically ignored", scope unstated',
  },
  {
    id: 'windsurf', eligible: true,
    honoured: ['.gitignore', '.devinignore', '.codeiumignore'],
    notHonoured: [],
    undocumented: ['.aiignore', '.geminiignore', '.cursorignore'],
    scope: 'indexing only: agent reads do not honour .gitignore, and .devinignore / .codeiumignore do not block file tools',
  },
  {
    id: 'junie', eligible: true,
    honoured: ['.aiignore'],
    notHonoured: [],
    undocumented: ['.gitignore', '.cursorignore', '.codeiumignore', '.aiexclude', '.geminiignore'],
    scope: '.aiignore: files and directories Junie processes',
  },
];

// Root-level ignore files evaluated with gitignore semantics (nested copies are listed, not evaluated).
const VENDOR_IGNORE_FILES = [
  '.aiignore', '.aiexclude', '.claudeignore', '.codeiumignore', '.codexignore', '.copilotignore',
  '.cursorignore', '.cursorindexingignore', '.devinignore', '.geminiignore',
];

// ── Linguist (github-linguist/linguist@ebda35ed17a8) ─────────────────────────────────────────
// vendor.yml: the "Vendored dependencies" section (lines 111-115) plus the dependency-directory
// entries (node_modules/ line 45, .yarn/* lines 47-52, bower_components/ line 58, Godeps/_workspace/
// line 65). Not used: cache/, dist/, deps/, Dependencies/, testdata/ ("Go fixtures") and the
// per-library file patterns (jQuery, Bootstrap, ...). See code-reading.md, "Markers".
const VENDOR_DIR_RES = [
  { re: /(3rd|[Tt]hird)[-_]?[Pp]arty\//, src: 'vendor.yml:112' },
  { re: /(^|\/)vendors?\//, src: 'vendor.yml:113' },
  { re: /(^|\/)[Ee]xtern(als?)?\//, src: 'vendor.yml:114' },
  { re: /(^|\/)[Vv]+endor\//, src: 'vendor.yml:115' },
  { re: /(^|\/)node_modules\//, src: 'vendor.yml:45' },
  { re: /(^|\/)\.yarn\/(releases|plugins|sdks|versions|unplugged)\//, src: 'vendor.yml:48-52' },
  { re: /(^|\/)bower_components\//, src: 'vendor.yml:58' },
  { re: /(^|\/)Godeps\/_workspace\//, src: 'vendor.yml:65' },
];

// generated.rb lockfile predicates (lines 482-705): measured separately, never S5 units.
const LOCKFILE_RE = /(^|\/)(Cargo\.lock|composer\.lock|deno\.lock|flake\.lock|MODULE\.bazel\.lock|Gopkg\.lock|glide\.lock|Package\.resolved|poetry\.lock|pdm\.lock|uv\.lock|pixi\.lock|(\w+\.)?esy\.lock|npm-shrinkwrap\.json|package-lock\.json|pnpm-lock\.yaml|bun\.lockb?|apm\.lock\.yaml|\.terraform\.lock\.hcl|Pipfile\.lock|mise(\.[^/]+)?\.lock|Manifest\.toml)$/;
// Not in generated.rb, counted with lockfiles but flagged.
const OTHER_LOCKFILE_RE = /(^|\/)yarn\.lock$/;

const PROTOBUF_EXTENSIONS = new Set(['.py', '.java', '.h', '.cc', '.cpp', '.m', '.rb', '.php']);

/**
 * The generated.rb predicates implemented here, by name and line. Each takes the repo-relative
 * path, the extension, and lazy line accessors (first lines and last lines, CR stripped).
 */
const GENERATED_PREDICATES = [
  { name: 'generated_go?', line: 371, test: (p, ext, L) => ext === '.go' && L.count() > 1 && L.first(40).some((l) => /^\/\/ Code generated .*/.test(l)) },
  { name: 'generated_protocol_buffer_from_go?', line: 382, test: (p, ext, L) => ext === '.proto' && L.count() > 1 && L.first(20).some((l) => l.includes('This file was autogenerated by go-to-protobuf')) },
  { name: 'generated_protocol_buffer?', line: 395, test: (p, ext, L) => PROTOBUF_EXTENSIONS.has(ext) && L.count() > 1 && L.first(3).some((l) => l.includes('Generated by the protocol buffer compiler.  DO NOT EDIT!')) },
  { name: 'generated_javascript_protocol_buffer?', line: 406, test: (p, ext, L) => ext === '.js' && L.count() > 6 && (L.first(6)[5] ?? '').includes('GENERATED CODE -- DO NOT EDIT!') },
  { name: 'generated_typescript_protocol_buffer?', line: 428, test: (p, ext, L) => ext === '.ts' && L.count() > 4 && (L.first(1)[0] ?? '').includes('Code generated by protoc-gen-ts_proto. DO NOT EDIT.') },
  { name: 'generated_grpc_python?', line: 846, test: (p, ext, L) => ext === '.py' && L.count() > 1 && (L.first(1)[0] ?? '').startsWith('# Generated by the gRPC Python') },
  { name: 'generated_dart?', line: 863, test: (p, ext, L) => ext === '.dart' && L.count() > 1 && L.first(3).some((l) => /generated code\W{2,3}do not modify/.test(l.toLowerCase())) },
  { name: 'compiled_cython_file?', line: 688, test: (p, ext, L) => (ext === '.c' || ext === '.cpp') && L.count() > 1 && (L.first(1)[0] ?? '').includes('Generated by Cython') },
  { name: 'compiled_coffeescript? (first-line form)', line: 236, test: (p, ext, L) => ext === '.js' && /^\/\/ Generated by /.test(L.first(1)[0] ?? '') },
  { name: 'generated_parser? (PEG.js)', line: 330, test: (p, ext, L) => ext === '.js' && /^(?:[^/]|\/[^*])*\/\*(?:[^*]|\*[^/])*Generated by PEG.js/.test(L.first(5).join('')) },
  { name: 'generated_jison?', line: 819, test: (p, ext, L) => ext === '.js' && L.count() > 1 && /^\/\* (parser generated by jison |generated by jison-lex )/.test(L.first(1)[0] ?? '') },
  { name: 'generated_html? (pkgdown, mandoc, Doxygen)', line: 935, test: (p, ext, L) => ['.html', '.htm', '.xhtml'].includes(ext.toLowerCase()) && L.count() > 1 && (
    L.first(2).some((l) => /<!-- Generated by pkgdown: do not edit by hand -->/.test(l)) ||
    (L.count() > 2 && (L.first(3)[2] ?? '').startsWith('<!-- This is an automatically generated file.')) ||
    L.first(31).some((l) => /<!--\s+Generated by Doxygen\s+[.0-9]+\s*-->/i.test(l))) },
  { name: 'vcr_cassette?', line: 665, test: (p, ext, L) => ext === '.yml' && L.count() > 2 && (L.last(2)[0] ?? '').includes('recorded_with: VCR') },
  { name: 'minified_files?', line: 188, test: (p, ext, L) => ['.js', '.css'].includes(ext.toLowerCase()) && L.count() > 0 && L.avgLen() > 110 },
  { name: 'has_source_map?', line: 204, test: (p, ext, L) => ['.js', '.css'].includes(ext.toLowerCase()) && L.last(2).some((l) => /^\/[*/][#@] source(?:Mapping)?URL|sourceURL=/.test(l)) },
  { name: 'source_map?', line: 215, test: (p, ext, L) => ext.toLowerCase() === '.map' && (/(\.css|\.js)\.map$/i.test(p) || /^\{"version":\d+,/.test(L.first(1)[0] ?? '') || /^\/\*\* Begin line maps\. \*\*\/\{/.test(L.first(1)[0] ?? '')) },
  { name: 'generated_graphql_relay?', line: 881, test: (p) => /__generated__\//.test(p) },
  { name: 'generated_yarn_plugnplay?', line: 573, test: (p) => /(^|\/)\.pnp\..*$/.test(p) },
  { name: 'htmlcov?', line: 1020, test: (p) => /(?:^|\/)htmlcov\//.test(p) },
  { name: 'generated_sqlx_query?', line: 1045, test: (p) => /(?:^|\/)\.sqlx\/query-[a-f\d]{64}\.json$/.test(p) },
];

// Not markers: measured to size the counter-examples and false-positive sources.
const SNAPSHOT_RE = /(\.snap$|(^|\/)__snapshots__\/)/;
const FIXTURE_DIR_RE = /(^|\/)(testdata|fixtures|fixture|__fixtures__|test-data|test_data)\//;

// Instruction files read for the reading-guidance and monorepo measurements.
const INSTRUCTION_RE = /(^|\/)(AGENTS\.md|AGENTS\.override\.md|CLAUDE\.md|GEMINI\.md)$|^\.github\/copilot-instructions\.md$/;
const MANIFESTS = new Set(['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod']);
// repo-map.ts NOT_THE_PROJECT_DIRS and MAYBE_THE_PROJECT_DIRS, plus dependency dirs: a manifest there is not a package.
const NOT_A_PACKAGE_SEGMENTS = new Set([
  'fixtures', 'fixture', '__fixtures__', 'testdata', 'test-data', 'test_data', 'docs', 'doc', 'documentation',
  'vendor', 'vendored', 'third_party', 'third-party', 'thirdparty', 'examples', 'example', 'samples', 'sample',
  'external', 'externals', 'node_modules', 'tests', 'test', '__tests__', 'benches', 'bench', 'e2e', 'playground', 'templates', 'template',
]);

// ── small helpers ────────────────────────────────────────────────────────────────────────────

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const git = (cwd, args, input) =>
  execFileSync('git', ['-c', 'core.attributesFile=/dev/null', '-c', 'core.excludesFile=/dev/null', ...args], {
    cwd, input, maxBuffer: 1 << 30, encoding: 'buffer',
  });
const splitZ = (buf) => buf.toString('utf8').split('\0').filter((s) => s !== '');
const round4 = (x) => Math.round(x * 10000) / 10000;
const pct = (n, d) => (d > 0 ? round4(n / d) : null);
const dirOf = (p) => { const i = p.lastIndexOf('/'); return i === -1 ? '' : p.slice(0, i); };
const extOf = (p) => { const b = p.slice(p.lastIndexOf('/') + 1); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); };
const quantile = (sorted, q) => (sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);

// gitignore glob → RegExp (a port of packages/core/src/gitignore.ts, root-level files only).
function globToRegexSource(glob) {
  const esc = (ch) => (/[\\^$.*+?()[\]{}|/]/.test(ch) ? `\\${ch}` : ch);
  let out = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '\\') { if (i + 1 < glob.length) out += esc(glob[i + 1]); i += 2; }
    else if (ch === '*') {
      if (glob[i + 1] === '*') {
        const atStart = i === 0 || glob[i - 1] === '/';
        let end = i + 2;
        while (glob[end] === '*') end++;
        if (atStart && glob[end] === '/') { out += '(?:.*/)?'; i = end + 1; }
        else if (atStart && end === glob.length) { out += '.*'; i = end; }
        else { out += '[^/]*'; i = end; }
      } else { out += '[^/]*'; i++; }
    } else if (ch === '?') { out += '[^/]'; i++; }
    else if (ch === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close === -1) { out += '\\['; i++; }
      else {
        let body = glob.slice(i + 1, close);
        let neg = false;
        if (body.startsWith('!') || body.startsWith('^')) { neg = true; body = body.slice(1); }
        body = body.replace(/[\\^\]]/g, (c) => `\\${c}`);
        out += `[${neg ? '^' : ''}${body}]`;
        i = close + 1;
      }
    } else { out += esc(ch); i++; }
  }
  return out;
}

function parseIgnore(content) {
  const rules = [];
  for (const raw of content.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)[ \t]+$/, '');
    if (line === '' || line.startsWith('#')) continue;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); }
    let dirOnly = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.slice(0, -1); }
    const anchored = line.includes('/');
    line = line.replace(/^\//, '');
    if (line === '') continue;
    try { rules.push({ negate, dirOnly, anchored, regex: new RegExp(`^${globToRegexSource(line)}$`) }); } catch { /* skipped, as git does */ }
  }
  return rules;
}

/** Whether root-level gitignore-syntax `rules` exclude the file at `rel` (or a directory above it). */
function ignoredBy(rules, rel) {
  const segs = rel.split('/');
  for (let end = 1; end <= segs.length; end++) {
    const isDir = end < segs.length;
    const below = segs.slice(0, end).join('/');
    let ignored;
    for (const r of rules) {
      if (r.dirOnly && !isDir) continue;
      const target = r.anchored ? below : segs[end - 1];
      if (r.regex.test(target)) ignored = !r.negate;
    }
    if (ignored === true) return true;
  }
  return false;
}

/** Lazy line access over a file's bytes, CR stripped (the clones use core.autocrlf=true). */
function lineView(buf) {
  let firstCache; let lastCache; let count; let avg;
  const HEAD = 256 * 1024;
  return {
    first(n) {
      firstCache ??= buf.subarray(0, HEAD).toString('utf8').split('\n').slice(0, 64).map((l) => l.replace(/\r$/, ''));
      return firstCache.slice(0, n);
    },
    last(n) {
      // Ruby's split("\n", -1) keeps a trailing empty string, so lines[-2] is the last full line.
      lastCache ??= buf.subarray(Math.max(0, buf.length - 64 * 1024)).toString('utf8').split('\n').slice(-64).map((l) => l.replace(/\r$/, ''));
      return lastCache.slice(-n);
    },
    count() { count ??= countNewlines(buf) + 1; return count; },
    avgLen() {
      if (avg === undefined) {
        // Characters per line, as Ruby counts them (CRs removed so CRLF checkouts match GitHub).
        const text = buf.toString('utf8');
        const lines = text.split('\n');
        let total = 0;
        for (const l of lines) total += l.endsWith('\r') ? l.length - 1 : l.length;
        avg = total / lines.length;
      }
      return avg;
    },
  };
}

function countNewlines(buf) {
  let n = 0;
  let i = -1;
  while ((i = buf.indexOf(10, i + 1)) !== -1) n++;
  return n;
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

// ── per-repo scan ────────────────────────────────────────────────────────────────────────────

function readPins() {
  const out = [];
  for (const set of TRAIN_SETS) {
    const dir = path.join(REPO_ROOT, 'benchmarks/precision/corpus', set);
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(cmp)) {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      out.push({ set, name: j.name, url: j.url, commit: j.commit });
    }
  }
  return out;
}

function slugOf(url) {
  return url.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
}

function scanRepo(cache, pin) {
  const cacheRoot = path.resolve(cache);
  const root = path.resolve(cacheRoot, pin.set, pin.name);
  if (root !== cacheRoot && !root.startsWith(`${cacheRoot}${path.sep}`)) {
    throw new Error(`${pin.set}/${pin.name}: repository path escapes the cache directory`);
  }
  const head = git(root, ['rev-parse', 'HEAD']).toString('utf8').trim();
  if (head !== pin.commit) throw new Error(`${pin.set}/${pin.name}: HEAD ${head} is not the pin ${pin.commit}`);
  if (git(root, ['status', '--porcelain', '--untracked-files=no']).length > 0) throw new Error(`${pin.set}/${pin.name}: tracked files modified`);

  // Tracked entries: mode 120000 is a symlink (a stub file here, size unknown); 160000 a submodule (not checked out).
  const entries = [];
  const submodules = [];
  for (const rec of splitZ(git(root, ['ls-files', '-s', '-z']))) {
    const m = /^(\d+) [0-9a-f]+ \d\t(.*)$/s.exec(rec);
    if (!m) continue;
    if (m[1] === '160000') submodules.push(m[2]);
    else entries.push({ path: m[2], symlink: m[1] === '120000' });
  }
  entries.sort((a, b) => cmp(a.path, b.path));
  submodules.sort(cmp);
  const paths = entries.map((e) => e.path);

  // .gitattributes linguist-generated / linguist-vendored, evaluated by git itself.
  const attr = new Map();
  const attrOut = splitZ(git(root, ['check-attr', '-z', '--stdin', 'linguist-generated', 'linguist-vendored'], Buffer.from(paths.join('\0') + '\0')));
  for (let i = 0; i + 2 < attrOut.length; i += 3) {
    const [p, name, value] = [attrOut[i], attrOut[i + 1], attrOut[i + 2]];
    if (value === 'unspecified') continue;
    const v = value === 'set' || value === 'true' ? true : value === 'unset' || value === 'false' ? false : null;
    if (v === null) continue;
    const a = attr.get(p) ?? {};
    a[name === 'linguist-generated' ? 'generated' : 'vendored'] = v;
    attr.set(p, a);
  }

  // .gitignore (root and nested), evaluated by git against the pattern, tracked or not.
  let gitignored = new Set();
  try {
    gitignored = new Set(splitZ(git(root, ['check-ignore', '--no-index', '-z', '--stdin'], Buffer.from(paths.join('\0') + '\0'))));
  } catch (err) {
    if (err.status !== 1) throw err; // 1 = nothing ignored
  }

  // Agent ignore files: root ones are evaluated, nested ones only listed.
  const ignoreFiles = {};
  const nestedIgnoreFiles = [];
  const vendorRules = {};
  for (const name of VENDOR_IGNORE_FILES) {
    if (paths.includes(name)) {
      const rules = parseIgnore(fs.readFileSync(path.join(root, name), 'utf8'));
      vendorRules[name] = rules;
      ignoreFiles[name] = { patterns: rules.length };
    }
  }
  for (const p of paths) {
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (p.includes('/') && VENDOR_IGNORE_FILES.includes(base)) nestedIgnoreFiles.push(p);
  }

  // Claude Code Read deny rules in the shared settings file.
  const claudeReadDeny = [];
  if (paths.includes('.claude/settings.json')) {
    const j = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
    for (const rule of j?.permissions?.deny ?? []) {
      const m = /^Read\((.*)\)$/.exec(String(rule));
      if (!m) continue;
      const spec = m[1];
      // //abs and ~/home never name repo paths; /x and ./x and x are read from the repo root (see code-reading.md).
      if (spec.startsWith('//') || spec.startsWith('~/')) continue;
      claudeReadDeny.push(spec.replace(/^\.\//, ''));
    }
  }
  const claudeDenyRules = parseIgnore(claudeReadDeny.join('\n'));
  // Codex permission profiles in the project config: presence only (beta; semantics not modelled).
  const codexConfig = paths.includes('.codex/config.toml') ? fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8') : '';
  const codexHasPermissions = /^\s*\[permissions[.\]]/m.test(codexConfig);

  /** Which mechanisms present in this repo exclude `p`. */
  const mechanismsFor = (p) => {
    const out = [];
    if (gitignored.has(p)) out.push('.gitignore');
    for (const [name, rules] of Object.entries(vendorRules)) if (ignoredBy(rules, p)) out.push(name);
    if (claudeDenyRules.length > 0 && ignoredBy(claudeDenyRules, p)) out.push('claude-read-deny');
    if (codexHasPermissions) out.push('codex-permissions-deny?');
    return out;
  };

  // Per-file facts.
  const files = [];
  let knownBytes = 0;
  const textLines = [];
  let binaryFiles = 0;
  let binaryBytes = 0;
  const predicateCounts = {};
  for (const e of entries) {
    const f = { path: e.path, size: null, binary: false, marks: [], lockfile: false, snapshot: false, fixture: false };
    const a = attr.get(e.path) ?? {};
    if (e.symlink) { files.push(f); continue; } // size unknown: a stub of the link target
    const buf = fs.readFileSync(path.join(root, e.path));
    f.size = buf.length;
    knownBytes += buf.length;
    const binary = isBinary(buf);
    f.binary = binary;
    if (binary) { binaryFiles++; binaryBytes += buf.length; }
    else textLines.push(countNewlines(buf) + (buf.length > 0 && buf[buf.length - 1] !== 10 ? 1 : 0));
    f.lockfile = LOCKFILE_RE.test(e.path) || OTHER_LOCKFILE_RE.test(e.path);
    f.snapshot = SNAPSHOT_RE.test(e.path);
    f.fixture = FIXTURE_DIR_RE.test(e.path);
    // Lockfiles are measured apart and never join a unit, whatever their attributes say.
    if (f.lockfile) { files.push(f); continue; }
    // Generated: the attribute wins either way; otherwise generated.rb predicates.
    if (a.generated === true) f.marks.push('attr:linguist-generated');
    else if (a.generated !== false) {
      const L = lineView(buf);
      const ext = extOf(e.path);
      for (const pred of GENERATED_PREDICATES) {
        if (binary && pred.line !== 881 && pred.line !== 573 && pred.line !== 1020 && pred.line !== 1045) continue;
        if (pred.test(e.path, ext, L)) {
          f.marks.push(`generated.rb:${pred.name}`);
          predicateCounts[pred.name] = (predicateCounts[pred.name] ?? 0) + 1;
          break;
        }
      }
    }
    if (a.vendored === true) f.marks.push('attr:linguist-vendored');
    else if (a.vendored !== false) {
      const hit = VENDOR_DIR_RES.find((v) => v.re.test(e.path));
      if (hit) f.marks.push(`vendor.yml:${hit.src.split(':')[1]}`);
    }
    files.push(f);
  }
  // A symlink stub gets marks from attributes and paths only.
  for (const f of files) {
    if (f.size !== null || LOCKFILE_RE.test(f.path) || OTHER_LOCKFILE_RE.test(f.path)) continue;
    const a = attr.get(f.path) ?? {};
    if (a.generated === true) f.marks.push('attr:linguist-generated');
    if (a.vendored === true) f.marks.push('attr:linguist-vendored');
    else if (a.vendored !== false) { const hit = VENDOR_DIR_RES.find((v) => v.re.test(f.path)); if (hit) f.marks.push(`vendor.yml:${hit.src.split(':')[1]}`); }
  }

  // Units: maximal directories whose every tracked file is marked, then marked files outside them.
  const dirAll = new Map(); // dir -> { all: bool, files, bytes, unknownSize }
  for (const f of files) {
    const marked = f.marks.length > 0;
    let d = dirOf(f.path);
    for (;;) {
      const s = dirAll.get(d) ?? { all: true, files: 0, bytes: 0, unknownSize: 0 };
      if (!marked) s.all = false;
      s.files++;
      if (f.size === null) s.unknownSize++; else s.bytes += f.size;
      dirAll.set(d, s);
      if (d === '') break;
      d = dirOf(d);
    }
  }
  // Submodule paths make their parents "not all marked": their contents are unknown.
  for (const sm of submodules) { let d = dirOf(sm); for (;;) { const s = dirAll.get(d); if (s) s.all = false; if (d === '') break; d = dirOf(d); } }
  const fullDirs = [...dirAll.entries()].filter(([d, s]) => d !== '' && s.all).map(([d]) => d);
  const fullSet = new Set(fullDirs);
  const maximalTop = fullDirs.filter((d) => { let p = dirOf(d); while (p !== '') { if (fullSet.has(p)) return false; p = dirOf(p); } return true; }).sort(cmp);
  const inUnitDir = (p) => { let d = dirOf(p); while (d !== '') { if (fullSet.has(d)) return true; d = dirOf(d); } return false; };
  const units = [];
  for (const d of maximalTop) units.push({ path: `${d}/`, kind: 'dir', members: files.filter((f) => f.path.startsWith(`${d}/`)) });
  for (const f of files) if (f.marks.length > 0 && !inUnitDir(f.path)) units.push({ path: f.path, kind: 'file', members: [f] });

  // Instruction files (link stubs followed inside the repo) for mentions, guidance and package coverage.
  const instr = [];
  for (const e of entries) {
    if (!INSTRUCTION_RE.test(e.path)) continue;
    let text = fs.readFileSync(path.join(root, e.path), 'utf8');
    if (e.symlink) {
      const target = path.posix.normalize(path.posix.join(dirOf(e.path), text.trim()));
      if (target.startsWith('..') || !paths.includes(target)) { instr.push({ path: e.path, link: text.trim(), text: '' }); continue; }
      text = fs.readFileSync(path.join(root, target), 'utf8');
    }
    instr.push({ path: e.path, text });
  }
  const rootInstr = instr.filter((i) => !i.path.includes('/') || i.path === '.github/copilot-instructions.md');

  const unitOut = units.map((u) => {
    const bytes = u.members.reduce((s, f) => s + (f.size ?? 0), 0);
    const textBytes = u.members.reduce((s, f) => s + (f.binary ? 0 : f.size ?? 0), 0);
    const unknownSize = u.members.filter((f) => f.size === null).length;
    const markKinds = [...new Set(u.members.flatMap((f) => f.marks.map((m) => m.replace(/:.*$/, ''))))].sort(cmp);
    const markSources = [...new Set(u.members.flatMap((f) => f.marks))].sort(cmp);
    // Bytes each mechanism excludes, per mechanism present.
    const byMech = {};
    for (const f of u.members) for (const m of mechanismsFor(f.path)) byMech[m] = (byMech[m] ?? 0) + (f.size ?? 0);
    const harness = {};
    for (const h of HARNESSES) {
      let excluded = 0; let undoc = 0; let notExcluded = 0; let notHonouredHit = 0;
      for (const f of u.members) {
        const ms = mechanismsFor(f.path);
        // Text bytes only: ripgrep-style search skips binary files, so a binary tree costs no search noise.
        const sz = f.binary ? 0 : f.size ?? 0;
        if (ms.some((m) => h.honoured.includes(m))) excluded += sz;
        else if (ms.some((m) => h.undocumented.includes(m) || (h.id === 'codex' && m === 'codex-permissions-deny?'))) undoc += sz;
        else { notExcluded += sz; if (ms.some((m) => h.notHonoured.includes(m))) notHonouredHit += sz; }
      }
      harness[h.id] = { excluded, undocumented: undoc, notExcluded, ...(notHonouredHit ? { notHonouredMechanismOnly: notHonouredHit } : {}) };
    }
    const unitPath = u.kind === 'dir' ? u.path.slice(0, -1) : u.path;
    const mentionedIn = instr.filter((i) => mentions(i.text, unitPath)).map((i) => i.path).sort(cmp);
    return {
      path: u.path, kind: u.kind, files: u.members.length, bytes, textBytes, unknownSize, share: pct(bytes, knownBytes), textShare: pct(textBytes, knownBytes),
      markKinds, markSources: markSources.slice(0, 6), ...(markSources.length > 6 ? { moreMarkSources: markSources.length - 6 } : {}),
      snapshotFiles: u.members.filter((f) => f.snapshot).length, fixtureFiles: u.members.filter((f) => f.fixture).length,
      excludedBytesByMechanism: byMech, harness, mentionedInInstructions: mentionedIn,
    };
  }).sort((a, b) => b.bytes - a.bytes || cmp(a.path, b.path));

  // S5 per harness.
  const evidenced = evidencedAgents(paths);
  const target = BENCH_TARGET[pin.name] && pin.set === 'audit' ? BENCH_TARGET[pin.name] : null;
  const large = unitOut.filter((u) => u.textShare !== null && u.textShare >= S5_MIN_SHARE);
  const s5 = {};
  for (const h of HARNESSES) {
    const targeted = evidenced.includes(h.id) || target === h.id;
    const fire = []; const unknown = []; const clean = [];
    for (const u of large) {
      const r = u.harness[h.id];
      if (!h.eligible) { unknown.push(u.path); continue; }
      if (r.notExcluded / knownBytes >= S5_MIN_SHARE) fire.push(u.path);
      else if ((r.notExcluded + r.undocumented) / knownBytes >= S5_MIN_SHARE) unknown.push(u.path);
      else clean.push(u.path);
    }
    const result = large.length === 0 ? 'no-large-unit' : fire.length > 0 ? (h.eligible ? 'finding' : 'unknown') : unknown.length > 0 ? 'unknown' : 'clean';
    s5[h.id] = { targeted, result, findingUnits: fire, unknownUnits: unknown, cleanUnits: clean };
  }

  // Size and line distribution.
  textLines.sort((a, b) => a - b);
  const sized = files.filter((f) => f.size !== null).sort((a, b) => b.size - a.size || cmp(a.path, b.path));
  const sumBy = (pred) => { const fs_ = files.filter(pred); return { files: fs_.length, bytes: fs_.reduce((s, f) => s + (f.size ?? 0), 0) }; };
  const marked = files.filter((f) => f.marks.length > 0);

  // Monorepo packages and their local guidance.
  const instrDirs = new Set(instr.filter((i) => /(^|\/)(AGENTS|CLAUDE|GEMINI)\.md$/.test(i.path)).map((i) => dirOf(i.path)));
  const packages = [...new Set(paths.filter((p) => MANIFESTS.has(p.slice(p.lastIndexOf('/') + 1))).map(dirOf))]
    .filter((d) => d !== '' && !d.split('/').some((s) => NOT_A_PACKAGE_SEGMENTS.has(s)) && !marked.some((f) => dirOf(f.path) === d))
    .sort(cmp);
  const pkgInfo = packages.map((d) => {
    let local = false;
    for (let x = d; x !== ''; x = dirOf(x)) if (instrDirs.has(x)) { local = true; break; }
    const bytes = dirAll.get(d)?.bytes ?? 0;
    const namedInRoot = rootInstr.some((i) => mentions(i.text, d));
    return { dir: d, bytes, share: pct(bytes, knownBytes), localGuidance: local, namedInRootInstructions: namedInRoot };
  });
  const pkgNoGuidance = pkgInfo.filter((p) => !p.localGuidance);
  const pkgLargeNoGuidance = pkgNoGuidance.filter((p) => p.share >= S5_MIN_SHARE);

  // Documentation the instructions could point at.
  const archDocs = paths.filter((p) => /(^|\/)(ARCHITECTURE|architecture|Architecture)(\.[a-z]+)?$|^docs?\/(architecture|design)[^/]*\.(md|mdx|rst)$/i.test(p) && !p.includes('node_modules/')).slice(0, 10);
  const codeowners = paths.filter((p) => /^(\.github\/|docs\/)?CODEOWNERS$/.test(p));
  const linked = (p) => rootInstr.some((i) => mentions(i.text, p) || mentions(i.text, p.slice(p.lastIndexOf('/') + 1)));

  // Reading guidance in root instructions: a structure section, search advice, skip advice.
  const guidance = rootInstr.filter((i) => i.text !== '').map((i) => ({
    file: i.path,
    structureHeading: firstLine(i.text, /^#{1,4}\s.*\b(structure|layout|architecture|organi[sz]ation|where (things|code) live|directory|directories|codebase overview|code map|repository map|project overview|key (files|directories|paths))\b/i),
    searchAdvice: firstLine(i.text, /\b(rg|ripgrep|grep|search the (code|repo))\b/i),
    skipAdvice: firstLine(i.text, /\b(do not (edit|modify|read|open)|don't (edit|modify|read|open)|never (edit|modify)|is generated|are generated|generated (files|code|by)|auto-?generated)\b/i),
    entryPoint: firstLine(i.text, /\bentry[- ]?points?\b/i),
  }));

  // Instruction references to large files (any tracked file path appearing in root instruction text).
  const hugeRefs = [];
  const sizeOf = new Map(files.map((f) => [f.path, f.size]));
  for (const i of rootInstr) {
    for (const m of i.text.matchAll(/[`([]\.?\/?([A-Za-z0-9_.@-][A-Za-z0-9_./@-]*\.[A-Za-z0-9]+)[`)\]]/g)) {
      const p = m[1];
      const sz = sizeOf.get(p);
      if (sz !== undefined && sz !== null && sz >= 256 * 1024) hugeRefs.push({ file: i.path, line: lineOf(i.text, m.index), ref: p, bytes: sz, share: pct(sz, knownBytes) });
    }
  }

  return {
    repo: `${slugOf(pin.url)}@${pin.commit.slice(0, 12)}`, set: pin.set, name: pin.name, commit: pin.commit,
    benchTarget: target, evidencedAgents: evidenced,
    size: {
      trackedEntries: entries.length, knownSizeFiles: sized.length, unknownSizeSymlinks: entries.filter((e) => e.symlink).length,
      submodulesNotCheckedOut: submodules, knownBytes, binaryFiles, binaryBytes,
      textFiles: textLines.length, textLines: textLines.reduce((s, n) => s + n, 0),
      linesPerTextFile: { p50: quantile(textLines, 0.5), p90: quantile(textLines, 0.9), p99: quantile(textLines, 0.99), max: textLines.at(-1) ?? null },
      largestFiles: sized.slice(0, 5).map((f) => ({ path: f.path, bytes: f.size, marks: f.marks, lockfile: f.lockfile, snapshot: f.snapshot })),
      filesOver1MiB: sized.filter((f) => f.size > 1024 * 1024).length,
    },
    markers: {
      markedFiles: marked.length, markedBytes: marked.reduce((s, f) => s + (f.size ?? 0), 0), markedShare: pct(marked.reduce((s, f) => s + (f.size ?? 0), 0), knownBytes),
      byKind: {
        'attr:linguist-generated': sumBy((f) => f.marks.includes('attr:linguist-generated')),
        'attr:linguist-vendored': sumBy((f) => f.marks.includes('attr:linguist-vendored')),
        'generated.rb': sumBy((f) => f.marks.some((m) => m.startsWith('generated.rb:'))),
        'vendor.yml': sumBy((f) => f.marks.some((m) => m.startsWith('vendor.yml:'))),
      },
      generatedPredicates: Object.fromEntries(Object.entries(predicateCounts).sort(([a], [b]) => cmp(a, b))),
      attributeUnmarked: [...attr.values()].filter((a) => a.generated === false || a.vendored === false).length,
    },
    notMarkers: {
      lockfiles: sumBy((f) => f.lockfile), snapshots: sumBy((f) => f.snapshot), fixtureDirFiles: sumBy((f) => f.fixture),
      unmarkedSnapshots: sumBy((f) => f.snapshot && f.marks.length === 0),
    },
    ignore: { gitignoredTrackedFiles: gitignored.size, agentIgnoreFiles: ignoreFiles, nestedAgentIgnoreFiles: nestedIgnoreFiles, claudeReadDenyRules: claudeReadDeny.length, codexPermissions: codexHasPermissions },
    units: { count: unitOut.length, atOrAboveThreshold: large.length, top: unitOut.slice(0, 8) },
    s5,
    monorepo: {
      packages: pkgInfo.length, withLocalGuidance: pkgInfo.length - pkgNoGuidance.length,
      largeWithoutGuidance: pkgLargeNoGuidance.map((p) => ({ dir: p.dir, share: p.share, namedInRootInstructions: p.namedInRootInstructions })).slice(0, 8),
      largeWithoutGuidanceCount: pkgLargeNoGuidance.length,
    },
    docs: { architecture: archDocs.map((p) => ({ path: p, linkedFromRootInstructions: linked(p) })), codeowners: codeowners.map((p) => ({ path: p, linkedFromRootInstructions: linked(p) })) },
    rootInstructions: rootInstr.map((i) => i.path).sort(cmp),
    guidance,
    largeFileRefs: hugeRefs.sort((a, b) => cmp(a.file, b.file) || a.line - b.line),
  };
}

/**
 * `text` names the repo path `p` as a whole path token (not as part of a longer name). A
 * one-segment name with no extension (`api`) counts only as `api/` or in backticks, so the prose
 * word does not. A leading `/` or `./` (repo-root spelling) is allowed.
 */
function mentions(text, p) {
  const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!p.includes('/') && !p.includes('.')) return new RegExp(`(^|[^A-Za-z0-9_.@/-])(\\./|/)?${esc}/|\`(\\./|/)?${esc}/?\``, 'm').test(text);
  return new RegExp(`(^|[^A-Za-z0-9_.@/-])(\\./|/)?${esc}(/|[^A-Za-z0-9_.@-]|\\.(?![A-Za-z0-9])|$)`, 'm').test(text);
}

function firstLine(text, re) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1;
  return null;
}
function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** Agents whose own instruction files are tracked, the way load-model.ts decides it (simplified). */
function evidencedAgents(paths) {
  const has = (re) => paths.some((p) => re.test(p));
  const out = [];
  const agentsMd = has(/(^|\/)AGENTS(\.override)?\.md$/);
  if (has(/(^|\/)CLAUDE\.md$/) || has(/(^|\/)\.claude\/rules\/.*\.md$/) || agentsMd) out.push('claude-code');
  if (agentsMd) out.push('codex');
  if (has(/^\.github\/copilot-instructions\.md$/) || has(/^\.github\/instructions\/.*\.instructions\.md$/)) out.push('copilot');
  if (has(/(^|\/)GEMINI\.md$/)) out.push('gemini-cli');
  if (has(/(^|\/)\.cursor\/rules\/.*\.mdc?$/) || has(/(^|\/)\.cursorrules$/)) out.push('cursor');
  if (has(/(^|\/)\.windsurf\/rules\//) || has(/(^|\/)\.windsurfrules$/) || paths.includes('AGENT.md')) out.push('windsurf');
  if (has(/^\.junie\//)) out.push('junie');
  return out;
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────

function main() {
  const cache = process.argv[2];
  if (!cache) { process.stderr.write('usage: s5-scan.mjs <cache-dir>\n'); process.exit(2); }
  const repos = readPins().map((pin) => scanRepo(path.resolve(cache), pin));

  const summary = { s5ByHarness: {}, threshold: { minShareOfKnownBytes: S5_MIN_SHARE } };
  for (const h of HARNESSES) {
    const targeted = repos.filter((r) => r.s5[h.id].targeted);
    const findingAll = repos.filter((r) => r.s5[h.id].result === 'finding');
    summary.s5ByHarness[h.id] = {
      eligible: h.eligible, ...(h.reason ? { reason: h.reason } : { scope: h.scope }),
      reposTargeting: targeted.length,
      findingsInTargetingRepos: targeted.filter((r) => r.s5[h.id].result === 'finding').map((r) => r.name),
      unknownInTargetingRepos: targeted.filter((r) => r.s5[h.id].result === 'unknown').map((r) => r.name),
      cleanInTargetingRepos: targeted.filter((r) => r.s5[h.id].result === 'clean').map((r) => r.name),
      wouldFireIfTargeted: findingAll.length,
    };
  }
  summary.reposWithLargeUnit = repos.filter((r) => r.units.atOrAboveThreshold > 0).map((r) => r.name);
  summary.shareDistribution = repos.map((r) => ({
    repo: r.name, set: r.set, markedShare: r.markers.markedShare,
    largestUnitShare: r.units.top[0]?.share ?? 0,
    largestUnitTextShare: Math.max(0, ...r.units.top.map((u) => u.textShare ?? 0)),
  })).sort((a, b) => b.markedShare - a.markedShare || cmp(a.repo, b.repo));

  const out = {
    about:
      'S5 prototype output (#362). Generated by s5-scan.mjs from the TRAIN sets only (audit, heldout, fresh, fresh2); ' +
      'do not edit by hand. Sizes are checked-out bytes of tracked files (core.autocrlf=true, core.symlinks=false): ' +
      'symlinks are stub files, so their size is unknown; submodules are not checked out, so their contents are unknown.',
    sources: {
      loaderTable: 'SeriousGeese/PromptCI PR #451 (feat/loader-table-gaps-360) @74d10f18b43f: packages/core/src/loader-table.ts contentIgnore',
      linguist: 'github-linguist/linguist@ebda35ed17a8: lib/linguist/vendor.yml, lib/linguist/generated.rb, docs/overrides.md',
    },
    harnesses: HARNESSES.map((h) => ({ id: h.id, eligible: h.eligible, honoured: h.honoured, notHonoured: h.notHonoured, undocumented: h.undocumented })),
    generatedPredicates: GENERATED_PREDICATES.map((p) => `${p.name} generated.rb:${p.line}`),
    vendorDirPatterns: VENDOR_DIR_RES.map((v) => `${v.re.source} ${v.src}`),
    summary,
    repos,
  };
  process.stdout.write(JSON.stringify(out, null, 1) + '\n');
}

main();
