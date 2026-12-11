/* global process, console, Buffer */
// Inventory of the repository surfaces the AI-signal candidates S1 to S5 read (#358, #359).
//
// Usage: node Docs/research/ai-signals/inventory/inventory.mjs [--cache <dir>] [--clone] [--out <file>] [--tables]
//
// Reads the pinned clones of every precision-benchmark set listed in benchmarks/precision/sets.json
// (a set added there later, such as fresh4, is picked up with no change here) from the benchmark's
// cache, and writes inventory.json beside this script. Offline by default: a missing or dirty clone
// is an error. --clone lets the benchmark's own ensureClone() fetch a missing pin into the cache.
// --tables also prints the Markdown tables of inventory.md to stdout, built from the same data.
//
// Only the "name", "url" and "commit" fields of each corpus file are kept: labels are never read
// into the output, and holdout repositories (role "holdout") get presence, counts and sizes only,
// with no file excerpts, values or line numbers. Train repositories also get a `detail` per surface
// with the facts and `path:line` citations.
//
// Sizes are the bytes of the files as checked out: the benchmark clones use core.autocrlf=true
// (text has CRLF line endings) and core.symlinks=false (a symlink is a small file holding its
// target). Only tracked files count (`git ls-files`), so untracked output in the cache is ignored.
//
// Deterministic: no clock, no network (without --clone), no randomness; every list is sorted and
// the clones are only read. Rerunning on the same cache gives byte-identical output.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultCacheDir, ensureClone } from '../../../../benchmarks/precision/checkout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const benchRoot = path.join(root, 'benchmarks', 'precision');

// ── Arguments ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
let cacheArg;
let outArg;
let clone = false;
let tables = false;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--cache' || a === '--out') {
    const v = args[++i];
    if (v === undefined || v.startsWith('--')) usage(`${a} needs a value`);
    if (a === '--cache') cacheArg = v;
    else outArg = v;
  } else if (a === '--clone') clone = true;
  else if (a === '--tables') tables = true;
  else usage(`unknown argument ${a}`);
}
function usage(message) {
  console.error(
    `${message}\nusage: node inventory.mjs [--cache <dir>] [--clone] [--out <file>] [--tables]`,
  );
  process.exit(2);
}
const cacheDir = defaultCacheDir(cacheArg);
const outFile = path.resolve(outArg ?? path.join(here, 'inventory.json'));
// The reuse check in ensureClone runs `git status`; without this it may refresh the clone's index.
process.env.GIT_OPTIONAL_LOCKS = '0';

// ── Helpers ──────────────────────────────────────────────────────────────────

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byKey = (k) => (a, b) => cmp(a[k], b[k]);
const posix = (p) => p.split(path.sep).join('/');
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const lines = (text) => text.split(/\r?\n/);
const clip = (s, n = 120) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

