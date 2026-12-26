#!/usr/bin/env node
/**
 * S2 prototype (#361): does a committed deny or ask permission rule match a build, test or lint
 * command that an instruction file tells the agent to run?
 *
 * Research prototype, not a detector. Plain Node, no dependencies, offline, deterministic: the
 * same clones give byte-identical output. Nothing here reads the clock, the network, or a
 * random source, and every directory listing is sorted.
 *
 * Usage:
 *   node s2-scan.mjs <cache-dir> [corpus-dir] > s2-scan.out.json
 *
 *   <cache-dir>   holds <set>/<name> clones, e.g. ~/.cache/promptci-bench
 *   [corpus-dir]  holds <set>/<name>.json pins; defaults to benchmarks/precision/corpus
 *                 relative to this repository
 *
 * Only the train sets are read (TRAIN_SETS below). The holdout set is never opened.
 *
 * Clones use core.autocrlf=true and core.symlinks=false: text is CRLF (normalised here) and a
 * symlink is a small stub file holding its target path (resolved here when the target exists).
 *
 * Matchers follow each harness's documented rule syntax; the agent-settings.md "Sources" table
 * gives the page and access date for each rule implemented below.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const TRAIN_SETS = ['audit', 'heldout', 'fresh', 'fresh2'];
const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'third_party', 'third-party', 'target', 'dist']);
const MAX_FILE_BYTES = 1_000_000;
const MAX_STUB_BYTES = 256;

// ── File helpers ──────────────────────────────────────────────────────────────

function readText(abs) {
  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return undefined;
    return fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A core.symlinks=false stub: one short line naming an existing path. Returns the target, repo-relative. */
