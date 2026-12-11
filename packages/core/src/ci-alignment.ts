import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { RepoContext, WorkflowCommand } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { fileIdPath } from './finding-id.js';
import { extractCommands } from './command-validity.js';
import { npmScripts, repoMapOf } from './repo-map.js';
import { treeFor } from './repo-tree.js';
import type { ToolchainTool } from './manifest-versions.js';

/**
 * CI and Workflow Alignment Detector
 *
 * Compares what GitHub Actions workflows actually run against what instruction
 * files tell agents to run locally.  Surfaces drift between the CI gate and
 * the agent verification loop so agents know which steps must pass before
 * declaring work complete.
 *
 * Findings are heuristic — wording is intentionally cautious.
 */

function issueId(key: string): string {
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `ci-align-${hash}`;
}

// ── Task identification ───────────────────────────────────────────────────────

export type CommonTask = 'test' | 'lint' | 'build' | 'typecheck' | 'format';


/**
 * Split a raw CI command that may contain multiple sub-commands joined with
 * `&&` or newlines (multi-line `run:` blocks) into individual segments.
 */
function splitCommand(command: string): string[] {
  return command
    .split(/&&|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Normalizes a single command segment to identify a CommonTask.
 * Returns the task name if recognised, otherwise null. Exported for
 * command-validity's CI contradiction check (#399), so both read a task the same way.
 */
export function identifyTaskInSegment(segment: string): CommonTask | null {
  const cmd = segment.toLowerCase();

  // Package-manager run patterns: "pnpm run lint", "npm test", "yarn build", etc.
  const pmRunMatch = /\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?(test|lint|build|typecheck|format)\b/.exec(cmd);
  if (pmRunMatch) return pmRunMatch[1] as CommonTask;

  // Direct tool invocations
  if (/\bjest\b|\bvitest\b|\bmocha\b|\bplaywright\s+test\b/.test(cmd)) return 'test';
  if (/\beslint\b|\bprettier\s+--check\b/.test(cmd)) return 'lint';
  // CI1: `\b` immediately before `--noemit` can never match — `\b` requires a
  // word-char/non-word-char transition, but "--noemit" is always preceded by
  // whitespace (non-word char before a non-word `-`), so `/\b--noemit\b/`
  // never matched real input like "tsc --noEmit". This made `tsc --noEmit`
  // in CI ALWAYS classify as 'build', never 'typecheck'. No leading boundary
  // is needed — "--noemit" is unambiguous on its own.
  if (/\btsc\b/.test(cmd) && /--noemit\b/i.test(cmd)) return 'typecheck';
  if (/\btsc\b/.test(cmd) && !/--noemit\b/i.test(cmd)) return 'build';
  if (/\bprettier\s+--write\b/.test(cmd)) return 'format';

  return null;
}

/**
 * Returns all CommonTasks found in a (possibly multi-command) CI run: string.
 * Handles `&&`-joined lines and multi-line blocks.
 */
export function identifyTasksInCommand(command: string): CommonTask[] {
  const tasks: CommonTask[] = [];
  for (const segment of splitCommand(command)) {
    const t = identifyTaskInSegment(segment);
    if (t && !tasks.includes(t)) tasks.push(t);
  }
  return tasks;
}

// ── Instruction-file task matching ────────────────────────────────────────────

/**
 * Patterns that indicate an instruction file is actively directing the agent
 * to run a given task.  We look for command-like contexts to avoid matching
 * the word "test" in prose like "make sure to test your assumptions".
 *
 * For each task we accept:
 *  - An explicit package-manager command  (`pnpm lint`, `npm run lint`, …)
 *  - A heading or list item that names the task  (## Lint, - Run lint)
 *  - The word in a run/execute/check context
 */
export const TASK_INSTRUCTION_PATTERNS: Readonly<Record<CommonTask, RegExp>> = {
  lint: /\b(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?lint|eslint\b|run\s+lint|lint\s+the\s+code|linting)\b/i,
  typecheck: /\b(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?typecheck|tsc\b|type.?check|run\s+typecheck)\b/i,
  test: /\b(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?test|vitest\b|jest\b|run\s+(?:the\s+)?tests?|pnpm\s+test)\b/i,
  build: /\b(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?build|tsc\b(?!\s+--noemit)|run\s+(?:the\s+)?build)\b/i,
  format: /\b(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?format|prettier\b|run\s+format)\b/i,
};

/**
 * Returns true when any scanned instruction file directs the agent to run the
 * given task in a command-like context (not just mentions the word in prose).
 */
function isTaskInstructed(task: CommonTask, files: InstructionFile[]): boolean {
  const pattern = TASK_INSTRUCTION_PATTERNS[task];
  return files.some((f) => pattern.test(f.content));
}

// ── Package manager extraction ────────────────────────────────────────────────

/** Returns the package manager name used in a single command segment, or null. */
function extractPackageManager(command: string): string | null {
  const match = /\b(pnpm|npm|yarn|bun)\b/.exec(command.toLowerCase());
  return match ? match[1]! : null;
}

/** Collects all distinct package managers mentioned across all CI commands. */
export function collectCiPackageManagers(commands: WorkflowCommand[]): Set<string> {
  const pms = new Set<string>();
  for (const wc of commands) {
    for (const segment of splitCommand(wc.command)) {
      const pm = extractPackageManager(segment);
      if (pm) pms.add(pm);
    }
  }
  return pms;
}

// ── Script normalisation ──────────────────────────────────────────────────────

/** Standard pm subcommands that are not user-defined package scripts. */
const STANDARD_SUBCOMMANDS = new Set([
  'install', 'i', 'add', 'remove', 'uninstall', 'init', 'help',
  'test', 'start', 'stop', 'restart', 'exec', 'dlx', 'run',
  'workspace', 'workspaces',
]);

/**
 * CI2: common English words that follow a package-manager name in ordinary
 * PROSE, not a command invocation — "use pnpm instead of npm" and "npm
 * packages are pinned" both matched the extraction regex below (which
 * accepts ANY following alphanumeric word as a candidate script name),
 * producing bogus orphan-script findings for "instead" and "packages".
 * pnpm/yarn support a real bare `pnpm <script>` invocation (no "run"
 * needed), so this can't be fixed by requiring "run" — only by excluding
 * words that are clearly prose continuations, not script names.
 */
const ENGLISH_FILLER_WORDS = new Set([
  'instead', 'of', 'packages', 'package', 'are', 'is', 'the', 'a', 'an',
  'that', 'this', 'for', 'to', 'and', 'or', 'not', 'with', 'without', 'via',
  'because', 'since', 'before', 'after', 'than', 'as', 'like', 'but', 'so',
]);


/** Extracts a user-defined script name from a pm run command, or null. */
function extractScriptName(command: string): string | null {
  const match = /\b(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?([a-z0-9][a-z0-9:_-]*)\b/i.exec(command);
  if (!match) return null;
  const name = match[1]!.toLowerCase();
  if (STANDARD_SUBCOMMANDS.has(name) || ENGLISH_FILLER_WORDS.has(name)) return null;
  return name;
}

// ── Which workflows gate a change ─────────────────────────────────────────────

/** The lines of the block under `lines[at]` (more indented than it), comments and blanks dropped. */
function childLines(lines: string[], at: number): string[] {
  const indent = /^\s*/.exec(lines[at]!)![0].length;
  const out: string[] = [];
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^\s*/.exec(line)![0].length <= indent) break;
    out.push(line);
  }
  return out;
}

/** The values of a `key:` in a block, inline (`[a, b]` / `a`) or as a `- a` list. */
function blockValues(lines: string[], key: string): string[] | undefined {
  const at = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*:`).test(l));
  if (at === -1) return undefined;
  const inline = lines[at]!.replace(new RegExp(`^\\s*${key}\\s*:`), '').trim();
  const raw = inline ? inline.replace(/^\[|\]$/g, '').split(',') : childLines(lines, at).map((l) => l.replace(/^\s*-\s*/, ''));
  return raw.map((v) => v.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

type Triggers = { events: Map<string, string[]> };

/** The events under a workflow's top-level `on:`, each with its own block, or undefined. */
function workflowTriggers(content: string): Triggers | undefined {
  const lines = content.split(/\r?\n/);
  const at = lines.findIndex((l) => /^(?:on|"on"|'on'|true)\s*:/.test(l));
  if (at === -1) return undefined;
  const events = new Map<string, string[]>();
  const inline = lines[at]!.replace(/^[^:]*:/, '').replace(/#.*$/, '').trim();
  if (inline) {
    if (inline.startsWith('{')) return undefined; // flow mapping: not read, so treated as a gate
    for (const name of inline.replace(/^\[|\]$/g, '').split(',')) {
      const event = name.trim().replace(/^['"]|['"]$/g, '');
      if (event) events.set(event, []);
    }
    return { events };
  }
  const children = childLines(lines, at);
  if (children.length === 0) return undefined;
  const eventIndent = /^\s*/.exec(children[0]!)![0].length;
  children.forEach((line, i) => {
    if (/^\s*/.exec(line)![0].length !== eventIndent) return;
    const event = /^\s*-?\s*['"]?([\w-]+)['"]?\s*:?/.exec(line)?.[1];
    if (event) events.set(event, childLines(children, i));
  });
  return events.size > 0 ? { events } : undefined;
}

const GATE_EVENTS = ['pull_request', 'pull_request_target', 'merge_group', 'workflow_run'];

/**
 * #372: whether a workflow runs on a proposed change or a push, so its steps are checks an
 * agent's work must pass. A release (a published release, or a push of tags only), a
 * schedule, a manual dispatch or a comment-triggered autofix is not. A `workflow_run`
 * follow-up counts. A reusable workflow (`workflow_call`) gates unless every workflow here
 * that calls it is a non-gate. Anything this cannot read counts as a gate, which keeps the
 * old behaviour.
 */
function gatingWorkflows(workflows: RepoContext['workflows']): (filePath: string) => boolean {
  const norm = (p: string) => p.replace(/\\/g, '/');
  const sources = new Map((workflows.sources ?? []).map((s) => [norm(s.filePath), s.content]));
  const verdict = new Map<string, boolean | 'called'>();
  for (const [file, content] of sources) {
    const triggers = workflowTriggers(content);
    if (!triggers) { verdict.set(file, true); continue; }
    const { events } = triggers;
    let gate = GATE_EVENTS.some((e) => events.has(e));
    const push = events.get('push');
    if (!gate && push) {
      // A push of tags only is a release; a push to branches (even only `main`) may be a repo's only CI.
      const tagsOnly = !blockValues(push, 'branches') && !blockValues(push, 'branches-ignore') && blockValues(push, 'tags') !== undefined;
      gate = !tagsOnly;
    }
    verdict.set(file, gate || (events.has('workflow_call') ? 'called' : false));
  }
  // Local callers of each workflow: real `uses: ./.github/workflows/<name>` lines, never comments.
  const callersOf = new Map<string, string[]>();
  for (const [other, content] of sources) {
    for (const line of content.split(/\r?\n/)) {
      const target = /^\s*(?:-\s*)?uses:\s*['"]?\.\/\.github\/workflows\/([\w.-]+)/.exec(line)?.[1];
      if (!target) continue;
      const list = callersOf.get(target) ?? [];
      list.push(other);
      callersOf.set(target, list);
    }
  }
  // A called workflow gates when a gating workflow calls it, or when nothing here calls it (another
  // repository may: it can be that repository's only CI). Repeat for chains of calls.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [file, v] of verdict) {
      if (v !== 'called') continue;
      const callers = callersOf.get(file.split('/').pop()!) ?? [];
      const next = callers.length === 0 || callers.some((c) => verdict.get(c) === true)
        ? true
        : callers.every((c) => verdict.get(c) === false) ? false : 'called';
      if (next !== 'called') { verdict.set(file, next); changed = true; }
    }
  }
  return (filePath) => {
    const v = verdict.get(norm(filePath));
    return v === undefined || v === true;
  };
}

// ── What CI runs, and where (#399) ────────────────────────────────────────────

/**
 * One shell command a workflow step runs, with the directory it runs in.
 * `cwd` is repo-relative POSIX (`.` for the root), or `null` when it cannot be
 * known: a `${{ }}` or `$VAR` directory, a `cd` this cannot follow, or a
 * workflow whose text was not read (excluded or oversized). An unknown
 * directory never stands in for the root.
 */
export type CiRun = {
  /** Repo-relative POSIX path of the workflow file. */
  filePath: string;
  /** Line of the step's `run:` key. */
  line: number;
  /** The command, env assignments in front of it removed. */
  segment: string;
  cwd: string | null;
  /** Whether the workflow gates a change (see {@link gatingWorkflows}). */
  gating: boolean;
};

const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;
const isBlankOrComment = (line: string): boolean => !line.trim() || /^\s*#/.test(line);

/** `a/./b/../c` from `base`, repo-relative POSIX; `null` outside the root or not knowable from the text. */
function joinRepoDir(base: string | null, target: string): string | null {
  if (base === null) return null;
  let t = target.trim().replace(/^['"]|['"]$/g, '');
  // The checkout root under its usual names: an absolute path to the root, whatever `base` is.
  const ROOT_RE = /^(?:\$\{\{\s*github\.workspace\s*\}\}|\$\{?GITHUB_WORKSPACE\}?)(?=\/|$)/;
  if (ROOT_RE.test(t)) {
    base = '.';
    t = t.replace(ROOT_RE, '.');
  }
  if (!t || t.startsWith('/') || t.startsWith('~') || /^[A-Za-z]:/.test(t) || /[$`%<>{}*?]/.test(t) || t.startsWith('-')) {
    return null;
  }
  const parts = base === '.' ? [] : base.split('/');
  for (const seg of t.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.pop() === undefined) return null;
    } else parts.push(seg);
  }
  return parts.length === 0 ? '.' : parts.join('/');
}

