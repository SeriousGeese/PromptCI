#!/usr/bin/env node
// Prototype for #474: is "the checker the instructions require is already red" predictable from
// repository files alone? Reads the precision bench's clone cache, TRAIN SETS ONLY, and writes
// one JSON document to stdout. Offline and deterministic: no network, clock or randomness, and
// every list is sorted. It never writes into a clone.
//
//   node Docs/research/ai-signals/red-baseline/scan.mjs <cache-dir> > Docs/research/ai-signals/red-baseline/scan.json
//
// Not a detector: nothing here is imported by packages/. See ../red-baseline.md.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The train sets, by name. Holdout sets (fresh3, fresh4) are never listed, so never read. */
const TRAIN_SETS = ['audit', 'heldout', 'fresh', 'fresh2'];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, '../../../../benchmarks/precision/corpus');

const MAX_BYTES = 512 * 1024;
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'vendor', 'third_party', 'target', 'dist', 'build', 'out', '.venv', 'venv',
  '__pycache__', 'testdata', 'fixtures', '__fixtures__', 'snapshots', '__snapshots__', '.next', 'coverage',
]);

// ── File access (read-only; an unreadable or oversized file is "unknown", never an error) ──────

function readText(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

/** Every file under `root` (repo-relative POSIX), skipping SKIP_DIRS, to `maxDepth` directories. */
function walk(root, maxDepth) {
  const out = [];
  const visit = (rel, depth) => {
    for (const entry of listDir(path.join(root, rel))) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && depth < maxDepth) visit(child, depth + 1);
      } else if (entry.isFile()) out.push(child);
    }
  };
  visit('', 0);
  return out;
}

// ── Checkers ────────────────────────────────────────────────────────────────────────────────

/**
 * Lint and type checkers, each with the command shape that runs it (matched at the start of a
 * command, wrappers removed) and a whole-word pattern for a mere mention. Formatters are left
 * out: the pilot's failure mode is a lint or type check.
 */
const CHECKERS = [
  { tool: 'ruff', run: /^ruff(?:\s+check)?(?=\s|$)(?!\s+format)/, word: /\bruff\b/ },
  { tool: 'mypy', run: /^d?mypy(?=\s|$)/, word: /\bmypy\b/ },
  { tool: 'pyright', run: /^(?:based)?pyright(?=\s|$)/, word: /\b(?:based)?pyright\b/ },
  { tool: 'pyrefly', run: /^pyrefly(?=\s|$)/, word: /\bpyrefly\b/ },
  { tool: 'ty', run: /^ty\s+check(?=\s|$)/, word: /\bty\b/ },
  { tool: 'flake8', run: /^flake8(?=\s|$)/, word: /\bflake8\b/ },
  { tool: 'pylint', run: /^pylint(?=\s|$)/, word: /\bpylint\b/ },
  { tool: 'bandit', run: /^bandit(?=\s|$)/, word: /\bbandit\b/ },
  { tool: 'eslint', run: /^eslint(?=\s|$)/, word: /\beslint\b/ },
  { tool: 'oxlint', run: /^oxlint(?=\s|$)/, word: /\boxlint\b/ },
  { tool: 'biome', run: /^biome\s+(?:check|lint|ci)(?=\s|$)/, word: /\bbiome\b/ },
  { tool: 'tsc', run: /^(?:tsc|tsgo|vue-tsc)(?=\s|$)/, word: /\b(?:tsc|tsgo)\b/ },
  { tool: 'svelte-check', run: /^svelte-check(?=\s|$)/, word: /\bsvelte-check\b/ },
  { tool: 'stylelint', run: /^stylelint(?=\s|$)/, word: /\bstylelint\b/ },
  { tool: 'clippy', run: /^cargo\s+(?:\+\S+\s+)?clippy(?=\s|$)/, word: /\bclippy\b/ },
  { tool: 'golangci-lint', run: /^golangci-lint(?=\s|$)/, word: /\bgolangci-lint\b/ },
  { tool: 'go vet', run: /^go\s+vet(?=\s|$)/, word: /\bgo\s+vet\b/ },
  { tool: 'staticcheck', run: /^staticcheck(?=\s|$)/, word: /\bstaticcheck\b/ },
  { tool: 'shellcheck', run: /^shellcheck(?=\s|$)/, word: /\bshellcheck\b/ },
  { tool: 'deno lint', run: /^deno\s+lint(?=\s|$)/, word: /\bdeno\s+lint\b/ },
  { tool: 'deno check', run: /^deno\s+check(?=\s|$)/, word: /\bdeno\s+check\b/ },
  { tool: 'codespell', run: /^codespell(?=\s|$)/, word: /\bcodespell\b/ },
  { tool: 'typos', run: /^typos(?=\s|$)/, word: /\btypos\b/ },
  { tool: 'actionlint', run: /^actionlint(?=\s|$)/, word: /\bactionlint\b/ },
  { tool: 'yamllint', run: /^yamllint(?=\s|$)/, word: /\byamllint\b/ },
  { tool: 'markdownlint', run: /^markdownlint(?:-cli2)?(?=\s|$)/, word: /\bmarkdownlint\b/ },
];

/** pre-commit hook ids that run a checker. */
const HOOK_IDS = new Map([
  ['ruff', 'ruff'], ['ruff-check', 'ruff'], ['mypy', 'mypy'], ['pyright', 'pyright'], ['basedpyright', 'pyright'],
  ['flake8', 'flake8'], ['pylint', 'pylint'], ['bandit', 'bandit'], ['eslint', 'eslint'], ['biome-check', 'biome'],
  ['biome-lint', 'biome'], ['clippy', 'clippy'], ['golangci-lint', 'golangci-lint'], ['golangci-lint-full', 'golangci-lint'],
  ['go-vet', 'go vet'], ['shellcheck', 'shellcheck'], ['codespell', 'codespell'], ['typos', 'typos'],
  ['actionlint', 'actionlint'], ['yamllint', 'yamllint'], ['markdownlint', 'markdownlint'], ['markdownlint-cli2', 'markdownlint'],
]);