function stubTarget(root, rel) {
  const abs = path.join(root, rel);
  let st;
  try {
    st = fs.statSync(abs);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!st.isFile() || st.size === 0 || st.size > MAX_STUB_BYTES) return undefined;
  const raw = fs.readFileSync(abs, 'utf8');
  if (/[\n\r]/.test(raw.trimEnd()) || /\s/.test(raw.trim())) return undefined;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), raw.trim()));
  if (target.startsWith('..')) return undefined;
  try {
    return fs.statSync(path.join(root, target)).isFile() || fs.statSync(path.join(root, target)).isDirectory() ? target : undefined;
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Every file under root, repo-relative with `/`, sorted, skipping SKIP_DIRS. */
function walk(root) {
  const out = [];
  const stack = [''];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const subdirs = [];
    for (const e of entries) {
      const rel = dir === '' ? e.name : `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) subdirs.push(rel);
      } else if (e.isFile()) out.push(rel);
    }
    for (let i = subdirs.length - 1; i >= 0; i--) stack.push(subdirs[i]);
  }
  return out.sort();
}

function lineOf(text, needle) {
  const at = text.indexOf(needle);
  return at < 0 ? 1 : text.slice(0, at).split('\n').length;
}

// ── Instruction files and the commands they name ─────────────────────────────

/**
 * Which harnesses load an instruction file, per the loader table (packages/core/src/loader-table.ts)
 * and the vendor memory pages. Simplified: nested files count as loaded (they are, for a session
 * working in that subtree).
 */
function instructionKind(rel) {
  const base = path.posix.basename(rel);
  if (base === 'CLAUDE.md' || base === 'CLAUDE.local.md') return 'claude-memory';
  if (base === 'AGENTS.md' || base === 'AGENTS.override.md') return 'agents-md';
  if (base === 'GEMINI.md') return 'gemini-md';
  if (/^\.claude\/(skills|commands|agents|rules)\/.+\.md$/.test(rel) || /(^|\/)\.claude\/plugins\/.+\/(skills|commands|agents)\/.+\.md$/.test(rel)) return 'claude-extra';
  if (/(^|\/)\.agents\/skills\/.+\/SKILL\.md$/.test(rel) || /^\.codex\/skills\/.+\/SKILL\.md$/.test(rel)) return 'agents-skill';
  if (rel === '.github/copilot-instructions.md' || /^\.github\/instructions\/.+\.instructions\.md$/.test(rel)) return 'copilot';
  return undefined;
}

const SHELL_LANGS = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'terminal', 'shell-session', 'shellsession', 'cmd', 'powershell', 'pwsh']);

/** Tools whose commands are worth matching (first token). */
const KNOWN_TOOLS = new Set([
  'npm', 'pnpm', 'yarn', 'bun', 'npx', 'pnpx', 'bunx', 'deno', 'node', 'cargo', 'go', 'make', 'just', 'uv', 'uvx',
  'pytest', 'python', 'python3', 'ruff', 'mypy', 'pyright', 'ty', 'tox', 'nox', 'hatch', 'poetry', 'pre-commit', 'prek',
  'gradle', './gradlew', 'mvn', './mvnw', 'bazel', 'golangci-lint', 'eslint', 'prettier', 'tsc', 'vitest', 'jest',
  'biome', 'turbo', 'nx', 'rye', 'pdm', 'dotnet', 'mise', 'task', 'cmake', 'ctest', 'swift', 'flutter', 'dart', 'mix',
  'bundle', 'rake', 'composer', 'phpunit', './x.py', 'zig',
]);

/** Words that mark a command as build, test, lint, format or typecheck. */
const VERIFY_WORDS = new Set([
  'test', 'tests', 'lint', 'build', 'check', 'typecheck', 'type-check', 'types', 'tsc', 'clippy', 'fmt', 'format', 'vet',
  'pytest', 'ruff', 'mypy', 'pyright', 'ty', 'eslint', 'prettier', 'vitest', 'jest', 'nextest', 'tox', 'nox',
  'pre-commit', 'prek', 'golangci-lint', 'biome', 'compile', 'verify', 'phpunit', 'ctest',
]);

/** A verify word in any non-flag token; the value after a `--long` flag (`--group lint`) does not count. */
function isVerifyCommand(cmd) {
  const tokens = cmd.split(/\s+/);
  return tokens.some((t, i) => {
    if (t.startsWith('-')) return false;
    const prev = tokens[i - 1] ?? '';
    if (prev.startsWith('--') && !prev.includes('=')) return false;
    return t.split(/[:/]/).some((part) => VERIFY_WORDS.has(part));
  });
}

const PLACEHOLDER_RE = /<[^>]+>|\{[^}]*\}|\.\.\.|…|\bpath\/to\b|YOUR_|\$\{?[A-Z_]+\}?/;

function firstToolToken(cmd) {
  const tokens = cmd.trim().split(/\s+/);
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
  return tokens[i] ?? '';
}

/** Commands an instruction file names: shell-fence lines and code spans starting with a known tool. */
function extractCommands(text) {
  const lines = text.split('\n');
  const out = [];
  let fence; // { marker, lang }
  let pending; // continued line
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`{]*)/.exec(line);
    if (!fence && open) {
      fence = { marker: open[1], lang: open[2].toLowerCase() };
      continue;
    }
    if (fence) {
      if (line.trim().startsWith(fence.marker[0].repeat(fence.marker.length)) && line.trim().replace(/[`~]/g, '') === '') {
        fence = undefined;
        pending = undefined;
        continue;
      }
      if (!SHELL_LANGS.has(fence.lang)) continue;
      let t = line.trim();
      if (pending) {
        t = `${pending.text} ${t}`;
      }
      if (t.endsWith('\\')) {
        pending = { text: t.slice(0, -1).trim(), line: pending?.line ?? i + 1 };
        continue;
      }
      const startLine = pending?.line ?? i + 1;
      pending = undefined;
      t = t.replace(/^(?:\$|PS>|>)\s+/, '');
      t = stripComment(t);
      if (t === '' || t.startsWith('#')) continue;
      if (!KNOWN_TOOLS.has(firstToolToken(t))) continue;
      out.push({ text: t, line: startLine, source: 'fence' });
      continue;
    }
    for (const m of line.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
      const t = m[1].trim();
      if (!KNOWN_TOOLS.has(firstToolToken(t)) || !/\s/.test(t)) continue;
      out.push({ text: t, line: i + 1, source: 'code-span' });
    }
  }
  return out;
}

/** Drops a trailing ` # comment` outside quotes. */
function stripComment(t) {
  let quote = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(t[i - 1]))) return t.slice(0, i).trim();
  }
  return t.trim();
}

// ── Shell splitting shared by the matchers ────────────────────────────────────

/**
 * Splits a command line into subcommands on the separators Claude Code documents
 * (`&&`, `||`, `;`, `|`, `|&`, `&`, newline), outside quotes. Returns undefined when the line
 * has a command substitution or subshell, which this prototype does not model.
 */
function splitCompound(cmd) {
  const parts = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      cur += c;
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === '`' || (c === '$' && cmd[i + 1] === '(') || c === '(' || c === ')') return undefined;
    const two = cmd.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      parts.push(cur);
      cur = '';
      i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim().replace(/\s+/g, ' ')).filter((p) => p !== '');
}

/** Claude Code strips these wrappers before matching (permissions page). */
const CLAUDE_WRAPPERS = new Set(['timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'noglob']);

function stripClaudePrefixes(sub, kind) {
  let tokens = sub.split(' ');
  let envStripped = false;
  for (let guard = 0; guard < 10; guard++) {
    if (tokens.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) {
      // deny/ask match past any leading assignment; allow only past undocumented "known-safe" ones.
      if (kind === 'allow') return { text: tokens.join(' '), envUnknown: true };
      tokens = tokens.slice(1);
      envStripped = true;
      continue;
    }
    const w = tokens[0];
    if (!CLAUDE_WRAPPERS.has(w) || tokens.length < 2) break;
    if (w === 'command' && tokens[1] === '-v') break; // documented as not stripped
    tokens = tokens.slice(1);
    // wrapper options and their values: timeout 30, nice -n 5, stdbuf -oL
    while (tokens.length > 1 && (/^-/.test(tokens[0]) || (w === 'timeout' && /^\d/.test(tokens[0])))) {
      const flag = tokens[0];
      tokens = tokens.slice(1);
      if (w === 'nice' && flag === '-n' && tokens.length > 1) tokens = tokens.slice(1);
    }
  }
  return { text: tokens.join(' '), envStripped };
}

// ── Claude Code matcher ──────────────────────────────────────────────────────

/**
 * Parses a Claude Code permission rule. Returns { tool, spec } where spec is undefined for a
 * bare tool name.
 */
function parseClaudeRule(rule) {
  const m = /^([A-Za-z_][\w-]*)(?:\((.*)\))?$/s.exec(rule.trim());
  if (!m) return undefined;
  return { tool: m[1], spec: m[2] };
}

/**
 * Does one Bash rule spec match one (already stripped) subcommand?
 * Returns 'exact' (no wildcard), 'wildcard' (documented `*` / `:*` semantics) or undefined.
 */
function claudeSpecMatches(spec, sub) {
  if (spec === undefined || /^\*+$/.test(spec) || spec === ':*') return 'wildcard';
  let s = spec;
  if (s.endsWith(':*')) s = `${s.slice(0, -2)} *`; // ":*" is the same trailing wildcard as " *"
  if (!s.includes('*')) return s.replace(/\s+/g, ' ') === sub ? 'exact' : undefined;
  const onlyTrailing = s.endsWith(' *') && !s.slice(0, -2).includes('*');
  if (onlyTrailing) {
    const prefix = s.slice(0, -2).replace(/\s+/g, ' ');
    return sub === prefix || sub.startsWith(`${prefix} `) ? 'wildcard' : undefined;
  }
  const re = new RegExp(`^${s.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
  return re.test(sub) ? 'wildcard' : undefined;
}

/**
 * Matches a command line against one Bash rule for a list kind (deny / ask / allow).
 * deny and ask: any subcommand matching is enough. allow: every subcommand must match.
 * Returns { match: 'exact'|'wildcard'|undefined, undetermined?: string }.
 */
function claudeRuleMatchesCommand(rule, cmd, kind) {
  const parsed = parseClaudeRule(rule);
  if (!parsed || parsed.tool !== 'Bash') return { match: undefined };
  const subs = splitCompound(cmd);
  if (!subs) return { match: undefined, undetermined: 'command substitution or subshell' };
  const results = [];
  for (const sub of subs) {
    if (kind === 'allow' && /[<>]/.test(sub.replace(/(["'])(?:(?!\1).)*\1/g, ''))) {
      return { match: undefined, undetermined: 'redirection: how rules match it is not documented' };
    }
    const stripped = stripClaudePrefixes(sub, kind);
    if (stripped.envUnknown) {
      // A rule that spells the assignment out matches literally; otherwise it depends on an undocumented list.
      const literal = claudeSpecMatches(parsed.spec, sub);
      if (!literal) return { match: undefined, undetermined: 'env assignment before an allow match (known-safe list undocumented)' };
      results.push(literal);
      continue;
    }
    results.push(claudeSpecMatches(parsed.spec, stripped.text));
  }
  if (kind === 'allow') {
    if (results.some((r) => r === undefined)) return { match: undefined };
    return { match: results.every((r) => r === 'exact') ? 'exact' : 'wildcard' };
  }
  const hit = results.find((r) => r !== undefined);
  return { match: hit };
}

// ── Codex matcher (prefix_rule in .codex/rules/*.rules) ──────────────────────

/** Stands in for a comma inside a nested union list while the outer list is split. */
const UNION_COMMA = '\u00a7\u00a7';

/** Parses `prefix_rule(pattern = [...], decision = "...")` calls. Literal strings and one level of union lists only. */
function parseCodexRules(text) {
  const rules = [];
  for (const m of text.matchAll(/prefix_rule\s*\(/g)) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    let quote = '';
    for (; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    const body = text.slice(start, i - 1);
    const pat = /pattern\s*=\s*\[([\s\S]*?)\]\s*(?:,|$)/.exec(body.replace(/\[([^[\]]*)\]/g, (s) => s.replace(/,/g, UNION_COMMA)));
    if (!pat) continue;
    const elements = [];
    for (const el of pat[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const parts = [...el.split(UNION_COMMA).join(',').matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)].map((x) => x[1] ?? x[2]);
      if (parts.length === 0) continue;
      elements.push(parts);
    }
    const decision = /decision\s*=\s*["']([a-z]+)["']/.exec(body)?.[1] ?? 'allow';
    rules.push({ pattern: elements, decision, line: text.slice(0, m.index).split('\n').length });
  }
  return rules;
}

/** Codex splits a linear chain of plain words; redirects, substitutions, env assignments and globs stop the split. */
function codexArgvs(cmd) {
  if (/[<>`*?]|\$\(|\$\{?[A-Za-z_]/.test(cmd) || /(^|\s)[A-Za-z_][A-Za-z0-9_]*=/.test(cmd)) return undefined;
  const subs = splitCompound(cmd);
  if (!subs) return undefined;
  return subs.map((s) => s.split(' ').map((t) => t.replace(/^(['"])(.*)\1$/, '$2')));
}

function codexRuleMatches(rule, cmd) {
  const argvs = codexArgvs(cmd);
  if (!argvs) return { match: undefined, undetermined: 'not a linear chain of plain words: Codex evaluates the whole bash -lc call' };
  for (const argv of argvs) {
    if (argv.length < rule.pattern.length) continue;
    if (rule.pattern.every((alts, k) => alts.includes(argv[k]))) {
      return { match: argv.length === rule.pattern.length ? 'exact' : 'wildcard' };
    }
  }
  return { match: undefined };
}

// ── Gemini CLI matcher (.gemini/settings.json tools.exclude / tools.confirmationRequired) ──

/** `run_shell_command(prefix)` entries. Documented as prefix matching; word boundaries not stated. */
function geminiPrefixMatches(prefix, cmd) {
  const subs = splitCompound(cmd) ?? [cmd];
  let best;
  for (const sub of subs) {
    if (sub === prefix || sub.startsWith(`${prefix} `)) return { match: sub === prefix ? 'exact' : 'wildcard' };
    if (sub.startsWith(prefix)) best = { match: undefined, undetermined: 'string-prefix match without a word boundary (boundary rule undocumented)' };
  }
  return best ?? { match: undefined };
}

// ── Settings discovery ────────────────────────────────────────────────────────

function settingsFor(root, files) {
  const found = [];
  for (const rel of files) {
    const base = path.posix.basename(rel);
    const dir = path.posix.dirname(rel);
    if ((base === 'settings.json' || base === 'settings.local.json') && path.posix.basename(dir) === '.claude') {
      const nested = dir !== '.claude';
      const scope = base === 'settings.json' ? 'project-shared' : 'project-local';
      found.push({ harness: 'claude-code', path: rel, scope, nested });
    } else if (base === 'config.toml' && path.posix.basename(dir) === '.codex') {
      found.push({ harness: 'codex', path: rel, scope: 'project', nested: dir !== '.codex' });
    } else if (base.endsWith('.rules') && /(^|\/)\.codex\/rules$/.test(dir)) {
      found.push({ harness: 'codex', path: rel, scope: 'project-rules', nested: !rel.startsWith('.codex/') });
    } else if (base === 'config.toml' && /codex/.test(rel)) {
      found.push({ harness: 'codex', path: rel, scope: 'not-a-loaded-path', nested: true });
    } else if (base === 'settings.json' && path.posix.basename(dir) === '.gemini') {
      found.push({ harness: 'gemini-cli', path: rel, scope: 'workspace', nested: dir !== '.gemini' });
    } else if (base.endsWith('.toml') && /(^|\/)\.gemini\/policies$/.test(dir)) {
      found.push({ harness: 'gemini-cli', path: rel, scope: 'workspace-policy (tier disabled)', nested: !rel.startsWith('.gemini/') });
    } else if (/^\.agents\/(settings|permissions)[^/]*\.json$/.test(rel)) {
      found.push({ harness: 'antigravity', path: rel, scope: 'undocumented', nested: false });
    }
  }
  return found;
}

/** Rules per list from one settings file: [{ list, rule, line, matcher }] plus notes. */
function rulesFrom(root, s) {
  const text = readText(path.join(root, s.path));
  const out = { rules: [], notes: [], hooks: [], model: undefined, envKeys: [] };
  if (text === undefined) {
    out.notes.push('unreadable or too large');
    return out;
  }
  if (s.harness === 'claude-code' || s.harness === 'gemini-cli') {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      out.notes.push('invalid JSON');
      return out;
    }
    if (s.harness === 'claude-code') {
      const p = json.permissions ?? {};
      for (const list of ['deny', 'ask', 'allow']) {
        for (const rule of Array.isArray(p[list]) ? p[list] : []) {
          if (typeof rule === 'string') out.rules.push({ list, rule, line: lineOf(text, JSON.stringify(rule)) });
        }
      }
      if (typeof p.defaultMode === 'string') out.notes.push(`defaultMode=${p.defaultMode}`);
      if (json.sandbox) out.notes.push('sandbox block present');
      if (typeof json.model === 'string') out.model = json.model;
      if (typeof json.effortLevel === 'string') out.notes.push(`effortLevel=${json.effortLevel}`);
      if (json.env && typeof json.env === 'object') out.envKeys = Object.keys(json.env).sort();
      collectHooks(json.hooks, '', out.hooks, text);
    } else {
      const t = json.tools ?? {};
      const lists = [
        ['deny', t.exclude],
        ['deny', json.excludeTools],
        ['ask', t.confirmationRequired],
        ['allow', t.allowed],
        ['allow', json.allowedTools],
        ['core', t.core],
        ['core', json.coreTools],
      ];
      for (const [list, arr] of lists) {
        for (const rule of Array.isArray(arr) ? arr : []) {
          if (typeof rule === 'string') out.rules.push({ list, rule, line: lineOf(text, JSON.stringify(rule)) });
        }
      }
      if (typeof json.model?.name === 'string') out.model = json.model.name;
      collectHooks(json.hooks, '', out.hooks, text);
    }
  } else if (s.harness === 'codex') {
    if (s.scope === 'project-rules') {
      for (const r of parseCodexRules(text)) {
        const list = r.decision === 'forbidden' ? 'deny' : r.decision === 'prompt' ? 'ask' : 'allow';
        out.rules.push({ list, rule: r, line: r.line });
      }
    } else {
      for (const key of ['approval_policy', 'sandbox_mode', 'model', 'model_reasoning_effort', 'default_permissions']) {
        const m = new RegExp(`^${key}\\s*=\\s*["']([^"']*)["']`, 'm').exec(text);
        if (m) out.notes.push(`${key}=${m[1]}`);
      }
      if (/^\[permissions\./m.test(text)) out.notes.push('permission profiles defined');
      if (/^\[sandbox_workspace_write\]/m.test(text)) out.notes.push('[sandbox_workspace_write] present');
    }
  }
  return out;
}

function collectHooks(node, event, out, text) {
  if (Array.isArray(node)) {
    for (const n of node) collectHooks(n, event, out, text);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (typeof node.command === 'string') {
    out.push({ event, matcher: node.matcher, command: node.command, line: lineOf(text, JSON.stringify(node.command).slice(1, 40)) });
  }
  for (const [k, v] of Object.entries(node)) {
    if (v && typeof v === 'object') {
      const nextEvent = event === '' ? k : event;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item && typeof item === 'object' && typeof item.matcher === 'string' && Array.isArray(item.hooks)) {
            for (const h of item.hooks) if (h && typeof h.command === 'string') out.push({ event: nextEvent, matcher: item.matcher, command: h.command, line: lineOf(text, JSON.stringify(h.command).slice(1, 40)) });
          } else collectHooks(item, nextEvent, out, text);
        }
      } else collectHooks(v, nextEvent, out, text);
    }
  }
}

/** Hook configs outside Claude settings: Codex, Cursor, agy. Listed for the hooks item, not matched. */
function otherHookFiles(files) {
  return files.filter((f) => /(^|\/)\.(codex|cursor|agents)\/hooks\.json$/.test(f));
}

// ── Per repo ─────────────────────────────────────────────────────────────────

function loadersOf(rel, kind, ctx) {
  const h = [];
  if (kind === 'claude-memory' || kind === 'claude-extra') h.push('claude-code');
  if (kind === 'agents-md') {
    h.push('codex');
    if (ctx.claudeImports.has(rel) || !ctx.claudeAbove(rel)) h.push('claude-code');
    if (ctx.geminiReadsAgents) h.push('gemini-cli');
  }
  if (kind === 'agents-skill') h.push('codex');
  if (kind === 'gemini-md') h.push('gemini-cli');
  if (kind === 'copilot') h.push('copilot');
  return h;
}

function scanRepo(cacheDir, set, name, pin) {
  const root = path.join(cacheDir, set, name);
  const files = walk(root);
  const repo = pin.url.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
  const sha12 = pin.commit.slice(0, 12);
  const cite = (rel, line) => `${repo}@${sha12}:${rel}${line ? `:${line}` : ''}`;
  let head;
  try {
    head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
  } catch {
    head = undefined;
  }

  // Instruction files, with symlink stubs resolved to their targets.
  const instr = [];
  const aliases = [];
  for (const rel of files) {
    const kind = instructionKind(rel);
    if (!kind) continue;
    const target = stubTarget(root, rel);
    if (target) {
      aliases.push({ path: rel, target });
      continue;
    }
    instr.push({ rel, kind });
  }
  const aliasTargets = new Map(aliases.map((a) => [a.path, a.target]));

  // Claude imports: `@AGENTS.md` lines in CLAUDE.md, and CLAUDE.md stubs pointing at AGENTS.md.
  const claudeImports = new Set();
  for (const a of aliases) if (path.posix.basename(a.path) === 'CLAUDE.md') claudeImports.add(a.target);
  for (const f of instr.filter((x) => x.kind === 'claude-memory')) {
    const text = readText(path.join(root, f.rel)) ?? '';
    for (const m of text.matchAll(/(?:^|\s)@(\.?\/?[\w./-]+\.md)\b/g)) {
      claudeImports.add(path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), m[1])));
    }
  }
  const claudeDirs = new Set(
    [...instr.filter((x) => x.kind === 'claude-memory').map((x) => x.rel), ...aliases.filter((a) => path.posix.basename(a.path) === 'CLAUDE.md').map((a) => a.path)].map((p) =>
      path.posix.dirname(p),
    ),
  );
  const claudeAbove = (rel) => {
    let d = path.posix.dirname(rel);
    for (;;) {
      if (claudeDirs.has(d)) return true;
      if (d === '.' || d === '') return false;
      d = path.posix.dirname(d);
    }
  };
  let geminiReadsAgents = false;
  const gs = readText(path.join(root, '.gemini/settings.json'));
  if (gs) {
    try {
      const fn = JSON.parse(gs).context?.fileName;
      geminiReadsAgents = (Array.isArray(fn) ? fn : [fn]).includes('AGENTS.md');
    } catch {
      /* invalid JSON is reported elsewhere */
    }
  }
  const ctx = { claudeImports, claudeAbove, geminiReadsAgents };

  const commands = [];
  for (const f of instr) {
    const text = readText(path.join(root, f.rel));
    if (text === undefined) continue;
    const loadedBy = loadersOf(f.rel, f.kind, ctx);
    for (const c of extractCommands(text)) {
      commands.push({ file: f.rel, ...c, loadedBy, verify: isVerifyCommand(c.text), placeholder: PLACEHOLDER_RE.test(c.text) });
    }
  }
  const verify = commands.filter((c) => c.verify);
  const uniqueVerify = [...new Set(verify.map((c) => c.text))].sort();

  // Settings and their rules.
  const settings = settingsFor(root, files);
  const settingsOut = [];
  const s2 = [];
  const approvalGaps = [];
  for (const s of settings) {
    const r = rulesFrom(root, s);
    settingsOut.push({
      harness: s.harness,
      path: s.path,
      scope: s.scope,
      nested: s.nested,
      counts: { deny: r.rules.filter((x) => x.list === 'deny').length, ask: r.rules.filter((x) => x.list === 'ask').length, allow: r.rules.filter((x) => x.list === 'allow').length, core: r.rules.filter((x) => x.list === 'core').length },
      notes: r.notes,
      model: r.model,
      envKeys: r.envKeys,
      hooks: r.hooks.map((h) => ({ event: h.event, matcher: h.matcher, command: h.command, at: cite(s.path, h.line) })),
    });

    // S2 proper: deny / ask rules against verify commands.
    for (const rule of r.rules.filter((x) => x.list === 'deny' || x.list === 'ask')) {
      for (const c of verify) {
        let res;
        if (s.harness === 'claude-code') res = claudeRuleMatchesCommand(rule.rule, c.text, rule.list);
        else if (s.harness === 'codex') res = codexRuleMatches(rule.rule, c.text);
        else if (s.harness === 'gemini-cli') {
          const m = /^run_shell_command\((.*)\)$/s.exec(rule.rule);
          res = m ? geminiPrefixMatches(m[1].trim(), c.text) : { match: undefined };
        } else res = { match: undefined };
        if (!res.match && !res.undetermined) continue;
        const loaded = c.loadedBy.includes(s.harness);
        const scoredEligible =
          !!res.match && loaded && !c.placeholder && !s.nested && s.scope !== 'not-a-loaded-path' && !String(s.scope).includes('disabled') && s.scope !== 'project-local';
        s2.push({
          harness: s.harness,
          list: rule.list,
          rule: typeof rule.rule === 'string' ? rule.rule : JSON.stringify(rule.rule.pattern),
          ruleAt: cite(s.path, rule.line),
          command: c.text,
          commandAt: cite(c.file, c.line),
          match: res.match ?? 'undetermined',
          why: res.undetermined,
          target: scoredEligible ? 'scored' : 'hint',
          hintReasons: scoredEligible
            ? []
            : [
                !res.match && 'matcher undetermined',
                !loaded && `instruction file not loaded by ${s.harness}`,
                c.placeholder && 'command has a placeholder',
                s.nested && 'settings file is nested (applies only to sessions started there)',
                s.scope === 'project-local' && 'committed settings.local.json (personal scope)',
              ].filter(Boolean),
        });
      }
    }

    // Approval gap (hint): an allow list exists, a loaded verify command matches none of it.
    const allows = r.rules.filter((x) => x.list === 'allow');
    if (s.harness === 'claude-code' && allows.length > 0) {
      for (const text of uniqueVerify) {
        const first = verify.find((c) => c.text === text);
        if (first.placeholder) continue;
        let undetermined;
        let allowed = false;
        for (const a of allows) {
          const res = claudeRuleMatchesCommand(a.rule, text, 'allow');
          if (res.match) {
            allowed = true;
            break;
          }
          if (res.undetermined) undetermined = res.undetermined;
        }
        if (allowed) continue;
        const loadedInstances = verify.filter((c) => c.text === text && c.loadedBy.includes('claude-code'));
        approvalGaps.push({
          settings: s.path,
          command: text,
          commandAt: cite(first.file, first.line),
          loadedByClaude: loadedInstances.length > 0,
          undetermined,
        });
      }
    }
  }

  const hookFiles = otherHookFiles(files).map((f) => {
    const t = readText(path.join(root, f)) ?? '';
    const hooks = [];
    try {
      collectHooks(JSON.parse(t).hooks, '', hooks, t);
    } catch {
      /* not JSON */
    }
    return { path: f, hooks: hooks.map((h) => ({ event: h.event, matcher: h.matcher, command: h.command, at: cite(f, h.line) })) };
  });

  return {
    set,
    name,
    repo,
    commit: pin.commit,
    cloneHeadMatchesPin: head === pin.commit,
    instructionFiles: instr.length,
    instructionAliases: aliases.length,
    commandsNamed: commands.length,
    verifyCommandsNamed: verify.length,
    verifyCommandsUnique: uniqueVerify.length,
    settings: settingsOut,
    otherHookFiles: hookFiles,
    s2,
    approvalGaps,
    _aliasTargets: aliasTargets.size,
  };
}

// ── Matcher self-check against the vendors' own examples ──────────────────────

/**
 * Each case is an example the vendor page states. A failing case means the prototype matcher
 * disagrees with the docs; the output records it rather than throwing.
 */
function selfCheck() {
  const cases = [
    // Claude Code permissions page
    ['claude', 'allow', 'Bash(npm run build)', 'npm run build', true],
    ['claude', 'allow', 'Bash(npm run build)', 'npm run build --watch', false],
    ['claude', 'allow', 'Bash(ls *)', 'ls', true],
    ['claude', 'allow', 'Bash(ls *)', 'lsof', false],
    ['claude', 'allow', 'Bash(ls*)', 'lsof', true],
    ['claude', 'allow', 'Bash(ls:*)', 'ls -la', true],
    ['claude', 'allow', 'Bash(git log * main)', 'git log --oneline main', true],
    ['claude', 'allow', 'Bash(git log * main)', 'git log main', false],
    ['claude', 'allow', 'Bash(npm test *)', 'timeout 30 npm test', true],
    ['claude', 'allow', 'Bash(safe-cmd *)', 'safe-cmd && other-cmd', false],
    ['claude', 'deny', 'Bash(rm *)', 'FOO=bar rm -rf tmp/', true],
    ['claude', 'deny', 'Bash(rm *)', 'cd x && rm -rf build', true],
    ['claude', 'deny', 'Bash(rm *)', '/bin/rm -rf build/', false],
    // Codex rules page: pattern must be an exact prefix of argv
    ['codex', 'deny', { pattern: [['gh'], ['pr'], ['view']], decision: 'prompt' }, 'gh pr view 7888', true],
    ['codex', 'deny', { pattern: [['gh'], ['pr'], ['view']], decision: 'prompt' }, 'gh pr --repo x view', false],
    ['codex', 'deny', { pattern: [['git'], ['push', 'fetch']], decision: 'forbidden' }, 'git fetch origin', true],
    // Gemini CLI shell tool page: prefix matching, chains split
    ['gemini', 'deny', 'git', 'git status', true],
    ['gemini', 'deny', 'rm', 'echo hi && rm -rf x', true],
  ];
  return cases.map(([h, list, rule, cmd, expected]) => {
    let got;
    if (h === 'claude') got = !!claudeRuleMatchesCommand(rule, cmd, list).match;
    else if (h === 'codex') got = !!codexRuleMatches(rule, cmd).match;
    else got = !!geminiPrefixMatches(rule, cmd).match;
    return { harness: h, list, rule: typeof rule === 'string' ? rule : JSON.stringify(rule.pattern), command: cmd, expected, got, ok: got === expected };
  });
}

// ── Main ─────────────────────────────────────────────────────────────────────

function main() {
  const [cacheDir, corpusArg] = process.argv.slice(2);
  if (!cacheDir) {
    process.stderr.write('usage: node s2-scan.mjs <cache-dir> [corpus-dir]\n');
    process.exit(2);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const corpusDir = corpusArg ?? path.resolve(here, '../../../../benchmarks/precision/corpus');
  const repos = [];
  for (const set of TRAIN_SETS) {
    const names = fs
      .readdirSync(path.join(corpusDir, set))
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5))
      .sort();
    for (const name of names) {
      const pin = JSON.parse(fs.readFileSync(path.join(corpusDir, set, `${name}.json`), 'utf8'));
      if (!fs.existsSync(path.join(cacheDir, set, name))) {
        repos.push({ set, name, missingClone: true });
        continue;
      }
      const r = scanRepo(cacheDir, set, name, { url: pin.url, commit: pin.commit });
      delete r._aliasTargets;
      repos.push(r);
    }
  }
  const scanned = repos.filter((r) => !r.missingClone);
  const withRules = (lists) => scanned.filter((r) => r.settings.some((s) => !s.nested && s.scope !== 'not-a-loaded-path' && lists.some((l) => s.counts[l] > 0)));
  const summary = {
    reposScanned: scanned.length,
    reposMissingClone: repos.filter((r) => r.missingClone).map((r) => `${r.set}/${r.name}`),
    reposWithAnyAgentSettingsFile: scanned.filter((r) => r.settings.length > 0).map((r) => `${r.set}/${r.name}`),
    reposWithRootDenyOrAsk: withRules(['deny', 'ask']).map((r) => `${r.set}/${r.name}`),
    reposWithRootAllow: withRules(['allow']).map((r) => `${r.set}/${r.name}`),
    reposWithNestedOrUnloadedRules: scanned
      .filter((r) => r.settings.some((s) => (s.nested || s.scope === 'not-a-loaded-path') && (s.counts.deny + s.counts.ask + s.counts.allow + s.counts.core > 0 || s.notes.length > 0)))
      .map((r) => `${r.set}/${r.name}`),
    s2Scored: scanned.reduce((n, r) => n + r.s2.filter((f) => f.target === 'scored').length, 0),
    s2Hint: scanned.reduce((n, r) => n + r.s2.filter((f) => f.target === 'hint').length, 0),
    s2Repos: scanned.filter((r) => r.s2.length > 0).map((r) => `${r.set}/${r.name}`),
    approvalGapRepos: scanned.filter((r) => r.approvalGaps.length > 0).map((r) => `${r.set}/${r.name}`),
    approvalGaps: scanned.reduce((n, r) => n + r.approvalGaps.length, 0),
    approvalGapsInFilesClaudeLoads: scanned.reduce((n, r) => n + r.approvalGaps.filter((g) => g.loadedByClaude && !g.undetermined).length, 0),
    clonesNotAtPin: scanned.filter((r) => !r.cloneHeadMatchesPin).map((r) => `${r.set}/${r.name}`),
  };
  const checks = selfCheck();
  const out = {
    tool: 'Docs/research/ai-signals/agent-settings/s2-scan.mjs',
    sets: TRAIN_SETS,
    matcherSelfCheck: { passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length, cases: checks },
    summary,
    repos,
  };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

main();