/** The value of `key:` among `lines[from..to)` at exactly `indent`, with the index of its line. */
function keyAt(lines: string[], from: number, to: number, indent: number, key: string): { at: number; value: string } | undefined {
  const re = new RegExp(`^\\s*(?:-\\s+)?${key}\\s*:(.*)$`);
  for (let i = from; i < to; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line)) continue;
    const m = re.exec(line);
    if (!m) continue;
    // The key's own column: after a list dash when the line starts an item.
    const col = line.indexOf(key);
    if (col === indent) return { at: i, value: m[1]!.replace(/\s+#.*$/, '').trim() };
  }
  return undefined;
}

/** The end (exclusive) of the block whose header is `lines[at]`: the next line at or above its indent. */
function blockEnd(lines: string[], at: number, indent: number): number {
  for (let i = at + 1; i < lines.length; i++) {
    if (isBlankOrComment(lines[i]!)) continue;
    if (indentOf(lines[i]!) <= indent) return i;
  }
  return lines.length;
}

/** `defaults: run: working-directory:` inside `lines[from..to)`, keys at `indent`; `undefined` when not set. */
function defaultsWorkingDirectory(lines: string[], from: number, to: number, indent: number): string | undefined {
  const defaults = keyAt(lines, from, to, indent, 'defaults');
  if (!defaults) return undefined;
  const dEnd = blockEnd(lines, defaults.at, indent);
  const firstChild = lines.slice(defaults.at + 1, dEnd).find((l) => !isBlankOrComment(l));
  if (!firstChild) return undefined;
  const run = keyAt(lines, defaults.at + 1, dEnd, indentOf(firstChild), 'run');
  if (!run) return undefined;
  const rEnd = blockEnd(lines, run.at, indentOf(firstChild));
  const runChild = lines.slice(run.at + 1, rEnd).find((l) => !isBlankOrComment(l));
  if (!runChild) return undefined;
  return keyAt(lines, run.at + 1, rEnd, indentOf(runChild), 'working-directory')?.value;
}