/** Loads set roles and the manifest fields of every corpus file; labels are dropped on read. */
function loadRepos() {
  const sets = JSON.parse(fs.readFileSync(path.join(benchRoot, 'sets.json'), 'utf8')).sets;
  const repos = [];
  for (const [set, meta] of Object.entries(sets)) {
    const dir = path.join(benchRoot, 'corpus', set);
    if (!fs.existsSync(dir)) throw new Error(`${set}: corpus directory is missing`);
    for (const file of fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort(cmp)) {
      const { name, url, commit } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (`${name}.json` !== file || !/^[\w.-]+$/.test(name))
        throw new Error(`${set}/${file}: bad name`);
      if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url))
        throw new Error(`${set}/${file}: bad url`);
      if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${set}/${file}: bad commit`);
      repos.push({ set, name, role: meta.role, url, commit });
    }
  }
  return { sets, repos };
}

/**
 * Every tracked file of the checkout (submodules listed apart), as sorted repo-relative POSIX paths with their checked-out
 * sizes. Tracked only: a scan or build run in the shared cache can leave untracked output (such as
 * `.promptci/`) that is not part of the pinned commit. With core.symlinks=false every tracked path is
 * a regular file; one that is missing on disk is an error.
 */
function walk(dir) {
  const out = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-s', '-z'], {
    cwd: dir,
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const files = [];
  const submodules = [];
  for (const entry of out.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const p = entry.slice(tab + 1);
    // A gitlink (submodule) is a commit, not a file: the shallow clone leaves an empty directory.
    if (entry.startsWith('160000 ')) submodules.push(p);
    else files.push({ p, size: fs.statSync(path.join(dir, p)).size });
  }
  return { files: files.sort(byKey('p')), submodules: submodules.sort(cmp) };
}

function reader(dir) {
  return {
    text: (p) => fs.readFileSync(path.join(dir, p), 'utf8'),
    head: (p, n) => {
      const fd = fs.openSync(path.join(dir, p), 'r');
      try {
        const buf = Buffer.alloc(n);
        const got = fs.readSync(fd, buf, 0, n, 0);
        return buf.subarray(0, got).toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}

/** JSON, else JSON with comments and trailing commas (VS Code style); null when neither parses. */
function parseJsonish(text) {
  const t = text.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(t);
  } catch {
    let out = '';
    let inStr = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        out += c;
        if (c === '\\') out += t[++i] ?? '';
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
        out += c;
      } else if (c === '/' && t[i + 1] === '/') {
        while (i < t.length && t[i] !== '\n') i++;
        out += '\n';
      } else if (c === '/' && t[i + 1] === '*') {
        i += 2;
        while (i < t.length && !(t[i] === '*' && t[i + 1] === '/')) i++;
        i++;
      } else out += c;
    }
    try {
      return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
    } catch {
      // A malformed manifest in a third-party repo is unknown, not fatal: the inventory records
      // it as unreadable rather than stopping. Rethrowing here broke reproducing inventory.json.
      return null;
    }
  }
}

const lineOf = (text, re) => {
  const ls = lines(text);
  for (let i = 0; i < ls.length; i++) if (re.test(ls[i])) return i + 1;
  return undefined;
};
const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

// ── Surface 1: toolchain pins ────────────────────────────────────────────────

const PIN_KINDS = [
  'nvmrc',
  'node-version',
  'python-version',
  'go-version',
  'requires-python',
  'poetry-python',
  'rust-toolchain',
  'cargo-rust-version',
  'go-mod-go',
  'go-mod-toolchain',
  'packageManager',
  'engines-node',
  'tool-versions',
  'mise',
];

function toolchain(files, rd) {
  const pins = [];
  const add = (kind, p, value, line) =>
    pins.push({ kind, path: p, line, value: clip(String(value), 80) });
  const firstValue = (text) => {
    const ls = lines(text);
    for (let i = 0; i < ls.length; i++) {
      const v = ls[i].replace(/#.*/, '').trim();
      if (v) return { value: v, line: i + 1 };
    }
    return { value: '', line: 1 };
  };
  for (const { p } of files) {
    const b = base(p);
    if (b === '.nvmrc' || b === '.node-version' || b === '.python-version' || b === '.go-version') {
      const { value, line } = firstValue(rd.text(p));
      add(b.slice(1), p, value, line);
    } else if (b === 'rust-toolchain' || b === 'rust-toolchain.toml') {
      const text = rd.text(p);
      const m = /^\s*channel\s*=\s*["']([^"']+)["']/m.exec(text);
      if (m) add('rust-toolchain', p, m[1], lineOf(text, /^\s*channel\s*=/));
      else {
        const { value, line } = firstValue(text);
        add('rust-toolchain', p, value, line);
      }
    } else if (b === 'Cargo.toml') {
      const text = rd.text(p);
      const m = /^\s*rust-version\s*=\s*["']([^"']+)["']/m.exec(text);
      if (m) add('cargo-rust-version', p, m[1], lineOf(text, /^\s*rust-version\s*=\s*["']/));
    } else if (b === 'pyproject.toml') {
      const text = rd.text(p);
      const m = /^\s*requires-python\s*=\s*["']([^"']*)["']/m.exec(text);
      if (m) add('requires-python', p, m[1], lineOf(text, /^\s*requires-python\s*=/));
      const ls = lines(text);
      let inPoetry = false;
      for (let i = 0; i < ls.length; i++) {
        const l = ls[i].trim();
        if (l.startsWith('[')) inPoetry = l === '[tool.poetry.dependencies]';
        else if (inPoetry) {
          const pm = /^python\s*=\s*["']([^"']+)["']/.exec(l);
          if (pm) add('poetry-python', p, pm[1], i + 1);
        }
      }
    } else if (b === 'go.mod') {
      const ls = lines(rd.text(p));
      for (let i = 0; i < ls.length; i++) {
        const m = /^(go|toolchain)\s+(\S+)/.exec(ls[i]);
        if (m) add(m[1] === 'go' ? 'go-mod-go' : 'go-mod-toolchain', p, m[2], i + 1);
      }
    } else if (b === 'package.json') {
      const text = rd.text(p);
      const json = parseJsonish(text);
      if (json && typeof json === 'object') {
        if (typeof json.packageManager === 'string')
          add('packageManager', p, json.packageManager, lineOf(text, /"packageManager"\s*:/));
        const node =
          json.engines && typeof json.engines === 'object' ? json.engines.node : undefined;
        if (typeof node === 'string') add('engines-node', p, node, lineOf(text, /"node"\s*:/));
      }
    } else if (b === '.tool-versions') {
      const ls = lines(rd.text(p));
      for (let i = 0; i < ls.length; i++) {
        const v = ls[i].replace(/#.*/, '').trim();
        if (v) add('tool-versions', p, v, i + 1);
      }
    } else if (b === 'mise.toml' || b === '.mise.toml') {
      add('mise', p, '(present)', 1);
    }
  }
  pins.sort((a, b) => cmp(a.kind, b.kind) || cmp(a.path, b.path) || a.line - b.line);
  const filesOf = (kind) => new Set(pins.filter((x) => x.kind === kind).map((x) => x.path));
  const summary = {};
  for (const kind of PIN_KINDS) {
    const all = filesOf(kind);
    summary[kind] = { files: all.size, root: [...all].filter((p) => !p.includes('/')).length };
  }
  return { summary, detail: { pins } };
}

// ── Surface 2: CI workflows ──────────────────────────────────────────────────

/** A command that runs a test suite (or a task named for one). */
const TEST_RE = new RegExp(
  [
    String.raw`\b(?:pytest|py\.test|tox|nox|vitest|jest|mocha|ctest|gotestsum|phpunit|rspec)\b`,
    String.raw`\bpython\d?(?:\.\d+)? -m (?:pytest|unittest)\b`,
    String.raw`\bcargo (?:\+\S+ )?(?:test|nextest|insta test)\b`,
    String.raw`\bgo test\b`,
    String.raw`\b(?:bun|deno) test\b`,
    String.raw`\bplaywright test\b`,
    String.raw`\b(?:npm|pnpm|yarn|bun|just|make|task|turbo|nx|mise run|hatch run|poe)(?: (?:run|exec|-C \S+|--filter[= ]\S+|-w|--workspace[= ]\S+|-r|--recursive))* (?:[\w./:@-]+:)?[\w-]*test[\w:.-]*\b`,
    String.raw`(?:^|[\s/])(?:scripts?|bin|hack|tools?)\/[\w.-]*(?:test|tox)[\w.-]*`,
  ].join('|'),
);
/** docker/bake-action and similar: `targets: test` builds the test stage. */
const TEST_TARGET_RE = /^\s*targets\s*:\s*.*\btest\b/;
const COMPOSE_RE =
  /\bdocker compose\b|\bdocker-compose(?: +(?:-\S+(?: +(?:[^-\s$]\S*|\$(?!\{\{)\S*))?|\$\{\{[^}]*\}\}))* +(?:up|run|exec|build|pull|push|down|start|stop|restart|ps|logs|rm|create|config|wait|kill)\b|\buses:\s*['"]?\S*compose\S*|\b(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml\b/;
const SETUP_KEYS =
  /^\s*(?:-\s+)?(node-version|node-version-file|python-version|python-version-file|go-version|go-version-file|bun-version|deno-version|toolchain)\s*:\s*(.*?)\s*(?:#.*)?$/;
const RUST_ACTION = /uses:\s*['"]?dtolnay\/rust-toolchain@([\w.-]+)/;
const OTHER_CI = [
  ['.gitlab-ci.yml', 'gitlab'],
  ['.circleci/config.yml', 'circleci'],
  ['azure-pipelines.yml', 'azure-pipelines'],
  ['.travis.yml', 'travis'],
  ['Jenkinsfile', 'jenkins'],
  ['.buildkite/pipeline.yml', 'buildkite'],
  ['.woodpecker.yml', 'woodpecker'],
  ['.drone.yml', 'drone'],
  ['cloudbuild.yaml', 'cloudbuild'],
];
const COMPOSE_FILE = /^(?:docker-)?compose(?:\.[\w-]+)*\.ya?ml$/;

const indentOf = (l) => l.length - l.trimStart().length;
const blank = (l) => l.trim() === '' || l.trim().startsWith('#');
const unquote = (s) => s.trim().replace(/^['"]|['"]$/g, '');

/** A line-based read of one GitHub Actions workflow: jobs, test steps, services, containers. */
function parseWorkflow(text) {
  const ls = lines(text);
  const jobsAt = ls.findIndex((l) => /^jobs\s*:\s*(?:#.*)?$/.test(l));
  const jobs = [];
  if (jobsAt < 0) return jobs;
  let jobIndent = -1;
  let end = ls.length;
  for (let i = jobsAt + 1; i < ls.length; i++) {
    if (blank(ls[i])) continue;
    if (indentOf(ls[i]) === 0) {
      end = i;
      break;
    }
    if (jobIndent < 0) jobIndent = indentOf(ls[i]);
  }
  const starts = [];
  for (let i = jobsAt + 1; i < end; i++) {
    if (blank(ls[i]) || indentOf(ls[i]) !== jobIndent) continue;
    const m = /^\s*(['"]?)([\w.-]+)\1\s*:/.exec(ls[i]);
    if (m) starts.push({ id: m[2], at: i });
  }
  for (let j = 0; j < starts.length; j++) {
    const { id, at } = starts[j];
    const stop = j + 1 < starts.length ? starts[j + 1].at : end;
    const job = {
      id,
      line: at + 1,
      testSteps: [],
      services: [],
      container: null,
      compose: [],
      uses: null,
      setup: [],
    };
    let keyIndent = -1;
    for (let i = at + 1; i < stop; i++) {
      if (!blank(ls[i])) {
        keyIndent = indentOf(ls[i]);
        break;
      }
    }
    for (let i = at + 1; i < stop; i++) {
      const l = ls[i];
      if (blank(l)) continue;
      const ind = indentOf(l);
      if (ind === keyIndent) {
        const km = /^\s*([\w-]+)\s*:\s*(.*?)\s*(?:#.*)?$/.exec(l);
        if (!km) continue;
        const [, key, value] = km;
        if (key === 'uses' && value) job.uses = { value: unquote(value), line: i + 1 };
        if (key === 'container') {
          if (value) job.container = { image: unquote(value), line: i + 1 };
          else {
            let image = '';
            for (let k = i + 1; k < stop && (blank(ls[k]) || indentOf(ls[k]) > ind); k++) {
              const im = /^\s*image\s*:\s*(.*?)\s*(?:#.*)?$/.exec(ls[k]);
              if (im && indentOf(ls[k]) === indentOf(ls[i + 1])) image = unquote(im[1]);
            }
            job.container = { image, line: i + 1 };
          }
        }
        if (key === 'services') {
          let svcIndent = -1;
          for (let k = i + 1; k < stop && (blank(ls[k]) || indentOf(ls[k]) > ind); k++) {
            if (blank(ls[k])) continue;
            if (svcIndent < 0) svcIndent = indentOf(ls[k]);
            const sm = /^\s*(['"]?)([\w.-]+)\1\s*:/.exec(ls[k]);
            if (indentOf(ls[k]) === svcIndent && sm)
              job.services.push({ name: sm[2], image: '', line: k + 1 });
            const im = /^\s*image\s*:\s*(.*?)\s*(?:#.*)?$/.exec(ls[k]);
            if (im && job.services.length && indentOf(ls[k]) > svcIndent)
              job.services[job.services.length - 1].image = unquote(im[1]);
          }
        }
      }
      const rm = /^(\s*)(?:-\s+)?run\s*:\s*(.*?)\s*$/.exec(l);
      if (rm) {
        const col = l.indexOf('run');
        let body = rm[2];
        if (/^[|>][-+0-9]*\s*(?:#.*)?$/.test(body)) {
          const parts = [];
          for (let k = i + 1; k < stop && (ls[k].trim() === '' || indentOf(ls[k]) > col); k++)
            parts.push(ls[k].trim());
          body = parts.filter(Boolean).join('\n');
        }
        const cmdLines = body.split('\n').filter((x) => x && !x.startsWith('#'));
        const hit = cmdLines.find((x) => TEST_RE.test(x));
        if (hit) job.testSteps.push({ line: i + 1, command: clip(hit) });
      }
      if (TEST_TARGET_RE.test(l)) job.testSteps.push({ line: i + 1, command: clip(l) });
      if (COMPOSE_RE.test(l) && !l.trim().startsWith('#'))
        job.compose.push({ line: i + 1, text: clip(l) });
      const sk = SETUP_KEYS.exec(l);
      if (sk && sk[2]) job.setup.push({ key: sk[1], value: clip(unquote(sk[2]), 80), line: i + 1 });
      const ra = RUST_ACTION.exec(l);
      if (ra) job.setup.push({ key: 'dtolnay/rust-toolchain@', value: ra[1], line: i + 1 });
    }
    jobs.push(job);
  }
  return jobs;
}

function ci(files, rd) {
  const workflows = [];
  for (const { p } of files) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) continue;
    workflows.push({ path: p, jobs: parseWorkflow(rd.text(p)) });
  }
  const jobs = workflows.flatMap((w) => w.jobs.map((j) => ({ ...j, workflow: w.path })));
  const testJobs = jobs.filter((j) => j.testSteps.length);
  const needs = (j) => j.services.length > 0 || j.container !== null || j.compose.length > 0;
  const composeFiles = files.filter((f) => COMPOSE_FILE.test(base(f.p))).map((f) => f.p);
  const present = new Set(files.map((f) => f.p));
  const otherCi = OTHER_CI.filter(([p]) => present.has(p)).map(([p, name]) => ({ name, path: p }));
  const summary = {
    workflows: workflows.length,
    jobs: jobs.length,
    reusableCallJobs: jobs.filter((j) => j.uses).length,
    testJobs: testJobs.length,
    testSteps: sum(jobs, (j) => j.testSteps.length),
    jobsWithServices: jobs.filter((j) => j.services.length).length,
    jobsWithContainer: jobs.filter((j) => j.container).length,
    jobsUsingCompose: jobs.filter((j) => j.compose.length).length,
    testJobsNeedingServices: testJobs.filter(needs).length,
    setupVersionKeys: sum(jobs, (j) => j.setup.length),
    composeFiles: composeFiles.length,
    otherCi: otherCi.map((x) => x.name),
  };
  const detail = {
    workflows: workflows.map((w) => ({
      path: w.path,
      jobs: w.jobs
        .filter(
          (j) =>
            j.testSteps.length ||
            j.services.length ||
            j.container ||
            j.compose.length ||
            j.setup.length ||
            j.uses,
        )
        .map((j) => ({
          id: j.id,
          line: j.line,
          ...(j.uses ? { uses: j.uses } : {}),
          ...(j.testSteps.length ? { testSteps: j.testSteps } : {}),
          ...(j.services.length ? { services: j.services } : {}),
          ...(j.container ? { container: j.container } : {}),
          ...(j.compose.length ? { compose: j.compose } : {}),
          ...(j.setup.length ? { setup: j.setup } : {}),
        })),
      jobCount: w.jobs.length,
    })),
    composeFiles: { total: composeFiles.length, paths: composeFiles.slice(0, 20) },
    otherCi,
  };
  return { summary, detail };
}

// ── Surface 3: committed agent settings ──────────────────────────────────────

const AGENT_DIRS = ['.claude', '.codex', '.gemini', '.cursor', '.windsurf'];
const COPILOT =
  /^\.github\/(?:copilot-[^/]+|workflows\/copilot-setup-steps\.ya?ml|instructions\/.+|prompts\/.+|agents\/.+|chatmodes\/.+)$/;

/** Claude Code settings: permission rules, mode, hooks, env, MCP switches. */
function claudeSettings(json) {
  const perms = json.permissions && typeof json.permissions === 'object' ? json.permissions : {};
  let hooks = 0;
  if (json.hooks && typeof json.hooks === 'object') {
    for (const matchers of Object.values(json.hooks)) {
      for (const m of Array.isArray(matchers) ? matchers : [])
        hooks += Array.isArray(m?.hooks) ? m.hooks.length : 0;
    }
  }
  return {
    allow: arr(perms.allow),
    deny: arr(perms.deny),
    ask: arr(perms.ask),
    defaultMode: typeof perms.defaultMode === 'string' ? perms.defaultMode : null,
    hooks,
    mcpServers: [...arr(json.enabledMcpjsonServers)],
    keys: Object.keys(json).sort(cmp),
  };
}

/** Gemini CLI settings (v1 flat keys and v2 nested `tools`). */
function geminiSettings(json) {
  const tools = json.tools && typeof json.tools === 'object' ? json.tools : {};
  return {
    allow: [...arr(tools.allowed), ...arr(json.allowedTools)],
    deny: [...arr(tools.exclude), ...arr(json.excludeTools)],
    ask: [],
    restrictTo: [...arr(tools.core), ...arr(json.coreTools)],
    defaultMode: null,
    hooks: json.hooks && typeof json.hooks === 'object' ? Object.keys(json.hooks).length : 0,
    mcpServers:
      json.mcpServers && typeof json.mcpServers === 'object'
        ? Object.keys(json.mcpServers).sort(cmp)
        : [],
    keys: Object.keys(json).sort(cmp),
  };
}

/** Codex config.toml, by a line walk: approval and sandbox, MCP server tables. */
function codexToml(text) {
  const top = {};
  const servers = new Set();
  let table = '';
  for (const l of lines(text)) {
    const t = l.trim();
    const tm = /^\[([^\]]+)\]/.exec(t);
    if (tm) {
      table = tm[1];
      const sm = /^mcp_servers\.("?)([^".]+)\1/.exec(table);
      if (sm) servers.add(sm[2]);
      continue;
    }
    const km = /^([\w-]+)\s*=\s*(.+)$/.exec(t);
    if (km && !table) top[km[1]] = unquote(km[2].replace(/#.*$/, ''));
  }
  return {
    allow: [],
    deny: [],
    ask: [],
    defaultMode: [top.approval_policy, top.sandbox_mode].filter(Boolean).join(' + ') || null,
    hooks: 0,
    mcpServers: [...servers].sort(cmp),
    keys: Object.keys(top).sort(cmp),
  };
}

/** Codex execpolicy rules: prefix_rule(... decision="allow"|"prompt"|"forbidden"). */
function codexRules(text) {
  const out = { allow: [], deny: [], ask: [] };
  const re = /prefix_rule\s*\(([\s\S]*?)\)\s*(?:\n|$)/g;
  let m;
  while ((m = re.exec(text))) {
    const pat = /pattern\s*=\s*(\[[^\]]*\])/.exec(m[1]);
    const dec = /decision\s*=\s*["'](\w+)["']/.exec(m[1]);
    const rule = clip(pat ? pat[1] : m[1], 80);
    const d = dec ? dec[1] : 'allow';
    (d === 'forbidden' ? out.deny : d === 'prompt' ? out.ask : out.allow).push(rule);
  }
  return out;
}

/** Cursor CLI `.cursor/cli.json`: permissions.allow / permissions.deny. */
function cursorCli(json) {
  const perms = json.permissions && typeof json.permissions === 'object' ? json.permissions : {};
  return {
    allow: arr(perms.allow),
    deny: arr(perms.deny),
    ask: [],
    defaultMode: null,
    hooks: 0,
    mcpServers: [],
    keys: Object.keys(json).sort(cmp),
  };
}

function mcpServers(json) {
  const s = json.mcpServers ?? json.servers;
  return s && typeof s === 'object' ? Object.keys(s).sort(cmp) : [];
}

function agentSettings(files, rd) {
  const tool = (p) => {
    const top = p.split('/')[0];
    if (AGENT_DIRS.includes(top)) return top.slice(1);
    if (COPILOT.test(p)) return 'copilot';
    if (p === '.mcp.json') return 'mcp';
    if (p === '.vscode/mcp.json') return 'vscode-mcp';
    return null;
  };
  const rootFiles = files.filter((f) => tool(f.p));
  const nested = files.filter((f) => {
    const segs = f.p.split('/');
    return segs.length > 1 && segs.slice(1, -1).some((s) => AGENT_DIRS.includes(s));
  });
  const parsed = [];
  for (const { p } of rootFiles) {
    let kind = null;
    let read;
    if (/^\.claude\/settings(?:\.local)?\.json$/.test(p)) kind = 'claude-settings';
    else if (p === '.gemini/settings.json') kind = 'gemini-settings';
    else if (p === '.codex/config.toml') kind = 'codex-config';
    else if (/^\.codex\/rules\/.+\.rules$/.test(p)) kind = 'codex-rules';
    else if (p === '.cursor/cli.json') kind = 'cursor-cli';
    else if (p === '.mcp.json' || p === '.cursor/mcp.json' || p === '.vscode/mcp.json')
      kind = 'mcp';
    if (!kind) continue;
    const text = rd.text(p);
    if (kind === 'codex-config') read = codexToml(text);
    else if (kind === 'codex-rules')
      read = { ...codexRules(text), defaultMode: null, hooks: 0, mcpServers: [], keys: [] };
    else {
      const json = parseJsonish(text);
      if (!json || typeof json !== 'object') {
        parsed.push({ path: p, kind, parseError: true });
        continue;
      }
      if (kind === 'claude-settings') read = claudeSettings(json);
      else if (kind === 'gemini-settings') read = geminiSettings(json);
      else if (kind === 'cursor-cli') read = cursorCli(json);
      else
        read = {
          allow: [],
          deny: [],
          ask: [],
          defaultMode: null,
          hooks: 0,
          mcpServers: mcpServers(json),
          keys: [],
        };
    }
    parsed.push({ path: p, kind, ...read });
  }
  const byTool = {};
  for (const t of [
    'claude',
    'codex',
    'gemini',
    'cursor',
    'windsurf',
    'copilot',
    'mcp',
    'vscode-mcp',
  ]) {
    byTool[t] = rootFiles.filter((f) => tool(f.p) === t).length;
  }
  const ok = parsed.filter((x) => !x.parseError);
  const summary = {
    files: rootFiles.length,
    byTool,
    claudeSettingsJson: rootFiles.some((f) => f.p === '.claude/settings.json'),
    claudeSettingsLocalJson: rootFiles.some((f) => f.p === '.claude/settings.local.json'),
    allowRules: sum(ok, (x) => x.allow.length),
    denyRules: sum(ok, (x) => x.deny.length),
    askRules: sum(ok, (x) => x.ask.length),
    hooks: sum(ok, (x) => x.hooks),
    mcpServers: sum(ok, (x) => x.mcpServers.length),
    nonDefaultMode: ok.filter((x) => x.defaultMode).length,
    parseErrors: parsed.length - ok.length,
    nestedAgentDirFiles: nested.length,
  };
  const detail = {
    files: rootFiles.map((f) => f.p),
    settings: parsed.map((x) =>
      x.parseError
        ? x
        : {
            path: x.path,
            kind: x.kind,
            allowCount: x.allow.length,
            deny: x.deny,
            ask: x.ask,
            ...(x.restrictTo?.length ? { restrictTo: x.restrictTo } : {}),
            defaultMode: x.defaultMode,
            hooks: x.hooks,
            mcpServers: x.mcpServers,
            keys: x.keys,
          },
    ),
    nestedAgentDirs: [
      ...new Set(
        nested.map((f) => {
          const segs = f.p.split('/');
          const k = segs.findIndex((s, i) => i > 0 && AGENT_DIRS.includes(s));
          return segs.slice(0, k + 1).join('/');
        }),
      ),
    ].sort(cmp),
  };
  return { summary, detail };
}

// ── Surface 4: ignore files ──────────────────────────────────────────────────

const IGNORE_FILES = [
  '.gitignore',
  '.aiignore',
  '.aiexclude',
  '.geminiignore',
  '.cursorignore',
  '.cursorindexingignore',
  '.codeiumignore',
  '.claudeignore',
  '.copilotignore',
];

function ignoreFiles(files, rd) {
  const found = files.filter((f) => IGNORE_FILES.includes(base(f.p)));
  const read = (p) => {
    const ls = lines(rd.text(p))
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    return { patterns: ls.length, negations: ls.filter((l) => l.startsWith('!')).length };
  };
  const summary = {};
  for (const name of IGNORE_FILES) {
    const all = found.filter((f) => base(f.p) === name);
    summary[name] = {
      root: all.some((f) => f.p === name),
      nested: all.filter((f) => f.p !== name).length,
    };
  }
  const detail = found
    .filter((f) => f.p === base(f.p) || base(f.p) !== '.gitignore')
    .map((f) => ({ path: f.p, ...read(f.p) }));
  return { summary, detail };
}

// ── Surface 5: generated and vendored markers ────────────────────────────────

/** gitattributes glob → RegExp over the path below the attributes file. */
function attrPatternRe(pattern) {
  let pat = pattern;
  const anchored = pat.replace(/\/$/, '').includes('/');
  pat = pat.replace(/^\//, '');
  let re = '';
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === '*' && pat[i + 1] === '*') {
      if (pat[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const close = pat.indexOf(']', i + 1);
      if (close < 0) re += '\\[';
      else {
        re += `[${pat
          .slice(i + 1, close)
          .replace(/^!/, '^')
          .replace(/\\/g, '\\\\')}]`;
        i = close;
      }
    } else if (c === '\\' && i + 1 < pat.length) re += `\\${pat[++i]}`;
    else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(anchored ? `^${re}$` : `(?:^|/)${re}$`);
}

const VENDOR_DIRS = new Set([
  'vendor',
  'vendored',
  '_vendor',
  'third_party',
  'third-party',
  'thirdparty',
]);
const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'Cargo.lock',
  'uv.lock',
  'poetry.lock',
  'pdm.lock',
  'Pipfile.lock',
  'go.sum',
  'Gemfile.lock',
  'composer.lock',
  'flake.lock',
]);
const HEADER_EXT =
  /\.(?:go|rs|py|pyi|ts|tsx|mts|cts|js|jsx|mjs|cjs|svelte|vue|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|sh|ps1|md|mdx|html|css|scss|toml|ya?ml|json|proto|sql|txt)$/;
const HEADERS = [
  ['go-code-generated', /^\/\/ Code generated .* DO NOT EDIT\.?\s*$/m],
  ['at-generated', /@generated\b/],
  [
    'do-not-edit',
    /\b(?:DO NOT (?:EDIT|MODIFY)|[Dd]o not (?:edit|modify))\b[\s\S]*?generat|generat[\s\S]*?\b(?:DO NOT (?:EDIT|MODIFY)|[Dd]o not (?:edit|modify))\b/,
  ],
  [
    'auto-generated',
    /\b(?:auto-?generated|automatically generated|this file (?:is|was|has been) generated)\b/i,
  ],
];
const LARGE = 1024 * 1024;

function generated(files, rd, holdout) {
  // .gitattributes linguist markers, applied in path order (deeper files after shallower), last match wins.
  const sizeOf = new Map(files.map((f) => [f.p, f.size]));
  const rules = [];
  const attrFiles = files.filter((f) => base(f.p) === '.gitattributes').map((f) => f.p);
  attrFiles.sort((a, b) => a.split('/').length - b.split('/').length || cmp(a, b));
  for (const p of attrFiles) {
    const ls = lines(rd.text(p));
    for (let i = 0; i < ls.length; i++) {
      const toks = ls[i].trim().split(/\s+/);
      if (!toks[0] || toks[0].startsWith('#')) continue;
      for (const t of toks.slice(1)) {
        const m = /^([-!]?)linguist-(generated|vendored)(?:=(\w+))?$/.exec(t);
        if (!m) continue;
        const value = m[1] ? false : m[3] === undefined ? true : m[3] === 'true';
        rules.push({
          path: p,
          line: i + 1,
          pattern: toks[0],
          attr: m[2],
          value,
          dir: dirOf(p),
          re: attrPatternRe(toks[0]),
          files: 0,
          bytes: 0,
        });
      }
    }
  }
  const marked = { generated: new Map(), vendored: new Map() };
  if (rules.length) {
    for (const f of files) {
      const final = { generated: null, vendored: null };
      for (const r of rules) {
        if (r.dir && !f.p.startsWith(`${r.dir}/`)) continue;
        const rel = r.dir ? f.p.slice(r.dir.length + 1) : f.p;
        if (!r.re.test(rel)) continue;
        r.files += 1;
        r.bytes += f.size;
        final[r.attr] = r;
      }
      for (const a of ['generated', 'vendored']) if (final[a]?.value) marked[a].set(f.p, final[a]);
    }
  }
  const markedTrees = [];
  for (const a of ['generated', 'vendored']) {
    const byRule = new Map();
    for (const [p, r] of marked[a]) {
      const key = `${r.path}:${r.line}:${r.pattern}`;
      const e = byRule.get(key) ?? {
        attr: a,
        rule: `${r.path}:${r.line}`,
        pattern: r.pattern,
        files: 0,
        bytes: 0,
      };
      e.files += 1;
      e.bytes += sizeOf.get(p);
      byRule.set(key, e);
    }
    markedTrees.push(...byRule.values());
  }
  markedTrees.sort((a, b) => cmp(a.attr, b.attr) || b.bytes - a.bytes || cmp(a.rule, b.rule));

  // Generated-file headers in the first ten lines.
  const headerFiles = [];
  for (const f of files) {
    if (f.size === 0 || !HEADER_EXT.test(f.p)) continue;
    const head = lines(rd.head(f.p, 2048)).slice(0, 10).join('\n');
    const hit = HEADERS.find(([, re]) => re.test(head));
    if (hit) headerFiles.push({ p: f.p, size: f.size, kind: hit[0] });
  }
  const headerDirs = new Map();
  for (const h of headerFiles) {
    const d = dirOf(h.p) || '.';
    const e = headerDirs.get(d) ?? { dir: d, files: 0, bytes: 0, kinds: new Set() };
    e.files += 1;
    e.bytes += h.size;
    e.kinds.add(h.kind);
    headerDirs.set(d, e);
  }
  const headerKinds = {};
  for (const [k] of HEADERS) headerKinds[k] = headerFiles.filter((h) => h.kind === k).length;

  // Vendored directories by name (outermost only), snapshots, lockfiles, large files.
  const vendorRoots = new Map();
  for (const f of files) {
    const segs = f.p.split('/');
    const k = segs.slice(0, -1).findIndex((s) => VENDOR_DIRS.has(s));
    if (k < 0) continue;
    const d = segs.slice(0, k + 1).join('/');
    const e = vendorRoots.get(d) ?? { path: d, files: 0, bytes: 0 };
    e.files += 1;
    e.bytes += f.size;
    vendorRoots.set(d, e);
  }
  const vendored = [...vendorRoots.values()].sort(
    (a, b) => b.bytes - a.bytes || cmp(a.path, b.path),
  );
  const snaps = files.filter((f) => f.p.endsWith('.snap') || /(?:^|\/)__snapshots__\//.test(f.p));
  const locks = files.filter((f) => LOCKFILES.has(base(f.p)));
  const large = files
    .filter((f) => f.size > LARGE)
    .sort((a, b) => b.size - a.size || cmp(a.p, b.p));

  const summary = {
    gitattributesFiles: attrFiles.length,
    linguistGeneratedRules: rules.filter((r) => r.attr === 'generated').length,
    linguistVendoredRules: rules.filter((r) => r.attr === 'vendored').length,
    markedGenerated: {
      files: marked.generated.size,
      bytes: sum([...marked.generated.keys()], (p) => sizeOf.get(p)),
    },
    markedVendored: {
      files: marked.vendored.size,
      bytes: sum([...marked.vendored.keys()], (p) => sizeOf.get(p)),
    },
    headerFiles: {
      files: headerFiles.length,
      bytes: sum(headerFiles, (h) => h.size),
      dirs: headerDirs.size,
      kinds: headerKinds,
    },
    vendorDirs: {
      dirs: vendored.length,
      files: sum(vendored, (v) => v.files),
      bytes: sum(vendored, (v) => v.bytes),
    },
    snapshots: { files: snaps.length, bytes: sum(snaps, (f) => f.size) },
    lockfiles: { files: locks.length, bytes: sum(locks, (f) => f.size) },
    filesOver1MiB: { files: large.length, bytes: sum(large, (f) => f.size) },
  };
  // Directory-name trees are presence, so holdout keeps them; everything read from content is train only.
  const trees = { vendorDirs: vendored };
  if (holdout) return { summary, trees };
  const detail = {
    attributeRules: rules.map((r) => ({
      path: r.path,
      line: r.line,
      pattern: r.pattern,
      attr: r.attr,
      value: r.value,
      files: r.files,
      bytes: r.bytes,
    })),
    markedTrees,
    headerDirs: [...headerDirs.values()]
      .map((e) => ({ dir: e.dir, files: e.files, bytes: e.bytes, kinds: [...e.kinds].sort(cmp) }))
      .sort((a, b) => b.bytes - a.bytes || cmp(a.dir, b.dir))
      .slice(0, 15),
    lockfiles: locks
      .map((f) => ({ path: f.p, bytes: f.size }))
      .sort((a, b) => b.bytes - a.bytes || cmp(a.path, b.path))
      .slice(0, 10),
    largestFiles: large.slice(0, 10).map((f) => ({ path: f.p, bytes: f.size })),
  };
  return { summary, trees, detail };
}

// ── Surface 6: directory sizes ───────────────────────────────────────────────

function dirSizes(files) {
  const top = new Map();
  const rootFiles = { files: 0, bytes: 0 };
  for (const f of files) {
    if (!f.p.includes('/')) {
      rootFiles.files += 1;
      rootFiles.bytes += f.size;
      continue;
    }
    const d = f.p.split('/')[0];
    const e = top.get(d) ?? { dir: d, files: 0, bytes: 0 };
    e.files += 1;
    e.bytes += f.size;
    top.set(d, e);
  }
  return {
    total: { files: files.length, bytes: sum(files, (f) => f.size) },
    rootFiles,
    topLevel: [...top.values()].sort(byKey('dir')),
  };
}

// ── Prevalence ───────────────────────────────────────────────────────────────

const PIN_FILES = [
  'nvmrc',
  'node-version',
  'python-version',
  'go-version',
  'rust-toolchain',
  'tool-versions',
  'mise',
];
const AGENT_IGNORES = IGNORE_FILES.filter((n) => n !== '.gitignore');
const PREVALENCE = [
  [
    'toolchain',
    'Any pin file (.nvmrc, .node-version, .python-version, .go-version, rust-toolchain*, .tool-versions, mise)',
    (r) => PIN_FILES.some((k) => r.toolchain.summary[k].files),
  ],
  [
    'toolchain',
    '.nvmrc or .node-version',
    (r) => r.toolchain.summary.nvmrc.files + r.toolchain.summary['node-version'].files > 0,
  ],
  ['toolchain', '.python-version', (r) => r.toolchain.summary['python-version'].files > 0],
  [
    'toolchain',
    'pyproject requires-python',
    (r) => r.toolchain.summary['requires-python'].files > 0,
  ],
  [
    'toolchain',
    'rust-toolchain / rust-toolchain.toml',
    (r) => r.toolchain.summary['rust-toolchain'].files > 0,
  ],
  ['toolchain', '.go-version', (r) => r.toolchain.summary['go-version'].files > 0],
  ['toolchain', 'go.mod `go` directive', (r) => r.toolchain.summary['go-mod-go'].files > 0],
  [
    'toolchain',
    'go.mod `toolchain` directive',
    (r) => r.toolchain.summary['go-mod-toolchain'].files > 0,
  ],
  [
    'toolchain',
    'package.json `packageManager`',
    (r) => r.toolchain.summary.packageManager.files > 0,
  ],
  [
    'toolchain',
    'package.json `engines.node`',
    (r) => r.toolchain.summary['engines-node'].files > 0,
  ],
  ['toolchain', '.tool-versions', (r) => r.toolchain.summary['tool-versions'].files > 0],
  ['ci', 'GitHub Actions workflow', (r) => r.ci.summary.workflows > 0],
  ['ci', 'CI job with a test step', (r) => r.ci.summary.testJobs > 0],
  ['ci', 'CI job with `services:`', (r) => r.ci.summary.jobsWithServices > 0],
  ['ci', 'CI job with `container:`', (r) => r.ci.summary.jobsWithContainer > 0],
  ['ci', 'CI job using docker compose', (r) => r.ci.summary.jobsUsingCompose > 0],
  [
    'ci',
    'Test job needing services, container or compose (S4 input)',
    (r) => r.ci.summary.testJobsNeedingServices > 0,
  ],
  [
    'ci',
    'CI pins a toolchain version (setup-* / rust-toolchain action)',
    (r) => r.ci.summary.setupVersionKeys > 0,
  ],
  ['ci', 'Non-GitHub CI config', (r) => r.ci.summary.otherCi.length > 0],
  [
    'agentSettings',
    'Any committed agent settings or config dir',
    (r) => r.agentSettings.summary.files > 0,
  ],
  ['agentSettings', '.claude/settings.json', (r) => r.agentSettings.summary.claudeSettingsJson],
  [
    'agentSettings',
    '.claude/settings.local.json (committed)',
    (r) => r.agentSettings.summary.claudeSettingsLocalJson,
  ],
  [
    'agentSettings',
    'Any deny or ask rule (S2 input)',
    (r) => r.agentSettings.summary.denyRules + r.agentSettings.summary.askRules > 0,
  ],
  ['agentSettings', 'Any allow rule', (r) => r.agentSettings.summary.allowRules > 0],
  ['agentSettings', 'Hooks in committed settings', (r) => r.agentSettings.summary.hooks > 0],
  ['agentSettings', '.codex/', (r) => r.agentSettings.summary.byTool.codex > 0],
  ['agentSettings', '.gemini/', (r) => r.agentSettings.summary.byTool.gemini > 0],
  ['agentSettings', '.cursor/', (r) => r.agentSettings.summary.byTool.cursor > 0],
  ['agentSettings', '.windsurf/', (r) => r.agentSettings.summary.byTool.windsurf > 0],
  [
    'agentSettings',
    '.github/copilot-* and Copilot dirs',
    (r) => r.agentSettings.summary.byTool.copilot > 0,
  ],
  ['agentSettings', '.mcp.json', (r) => r.agentSettings.summary.byTool.mcp > 0],
  ['ignoreFiles', 'Root .gitignore', (r) => r.ignoreFiles.summary['.gitignore'].root],
  ['ignoreFiles', 'Nested .gitignore', (r) => r.ignoreFiles.summary['.gitignore'].nested > 0],
  [
    'ignoreFiles',
    'Any agent ignore file (' + AGENT_IGNORES.join(', ') + ')',
    (r) =>
      AGENT_IGNORES.some((n) => r.ignoreFiles.summary[n].root || r.ignoreFiles.summary[n].nested),
  ],
  ...AGENT_IGNORES.map((n) => [
    'ignoreFiles',
    n,
    (r) => r.ignoreFiles.summary[n].root || r.ignoreFiles.summary[n].nested > 0,
  ]),
  [
    'generated',
    '.gitattributes `linguist-generated`',
    (r) => r.generated.summary.linguistGeneratedRules > 0,
  ],
  [
    'generated',
    '.gitattributes `linguist-vendored`',
    (r) => r.generated.summary.linguistVendoredRules > 0,
  ],
  [
    'generated',
    'Generated-file header in some file',
    (r) => r.generated.summary.headerFiles.files > 0,
  ],
  [
    'generated',
    'Vendored directory by name (vendor/, third_party/, …)',
    (r) => r.generated.summary.vendorDirs.dirs > 0,
  ],
  [
    'generated',
    'Snapshot files (*.snap, __snapshots__/)',
    (r) => r.generated.summary.snapshots.files > 0,
  ],
  ['generated', 'A file over 1 MiB', (r) => r.generated.summary.filesOver1MiB.files > 0],
];

function prevalence(sets, repos) {
  return PREVALENCE.map(([surface, label, test]) => {
    const counts = {};
    for (const set of Object.keys(sets)) {
      const rs = repos.filter((r) => r.set === set);
      counts[set] = { k: rs.filter(test).length, n: rs.length };
    }
    return { surface, label, counts };
  });
}

// ── Markdown tables (for inventory.md) ───────────────────────────────────────

const mib = (b) => (b >= LARGE ? `${(b / LARGE).toFixed(1)} MiB` : `${(b / 1024).toFixed(0)} KiB`);
const code = (s) => `\`${String(s).replace(/\\/g, '\\\\').replace(/`/g, "'").replace(/\|/g, '\\|')}\``;
const cite = (p, line) => code(line ? `${p}:${line}` : p);

