import * as crypto from 'node:crypto';
import * as path from 'node:path';
import type { RepoContext, WorkflowCommand } from './repo-context.js';
import { extractWorkflowCommands } from './repo-context.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import { fileIdPath } from './finding-id.js';
import { lineStableFingerprints } from './baseline.js';
import { extractCommands } from './command-validity.js';
import { npmScripts, repoMapOf } from './repo-map.js';
import { treeFor } from './repo-tree.js';
import { scanFencedLines } from './markdown-fences.js';
import { htmlCommentLines } from './sample-text.js';
import { UNSCORED_TAG } from './health-score.js';
import { CI_SERVICE_SYNONYMS_TABLE, compileTablePattern } from './data-tables.js';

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
      // #504: the evidence states each CI command's line. Identity is the task and the CI
      // commands that run it (one finding per task), not their lines and not which
      // instruction files were searched.
      ...lineStableFingerprints()('ci-align-missing-task', sourceFiles, [task, ...wcs.map((wc) => `${wc.filePath}: ${wc.command}`)]),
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
        // #504: one finding per file and script name (`reported` above); the line is not its identity.
        ...lineStableFingerprints()('ci-align-orphan-script', [fileIdPath(file)], [scriptName]),
        recommendation:
          `Verify the script name. If it was renamed, update the instruction file. ` +
          `If it is a new script, add it to package.json.`,
        confidence: 0.8,
      });
    }
  }

  return issues;
}

// ── Check 4: a CI test job needs a service the instructions never mention (#472) ──

/**
 * Flags of `uv run`, `pnpm` and the like that take a value, so the word after
 * them is not the command they wrap. Any other flag stands alone.
 */
const WRAPPER_VALUE_FLAGS = new Set([
  '--project', '--with', '--env-file', '--python', '-p', '--group', '--extra', '--package', '--directory',
  '--filter', '-F', '-C', '--dir', '--prefix', '-w', '--workspace', '--cwd', '--only-group', '--index',
]);