/**
 * The directory a `run:` step starts in: the step's own `working-directory`, else
 * its job's `defaults.run.working-directory`, else the workflow's, else the
 * checkout root. A `working-directory` under `with:` is an action input, not the
 * step's directory, so only a key beside `run:` counts.
 */
function stepWorkingDirectory(lines: string[], runAt: number): string | null {
  const runLine = lines[runAt]!;
  const keyCol = runLine.indexOf('run');
  // The step: the list item holding the `run:` key.
  let start = runAt;
  if (!/^\s*-\s/.test(runLine)) {
    for (start = runAt - 1; start >= 0; start--) {
      const l = lines[start]!;
      if (isBlankOrComment(l)) continue;
      if (indentOf(l) < keyCol) break;
    }
    if (start < 0 || !/^\s*-\s/.test(lines[start]!)) return null; // not a step this can read
  }
  const dashCol = indentOf(lines[start]!);
  const end = blockEnd(lines, start, dashCol);
  const own = keyAt(lines, start, end, keyCol, 'working-directory');
  if (own) return own.value ? joinRepoDir('.', own.value) : null;

  // The job: the line above the `steps:` key that holds this step (the list may sit
  // at the key's own indent: `steps:` then `- run:` in the same column).
  let stepsAt = start - 1;
  for (; stepsAt >= 0; stepsAt--) {
    const l = lines[stepsAt]!;
    if (isBlankOrComment(l)) continue;
    if (indentOf(l) < dashCol || (indentOf(l) === dashCol && !/^\s*-(?:\s|$)/.test(l))) break;
  }
  if (stepsAt < 0 || !/^\s*steps\s*:/.test(lines[stepsAt]!)) return null;
  const jobKeyIndent = indentOf(lines[stepsAt]!);
  let jobAt = stepsAt - 1;
  for (; jobAt >= 0; jobAt--) {
    const l = lines[jobAt]!;
    if (!isBlankOrComment(l) && indentOf(l) < jobKeyIndent) break;
  }
  if (jobAt < 0) return null;
  const jobDir = defaultsWorkingDirectory(lines, jobAt + 1, blockEnd(lines, jobAt, indentOf(lines[jobAt]!)), jobKeyIndent);
  if (jobDir !== undefined) return jobDir ? joinRepoDir('.', jobDir) : null;
  const top = defaultsWorkingDirectory(lines, 0, lines.length, 0);
  if (top !== undefined) return top ? joinRepoDir('.', top) : null;
  return '.';
}

/**
 * One shell line split into the commands it runs: at `&&`, `||`, `;` and `|`
 * outside quotes, so a command quoted in an `echo` message is not read as one CI
 * runs. A command inside quotes, `$( )` or backticks is not split out at all.
 */
function shellCommands(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let quote: string | null = null;
  let substitution = 0; // depth of `$(`
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '\\' && quote !== "'") {
      current += ch + (line[i + 1] ?? '');
      i++;
      continue;
    }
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
    if (ch === '$' && line[i + 1] === '(') substitution++;
    else if (ch === ')' && substitution > 0) substitution--;
    if (ch === '#' && (current === '' || /\s$/.test(current))) break; // a comment to the end of the line
    if (substitution === 0 && (ch === ';' || ch === '|' || (ch === '&' && line[i + 1] === '&'))) {
      if (ch !== ';' && line[i + 1] === ch) i++;
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out;
}