function cells(r) {
  const t = r.toolchain.detail.pins;
  const pinCell = (() => {
    const out = [];
    const seen = new Set();
    for (const kind of PIN_KINDS) {
      const ps = t.filter((x) => x.kind === kind);
      if (!ps.length) continue;
      const rootFirst = [...ps].sort(
        (a, b) => a.path.split('/').length - b.path.split('/').length || cmp(a.path, b.path),
      );
      const head = rootFirst[0];
      const more = new Set(ps.map((x) => x.path)).size - 1;
      if (seen.has(`${kind}:${head.path}`)) continue;
      seen.add(`${kind}:${head.path}`);
      out.push(
        `${kind} ${code(head.value)} ${cite(head.path, head.line)}${more ? ` (+${more} files)` : ''}`,
      );
    }
    return out.join('; ') || 'none found';
  })();
  const c = r.ci.summary;
  const wf = r.ci.detail.workflows;
  const firstTest = wf.flatMap((w) =>
    (w.jobs ?? []).filter((j) => j.testSteps).map((j) => cite(w.path, j.testSteps[0].line)),
  )[0];
  const svc = wf.flatMap((w) =>
    (w.jobs ?? [])
      .filter((j) => j.services)
      .flatMap((j) => j.services.map((s) => `${s.name} ${cite(w.path, s.line)}`)),
  );
  const cont = wf.flatMap((w) =>
    (w.jobs ?? [])
      .filter((j) => j.container)
      .map((j) => `${code(j.container.image || '?')} ${cite(w.path, j.container.line)}`),
  );
  const comp = wf.flatMap((w) =>
    (w.jobs ?? []).filter((j) => j.compose).map((j) => cite(w.path, j.compose[0].line)),
  );
  const ciCell = c.workflows
    ? [
        `${c.workflows} workflows, ${c.jobs} jobs, ${c.testJobs} test jobs${firstTest ? ` (e.g. ${firstTest})` : ''}`,
        svc.length
          ? `services: ${svc.slice(0, 3).join(', ')}${svc.length > 3 ? ` +${svc.length - 3}` : ''}`
          : '',
        cont.length
          ? `container: ${cont.slice(0, 2).join(', ')}${cont.length > 2 ? ` +${cont.length - 2}` : ''}`
          : '',
        comp.length
          ? `compose: ${comp.slice(0, 2).join(', ')}${comp.length > 2 ? ` +${comp.length - 2}` : ''}`
          : '',
        c.otherCi.length ? `also ${r.ci.detail.otherCi.map((o) => cite(o.path)).join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; ')
    : c.otherCi.length
      ? `no GitHub workflows; ${r.ci.detail.otherCi.map((o) => cite(o.path)).join(', ')}`
      : 'none found';
  const a = r.agentSettings;
  const agentCell = (() => {
    if (!a.summary.files)
      return a.summary.nestedAgentDirFiles
        ? `root: none; nested only: ${a.detail.nestedAgentDirs
            .slice(0, 2)
            .map((d) => cite(d))
            .join(', ')}`
        : 'none found';
    const out = [];
    for (const s of a.detail.settings) {
      if (s.parseError) {
        out.push(`${cite(s.path)} does not parse`);
        continue;
      }
      const bits = [];
      if (s.allowCount) bits.push(`allow ${s.allowCount}`);
      if (s.deny.length) bits.push(`deny ${s.deny.length}`);
      if (s.ask.length) bits.push(`ask ${s.ask.length}`);
      if (s.defaultMode) bits.push(`mode ${code(s.defaultMode)}`);
      if (s.hooks) bits.push(`hooks ${s.hooks}`);
      if (s.mcpServers.length) bits.push(`MCP ${s.mcpServers.length}`);
      out.push(`${cite(s.path)}${bits.length ? ` (${bits.join(', ')})` : ''}`);
    }
    const others = Object.entries(a.summary.byTool)
      .filter(([, n]) => n)
      .map(([t, n]) => {
        const first = a.detail.files.find((p) =>
          t === 'copilot'
            ? COPILOT.test(p)
            : t === 'mcp'
              ? p === '.mcp.json'
              : t === 'vscode-mcp'
                ? p === '.vscode/mcp.json'
                : p.startsWith(`.${t}/`),
        );
        return `${t} ${n} file${n > 1 ? 's' : ''} (${cite(first)})`;
      });
    return [...out, ...others].join('; ');
  })();
  const ig = r.ignoreFiles;
  const igCell = (() => {
    const out = ig.detail.map(
      (d) => `${cite(d.path)} ${d.patterns} patterns${d.negations ? `, ${d.negations} \`!\`` : ''}`,
    );
    const nested = ig.summary['.gitignore'].nested;
    if (nested) out.push(`+${nested} nested .gitignore`);
    return out.join('; ') || 'none found';
  })();
  const g = r.generated;
  const genCell = (() => {
    const out = [];
    for (const t of g.detail.markedTrees.slice(0, 3))
      out.push(
        `linguist-${t.attr} ${code(t.pattern)} ${cite(t.rule)}: ${t.files} files, ${mib(t.bytes)}`,
      );
    if (g.detail.markedTrees.length > 3)
      out.push(`+${g.detail.markedTrees.length - 3} marked trees`);
    const unmatched = g.detail.attributeRules.filter((x) => x.value && x.files === 0).length;
    if (unmatched) out.push(`${unmatched} linguist rule(s) match no file`);
    const h = g.summary.headerFiles;
    if (h.files)
      out.push(
        `headers: ${h.files} files, ${mib(h.bytes)} (top ${cite(g.detail.headerDirs[0].dir)})`,
      );
    for (const v of g.trees.vendorDirs.slice(0, 2))
      out.push(`vendored ${cite(v.path + '/')}: ${v.files} files, ${mib(v.bytes)}`);
    if (g.summary.snapshots.files)
      out.push(`${g.summary.snapshots.files} snapshot files, ${mib(g.summary.snapshots.bytes)}`);
    if (g.detail.largestFiles.length)
      out.push(
        `largest ${cite(g.detail.largestFiles[0].path)} ${mib(g.detail.largestFiles[0].bytes)}`,
      );
    return out.join('; ') || 'none found';
  })();
  const d = r.dirSizes;
  const big = [...d.topLevel].sort((x, y) => y.bytes - x.bytes || cmp(x.dir, y.dir)).slice(0, 3);
  const sizeCell = `${d.total.files} files, ${mib(d.total.bytes)}; largest ${big.map((x) => `${cite(x.dir + '/')} ${mib(x.bytes)}`).join(', ')}`;
  return [pinCell, ciCell, agentCell, igCell, genCell, sizeCell];
}

function renderTables(out) {
  const md = [];
  md.push('### Train repos: repo by surface\n');
  md.push(
    '| Repo | Toolchain pins | CI workflows | Agent settings | Ignore files | Generated / vendored | Size |',
  );
  md.push('|---|---|---|---|---|---|---|');
  for (const r of out.repos.filter((x) => x.role === 'train')) {
    const slug = r.url.replace('https://github.com/', '');
    md.push(
      `| ${r.set}/${r.name} ${code(`${slug}@${r.commit.slice(0, 12)}`)} | ${cells(r).join(' | ')} |`,
    );
  }
  md.push('\n### Holdout repos: presence and sizes only\n');
  md.push(
    '| Repo | Pin files | Workflows / jobs / test jobs / jobs with services, container, compose | Agent settings files (deny+ask rules) | Agent ignore files | Generated: marked files, header files, vendor dirs, snapshots | Files, size |',
  );
  md.push('|---|---|---|---|---|---|---|');
  for (const r of out.repos.filter((x) => x.role !== 'train')) {
    const pins =
      PIN_KINDS.filter((k) => r.toolchain.summary[k].files)
        .map((k) => `${k} ${r.toolchain.summary[k].files}`)
        .join(', ') || 'none';
    const c = r.ci.summary;
    const a = r.agentSettings.summary;
    const ign =
      AGENT_IGNORES.filter(
        (n) => r.ignoreFiles.summary[n].root || r.ignoreFiles.summary[n].nested,
      ).join(', ') || 'none';
    const g = r.generated.summary;
    md.push(
      `| ${r.set}/${r.name} ${code(r.commit.slice(0, 12))} | ${pins} | ${c.workflows} / ${c.jobs} / ${c.testJobs} / ${c.jobsWithServices}, ${c.jobsWithContainer}, ${c.jobsUsingCompose} | ${a.files} (${a.denyRules + a.askRules}) | ${ign} | ${g.markedGenerated.files + g.markedVendored.files}, ${g.headerFiles.files}, ${g.vendorDirs.dirs}, ${g.snapshots.files} | ${r.dirSizes.total.files}, ${mib(r.dirSizes.total.bytes)} |`,
    );
  }
  md.push('\n### Prevalence: surface by set (k of n repos)\n');
  const setNames = Object.keys(out.sets);
  md.push(
    `| Surface | Signal | ${setNames.map((s) => `${s} (${out.sets[s].role})`).join(' | ')} |`,
  );
  md.push(`|---|---|${setNames.map(() => '---').join('|')}|`);
  for (const p of out.prevalence)
    md.push(
      `| ${p.surface} | ${p.label} | ${setNames.map((s) => `${p.counts[s].k}/${p.counts[s].n}`).join(' | ')} |`,
    );
  return md.join('\n') + '\n';
}

// ── Main ─────────────────────────────────────────────────────────────────────

const PARSED_BY_PROMPTCI = {
  toolchain:
    'package.json engines.node (manifest-consistency.ts) and packageManager (command-validity.ts, package-manager-hits.ts); pyproject requires-python and Poetry python (manifest-versions.ts); root Cargo.toml rust-version (frameworks/rust.ts); go.mod presence only (frameworks/go.ts). Not read: .nvmrc, .node-version, .python-version, .go-version, rust-toolchain*, go.mod go/toolchain directives, .tool-versions.',
  ci: 'GitHub Actions run: steps, working-directory and local reusable-workflow callers (ci-alignment.ts); action pinning (action-pinning.ts). Not read: services:, container:, docker compose use, setup-* versions.',
  agentSettings:
    '.claude/settings.json defaultMode and Bash allow-all, .codex/config.toml approval_policy + sandbox_mode (agent-permissions.ts); .claude/settings*.json hooks (hooks-settings-detector.ts); .mcp.json, .cursor/mcp.json, .vscode/mcp.json, .gemini/settings.json and .codex/config.toml MCP servers (mcp-config-detector.ts, mcp-unpinned.ts); Copilot, Cursor and Windsurf rule files. Not read: deny/ask rules, .gemini tool allow/exclude lists, .cursor/cli.json permissions, Codex execpolicy rules.',
  ignoreFiles:
    '.gitignore, nested, for expected-absent paths (gitignore.ts) and unignored build dirs (security-pack.ts); .cursorignore for those dirs (security-pack.ts). Not read: .aiignore, .aiexclude, .geminiignore, .cursorindexingignore, .codeiumignore, .claudeignore.',
  generated:
    'Not read. .gitattributes is only neutralised for git calls (git-history.ts); "do not edit" headers are read in instruction files only (do-not-edit-header.ts); repo-map.ts skips dependency and cache dirs (node_modules, .venv, …) but not vendor/ or generated trees.',
  dirSizes:
    'Not read. context-bloat.ts and token estimates measure instruction files, not the tree.',
};

const { sets, repos } = loadRepos();
const out = {
  about:
    'Inventory of the surfaces AI-signal candidates S1 to S5 read (#358, #359). Generated by inventory.mjs; do not edit by hand. Train repos carry a `detail` per surface with path:line citations; holdout repos carry presence, counts and sizes only. Sizes are checked-out bytes (core.autocrlf=true, core.symlinks=false), tracked files only (git ls-files).',
  sets: Object.fromEntries(
    Object.entries(sets).map(([s, m]) => [
      s,
      { role: m.role, repos: repos.filter((r) => r.set === s).length },
    ]),
  ),
  parsedByPromptCI: PARSED_BY_PROMPTCI,
  prevalence: [],
  repos: [],
};
for (const repo of repos) {
  const dir = ensureClone(repo, cacheDir, !clone);
  const { files, submodules } = walk(dir);
  const rd = reader(dir);
  const holdout = repo.role !== 'train';
  const strip = (s) =>
    holdout ? { summary: s.summary, ...(s.trees ? { trees: s.trees } : {}) } : s;
  out.repos.push({
    set: repo.set,
    name: repo.name,
    role: repo.role,
    url: repo.url,
    commit: repo.commit,
    toolchain: strip(toolchain(files, rd)),
    ci: strip(ci(files, rd)),
    agentSettings: strip(agentSettings(files, rd)),
    ignoreFiles: strip(ignoreFiles(files, rd)),
    generated: strip(generated(files, rd, holdout)),
    dirSizes: { ...dirSizes(files), submodules },
  });
  process.stderr.write(`${repo.set}/${repo.name}: ${files.length} files\n`);
}
out.prevalence = prevalence(sets, out.repos);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify(out, null, 2)}\n`);
process.stderr.write(`wrote ${posix(path.relative(process.cwd(), outFile))}\n`);
if (tables) process.stdout.write(renderTables(out));