/** Actions that run a checker themselves. `*` means "some linters this cannot name". */
const ACTIONS = [
  [/^(?:astral-sh\/ruff-action|chartboost\/ruff-action)/, 'ruff'],
  [/^jakebailey\/pyright-action/, 'pyright'],
  [/^golangci\/golangci-lint-action/, 'golangci-lint'],
  [/^dominikh\/staticcheck-action/, 'staticcheck'],
  [/^(?:ludeeus\/action-shellcheck|reviewdog\/action-shellcheck)/, 'shellcheck'],
  [/^(?:crate-ci\/typos)/, 'typos'],
  [/^codespell-project\/actions-codespell/, 'codespell'],
  [/^(?:raven-actions\/actionlint|reviewdog\/action-actionlint|rhysd\/actionlint)/, 'actionlint'],
  [/^(?:DavidAnson\/markdownlint-cli2-action|nosborn\/github-action-markdown-cli)/, 'markdownlint'],
  [/^(?:biomejs\/setup-biome)/, 'biome'],
  [/^(?:pre-commit\/action|j178\/prek-action|pre-commit-ci\/lite-action)/, 'pre-commit'],
  [/^(?:super-linter\/super-linter|github\/super-linter|oxsecurity\/megalinter|trunk-io\/trunk-action|reviewdog\/)/, '*'],
];