/** The commands of one `run:` script, in order, each with the directory the earlier `cd`s leave. */
function runScriptSegments(script: string, start: string | null): Array<{ segment: string; cwd: string | null }> {
  const out: Array<{ segment: string; cwd: string | null }> = [];
  let cwd = start;
  // `run: "pnpm test"`: the quotes are YAML's, not the shell's.
  const unquoted = /^(['"])[^\n]*\1$/.test(script) ? script.slice(1, -1) : script;
  // A trailing backslash continues the command on the next line.
  for (const line of unquoted.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/)) {
    // A `( ... )` subshell's `cd` ends with it: the directory before it is restored.
    const subshells: Array<string | null> = [];
    for (const raw of shellCommands(line)) {
      const trimmed = raw.trim();
      const opens = /^[({\s]*/.exec(trimmed)![0].replace(/[\s{]/g, '').length;
      const closes = /[)}\s]*$/.exec(trimmed)![0].replace(/[\s}]/g, '').length;
      for (let k = 0; k < opens; k++) subshells.push(cwd);
      // `V=$(cd x && pwd)`: a value computed in a subshell, not a command of this script.
      const assignsSubstitution = /^[A-Za-z_]\w*=["']?\$\(/.test(trimmed);
      // `{ ...; }` and `( ... )` group commands; `VAR=x cmd` sets the environment of one.
      const segment = assignsSubstitution ? '' : trimmed
        .replace(/^[({]+\s*|\s*[)}]+$/g, '')
        .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '');
      if (segment) {
        const cd = /^(?:cd|pushd)\s+(\S+)\s*$/.exec(segment);
        if (cd) cwd = joinRepoDir(cwd, cd[1]!);
        else if (/^(?:cd|pushd|popd)\b/.test(segment)) cwd = null;
        else out.push({ segment, cwd });
      }
      for (let k = 0; k < closes && subshells.length > 0; k++) cwd = subshells.pop()!;
    }
    // A subshell left open on this line: whatever it changed is not known after it.
    if (subshells.length > 0) cwd = null;
  }
  return out;
}

const ciRunsCache = new WeakMap<RepoContext, CiRun[]>();

/**
 * #399: every command the repository's workflows run, with the directory each runs
 * in (`working-directory`, job and workflow `defaults.run.working-directory`, and
 * `cd` earlier in the same script). Commands CI runs are ground truth for the
 * command checks: they pass on every push.
 */
export function ciRuns(context: RepoContext): CiRun[] {
  const cached = ciRunsCache.get(context);
  if (cached) return cached;
  const norm = (p: string) => p.replace(/\\/g, '/');
  const sources = new Map((context.workflows.sources ?? []).map((s) => [norm(s.filePath), s.content.split(/\r?\n/)]));
  const gates = gatingWorkflows(context.workflows);
  const runs: CiRun[] = [];
  for (const wc of context.workflows.commands) {
    const filePath = norm(wc.filePath);
    const lines = sources.get(filePath);
    const start = lines && lines[wc.line - 1] !== undefined ? stepWorkingDirectory(lines, wc.line - 1) : null;
    const gating = gates(filePath);
    for (const { segment, cwd } of runScriptSegments(wc.command, start)) {
      runs.push({ filePath, line: wc.line, segment, cwd, gating });
    }
  }
  ciRunsCache.set(context, runs);
  return runs;
}

// ── Toolchain setup steps (#471) ──────────────────────────────────────────────

/**
 * #471: one CI step that sets up a toolchain (`actions/setup-node`, `pnpm/action-setup`, a
 * job's `node:20` container), with what it asks for and where its job works. Read from
 * `workflows.sources` with the same line-oriented reading as {@link ciRuns}: block mappings,
 * block and flow lists and block scalars, enough for the keys read here; anything else is
 * not resolved, never guessed.
 */
export type CiSetupStep = {
  /** Repo-relative POSIX path of the workflow or composite action. */
  filePath: string;
  /** 1-based line of the step's list item, or of the job's `container:` key. */
  line: number;
  /** The action, lowercased (`actions/setup-node`), or `container` for a job image. */
  action: string;
  /** The tool it sets up; null for an action that installs whatever the pin files name (mise, asdf). */
  tool: ToolchainTool | null;
  /** Every literal version the step may set up: one, or a matrix's list. Empty when it names none. */
  values: string[];
  /**
   * The step names a version this cannot read: an expression (`steps.x.outputs.v`, `fromJSON`), a
   * matrix entry not found, or a name such as `lts/*`. What it sets up is unknown.
   */
  unresolved: boolean;
  /** Repo-relative pin files the step takes the version from (`node-version-file`, setup-python's default). */
  reads: string[];
  /** The step leaves the version to the pin that governs its job's directories (`astral-sh/setup-uv`). */
  readsGoverningPin: boolean;
  /**
   * Directories the job works in: `working-directory`, `cache-dependency-path` and `cd` in its
   * scripts; `['.']` when it names none.
   */
  dirs: string[];
};

type SetupAction = {
  tool: ToolchainTool | null;
  /** Inputs that carry the version, first wins. */
  inputs: string[];
  /** The input that names a file to read the version from. */
  fileInput?: string;
  /** Pin files read when neither input is set. */
  defaultReads?: string[];
  /** With no version input, the version comes from the pin governing the job's directories. */
  readsGoverningPin?: boolean;
};

/** Setup actions and the inputs that carry a toolchain version. Rust is not read: rustup lets `rust-toolchain.toml` override CI. */
const SETUP_ACTIONS: Readonly<Record<string, SetupAction>> = {
  'actions/setup-node': { tool: 'node', inputs: ['node-version'], fileInput: 'node-version-file' },
  'actions/setup-python': { tool: 'python', inputs: ['python-version'], fileInput: 'python-version-file', defaultReads: ['.python-version'] },
  'astral-sh/setup-uv': { tool: 'python', inputs: ['python-version'], readsGoverningPin: true },
  'actions/setup-go': { tool: 'go', inputs: ['go-version'], fileInput: 'go-version-file' },
  'oven-sh/setup-bun': { tool: 'bun', inputs: ['bun-version'], fileInput: 'bun-version-file' },
  'pnpm/action-setup': { tool: 'pnpm', inputs: ['version'], fileInput: 'package_json_file', defaultReads: ['package.json'] },
  'jdx/mise-action': { tool: null, inputs: [], defaultReads: ['mise.toml', '.mise.toml', '.tool-versions'] },
  'asdf-vm/actions/install': { tool: null, inputs: [], defaultReads: ['.tool-versions'] },
};

/** Job container images that carry a toolchain, by image name. */
const CONTAINER_TOOLS: Readonly<Record<string, ToolchainTool>> = { node: 'node', python: 'python', golang: 'go', 'oven/bun': 'bun' };

/** A plain or quoted YAML scalar, its trailing comment dropped. */
function yamlScalar(raw: string): string {
  const v = raw.trim();
  const q = v[0];
  if (q === '"' || q === "'") {
    const end = v.indexOf(q, 1);
    return end > 0 ? v.slice(1, end) : v.slice(1);
  }
  const comment = v.search(/(?:^|\s)#/);
  return (comment >= 0 ? v.slice(0, comment) : v).trim();
}

const BLOCK_SCALAR_RE = /^[|>][+-]?\d*\s*(?:#.*)?$/;

/** One `key: value` of a block mapping: a scalar (a block scalar's lines joined), a list, or a nested block at `at`. */
type YamlEntry = { at: number; col: number; scalar?: string; list?: string[] };

/** The items of a flow list `[a, "b", c]`, which may run over several lines from `lines[at]`. */
function flowList(lines: string[], at: number, first: string): string[] {
  let text = first.trim();
  for (let i = at + 1; !text.includes(']') && i < lines.length && i < at + 50; i++) text += ' ' + lines[i]!.trim();
  const close = text.indexOf(']');
  if (close < 0) return [];
  return text.slice(1, close).split(',').map(yamlScalar).filter((v) => v !== '');
}

/** The value of the key on `lines[at]`, whose key sits at column `col` and whose text after `:` is `rawValue`. */
function entryAt(lines: string[], at: number, col: number, rawValue: string): YamlEntry {
  const raw = rawValue.trim();
  if (raw === '' || raw.startsWith('#')) {
    // A nested block: a block list's items, when it is one.
    const end = blockEnd(lines, at, col);
    const list: string[] = [];
    let itemCol = -1;
    for (let i = at + 1; i < end; i++) {
      if (isBlankOrComment(lines[i]!)) continue;
      const m = /^(\s*)-\s+(.*)$/.exec(lines[i]!);
      if (itemCol === -1) itemCol = indentOf(lines[i]!);
      if (m && m[1]!.length === itemCol && !/^[\w.-]+\s*:(?:\s|$)/.test(m[2]!)) list.push(yamlScalar(m[2]!));
    }
    return list.length > 0 ? { at, col, list } : { at, col };
  }
  if (BLOCK_SCALAR_RE.test(raw)) {
    const end = blockEnd(lines, at, col);
    return { at, col, scalar: lines.slice(at + 1, end).map((l) => l.trim()).join('\n').trim() };
  }
  if (raw.startsWith('[')) return { at, col, list: flowList(lines, at, raw) };
  if (raw.startsWith('{') && !raw.startsWith('{{')) return { at, col };
  return { at, col, scalar: yamlScalar(raw) };
}

/** The entries of the block mapping under `lines[at]` (its key at column `col`), or of a flow mapping on that line. */
function mappingUnder(lines: string[], at: number, col: number): Map<string, YamlEntry> {
  const out = new Map<string, YamlEntry>();
  const header = lines[at]!.slice(col);
  const flow = /:\s*\{(.*)\}\s*(?:#.*)?$/.exec(header);
  if (flow) {
    for (const part of flow[1]!.split(',')) {
      const kv = /^\s*(?:"([^"]+)"|'([^']+)'|([\w.-]+))\s*:\s*(.*)$/.exec(part);
      if (kv) out.set(kv[1] ?? kv[2] ?? kv[3]!, { at, col, scalar: yamlScalar(kv[4]!) });
    }
    return out;
  }
  const end = blockEnd(lines, at, col);
  let childCol = -1;
  for (let i = at + 1; i < end; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line)) continue;
    if (childCol === -1) childCol = indentOf(line);
    if (indentOf(line) !== childCol) continue;
    const m = /^\s*(?:"([^"]+)"|'([^']+)'|([\w.-]+))\s*:(?:\s+(.*))?$/.exec(line);
    if (m) out.set(m[1] ?? m[2] ?? m[3]!, entryAt(lines, i, childCol, m[4] ?? ''));
  }
  return out;
}