/** The words after a wrapper's leading flags (and shell-expanded words, which can only hold more flags). */
function afterFlags(rest: string): string {
  const words = rest.split(/\s+/).filter(Boolean);
  let k = 0;
  while (k < words.length && (words[k]!.startsWith('-') || /^"?\$/.test(words[k]!))) {
    k += WRAPPER_VALUE_FLAGS.has(words[k]!) ? 2 : 1;
  }
  return words.slice(k).join(' ');
}

/** A make or just target named for tests (`test`, `integration-test`, `e2e`), not a helper around them. */
function isTestTargetName(target: string): boolean {
  const words = target.toLowerCase().split(/[-_.:]+/);
  if (!words.some((w) => w === 'test' || w === 'tests' || w === 'e2e' || w === 'pytest')) return false;
  const HELPER = ['generate', 'summary', 'report', 'build', 'clean', 'install', 'deps', 'tools', 'list', 'setup', 'prepare', 'compile', 'lint', 'pre', 'image', 'docker', 'fixtures', 'snapshot'];
  return !words.some((w) => HELPER.includes(w));
}

/** Package-manager subcommands that are not scripts. */
const PM_NON_SCRIPTS = new Set([
  'install', 'i', 'ci', 'add', 'exec', 'dlx', 'publish', 'pack', 'version', 'config', 'cache', 'store',
  'audit', 'outdated', 'link', 'x', 'create', 'init',
]);

/**
 * The test key of one shell command: the test runner or test target it runs, the
 * same for two commands that run the same suite the same way (`pytest`,
 * `cargo test`, `go test`, `tox`, `make integration-test`, `npm-script:test`,
 * `script:scripts/test.sh`), or null when it runs no tests. It generalises
 * {@link identifyTaskInSegment}'s test runners beyond JavaScript, and leaves that
 * function as it is, so the other checks keep their reading.
 *
 * The key ignores every argument (#435: a placeholder in an argument can never
 * change it) and the wrapper (`uv run`, `poetry run`, `python -m`, `npx`,
 * `pnpm exec`), so `uv run pytest -x` in CI and `pytest tests/` in AGENTS.md share
 * `pytest`. `scripts` are the root package.json scripts: a script whose name is
 * not test-like counts when its body runs tests.
 */
export function testKeyOfCommand(command: string, scripts: Record<string, string> = {}, depth = 0): string | null {
  const key = testKeyOnce(command, scripts, depth);
  if (key) return key;
  // A wrapper script that runs the real command: `./develop/monitor_test.sh make integration-test`.
  const wrapped = /^(?:\.{0,2}\/)?[\w./-]+\.(?:sh|py|bash)\s+(.+)$/.exec(command.trim());
  return wrapped ? testKeyOnce(wrapped[1]!, scripts, depth) : null;
}

function testKeyOnce(command: string, scripts: Record<string, string>, depth: number): string | null {
  let c = command
    .trim()
    .replace(/^(?:sudo\s+|env\s+(?:\S+=\S+\s+)+|(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+)/, '')
    .trim()
    .replace(/^(?:exec|time|timeout\s+\S+|xvfb-run(?:\s+-a)?|dbus-run-session(?:\s+--)?)\s+/, '');
  const runner = /^(?:uv|poetry|pdm|rye|pipenv|hatch)\s+run\s+(.*)$/.exec(c);
  if (runner) c = afterFlags(runner[1]!);
  c = c
    .replace(/^(?:npx|pnpx|bunx|pnpm\s+exec|pnpm\s+dlx|yarn\s+dlx|npm\s+exec)\s+(?:--\s+)?/, '')
    .replace(/^python[\d.]*\s+-m\s+/, '');
  const END = '(?![\\w.-])';
  let m: RegExpExecArray | null;
  if (new RegExp(`^(?:pytest|py\\.test)${END}`).test(c)) return 'pytest';
  if ((m = /^cargo\s+(?:\+\S+\s+)?(?:--\S+\s+)*(test|nextest|insta\s+test)(?![\w.-])/.exec(c))) return `cargo ${m[1]!.replace(/\s+/g, ' ')}`;
  if (new RegExp(`^go\\s+test${END}`).test(c)) return 'go test';
  if (new RegExp(`^gotestsum${END}`).test(c)) return 'gotestsum';
  if (new RegExp(`^tox${END}`).test(c)) {
    // A lint, docs or type-check environment, or a listing, runs no tests.
    return /\s-e\s*\S*(?:lint|docs|mypy|type|format|style|fmt|generate|pre-commit|build|release)/.test(c) || /\s-l\b|\s--list/.test(c) ? null : 'tox';
  }
  if (new RegExp(`^nox${END}`).test(c)) return /\s-s\s*\S*(?:lint|docs|mypy|type|format)/.test(c) ? null : 'nox';
  if ((m = /^(hatch|bun|deno|dotnet)\s+test(?![\w.-])/.exec(c))) return `${m[1]} test`;
  if ((m = new RegExp(`^(vitest|jest|mocha|ava|playwright\\s+test|ctest|phpunit|rspec)${END}`).exec(c))) return m[1]!.replace(/\s+/g, ' ');
  if (/^(?:\.\/)?gradlew?\s+(?:.*\s)?test(?:\s|$)/.test(c)) return 'gradle test';
  // Package scripts: `pnpm test`, `npm run test:unit`, `yarn workspace x test`, `pnpm -F x test`.
  if ((m = /^(?:pnpm|npm|yarn|bun)\s+(.*)$/.exec(c))) {
    const rest = afterFlags(
      afterFlags(afterFlags(m[1]!).replace(/^(?:workspace\s+\S+|workspaces\s+foreach(?:\s+-\S+)*|-r|--recursive)\s+/, '')).replace(/^run(?:-script)?\s+/, ''),
    );
    if (/^(?:turbo|nx)\s/.test(rest)) return testKeyOnce(rest, scripts, depth);
    const script = /^([\w:.-]+)/.exec(rest)?.[1];
    if (!script || PM_NON_SCRIPTS.has(script)) return null;
    if (/^test(?:$|[:_-])|(?:^|:)test$|^e2e(?:$|[:-])|(?:^|:)e2e$/.test(script)) return `npm-script:${script}`;
    const body = Object.hasOwn(scripts, script) ? scripts[script] : undefined;
    if (typeof body === 'string' && depth < 3 && runScriptSegments(body, '.').some((s) => testKeyOfCommand(s.segment, scripts, depth + 1))) {
      return `npm-script:${script}`;
    }
    return null;
  }
  if ((m = /^(?:turbo|nx)\s+(?:run\s+|run-many\s+(?:-t|--target)[= ])?([\w:.-]*test[\w:.-]*)/.exec(c))) return `npm-script:${m[1]}`;
  // Make and just targets are read by name only: their recipes wait on #438.
  if ((m = /^(make|just)\s+(?:-[\w-]+(?:\s+(?!-)\S+)?\s+)*([\w.-]+)/.exec(c))) return isTestTargetName(m[2]!) ? `${m[1]} ${m[2]}` : null;
  // A repository script named for tests: `./scripts/test`, `scripts/runtox.sh`, `./test.sh`.
  if ((m = /^(?:bash\s+|sh\s+)?((?:\.{0,2}\/)?(?:[\w.-]+\/)*([\w.-]+))(?:\s|$)/.exec(c)) && (m[1]!.includes('/') || /\.sh$/.test(m[2]!))) {
    const base = m[2]!.replace(/\.(?:sh|bash|py)$/, '');
    if (/^(?:run)?(?:tests?|tox|unit[-_]?tests?|ci[-_]tests?|run[-_]tests?)$/.test(base)) return `script:${m[1]!.replace(/^\.\//, '')}`;
  }
  return null;
}

/** What a job runs before its tests that the tests may need. */
type ServiceNeed = {
  /** `services:` entry, a `container:` image, or a `docker compose up|run|start` step. */
  source: 'services' | 'container' | 'compose';
  /** How the finding names it: the service key, the container image, or `docker compose`. */
  label: string;
  /** The words an instruction file may use for it. */
  terms: string[];
  filePath: string;
  line: number;
};

/**
 * A job `container:` that only supplies a language toolchain or a base OS is where
 * the job runs, not a service its tests need. Images seen on train (#364).
 */
const TOOLCHAIN_IMAGE = /^(?:[\w.-]+\/)*(?:python|node|rust|golang|go|ubuntu|debian|alpine|fedora|centos|buildpack-deps|openjdk|eclipse-temurin|gradle|maven|ruby|php|dotnet\/sdk|sdk|swift|denoland\/deno|oven\/bun|ghcr\.io\/astral-sh\/uv|quay\.io\/pypa\/manylinux[\w_]*|rockylinux|archlinux|amazonlinux|pyston)(?::|@|$)/i;

/** Synonyms for a service, read from its key and image (`postgres:18-alpine` gives postgres, postgresql, psql, ...). */
const SERVICE_SYNONYMS: ReadonlyArray<readonly [RegExp, readonly string[]]> = CI_SERVICE_SYNONYMS_TABLE.entries.map(
  (entry) => [compileTablePattern(entry), entry.terms] as const,
);

/**
 * Any of these in an instruction file says the tests run against Docker. The bare
 * word "container" does not count ("IoC container"), and neither does "database".
 */
const DOCKER_TERMS = ['docker', 'docker compose', 'docker-compose', 'podman', 'testcontainers', 'devcontainer'];

/** A service key generic enough to say nothing about what to start. */
const GENERIC_SERVICE_NAME = /^(?:db|database|service|server|app|main|test|tests|docker|container)$/i;

function serviceTerms(name: string | undefined, image: string): string[] {
  const id = `${name ?? ''} ${image}`.toLowerCase();
  const terms = new Set<string>();
  for (const [re, synonyms] of SERVICE_SYNONYMS) if (re.test(id)) for (const s of synonyms) terms.add(s);
  if (name && name.length >= 4 && !GENERIC_SERVICE_NAME.test(name)) terms.add(name.toLowerCase());
  return [...terms].sort();
}

const COMPOSE_START = /\bdocker[\s-]compose\b.*\b(?:up|run|start)\b/;

const unquote = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, '$2').trim();

/** The first non-blank, non-comment line in `lines[from..to)`, or -1. */
function firstChildAt(lines: string[], from: number, to: number): number {
  for (let i = from; i < to; i++) if (!isBlankOrComment(lines[i]!)) return i;
  return -1;
}

/** One job of a workflow, as far as the service check needs it. Lines are 0-based, `end` exclusive. */
type WorkflowJob = {
  start: number;
  end: number;
  services: Array<{ name: string; image: string; line: number }>;
  container?: { image: string; line: number };
  /** Local composite actions (`uses: ./path`) its steps call, with the line of the key. */
  localActions: Array<{ path: string; line: number }>;
};

/**
 * The jobs under a workflow's top-level `jobs:`, read line by line like the rest of
 * this file: each job's `services:` (the key of each entry and its `image:`), its
 * `container:` (inline or `image:`), and the local composite actions its steps use.
 * A flow mapping (`services: { ... }`) is not read.
 */
function workflowJobs(content: string): WorkflowJob[] {
  const lines = content.split(/\r?\n/);
  const jobsAt = lines.findIndex((l) => /^jobs\s*:\s*(?:#.*)?$/.test(l));
  if (jobsAt === -1) return [];
  const jobsEnd = blockEnd(lines, jobsAt, 0);
  const firstJob = firstChildAt(lines, jobsAt + 1, jobsEnd);
  if (firstJob === -1) return [];
  const jobIndent = indentOf(lines[firstJob]!);
  const jobs: WorkflowJob[] = [];
  for (let i = firstJob; i < jobsEnd; i++) {
    const line = lines[i]!;
    if (isBlankOrComment(line) || indentOf(line) !== jobIndent || !/^\s*['"]?[\w.-]+['"]?\s*:/.test(line)) continue;
    const end = blockEnd(lines, i, jobIndent);
    const keyLine = firstChildAt(lines, i + 1, end);
    const job: WorkflowJob = { start: i, end, services: [], localActions: [] };
    if (keyLine !== -1) {
      const keyIndent = indentOf(lines[keyLine]!);
      const services = keyAt(lines, i + 1, end, keyIndent, 'services');
      if (services && services.value === '') {
        const sEnd = blockEnd(lines, services.at, keyIndent);
        const first = firstChildAt(lines, services.at + 1, sEnd);
        const nameIndent = first === -1 ? -1 : indentOf(lines[first]!);
        for (let s = services.at + 1; s < sEnd; s++) {
          const sl = lines[s]!;
          if (isBlankOrComment(sl) || indentOf(sl) !== nameIndent) continue;
          const named = /^\s*['"]?([\w.-]+)['"]?\s*:\s*(.*)$/.exec(sl);
          if (!named) continue;
          const own = blockEnd(lines, s, nameIndent);
          const child = firstChildAt(lines, s + 1, own);
          const inline = named[2]!.replace(/\s+#.*$/, '').trim();
          const image = inline || (child === -1 ? '' : keyAt(lines, s + 1, own, indentOf(lines[child]!), 'image')?.value ?? '');
          job.services.push({ name: named[1]!, image: unquote(image), line: s + 1 });
        }
      }
      const container = keyAt(lines, i + 1, end, keyIndent, 'container');
      if (container) {
        let image = container.value;
        if (!image) {
          const cEnd = blockEnd(lines, container.at, keyIndent);
          const child = firstChildAt(lines, container.at + 1, cEnd);
          image = child === -1 ? '' : keyAt(lines, container.at + 1, cEnd, indentOf(lines[child]!), 'image')?.value ?? '';
        }
        job.container = { image: unquote(image), line: container.at + 1 };
      }
    }
    for (let s = i + 1; s < end; s++) {
      const uses = /^\s*(?:-\s+)?uses:\s*['"]?(\.\/[^'"\s#]+)/.exec(lines[s]!)?.[1];
      if (uses && !uses.startsWith('./.github/workflows/')) job.localActions.push({ path: uses.replace(/^\.\//, '').replace(/\/$/, ''), line: s + 1 });
    }
    jobs.push(job);
  }
  return jobs;
}

/** Shell fences whose lines are commands; a bare fence counts too. */
const COMMAND_FENCE_LANGS = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'shell-session', 'powershell', 'pwsh', 'cmd']);

/**
 * The commands an instruction file shows: every inline code span outside a fence,
 * and every line of a closed shell fence (`$ ` prompts and `#` comments dropped).
 * HTML comments are skipped. Unlike command-validity's reader, a code span need not
 * start with a known tool: `uv run pytest` and `cargo test` count.
 */
function documentedCommands(content: string): Array<{ segment: string; line: number }> {
  const out: Array<{ segment: string; line: number }> = [];
  const commented = htmlCommentLines(content);
  const add = (text: string, line: number) => {
    for (const { segment } of runScriptSegments(text, '.')) out.push({ segment, line });
  };
  for (const fl of scanFencedLines(content)) {
    if (commented[fl.lineNumber - 1]) continue;
    const text = fl.text.replace(/\r$/, '');
    if (fl.kind === 'content') {
      if (!fl.closed || !COMMAND_FENCE_LANGS.has(/^[\w-]*/.exec(fl.lang)![0])) continue;
      const t = text.trim().replace(/^[$>]\s+/, '');
      if (t && !t.startsWith('#')) add(t, fl.lineNumber);
    } else if (fl.kind === 'text') {
      for (const m of text.matchAll(/`([^`\n]+)`/g)) add(m[1]!.trim().replace(/^\$\s+/, ''), fl.lineNumber);
    }
  }
  return out;
}

/** A term as a whole word, case-insensitive; a space in it matches a space or a hyphen. */
function termRegExp(term: string): RegExp {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]');
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w])`, 'i');
}

/** `a`, `a and b`, `a, b and c`. */
function listWords(words: string[]): string {
  return words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** At most this many workflow lines are cited; the rest are counted. */
const MAX_SERVICE_EVIDENCE = 8;

/**
 * #472 (S4): a gating CI job runs a test command an instruction file documents, and
 * that job needs a service (a `services:` entry, a `container:` image that is not a
 * toolchain or base OS, or a `docker compose up|run|start`, in its steps or one
 * level of local composite action), while no instruction file mentions the
 * service, Docker or the like. An agent running the documented tests locally then
 * hits connection errors or skips it cannot explain.
 *
 * Test commands are compared by key, never by argument (#435). A documented make or
 * just target also matches the same target with a suffix in CI
 * (`make integration-test` runs as `make integration-test-coverage`), and a
 * repository script CI runs (`./scripts/runtox.sh`) is read one level for the
 * command it runs. Any mention of any term silences the check. One `info` finding
 * per repository at most, unscored: on train it fired on 1 of 26 repositories.
 */
function checkServiceUnmentioned(context: RepoContext): PromptCiIssue[] {
  const { workflows, files } = context;
  const sources = workflows.sources ?? [];
  if (sources.length === 0 || files.length === 0) return [];
  const scripts = context.packageJson.scripts ?? {};
  const tree = treeFor(context);
  const norm = (p: string) => p.replace(/\\/g, '/');
  const sourceText = new Map(sources.map((s) => [norm(s.filePath), s.content]));

  /** What a `script:<path>` key runs, one level down: its own test keys. */
  const scriptKeys = new Map<string, string[]>();
  const keysVia = (key: string): string[] => {
    if (!key.startsWith('script:')) return [];
    const cached = scriptKeys.get(key);
    if (cached) return cached;
    const read = tree.readText(path.join(tree.root, key.slice('script:'.length)), { maxBytes: 64 * 1024 });
    const keys = read.state !== 'found' ? [] : [...new Set(
      runScriptSegments(read.content, '.')
        .map((s) => testKeyOfCommand(s.segment, scripts))
        .filter((k): k is string => k !== null && !k.startsWith('script:')),
    )].sort();
    scriptKeys.set(key, keys);
    return keys;
  };

  // The test keys the instruction files document, with where each first appears.
  const documented = new Map<string, { path: string; filePath: string; line: number; text: string }>();
  for (const file of files) {
    for (const cmd of documentedCommands(file.content)) {
      const key = testKeyOfCommand(cmd.segment, scripts);
      if (!key) continue;
      for (const k of [key, ...keysVia(key)]) {
        if (!documented.has(k)) documented.set(k, { path: file.path, filePath: file.relativePath ?? file.path, line: cmd.line, text: cmd.segment });
      }
    }
  }
  if (documented.size === 0) return [];
  const documentedKey = (ciKey: string): string | undefined => {
    if (documented.has(ciKey)) return ciKey;
    // `make integration-test` documented, `make integration-test-coverage` in CI. npm scripts must match exactly.
    return [...documented.keys()].sort().find((d) => /^(?:make|just) /.test(d) && ciKey.startsWith(d) && /^[-:_]/.test(ciKey.slice(d.length)));
  };

  const gates = gatingWorkflows(workflows);
  const runsByFile = new Map<string, CiRun[]>();
  for (const run of ciRuns(context)) {
    if (!run.gating) continue;
    const list = runsByFile.get(run.filePath) ?? [];
    list.push(run);
    runsByFile.set(run.filePath, list);
  }
  /** The `run:` commands of a local composite action, by its directory. */
  const compositeRuns = (dir: string): Array<{ segment: string; filePath: string; line: number }> => {
    for (const name of ['action.yml', 'action.yaml']) {
      const filePath = `${dir}/${name}`;
      const content = sourceText.get(filePath);
      if (content === undefined) continue;
      return extractWorkflowCommands(filePath, content).flatMap((wc) =>
        runScriptSegments(wc.command, '.').map(({ segment }) => ({ segment, filePath, line: wc.line })),
      );
    }
    return [];
  };

  type Candidate = { needs: ServiceNeed[]; matched: Map<string, string> };
  const candidates: Candidate[] = [];
  let jobWithoutNeeds = false;
  for (const filePath of [...sourceText.keys()].sort()) {
    if (!filePath.startsWith('.github/workflows/') || !gates(filePath)) continue;
    const runs = runsByFile.get(filePath) ?? [];
    for (const job of workflowJobs(sourceText.get(filePath)!)) {
      const steps: Array<{ segment: string; cwd: string | null; filePath: string; line: number }> = runs
        .filter((r) => r.line - 1 > job.start && r.line - 1 < job.end)
        .map((r) => ({ segment: r.segment, cwd: r.cwd, filePath, line: r.line }));
      for (const action of job.localActions) for (const r of compositeRuns(action.path)) steps.push({ ...r, cwd: '.' });

      // The documented keys this job runs: CI key -> documented key.
      const matched = new Map<string, string>();
      for (const step of steps) {
        const key = testKeyOfCommand(step.segment, scripts);
        if (!key || /--help\b|--version\b|--collect-only\b|--no-run\b|--list\b/.test(step.segment)) continue;
        // A script is read only from the directory CI runs it in, when that is the root.
        for (const k of [key, ...(step.cwd === '.' ? keysVia(key) : [])]) {
          const doc = documentedKey(k);
          if (doc && !matched.has(k)) matched.set(k, doc);
        }
      }
      if (matched.size === 0) continue;

      const needs: ServiceNeed[] = job.services.map((s) => ({
        source: 'services' as const,
        label: s.name,
        terms: serviceTerms(s.name, s.image),
        filePath,
        line: s.line,
      }));
      const image = job.container?.image ?? '';
      if (job.container && image && !image.includes('${{') && !TOOLCHAIN_IMAGE.test(image)) {
        needs.push({ source: 'container', label: image, terms: serviceTerms(undefined, image), filePath, line: job.container.line });
      }
      for (const step of steps) {
        if (COMPOSE_START.test(step.segment)) needs.push({ source: 'compose', label: 'docker compose', terms: [], filePath: step.filePath, line: step.line });
      }
      if (needs.length === 0) jobWithoutNeeds = true;
      else candidates.push({ needs, matched });
    }
  }
  if (candidates.length === 0) return [];

  const needs = candidates.flatMap((c) => c.needs);
  const terms = [...new Set([...needs.flatMap((n) => n.terms), ...DOCKER_TERMS])].sort();
  const patterns = terms.map(termRegExp);
  if (files.some((f) => patterns.some((re) => re.test(f.content)))) return [];

  const ciKeys = [...new Set(candidates.flatMap((c) => [...c.matched.values()]))].sort();
  const labels = [...new Set(needs.map((n) => n.label))].sort();
  const onlyServices = needs.every((n) => n.source === 'services');
  const what = onlyServices ? `the ${listWords(labels)} service${labels.length > 1 ? 's' : ''}` : listWords(labels);
  const tools = listWords(ciKeys.map((k) => `\`${k.replace(/^npm-script:/, '')}\``));
  const cited = [...new Map(needs.map((n) => [`${n.filePath}:${n.line}`, n])).values()]
    .sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line);
  const shown = cited.slice(0, MAX_SERVICE_EVIDENCE);
  const docs = ciKeys.map((k) => documented.get(k)!).filter(Boolean);
  const them = labels.length > 1 ? 'them' : 'it';
  const example = labels.find((l) => needs.some((n) => n.label === l && n.source === 'services') && !/docker|dind/i.test(l)) ?? '<service>';

  return [{
    id: issueId('ci-service-unmentioned'),
    severity: 'info',
    category: 'missing_context',
    title: `CI tests may need ${what}, which no instruction file mentions`,
    summary:
      `CI runs ${tools} with ${what}${jobWithoutNeeds ? ' in some jobs' : ''}, but no instruction file appears to ` +
      `mention ${them} or Docker. ${jobWithoutNeeds ? 'Some tests may need' : 'The tests may need'} ${them}: an agent ` +
      `running the tests locally may hit failures or skips it cannot explain.`,
    filePaths: files.map((f) => f.path),
    locations: [
      ...shown.map((n) => ({ filePath: n.filePath, startLine: n.line })),
      ...docs.map((d) => ({ filePath: d.path, startLine: d.line })),
    ],
    evidence: [
      ...docs.map((d) => `Documented: \`${d.text}\` in ${d.filePath} (line ${d.line})`),
      ...shown.map((n) => `CI ${n.source === 'services' ? 'service' : n.source === 'container' ? 'container' : 'step'}: ${n.source === 'compose' ? 'docker compose' : n.label} in ${n.filePath} (line ${n.line})`),
      ...(cited.length > shown.length ? [`… and ${cited.length - shown.length} more`] : []),
    ],
    // #504: one finding per scan. Identity is the documented commands, the CI needs shown and
    // how many there are, without their lines.
    ...lineStableFingerprints()(
      'ci-align-service-unmentioned',
      [],
      [
        ...docs.map((d) => `documented: ${d.filePath}: ${d.text}`),
        ...shown.map((n) => `${n.source}: ${n.label}: ${n.filePath}`),
        String(cited.length),
      ],
    ),
    recommendation:
      `Consider documenting how to start ${them} for the tests (for example \`docker compose up -d ${example}\`).`,
    confidence: 0.6,
    tags: [UNSCORED_TAG],
  }];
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
    ...checkServiceUnmentioned(context),
  ];
}