/** Runners whose tasks this does not read as commands: their config is searched for a mention. */
const OPAQUE = [
  { name: 'tox', run: /^tox(?=\s|$)/, files: ['tox.ini'], sections: /^\[tool\.tox/ },
  { name: 'nox', run: /^nox(?=\s|$)/, files: ['noxfile.py'] },
  { name: 'hatch', run: /^hatch\s+(?:run|fmt|test)(?=\s|$)/, files: ['hatch.toml'], sections: /^\[tool\.hatch/ },
  { name: 'poe', run: /^poe(?=\s|$)/, files: [], sections: /^\[tool\.poe/ },
  { name: 'pdm', run: /^pdm\s+run(?=\s|$)/, files: [], sections: /^\[tool\.pdm/ },
  { name: 'mise', run: /^mise\s+(?:run|r|tasks)(?=\s|$)/, files: ['mise.toml', '.mise.toml', '.config/mise.toml'] },
  { name: 'task', run: /^(?:task|go-task)(?=\s|$)/, files: ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml'] },
  { name: 'lefthook', run: /^lefthook(?=\s|$)/, files: ['lefthook.yml', '.lefthook.yml'] },
  { name: 'bazel', run: /^(?:bazel|bazelisk)(?=\s|$)/, files: [] },
  { name: 'gradle', run: /^(?:\.\/)?gradlew?(?=\s|$)/, files: [] },
  { name: 'cargo-xtask', run: /^cargo\s+(?:xtask|make|dev)(?=\s|$)/, files: [] },
  { name: 'docker', run: /^(?:docker|earthly|dagger)(?=\s|$)/, files: ['Dockerfile', 'docker-bake.hcl', 'Earthfile'] },
];

// ── Shell reading ───────────────────────────────────────────────────────────────────────────

/** One shell line split at `&&`, `||`, `;` and `|` outside quotes. Each part keeps what joined it to the next. */
function shellParts(line) {
  const out = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '#' && (current === '' || current.endsWith(' '))) break;
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      out.push({ text: current.trim(), next: two });
      current = '';
      i++;
      continue;
    }
    if (ch === ';' || ch === '|') {
      out.push({ text: current.trim(), next: ch });
      current = '';
      continue;
    }
    current += ch;
  }
  out.push({ text: current.trim(), next: '' });
  return out.filter((p) => p.text);
}

/** The commands of a script. `soft` marks one whose failure the script ignores (`|| true`, `|| echo`, `|| :`). */
function scriptCommands(script) {
  const out = [];
  const joined = script.split(/\r?\n/).reduce((acc, raw) => {
    const last = acc.length - 1;
    if (last >= 0 && acc[last].endsWith('\\')) acc[last] = `${acc[last].slice(0, -1)} ${raw.trim()}`;
    else acc.push(raw);
    return acc;
  }, []);
  for (const line of joined) {
    const parts = shellParts(line.trim());
    parts.forEach((part, i) => {
      const follower = part.next === '||' ? parts[i + 1]?.text ?? '' : '';
      const soft = /^(?:true|:|echo\b|exit\s+0\b|printf\b)/.test(follower);
      out.push({ text: part.text, soft });
    });
  }
  return out;
}

const WRAPPER_VALUE_FLAGS = new Set([
  '--project', '--with', '--env-file', '--python', '-p', '--group', '--extra', '--package', '--directory',
  '--filter', '-F', '-C', '--dir', '--prefix', '-w', '--workspace', '--cwd', '--only-group', '--index',
]);

function afterFlags(rest) {
  const words = rest.split(' ').filter(Boolean);
  let k = 0;
  while (k < words.length && words[k].startsWith('-')) k += WRAPPER_VALUE_FLAGS.has(words[k]) ? 2 : 1;
  return words.slice(k).join(' ');
}

/** A command with its environment assignments and wrappers (`uv run`, `npx`, `python -m`) removed. */
function unwrap(command) {
  let c = command.trim().replace(/^[@+-]+/, '').replace(/^[({]\s*/, '').trim();
  for (let guard = 0; guard < 4; guard++) {
    const before = c;
    const words = c.split(' ').filter(Boolean);
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    c = words.join(' ');
    c = c.replace(/^(?:sudo|exec|time|command|env)\s+/, '');
    const runner = /^(?:uv|poetry|pdm|rye|pipenv|pixi)\s+run\s+(.*)$/.exec(c);
    if (runner && !/^pdm\s+run\s+[\w:-]+$/.test(c)) c = afterFlags(runner[1]);
    const exec = /^(?:npx|pnpx|bunx|uvx|pipx\s+run|pnpm\s+exec|pnpm\s+dlx|yarn\s+dlx|yarn\s+exec|npm\s+exec|bun\s+x|go\s+tool|go\s+run)\s+(.*)$/.exec(c);
    if (exec) c = afterFlags(exec[1]).replace(/^--\s+/, '');
    c = c.replace(/^python[\d.]*\s+-m\s+/, '').replace(/^\.\/node_modules\/\.bin\//, '').replace(/^\.venv\/bin\//, '');
    if (c === before) break;
  }
  return c;
}

// ── Repository facts ────────────────────────────────────────────────────────────────────────

/** Makefile targets with their prerequisites and recipe lines, simple `VAR = value` uses expanded once. */
function parseMakefile(content) {
  const vars = new Map();
  const targets = new Map();
  let current = null;
  const logical = [];
  let pending = '';
  for (const raw of content.split(/\r?\n/)) {
    if (raw.endsWith('\\')) {
      pending += `${raw.slice(0, -1)} `;
      continue;
    }
    logical.push(pending + raw);
    pending = '';
  }
  const expand = (text) => text.replace(/\$[({]([A-Za-z_][A-Za-z0-9_]*)[)}]/g, (whole, name) => vars.get(name) ?? whole);
  for (const line of logical) {
    if (line.startsWith('\t')) {
      if (current) for (const name of current) targets.get(name).recipe.push(expand(line.trim()));
      continue;
    }
    if (!line.trim() || line.startsWith('#')) continue;
    const assign = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?::=|::=|\?=|=)\s*(.*)$/.exec(line);
    if (assign) {
      if (!vars.has(assign[1])) vars.set(assign[1], expand(assign[2].trim()));
      current = null;
      continue;
    }
    const rule = /^([A-Za-z0-9_.\/%+ -]+)::?(?!=)(.*)$/.exec(line);
    if (rule) {
      current = rule[1].split(' ').filter(Boolean);
      const deps = rule[2].trim().split(';')[0].split('|')[0].split(' ').filter((w) => /^[A-Za-z0-9_.\/+-]+$/.test(w));
      for (const name of current) {
        if (!targets.has(name)) targets.set(name, { deps: [], recipe: [] });
        targets.get(name).deps.push(...deps);
      }
    } else current = null;
  }
  return targets;
}

/** justfile recipes: `name args: deps`, then indented lines. */
function parseJustfile(content) {
  const targets = new Map();
  let current = null;
  for (const line of content.split(/\r?\n/)) {
    if (/^\s/.test(line) && line.trim()) {
      if (current) targets.get(current).recipe.push(line.trim());
      continue;
    }
    if (!line.trim() || line.startsWith('#') || line.startsWith('[')) continue;
    const rule = /^@?([A-Za-z0-9_-]+)[^:=]*:(?!=)\s*(.*)$/.exec(line);
    if (rule) {
      current = rule[1];
      const deps = rule[2].split(' ').filter((w) => /^[A-Za-z0-9_-]+$/.test(w));
      if (!targets.has(current)) targets.set(current, { deps, recipe: [] });
    } else current = null;
  }
  return targets;
}

/** pre-commit hooks: checkers named by hook id, and `entry:` commands. */
function parsePreCommit(content) {
  const tools = new Set();
  const entries = [];
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const id = /^\s*(?:-\s*)?id:\s*['"]?([\w-]+)/.exec(line)?.[1];
    if (id && HOOK_IDS.has(id)) tools.add(HOOK_IDS.get(id));
    const entry = /^\s*entry:\s*(.+)$/.exec(line)?.[1];
    if (entry) entries.push(entry.trim().replace(/^['"]|['"]$/g, ''));
  }
  return { tools, entries };
}

function loadRepo(root) {
  const files = walk(root, 6);
  const fileSet = new Set(files);
  const packageJsons = new Map();
  for (const f of files) {
    if (path.posix.basename(f) !== 'package.json') continue;
    const text = readText(path.join(root, f));
    if (text === undefined) continue;
    const parsed = JSON.parse(text);
    const scripts = parsed && typeof parsed === 'object' ? parsed.scripts : undefined;
    if (scripts && typeof scripts === 'object') packageJsons.set(path.posix.dirname(f), scripts);
  }
  const makefiles = new Map();
  const justfiles = new Map();
  for (const f of files) {
    const base = path.posix.basename(f);
    const dir = path.posix.dirname(f);
    if (base === 'Makefile' || base === 'GNUmakefile' || base === 'makefile') {
      const text = readText(path.join(root, f));
      if (text !== undefined && !makefiles.has(dir)) makefiles.set(dir, parseMakefile(text));
    }
    if (base === 'justfile' || base === 'Justfile' || base === '.justfile') {
      const text = readText(path.join(root, f));
      if (text !== undefined && !justfiles.has(dir)) justfiles.set(dir, parseJustfile(text));
    }
  }
  const preCommitText = readText(path.join(root, '.pre-commit-config.yaml')) ?? readText(path.join(root, '.pre-commit-config.yml'));
  const preCommit = preCommitText === undefined ? undefined : parsePreCommit(preCommitText);
  return { root, files, fileSet, packageJsons, makefiles, justfiles, preCommit, preCommitText };
}

/** The nearest directory at or above `dir` that `map` has an entry for. */
function nearest(map, dir) {
  let d = dir;
  for (;;) {
    if (map.has(d)) return d;
    if (d === '.' || d === '') return undefined;
    d = path.posix.dirname(d);
  }
}

// ── Resolving a command to the checkers it runs ─────────────────────────────────────────────

/**
 * The checkers one command runs, following make and just targets, package scripts and
 * pre-commit, to four levels. Returns `runs` (a checker read as a command, with its arguments
 * and the chain that led to it), `opaque` (runners this does not read) and `texts` (every body
 * it passed through, for the mention search).
 */
function resolve(repo, command, dir, opts = {}) {
  const runs = [];
  const opaque = new Set();
  const texts = [];
  const seen = new Set();
  const visit = (cmd, cwd, via, depth, soft) => {
    const c = unwrap(cmd);
    if (!c) return;
    for (const checker of CHECKERS) {
      if (checker.run.test(c)) {
        runs.push({ tool: checker.tool, command: c, via, soft });
        return;
      }
    }
    if (depth >= 4) return;
    for (const o of OPAQUE) {
      if (o.run.test(c)) {
        opaque.add(o.name);
        return;
      }
    }
    let m;
    if ((m = /^(make|just)\s+(.*)$/.exec(c))) {
      const words = m[2].split(' ').filter(Boolean);
      let where = cwd;
      const names = [];
      for (let i = 0; i < words.length; i++) {
        if (words[i] === '-C' || words[i] === '--directory') {
          where = path.posix.normalize(path.posix.join(cwd, words[++i] ?? '.'));
        } else if (!words[i].startsWith('-') && !words[i].includes('=') && /^[A-Za-z0-9_.\/+-]+$/.test(words[i])) names.push(words[i]);
      }
      const map = m[1] === 'make' ? repo.makefiles : repo.justfiles;
      const at = nearest(map, where);
      if (at === undefined) return;
      for (const name of names) {
        const key = `${m[1]}:${at}:${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const target = map.get(at).get(name);
        if (!target) continue;
        const chain = [...via, `${m[1]} ${name}`];
        texts.push(target.recipe.join('\n'));
        for (const dep of target.deps) visit(`${m[1]} ${dep}`, at, via, depth, soft);
        for (const sc of scriptCommands(target.recipe.join('\n'))) visit(sc.text, at, chain, depth + 1, soft || sc.soft);
      }
      return;
    }
    // `prek` alone, or with only flags or a shell variable after it, runs every hook, like `prek run`.
    if (/^(?:pre-commit|prek)\s+run(?=\s|$)/.test(c) || c === 'pre-commit' || /^prek(?:\s+(?:-|"?\$)|$)/.test(c)) {
      if (!repo.preCommit) return;
      const chain = [...via, 'pre-commit'];
      texts.push(repo.preCommitText);
      // `pre-commit run <hook-id>` runs that hook alone.
      const named = /^(?:pre-commit|prek)\s+run\s+([A-Za-z][\w-]*)/.exec(c)?.[1];
      if (named) {
        if (HOOK_IDS.has(named)) runs.push({ tool: HOOK_IDS.get(named), command: `pre-commit hook ${named}`, via: chain, soft });
        return;
      }
      for (const tool of [...repo.preCommit.tools].sort()) runs.push({ tool, command: `pre-commit hook ${tool}`, via: chain, soft });
      for (const entry of repo.preCommit.entries) visit(entry, '.', chain, depth + 1, soft);
      return;
    }
    if ((m = /^(?:run-s|run-p|npm-run-all2?)\s+(.*)$/.exec(c))) {
      for (const name of m[1].split(' ').filter((w) => w && !w.startsWith('-'))) visit(`npm run ${name.replace(/^['"]|['"]$/g, '')}`, cwd, via, depth, soft);
      return;
    }
    if ((m = /^(?:turbo|nx|lerna)\s+(?:run\s+|run-many\s+(?:-t|--target|--targets)[= ])?([\w:.-]+)/.exec(c))) {
      visitScript(m[1], cwd, via, depth, soft, true);
      return;
    }
    if ((m = /^(pnpm|npm|yarn|bun)\s+(.*)$/.exec(c))) {
      let rest = m[2];
      const recursive = /(?:^|\s)(?:-r|--recursive|--filter|-F|--workspaces|-ws|workspaces\s+foreach)(?=\s|$|=)/.test(rest);
      rest = afterFlags(rest).replace(/^(?:workspace\s+\S+|workspaces\s+foreach(?:\s+-\S+)*)\s+/, '');
      rest = afterFlags(rest).replace(/^run(?:-script)?\s+/, '');
      const script = /^([\w:.*-]+)/.exec(afterFlags(rest))?.[1];
      if (script) visitScript(script, cwd, via, depth, soft, recursive || opts.allPackages === true);
      return;
    }
    // Any word that names a repository file (`deno run -A tools/lint.js`, `./scripts/lint`): read for mentions.
    if (opts.readFiles) {
      for (const word of c.split(' ')) {
        const w = word.replace(/^['"]|['"]$/g, '');
        if (!w.includes('/') || w.includes('$') || w.includes('*')) continue;
        const rel = path.posix.normalize(path.posix.join(cwd, w));
        if (rel.startsWith('..') || seen.has(`file:${rel}`) || !repo.fileSet.has(rel)) continue;
        seen.add(`file:${rel}`);
        const text = readText(path.join(repo.root, rel));
        if (text === undefined) continue;
        texts.push(text);
        // An extensionless or shell script is also read for the commands on its lines.
        if (/^#!.*\b(?:ba|z)?sh\b/.test(text) && !/\.(?:sh|bash)$/.test(rel)) {
          for (const sc of scriptCommands(text)) visit(sc.text, '.', [...via, rel], depth + 1, soft || sc.soft);
        }
      }
    }
    // A repository script: read for mentions, and for the commands on its lines.
    if ((m = /^(?:bash\s+|sh\s+|node\s+|python[\d.]*\s+|tsx\s+|bun\s+(?:run\s+)?)?((?:\.{1,2}\/)?[\w.\/-]+\.(?:sh|bash|py|js|mjs|cjs|ts))(?=\s|$)/.exec(c))) {
      const rel = path.posix.normalize(path.posix.join(cwd, m[1]));
      const key = `script:${rel}`;
      if (seen.has(key) || !repo.fileSet.has(rel)) return;
      seen.add(key);
      const text = readText(path.join(repo.root, rel));
      if (text === undefined) return;
      texts.push(text);
      opaque.add(`script:${rel}`);
      if (/\.(?:sh|bash)$/.test(rel)) for (const sc of scriptCommands(text)) visit(sc.text, cwd, [...via, rel], depth + 1, soft || sc.soft);
    }
  };
  const visitScript = (script, cwd, via, depth, soft, everywhere) => {
    const dirs = [];
    if (everywhere) dirs.push(...[...repo.packageJsons.keys()].sort());
    else {
      const at = nearest(repo.packageJsons, cwd);
      if (at !== undefined) dirs.push(at);
    }
    const pattern = script.includes('*') ? new RegExp(`^${script.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`) : null;
    for (const d of dirs) {
      const scripts = repo.packageJsons.get(d);
      for (const name of Object.keys(scripts).sort()) {
        if (pattern ? !pattern.test(name) : name !== script) continue;
        const body = scripts[name];
        const key = `npm:${d}:${name}`;
        if (typeof body !== 'string' || seen.has(key)) continue;
        seen.add(key);
        texts.push(body);
        for (const sc of scriptCommands(body)) visit(sc.text, d, [...via, `script ${name}`], depth + 1, soft || sc.soft);
      }
    }
  };
  for (const sc of scriptCommands(command)) visit(sc.text, dir, [], 0, sc.soft);
  return { runs, opaque: [...opaque].sort(), texts };
}

// ── Instruction files ───────────────────────────────────────────────────────────────────────

const AGENT_FILE = /^(?:AGENTS\.md|CLAUDE\.md|GEMINI\.md|AGENT\.md|\.cursorrules|\.windsurfrules|\.clinerules)$/i;

function instructionFiles(repo) {
  const out = [];
  for (const f of repo.files) {
    const base = path.posix.basename(f);
    const depth = f.split('/').length - 1;
    let tier = null;
    if (AGENT_FILE.test(base) && depth <= 3) tier = 'agent';
    else if (f === '.github/copilot-instructions.md' || /^\.cursor\/rules\/[^/]+\.mdc?$/.test(f) || /^\.github\/instructions\/[^/]+\.md$/.test(f)) tier = 'agent';
    else if (/^(?:\.github\/|docs\/)?CONTRIBUTING\.md$/i.test(f)) tier = 'contributing';
    else if (/^README\.md$/i.test(f)) tier = 'readme';
    if (tier) out.push({ path: f, tier });
  }
  return out;
}

const SHELL_FENCE = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'shell-session']);
const NEGATED = /\b(?:do\s+not|don'?t|never|avoid|no\s+need|not\s+required|optional(?:ly)?|deprecated|instead\s+of|rather\s+than)\b/i;

/** Commands a Markdown file shows: lines of shell fences and inline code spans. Negated lines are skipped. */
function documentedCommands(content) {
  const out = [];
  let fence = null;
  content.split(/\r?\n/).forEach((line, i) => {
    const open = /^\s*(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (open) {
      if (fence === null) fence = open[2].toLowerCase();
      else fence = null;
      return;
    }
    if (fence !== null) {
      if (!SHELL_FENCE.has(fence)) return;
      const t = line.trim().replace(/^[$>]\s+/, '');
      if (t && !t.startsWith('#')) out.push({ text: t, line: i + 1, span: false });
      return;
    }
    if (NEGATED.test(line)) return;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) out.push({ text: m[1].trim().replace(/^\$\s+/, ''), line: i + 1, span: true });
  });
  return out;
}

// ── Workflows ───────────────────────────────────────────────────────────────────────────────

const indentOf = (line) => line.length - line.trimStart().length;
const blank = (line) => !line.trim() || line.trimStart().startsWith('#');

function gatingTriggers(lines) {
  const at = lines.findIndex((l) => /^(?:on|"on"|'on'|true)\s*:/.test(l));
  if (at === -1) return true;
  const events = new Set();
  let pushTagsOnly = false;
  const inline = lines[at].slice(lines[at].indexOf(':') + 1).split('#')[0].trim();
  if (inline) {
    if (inline.startsWith('{')) return true;
    for (const name of inline.replace(/^\[|\]$/g, '').split(',')) events.add(name.trim().replace(/^['"]|['"]$/g, ''));
  } else {
    let eventIndent = -1;
    let inPush = false;
    let pushKeys = new Set();
    for (let i = at + 1; i < lines.length; i++) {
      if (blank(lines[i])) continue;
      const ind = indentOf(lines[i]);
      if (ind === 0) break;
      if (eventIndent === -1) eventIndent = ind;
      if (ind === eventIndent) {
        const name = /^\s*(?:-\s*)?['"]?([\w-]+)/.exec(lines[i])?.[1];
        if (name) events.add(name);
        inPush = name === 'push';
      } else if (inPush) {
        const key = /^\s*([\w-]+)\s*:/.exec(lines[i])?.[1];
        if (key) pushKeys.add(key);
      }
    }
    pushTagsOnly = pushKeys.has('tags') && !pushKeys.has('branches') && !pushKeys.has('branches-ignore');
  }
  if (['pull_request', 'pull_request_target', 'merge_group', 'workflow_run', 'workflow_call'].some((e) => events.has(e))) return true;
  return events.has('push') && !pushTagsOnly;
}

/** Whether a `continue-on-error:` value lets the step fail quietly. An expression is not known, so no. */
const softValue = (value) => /^['"]?true['"]?$/i.test(value.split('#')[0].trim());

/** The steps of a workflow or composite action: `run:` script, `uses:`, and whether a failure is ignored. */
function workflowSteps(filePath, content) {
  const lines = content.split(/\r?\n/);
  const gating = filePath.startsWith('.github/workflows/') ? gatingTriggers(lines) : true;
  const steps = [];
  // Job-level `continue-on-error: true`, by the job's line range.
  const softJobs = [];
  const jobsAt = lines.findIndex((l) => /^jobs\s*:/.test(l));
  if (jobsAt !== -1) {
    let jobIndent = -1;
    let jobStart = -1;
    let jobSoft = false;
    const close = (end) => {
      if (jobStart !== -1 && jobSoft) softJobs.push([jobStart, end]);
    };
    for (let i = jobsAt + 1; i < lines.length; i++) {
      if (blank(lines[i])) continue;
      const ind = indentOf(lines[i]);
      if (ind === 0) {
        close(i);
        jobStart = -1;
        break;
      }
      if (jobIndent === -1) jobIndent = ind;
      if (ind === jobIndent) {
        close(i);
        jobStart = i;
        jobSoft = false;
      } else if (jobStart !== -1) {
        const firstKeyIndent = indentOf(lines[lines.findIndex((l, k) => k > jobStart && !blank(l))] ?? '');
        const m = /^\s*continue-on-error:\s*(.*)$/.exec(lines[i]);
        if (m && ind === firstKeyIndent && softValue(m[1])) jobSoft = true;
      }
    }
    close(lines.length);
  }
  const inSoftJob = (i) => softJobs.some(([a, b]) => i > a && i < b);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(-\s+)?(run|uses):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const keyCol = m[1].length + (m[2] ? m[2].length : 0);
    // The step: from its `- ` line to the next line at or left of the dash.
    let start = i;
    if (!m[2]) {
      for (start = i - 1; start >= 0; start--) {
        if (blank(lines[start])) continue;
        if (indentOf(lines[start]) < keyCol) break;
      }
      if (start < 0 || !/^\s*-\s/.test(lines[start])) continue;
    }
    const dash = indentOf(lines[start]);
    let end = lines.length;
    for (let j = start + 1; j < lines.length; j++) {
      if (blank(lines[j])) continue;
      if (indentOf(lines[j]) <= dash) {
        end = j;
        break;
      }
    }
    let soft = inSoftJob(i);
    for (let j = start; j < end; j++) {
      const c = /^\s*(?:-\s+)?continue-on-error:\s*(.*)$/.exec(lines[j]);
      if (c && softValue(c[1])) soft = true;
    }
    const rest = m[4].trim();
    if (m[3] === 'uses') {
      steps.push({ filePath, line: i + 1, uses: rest.split('#')[0].trim().replace(/^['"]|['"]$/g, ''), soft, gating });
      continue;
    }
    let script = rest;
    if (!rest || /^[|>][+-]?$/.test(rest)) {
      const block = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        if (indentOf(lines[j]) <= keyCol) break;
        block.push(lines[j].trim());
      }
      script = block.join('\n');
    } else script = script.replace(/^(['"])(.*)\1$/, '$2');
    if (script) steps.push({ filePath, line: i + 1, run: script, soft, gating });
  }
  return steps;
}

const OTHER_CI = ['.circleci/config.yml', '.gitlab-ci.yml', 'azure-pipelines.yml', 'Jenkinsfile', '.cirrus.yml', '.travis.yml', 'bitbucket-pipelines.yml', '.buildkite/pipeline.yml'];

function readCi(repo) {
  const steps = [];
  const mentionTexts = [];
  const githubFiles = repo.files.filter((f) => f.startsWith('.github/'));
  for (const f of githubFiles) {
    const text = readText(path.join(repo.root, f));
    if (text === undefined) continue;
    const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f);
    const isAction = /\/action\.ya?ml$/.test(f);
    // Instruction-like Markdown under .github is documentation, not CI.
    if (!/\.md$/i.test(f)) mentionTexts.push(text);
    if (isWorkflow || isAction) steps.push(...workflowSteps(f, text));
  }
  // Composite actions outside .github (`uses: ./path`).
  for (const f of repo.files) {
    if (!f.startsWith('.github/') && /(?:^|\/)action\.ya?ml$/.test(f)) {
      const text = readText(path.join(repo.root, f));
      if (text !== undefined && /^\s*using:\s*['"]?composite/m.test(text)) {
        mentionTexts.push(text);
        steps.push(...workflowSteps(f, text));
      }
    }
  }
  const otherCi = OTHER_CI.filter((f) => repo.fileSet.has(f));
  for (const f of otherCi) {
    const text = readText(path.join(repo.root, f));
    if (text !== undefined) mentionTexts.push(text);
  }
  return { steps, mentionTexts, otherCi, workflowCount: githubFiles.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f)).length };
}

/** The lines of pyproject.toml under sections matching `re`. */
function pyprojectSections(repo, re) {
  const text = readText(path.join(repo.root, 'pyproject.toml'));
  if (text === undefined) return '';
  const out = [];
  let on = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('[')) on = re.test(line);
    else if (on) out.push(line);
  }
  return out.join('\n');
}

// ── Candidate 3 and 4 helpers ───────────────────────────────────────────────────────────────

/** The arguments of a checker command that change what it reports: a config file, a strictness flag, a path. */
function checkerArgs(command) {
  const words = command.split(' ').filter(Boolean);
  const config = [];
  const flags = [];
  const paths = [];
  let seenTool = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!seenTool) {
      if (!['cargo', 'go', 'deno', 'ruff', 'biome', 'ty'].includes(w) || i > 0) seenTool = true;
      if (i === 0) continue;
      if (['clippy', 'vet', 'lint', 'check', 'ci'].includes(w)) continue;
    }
    if (/^(?:--config(?:-file)?|-c|--project|-p|--rcfile|--settings)$/.test(w)) config.push(words[++i] ?? '');
    else if (/^(?:--config(?:-file)?|--project|--rcfile)=/.test(w)) config.push(w.slice(w.indexOf('=') + 1));
    else if (/^(?:--strict|--max-warnings(?:=.*)?|-D|--deny(?:-warnings)?|--select(?:=.*)?|--extend-select(?:=.*)?|--ignore(?:=.*)?|--isolated|--no-config|--exit-zero|--all-targets|--all-features|--workspace|--error-on-warnings)$/.test(w)) {
      flags.push(w === '-D' ? `-D ${words[++i] ?? ''}` : w);
    } else if (!w.startsWith('-') && !w.includes('$') && !w.includes('"') && !w.includes("'")) paths.push(w.replace(/\/$/, ''));
  }
  return { config: config.sort(), flags: flags.sort(), paths: paths.sort() };
}

/** Committed baseline or suppression files for a checker, by file name. */
const BASELINE_FILES = [
  [/(?:^|\/)\.?mypy[-_]baseline[\w.-]*$/i, 'mypy baseline'],
  [/(?:^|\/)\.basedpyright\/baseline\.json$/, 'basedpyright baseline'],
  [/(?:^|\/)\.?pyright[-_]baseline[\w.-]*$/i, 'pyright baseline'],
  [/(?:^|\/)eslint-suppressions\.json$/, 'eslint suppressions'],
  [/(?:^|\/)\.eslintcache$/, '.eslintcache'],
  [/(?:^|\/)\.eslintrc-todo\.[\w]+$/, 'eslint todo'],
  [/(?:^|\/)\.rubocop_todo\.yml$/, 'rubocop todo'],
  [/(?:^|\/)phpstan-baseline\.neon$/, 'phpstan baseline'],
  [/(?:^|\/)(?:detekt|lint|ktlint)-baseline\.xml$/, 'jvm lint baseline'],
  [/(?:^|\/)\.pylint[-_]baseline[\w.-]*$/i, 'pylint baseline'],
  [/(?:^|\/)\.?(?:ruff|flake8|lint|clippy|type[-_]?check|tsc|biome)[-_]baseline[\w.-]*$/i, 'lint baseline'],
  [/(?:^|\/)knip-baseline[\w.-]*$/i, 'knip baseline'],
];

function suppressionFacts(repo) {
  const baselines = [];
  for (const f of repo.files) for (const [re, kind] of BASELINE_FILES) if (re.test(f)) baselines.push({ path: f, kind });
  const config = [];
  for (const f of repo.files) {
    const base = path.posix.basename(f);
    if (f.split('/').length > 2) continue;
    if (!['pyproject.toml', 'ruff.toml', '.ruff.toml', 'mypy.ini', 'setup.cfg', '.flake8'].includes(base)) continue;
    const text = readText(path.join(repo.root, f));
    if (text === undefined) continue;
    const lines = text.split(/\r?\n/);
    if (lines.some((l) => /^\[(?:tool\.ruff\.)?lint\.per-file-ignores\]|^\[tool\.ruff\.per-file-ignores\]|^per-file-ignores\s*=/.test(l))) config.push({ path: f, kind: 'ruff or flake8 per-file-ignores' });
    if (lines.some((l) => /^\s*ignore_errors\s*=\s*true/i.test(l))) config.push({ path: f, kind: 'mypy ignore_errors' });
  }
  return { baselines, config };
}

/** Root-level configuration that sets a checker up, whether or not anything runs it. */
const CONFIG_FILES = [
  [/^\.?mypy\.ini$/, 'mypy'], [/^pyrightconfig\.json$/, 'pyright'], [/^\.?ruff\.toml$/, 'ruff'],
  [/^(?:eslint\.config\.[cm]?[jt]s|\.eslintrc(?:\.[\w]+)?)$/, 'eslint'], [/^biome\.jsonc?$/, 'biome'],
  [/^\.golangci\.(?:ya?ml|toml|json)$/, 'golangci-lint'], [/^\.?clippy\.toml$/, 'clippy'], [/^\.pylintrc$/, 'pylint'],
  [/^\.flake8$/, 'flake8'], [/^ty\.toml$/, 'ty'], [/^pyrefly\.toml$/, 'pyrefly'], [/^\.oxlintrc\.json$/, 'oxlint'],
];
const PYPROJECT_SECTIONS = [
  [/^\[tool\.mypy\]/, 'mypy'], [/^\[tool\.pyright\]/, 'pyright'], [/^\[tool\.basedpyright\]/, 'pyright'], [/^\[tool\.ruff(?:\.lint)?\]/, 'ruff'],
  [/^\[tool\.pylint/, 'pylint'], [/^\[tool\.ty[.\]]/, 'ty'], [/^\[tool\.pyrefly\]/, 'pyrefly'], [/^\[tool\.bandit\]/, 'bandit'],
];

function configuredCheckers(repo) {
  const out = new Map();
  for (const f of repo.files) {
    if (f.includes('/')) continue;
    for (const [re, tool] of CONFIG_FILES) if (re.test(f) && !out.has(tool)) out.set(tool, f);
  }
  const text = readText(path.join(repo.root, 'pyproject.toml'));
  if (text !== undefined) {
    text.split(/\r?\n/).forEach((line, i) => {
      for (const [re, tool] of PYPROJECT_SECTIONS) if (re.test(line) && !out.has(tool)) out.set(tool, `pyproject.toml:${i + 1}`);
    });
  }
  return out;
}

/** Flags that make a checker report on changed lines or files only. */
const CHANGED_ONLY = /--new-from-rev|--new-from-merge-base|--from-ref|--diff-filter|lint-staged|--changed(?:-since)?\b|--since\b|--affected\b/;

// ── Per-repository scan ─────────────────────────────────────────────────────────────────────

function scanRepo(set, name, root) {
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(CORPUS, set, `${name}.json`), 'utf8'));
  } catch {
    meta = {};
  }
  const slug = typeof meta.url === 'string' ? meta.url.replace(/^https:\/\/github\.com\//, '') : name;
  const sha = typeof meta.commit === 'string' ? meta.commit.slice(0, 12) : 'unknown';
  const repo = loadRepo(root);
  const ci = readCi(repo);

  // What CI runs.
  const ciRuns = [];
  const ciOpaque = new Set();
  // `make ${{ matrix.target }}`: the target is not in the text, so every Makefile recipe may run.
  let variableTarget = false;
  const ciTexts = [...ci.mentionTexts];
  for (const step of ci.steps) {
    if (step.uses !== undefined) {
      if (/^docker\/(?:bake-action|build-push-action|github-builder)/.test(step.uses)) ciOpaque.add('docker');
      for (const [re, tool] of ACTIONS) {
        if (!re.test(step.uses)) continue;
        if (tool === '*') ciOpaque.add(`action:${step.uses.split('@')[0]}`);
        else if (tool === 'pre-commit') {
          const r = resolve(repo, 'pre-commit run', '.');
          for (const run of r.runs) ciRuns.push({ ...run, filePath: step.filePath, line: step.line, soft: step.soft, gating: step.gating });
          ciTexts.push(...r.texts);
        } else ciRuns.push({ tool, command: `uses: ${step.uses}`, via: [], filePath: step.filePath, line: step.line, soft: step.soft, gating: step.gating });
      }
      continue;
    }
    if (/(?:^|\s)(?:make|just|npm\s+run|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun\s+run|task|nox\s+-s|tox\s+-e)\s+(?:"?\$\{\{|"?\$[A-Za-z{])/m.test(step.run)) variableTarget = true;
    const r = resolve(repo, step.run, '.', { allPackages: true, readFiles: true });
    for (const run of r.runs) ciRuns.push({ ...run, filePath: step.filePath, line: step.line, soft: step.soft || run.soft, gating: step.gating });
    for (const o of r.opaque) ciOpaque.add(o);
    ciTexts.push(...r.texts);
  }
  for (const o of OPAQUE) {
    if (!ciOpaque.has(o.name)) continue;
    for (const f of o.files) {
      const text = readText(path.join(repo.root, f));
      if (text !== undefined) ciTexts.push(text);
    }
    if (o.sections) ciTexts.push(pyprojectSections(repo, o.sections));
  }
  if (variableTarget) {
    ciOpaque.add('variable-target');
    for (const map of [repo.makefiles, repo.justfiles]) for (const targets of map.values()) for (const t of targets.values()) ciTexts.push(t.recipe.join('\n'));
    for (const scripts of repo.packageJsons.values()) ciTexts.push(Object.values(scripts).filter((v) => typeof v === 'string').join('\n'));
  }
  const ciMentions = new Set();
  for (const checker of CHECKERS) if (ciTexts.some((t) => checker.word.test(t))) ciMentions.add(checker.tool);
  const blanketCi = [...ciOpaque].some((o) => o.startsWith('action:'));

  // What the instruction files document.
  const docs = [];
  for (const file of instructionFiles(repo)) {
    const text = readText(path.join(repo.root, file.path));
    if (text === undefined) continue;
    // A committed symlink is a one-line stub naming its target: the target is read under its own name.
    if (!text.includes('\n') && text.length < 200 && repo.fileSet.has(path.posix.normalize(path.posix.join(path.posix.dirname(file.path), text.trim())))) continue;
    for (const cmd of documentedCommands(text)) {
      const r = resolve(repo, cmd.text, path.posix.dirname(file.path), { readFiles: true });
      for (const run of r.runs) {
        // A bare tool name in a code span (`eslint`) names the tool; it is not a command to run.
        if (cmd.span && run.via.length === 0 && !cmd.text.trim().includes(' ')) continue;
        docs.push({ tool: run.tool, command: run.command, via: run.via, file: file.path, tier: file.tier, line: cmd.line, text: cmd.text, span: cmd.span });
      }
    }
  }

  const tools = [...new Set(docs.map((d) => d.tool))].sort();
  const perTool = tools.map((tool) => {
    const where = docs.filter((d) => d.tool === tool);
    const runs = ciRuns.filter((r) => r.tool === tool);
    const hard = runs.filter((r) => r.gating && !r.soft);
    const first = where.find((d) => d.tier === 'agent') ?? where.find((d) => d.tier === 'contributing') ?? where[0];
    const tiers = [...new Set(where.map((d) => d.tier))].sort();
    let status;
    if (hard.length > 0) status = 'gated';
    else if (runs.length > 0) status = 'soft-only';
    else if (ciMentions.has(tool) || blanketCi) status = 'mentioned-only';
    else status = 'absent';
    // Candidate 3: the documented and gated invocations disagree on a config file, a flag or a path.
    let argDiff = null;
    if (hard.length > 0) {
      const docArgs = where.filter((d) => !d.command.startsWith('pre-commit hook')).map((d) => checkerArgs(d.command));
      const ciArgs = hard.filter((r) => !r.command.startsWith('pre-commit hook') && !r.command.startsWith('uses:')).map((r) => checkerArgs(r.command));
      if (docArgs.length > 0 && ciArgs.length > 0) {
        const uniq = (list, key) => [...new Set(list.flatMap((a) => a[key]))].sort();
        const diff = {};
        for (const key of ['config', 'flags', 'paths']) {
          const d = uniq(docArgs, key);
          const c = uniq(ciArgs, key);
          const onlyDocs = d.filter((x) => !c.includes(x));
          const onlyCi = c.filter((x) => !d.includes(x));
          if (onlyDocs.length > 0 || onlyCi.length > 0) diff[key] = { onlyDocs, onlyCi };
        }
        if (Object.keys(diff).length > 0) argDiff = diff;
      }
    }
    return {
      tool,
      status,
      tiers,
      documented: { cite: `${slug}@${sha}:${first.file}:${first.line}`, text: first.text, via: first.via, span: first.span },
      documentedCount: where.length,
      ci: runs.slice(0, 6).map((r) => ({ cite: `${slug}@${sha}:${r.filePath}:${r.line}`, command: r.command, via: r.via, soft: r.soft, gating: r.gating })),
      ciCount: runs.length,
      argDiff,
    };
  });

  // C5: a checker the repository configures at its root that CI never runs or names.
  const configured = configuredCheckers(repo);
  const c5 = [...configured.keys()].sort()
    .filter((tool) => !ciRuns.some((r) => r.tool === tool) && !ciMentions.has(tool) && !blanketCi)
    .map((tool) => ({ tool, config: configured.get(tool), documented: tools.includes(tool) }));
  // C6: a documented checker whose only gated CI runs look at changed files.
  const c6 = perTool.filter((t) => t.status === 'gated').map((t) => t.tool).filter((tool) => {
    const hard = ciRuns.filter((r) => r.tool === tool && r.gating && !r.soft);
    return hard.length > 0 && hard.every((r) => CHANGED_ONLY.test(r.command));
  });
  const softCi = [...new Set(ciRuns.filter((r) => r.soft || !r.gating).map((r) => r.tool))].sort()
    .filter((tool) => !ciRuns.some((r) => r.tool === tool && r.gating && !r.soft));
  const required = (t) => t.tiers.includes('agent') || t.tiers.includes('contributing');
  return {
    set,
    repo: slug,
    sha,
    workflows: ci.workflowCount,
    otherCi: ci.otherCi,
    ciOpaque: [...ciOpaque].sort(),
    preCommit: repo.preCommit ? [...repo.preCommit.tools].sort() : null,
    tools: perTool,
    candidates: {
      // C1: an agent file or CONTRIBUTING documents the checker, and CI never runs or names it.
      c1: ci.workflowCount > 0 ? perTool.filter((t) => required(t) && t.status === 'absent').map((t) => t.tool) : [],
      // C1 loose: no parsed CI command runs it, though CI text names it.
      c1Loose: ci.workflowCount > 0 ? perTool.filter((t) => required(t) && t.status === 'mentioned-only').map((t) => t.tool) : [],
      // C1 with README counted as an instruction file.
      c1Readme: ci.workflowCount > 0 ? perTool.filter((t) => !required(t) && t.status === 'absent').map((t) => t.tool) : [],
      // C2: documented, and CI runs it only where a failure is ignored or in a non-gating workflow.
      c2: perTool.filter((t) => required(t) && t.status === 'soft-only').map((t) => t.tool),
      // C2 input base: any checker CI runs only softly, documented or not.
      c2Any: softCi,
      // C3: documented and gated, with a different config file, flag or path.
      c3Config: perTool.filter((t) => required(t) && t.argDiff?.config).map((t) => t.tool),
      c3Flags: perTool.filter((t) => required(t) && t.argDiff?.flags).map((t) => t.tool),
      c3Paths: perTool.filter((t) => required(t) && t.argDiff?.paths).map((t) => t.tool),
      // C4: committed baseline or suppression files.
      c4: suppressionFacts(repo),
      // C4 trigger: a documented command that turns the committed configuration off.
      c4Bypass: perTool.filter((t) => required(t) && docs.some((d) => d.tool === t.tool && /--isolated|--no-config|--no-eslintrc|--no-config-lookup/.test(d.command))).map((t) => t.tool),
      c5: ci.workflowCount > 0 ? c5 : [],
      c6,
    },
  };
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────

const cache = process.argv[2];
if (!cache) {
  process.stderr.write('usage: scan.mjs <cache-dir>\n');
  process.exit(2);
}
const repos = [];
for (const set of TRAIN_SETS) {
  for (const entry of listDir(path.join(cache, set))) {
    if (entry.isDirectory()) repos.push(scanRepo(set, entry.name, path.join(cache, set, entry.name)));
  }
}
const count = (pick) => repos.filter((r) => pick(r).length > 0).length;
const summary = {
  repos: repos.length,
  withWorkflows: repos.filter((r) => r.workflows > 0).length,
  documentAChecker: repos.filter((r) => r.tools.some((t) => t.tiers.includes('agent') || t.tiers.includes('contributing'))).length,
  c1: count((r) => r.candidates.c1),
  c1Loose: count((r) => r.candidates.c1Loose),
  c1Readme: count((r) => r.candidates.c1Readme),
  c2: count((r) => r.candidates.c2),
  c2Any: count((r) => r.candidates.c2Any),
  c3Config: count((r) => r.candidates.c3Config),
  c3Flags: count((r) => r.candidates.c3Flags),
  c3Paths: count((r) => r.candidates.c3Paths),
  c4Baselines: count((r) => r.candidates.c4.baselines),
  c4Config: count((r) => r.candidates.c4.config),
  c4Bypass: count((r) => r.candidates.c4Bypass),
  c5: count((r) => r.candidates.c5),
  c5Documented: count((r) => r.candidates.c5.filter((c) => c.documented)),
  c6: count((r) => r.candidates.c6),
};
process.stdout.write(`${JSON.stringify({ sets: TRAIN_SETS, summary, repos }, null, 2)}\n`);