/** The value of `key` among the keys at column `col` of `lines[from..to)`, as an entry. */
function entryOf(lines: string[], from: number, to: number, col: number, key: string): YamlEntry | undefined {
  const found = keyAt(lines, from, to, col, key);
  if (!found) return undefined;
  const after = lines[found.at]!.slice(lines[found.at]!.indexOf(key) + key.length).replace(/^\s*:/, '');
  return entryAt(lines, found.at, col, after);
}

/** The list items under `lines[at]` (a `steps:` or `include:` key), each with its span and key column. */
function listItems(lines: string[], at: number): Array<{ start: number; end: number; col: number }> {
  const keyIndent = indentOf(lines[at]!);
  const items: Array<{ start: number; end: number; col: number }> = [];
  let itemIndent = -1;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line)) continue;
    const indent = indentOf(line);
    const dash = /^\s*-(?:\s|$)/.test(line);
    if (itemIndent === -1) {
      if (!dash || indent < keyIndent) break;
      itemIndent = indent;
    }
    if (indent < itemIndent || (indent === itemIndent && !dash)) break;
    if (indent !== itemIndent) continue;
    const end = blockEnd(lines, i, itemIndent);
    let col = /^\s*-\s*/.exec(line)![0].length;
    if (line.trim() === '-') {
      const next = lines.slice(i + 1, end).find((l) => !isBlankOrComment(l));
      if (!next) continue;
      col = indentOf(next);
    }
    items.push({ start: i, end, col });
    i = end - 1;
  }
  return items;
}

/** What `${{ matrix.x }}`, `${{ env.X }}` and `${{ inputs.x }}` can resolve to in one job. */
type VersionScope = {
  /** The job's matrix keys, or 'unresolved' when the matrix is an expression. */
  matrix: Map<string, YamlEntry> | 'unresolved' | undefined;
  include: Array<Map<string, string>>;
  /** Step, job and workflow `env`, nearest first. */
  envs: Array<Map<string, YamlEntry> | undefined>;
  inputs: Map<string, string>;
};

const literal = (v: string): boolean => v !== '' && !v.includes('${{');

/** The versions a version input asks for. */
function resolveVersions(entry: YamlEntry, scope: VersionScope): { values: string[]; unresolved: boolean } {
  if (entry.list) {
    const values = entry.list.filter(literal);
    return { values, unresolved: values.length < entry.list.length };
  }
  const s = entry.scalar ?? '';
  if (s === '') return { values: [], unresolved: false };
  if (literal(s)) return { values: [s], unresolved: false };
  const expr = /^\$\{\{\s*(matrix|env|inputs)\.([\w-]+)\s*\}\}$/.exec(s);
  if (!expr) return { values: [], unresolved: true };
  const [, ns, key] = expr;
  if (ns === 'matrix' && scope.matrix !== undefined && scope.matrix !== 'unresolved') {
    const values: string[] = [];
    let unresolved = false;
    const direct = scope.matrix.get(key!);
    for (const v of direct?.list ?? (direct?.scalar !== undefined ? [direct.scalar] : [])) {
      if (literal(v)) values.push(v);
      else unresolved = true;
    }
    for (const inc of scope.include) {
      const v = inc.get(key!);
      if (v !== undefined && literal(v)) values.push(v);
      else if (v !== undefined) unresolved = true;
    }
    return values.length > 0 ? { values, unresolved } : { values: [], unresolved: true };
  }
  if (ns === 'env') {
    for (const env of scope.envs) {
      const v = env?.get(key!)?.scalar;
      if (v !== undefined) return literal(v) ? { values: [v], unresolved: false } : { values: [], unresolved: true };
    }
  }
  if (ns === 'inputs') {
    const v = scope.inputs.get(key!);
    if (v !== undefined && literal(v)) return { values: [v], unresolved: false };
  }
  return { values: [], unresolved: true };
}

/** The `default` of every input under an `inputs:` key (a composite action's, a reusable workflow's). */
function inputDefaults(lines: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*inputs\s*:\s*(?:#.*)?$/.test(lines[i]!)) continue;
    for (const [name, entry] of mappingUnder(lines, i, indentOf(lines[i]!))) {
      const d = mappingUnder(lines, entry.at, entry.col).get('default')?.scalar;
      if (d !== undefined && !out.has(name)) out.set(name, d);
    }
  }
  return out;
}

/** Repo-relative directories a `with:` path input names: each line of it, with no glob or expression. */
function dirsOfPaths(value: string | undefined): string[] {
  if (value === undefined) return [];
  const out: string[] = [];
  for (const p of value.split('\n').map((x) => x.trim())) {
    if (!p || /[*?{}$]/.test(p)) continue;
    const d = joinRepoDir('.', path.posix.dirname(p.replace(/\\/g, '/')));
    if (d) out.push(d);
  }
  return out;
}

/** Every toolchain setup step of one workflow or composite action. */
function setupStepsOf(filePath: string, content: string): CiSetupStep[] {
  const lines = content.split(/\r?\n/);
  const inputs = inputDefaults(lines);
  const topEnv = entryOf(lines, 0, lines.length, 0, 'env');
  const workflowEnv = topEnv ? mappingUnder(lines, topEnv.at, 0) : undefined;
  const topDefault = defaultsWorkingDirectory(lines, 0, lines.length, 0);

  // Jobs: a workflow's `jobs.<id>`, or a composite action's `runs` as one job.
  const jobs: Array<{ at: number; end: number; keyCol: number }> = [];
  const runs = keyAt(lines, 0, lines.length, 0, 'runs');
  if (runs) {
    const end = blockEnd(lines, runs.at, 0);
    const first = lines.slice(runs.at + 1, end).find((l) => !isBlankOrComment(l));
    if (first) jobs.push({ at: runs.at, end, keyCol: indentOf(first) });
  }
  const jobsKey = keyAt(lines, 0, lines.length, 0, 'jobs');
  if (jobsKey) {
    for (const entry of mappingUnder(lines, jobsKey.at, 0).values()) {
      const end = blockEnd(lines, entry.at, entry.col);
      const first = lines.slice(entry.at + 1, end).find((l) => !isBlankOrComment(l));
      if (first) jobs.push({ at: entry.at, end, keyCol: indentOf(first) });
    }
  }

  const out: CiSetupStep[] = [];
  for (const job of jobs) {
    const { at, end, keyCol } = job;
    const jobEnvEntry = entryOf(lines, at + 1, end, keyCol, 'env');
    const jobEnv = jobEnvEntry ? mappingUnder(lines, jobEnvEntry.at, keyCol) : undefined;
    let matrix: VersionScope['matrix'];
    const include: Array<Map<string, string>> = [];
    const strategy = entryOf(lines, at + 1, end, keyCol, 'strategy');
    const matrixEntry = strategy ? mappingUnder(lines, strategy.at, keyCol).get('matrix') : undefined;
    if (matrixEntry?.scalar !== undefined) matrix = 'unresolved';
    else if (matrixEntry) {
      matrix = mappingUnder(lines, matrixEntry.at, matrixEntry.col);
      const inc = matrix.get('include');
      if (inc) {
        for (const item of listItems(lines, inc.at)) {
          const map = new Map<string, string>();
          for (let i = item.start; i < item.end; i++) {
            const m = /^(\s*)(?:-\s+)?([\w.-]+)\s*:\s*(.*)$/.exec(lines[i]!);
            if (m && lines[i]!.indexOf(m[2]!) === item.col) map.set(m[2]!, yamlScalar(m[3]!));
          }
          include.push(map);
        }
      }
    }

    // The directories the job works in.
    const jobDefault = defaultsWorkingDirectory(lines, at + 1, end, keyCol) ?? topDefault;
    const start = jobDefault ? joinRepoDir('.', jobDefault) : '.';
    const dirs = new Set<string>();
    if (start && start !== '.') dirs.add(start);
    const stepsKey = keyAt(lines, at + 1, end, keyCol, 'steps');
    const items = stepsKey ? listItems(lines, stepsKey.at) : [];
    for (const item of items) {
      const wd = keyAt(lines, item.start, item.end, item.col, 'working-directory')?.value;
      const stepStart = wd ? joinRepoDir('.', yamlScalar(wd)) : start;
      if (stepStart && stepStart !== '.') dirs.add(stepStart);
      const withEntry = entryOf(lines, item.start, item.end, item.col, 'with');
      const cachePath = withEntry ? mappingUnder(lines, withEntry.at, item.col).get('cache-dependency-path') : undefined;
      for (const d of [...dirsOfPaths(cachePath?.scalar), ...(cachePath?.list ?? []).flatMap((p) => dirsOfPaths(p))]) {
        if (d !== '.') dirs.add(d);
      }
      const run = entryOf(lines, item.start, item.end, item.col, 'run')?.scalar;
      if (run) for (const { cwd } of runScriptSegments(run, stepStart)) if (cwd && cwd !== '.') dirs.add(cwd);
    }
    const jobDirs = dirs.size > 0 ? [...dirs].sort() : ['.'];
    const scopeBase = { matrix, include, inputs };

    const container = entryOf(lines, at + 1, end, keyCol, 'container');
    const image = container?.scalar ?? (container ? mappingUnder(lines, container.at, keyCol).get('image')?.scalar : undefined);
    if (container && image !== undefined) {
      const m = /^(?:docker\.io\/)?(?:library\/)?(node|python|golang|oven\/bun):(\S+)$/.exec(image);
      if (m) {
        const tag = /^v?\d+(?:\.\d+)*/.exec(m[2]!)?.[0];
        out.push({
          filePath, line: container.at + 1, action: 'container', tool: CONTAINER_TOOLS[m[1]!]!,
          values: tag ? [tag] : [], unresolved: !tag, reads: [], readsGoverningPin: false, dirs: jobDirs,
        });
      }
    }

    for (const item of items) {
      const uses = keyAt(lines, item.start, item.end, item.col, 'uses')?.value;
      if (!uses) continue;
      const name = yamlScalar(uses).split('@')[0]!.toLowerCase();
      const spec = SETUP_ACTIONS[name];
      if (!spec) continue;
      const withEntry = entryOf(lines, item.start, item.end, item.col, 'with');
      const w = withEntry ? mappingUnder(lines, withEntry.at, item.col) : new Map<string, YamlEntry>();
      const stepEnvEntry = entryOf(lines, item.start, item.end, item.col, 'env');
      const stepEnv = stepEnvEntry ? mappingUnder(lines, stepEnvEntry.at, item.col) : undefined;
      const scope: VersionScope = { ...scopeBase, envs: [stepEnv, jobEnv, workflowEnv] };
      const step: CiSetupStep = {
        filePath, line: item.start + 1, action: name, tool: spec.tool,
        values: [], unresolved: false, reads: [], readsGoverningPin: false, dirs: jobDirs,
      };
      const input = spec.inputs.map((k) => w.get(k)).find((e) => e !== undefined && (e.list !== undefined || (e.scalar ?? '') !== ''));
      const fileValue = spec.fileInput ? w.get(spec.fileInput)?.scalar : undefined;
      if (input) {
        Object.assign(step, resolveVersions(input, scope));
      } else if (fileValue) {
        const file = literal(fileValue) ? joinRepoDir('.', fileValue) : null;
        if (file) step.reads = [file];
        else step.unresolved = true;
      } else if (spec.defaultReads) {
        const base = name === 'jdx/mise-action' ? w.get('working_directory')?.scalar : undefined;
        const dir = base === undefined ? '.' : literal(base) ? joinRepoDir('.', base) : null;
        if (dir === null) step.unresolved = true;
        else step.reads = spec.defaultReads.map((f) => (dir === '.' ? f : `${dir}/${f}`));
      } else if (spec.readsGoverningPin) {
        step.readsGoverningPin = true;
      }
      out.push(step);
    }
  }
  return out;
}

const setupStepsCache = new WeakMap<RepoContext, CiSetupStep[]>();

/** #471: every toolchain setup step in the repository's workflows and composite actions. */
export function ciSetupSteps(context: RepoContext): CiSetupStep[] {
  const cached = setupStepsCache.get(context);
  if (cached) return cached;
  const steps = (context.workflows.sources ?? []).flatMap((s) => setupStepsOf(s.filePath.replace(/\\/g, '/'), s.content));
  setupStepsCache.set(context, steps);
  return steps;
}

// ── Check 1: CI runs a task that instructions do not mention ──────────────────

/**
 * Flags tasks that CI enforces (lint, typecheck, test, build) but that no
 * instruction file directs the agent to run.
 *
 * Only emits findings when at least one workflow file exists.
 */
function checkMissingCiTasks(context: RepoContext): PromptCiIssue[] {
  const { workflows, files } = context;
  if (workflows.files.length === 0) return [];

  // Collect tasks from ALL CI commands, handling && and multi-line blocks.
  // #372: a task counts only when a gating workflow runs it, but the evidence still lists every
  // workflow step that runs it, so a finding that stays keeps its baseline fingerprint.
  const ciTasks = new Map<CommonTask, WorkflowCommand[]>();
  const gatedTasks = new Set<CommonTask>();
  const gates = gatingWorkflows(workflows);
  for (const wc of workflows.commands) {
    for (const task of identifyTasksInCommand(wc.command)) {
      if (!ciTasks.has(task)) ciTasks.set(task, []);
      ciTasks.get(task)!.push(wc);
      if (gates(wc.filePath)) gatedTasks.add(task);
    }
  }

  const issues: PromptCiIssue[] = [];
  for (const [task, wcs] of ciTasks.entries()) {
    if (!gatedTasks.has(task)) continue;
    if (isTaskInstructed(task, files)) continue;

    const sourceFiles = [...new Set(wcs.map((wc) => wc.filePath))];
    issues.push({
      id: issueId(`missing-ci-task:${task}`),
      severity: 'warning',
      category: 'missing_context',
      title: `CI runs \`${task}\` but no instruction file appears to include it`,
      summary:
        `The GitHub workflow${sourceFiles.length > 1 ? 's' : ''} (${sourceFiles.join(', ')}) ` +
        `run \`${task}\`, but no instruction file appears to direct the agent to run this step ` +
        `locally. Agents that follow only the instruction files may skip \`${task}\` and miss ` +
        `failures before declaring work complete.`,
      filePaths: files.map((f) => f.path),
      locations: wcs.map((wc) => ({ filePath: wc.filePath, startLine: wc.line })),
      evidence: wcs.map((wc) => `CI command: \`${wc.command}\` in ${wc.filePath} (line ${wc.line})`),
      recommendation:
        `Consider adding \`${task}\` to the verification loop in the relevant instruction ` +
        `file (e.g., AGENTS.md or CLAUDE.md) so agents run the same checks as CI.`,
      confidence: 0.8,
    });
  }

  return issues;
}

// ── Check 2: CI uses a different package manager than instructions ─────────────

/**
 * Flags when instruction files direct the agent to use a different package
 * manager than the one CI workflows actually use.
 *
 * Only emits findings when at least one workflow file exists and CI commands
 * mention a package manager.
 */
function checkCiPackageManagerMismatch(context: RepoContext): PromptCiIssue[] {
  const { workflows, files, packageJson } = context;
  if (workflows.files.length === 0) return [];
  // pcic-1ik0.5: when package.json or a lockfile names the package manager,
  // the manifest check (manifest-consistency.ts) already reports every file
  // that uses another one, and says when CI agrees with the manifest. Firing
  // here too reported one mismatch twice. This check covers only the repos
  // where CI is the sole evidence of the package manager.
  if (packageJson.packageManagerName !== 'unknown') return [];

  const ciPms = collectCiPackageManagers(workflows.commands);
  if (ciPms.size === 0) return [];

  // Determine the project's preferred PM: package.json field > lockfile > CI
  const preferredPm =
    packageJson.packageManagerName !== 'unknown'
      ? packageJson.packageManagerName
      : Array.from(ciPms)[0]!;

  if (!ciPms.has(preferredPm)) return [];

  const issues: PromptCiIssue[] = [];
  for (const file of files) {
    for (const pm of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
      if (pm === preferredPm) continue;

      // Only match positive command usage (not negation lines)
      const re = new RegExp(`\\b${pm}\\s+(?:install|add|run|exec|dlx|i)\\b`, 'gi');
      let match: RegExpExecArray | null;
      let positiveHit = false;
      while ((match = re.exec(file.content)) !== null) {
        const lineStart = file.content.lastIndexOf('\n', match.index - 1) + 1;
        const lineEnd = file.content.indexOf('\n', match.index);
        const line = file.content.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
        const isNegation = /\b(?:do\s+not|don'?t|avoid|never|not\s+use|refrain)\b/i.test(line);
        if (!isNegation) { positiveHit = true; break; }
      }
      if (!positiveHit) continue;

      issues.push({
        id: issueId(`pm-mismatch-ci:${fileIdPath(file)}:${pm}`),
        severity: 'warning',
        category: 'conflict',
        title: `Possible package manager mismatch: instructions use \`${pm}\` but CI uses \`${preferredPm}\``,
        summary:
          `The instruction file appears to direct the agent to use \`${pm}\`, but the CI ` +
          `workflows use \`${preferredPm}\`. This may lead to lockfile conflicts or unexpected ` +
          `installation behaviour. Consider reviewing whether the instructions match the CI setup.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path }],
        evidence: [
          `CI workflows use: ${Array.from(ciPms).join(', ')}`,
          `Instruction file appears to use \`${pm}\``,
        ],
        recommendation:
          `Update the instruction file to use \`${preferredPm}\` commands to align with CI.`,
        confidence: 0.85,
      });
    }
  }

  return issues;
}

// ── Check 3: Instructions reference a script absent from CI and manifest ────────

/** `pnpm <script>` / `npm run <script>` at the start of one extracted command: the pm and the script, or null. */
function packageScriptOf(command: string): { pm: string; script: string } | null {
  const match = /^(pnpm|npm|yarn|bun)\s+(?:run\s+)?([a-z0-9][a-z0-9:_-]*)(?=\s|$)/i.exec(command.trim());
  if (!match) return null;
  const script = match[2]!.toLowerCase();
  if (STANDARD_SUBCOMMANDS.has(script) || ENGLISH_FILLER_WORDS.has(script)) return null;
  return { pm: match[1]!.toLowerCase(), script };
}

/**
 * Flags when an instruction file tells the agent to run a named package script
 * that no package.json in the repository defines and no CI workflow runs. These
 * commands would fail wherever they are run.
 *
 * Only applied when at least one workflow file exists (otherwise the CI-absent
 * half of the signal is meaningless), and only in a repository with no root
 * package.json: with one, manifest-consistency and command-validity judge the
 * script against the manifest the command actually runs in.
 *
 * #411: commands are read the way command-validity reads them (code spans,
 * shell fences, "run <pm> <script>" prose), so a noun after a package manager
 * in prose ("pnpm commands", "an npm monorepo") is not a script. Whether a
 * script exists is answered by the repository map: a script any package.json in
 * the repository defines is not missing (a nested `ui/package.json` is where a
 * repository without a root manifest keeps it; command-validity says when the
 * text does not name that directory). When the map did not see the whole tree,
 * nothing is reported.
 */
function checkOrphanedInstructionScripts(context: RepoContext): PromptCiIssue[] {
  const { workflows, files, manifests } = context;
  if (workflows.files.length === 0) return [];
  // CI3: with a root package.json, the manifest checks own this finding.
  if (manifests.packageJson) return [];

  const map = repoMapOf(treeFor(context));
  // A manifest the walk could not read, or never saw, may define any script.
  if (map.incomplete || map.foreign || map.unfetched.length > 0) return [];
  const definedAnywhere = new Set<string>();
  for (const scripts of npmScripts(map).values()) for (const name of Object.keys(scripts)) definedAnywhere.add(name.toLowerCase());

  // Collect all script names CI actually runs
  const ciScriptNames = new Set<string>();
  for (const wc of workflows.commands) {
    for (const segment of splitCommand(wc.command)) {
      const name = extractScriptName(segment);
      if (name) ciScriptNames.add(name);
    }
  }

  const reported = new Set<string>();
  const issues: PromptCiIssue[] = [];

  for (const file of files) {
    for (const cmd of extractCommands(file.content)) {
      // A `cd` this cannot follow, or into a directory: the script is that directory's, judged by command-validity.
      if (cmd.cwd === null || (cmd.cwd !== undefined && cmd.cwd !== '.')) continue;
      const found = packageScriptOf(cmd.text);
      if (!found) continue;
      const scriptName = found.script;
      if (definedAnywhere.has(scriptName) || ciScriptNames.has(scriptName)) continue;

      const dedupeKey = `${file.path}:${scriptName}`;
      if (reported.has(dedupeKey)) continue;
      reported.add(dedupeKey);

      issues.push({
        id: issueId(`orphan-script:${fileIdPath(file)}:${scriptName}`),
        severity: 'warning',
        category: 'stale_instruction',
        title: `Possible reference to missing script: \`${scriptName}\` (not in CI or package.json)`,
        summary:
          `The instruction file appears to tell the agent to run \`${scriptName}\`, but no package.json in the ` +
          `repository defines this script and no CI workflow runs it. ` +
          `This command may fail if executed. Consider reviewing whether the script name is current.`,
        filePaths: [file.path],
        locations: [{ filePath: file.path, startLine: cmd.line }],
        evidence: [
          `Found reference to \`${scriptName}\` in ${file.path} (line ${cmd.line})`,
          `Script not found in any package.json scripts`,
          `Script not found in .github/workflows/*.yml`,
        ],
        recommendation:
          `Verify the script name. If it was renamed, update the instruction file. ` +
          `If it is a new script, add it to package.json.`,
        confidence: 0.8,
      });
    }
  }

  return issues;
}

// ── Public detector ───────────────────────────────────────────────────────────

/**
 * Entry point for the CI and Workflow Alignment detector.
 *
 * Returns an empty array when no workflow files exist so the detector never
 * creates noise in repos without GitHub Actions.
 */
export function detectCiAlignment(context: RepoContext): PromptCiIssue[] {
  if (context.workflows.files.length === 0) return [];

  return [
    ...checkMissingCiTasks(context),
    ...checkCiPackageManagerMismatch(context),
    ...checkOrphanedInstructionScripts(context),
  ];
}
