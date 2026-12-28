import * as path from 'node:path';
import { DIRECTIVE_FAIL_LEVELS, agentLabel } from '@promptci/core';
import type { DirectiveChange, DirectiveDiff, DirectiveFailLevel, DirectivePlace } from '@promptci/core';
import { loadConfig, type CliConfig } from '../config.js';
import { checkDirectory } from '../lib/directory.js';
import { baseLabel, compareWithBase, diffDirectories } from '../lib/directive-base.js';
import type { BaseSide, DirectiveComparison } from '../lib/directive-base.js';

// The comparison itself lives in lib/directive-base.ts, which `promptci scan --base` shares.
export { diffDirectories };

export type DiffOptions = {
  /** A branch, tag or commit: the base side is that revision of the repository. */
  base?: string;
  /** A directory: the base side is that directory as it is, no git needed. */
  baseDir?: string;
  /** The head side: this directory as it is now, uncommitted edits included (default: the current directory). */
  scanPath?: string;
  json?: boolean;
  failOn?: DirectiveFailLevel;
};

/** What `promptci diff --json` prints. */
export type DiffJson = DirectiveComparison & {
  base: BaseSide;
  head: { dir: string };
  failOn?: DirectiveFailLevel;
  /** True when `failOn` was given and a directive is at or above it, or the comparison is incomplete. */
  failed: boolean;
};

/** The statuses that `--fail-on level` fails on: the level and every more severe one. */
export function failingStatuses(level: DirectiveFailLevel): DirectiveFailLevel[] {
  return DIRECTIVE_FAIL_LEVELS.slice(DIRECTIVE_FAIL_LEVELS.indexOf(level));
}

/** Whether `diff` fails a `--fail-on level` gate. An incomplete comparison fails it: what was not compared is not known to be kept. */
export function diffFails(diff: Pick<DirectiveDiff, 'directives' | 'incomplete'>, level: DirectiveFailLevel | undefined): boolean {
  if (level === undefined) return false;
  const failing = failingStatuses(level);
  return diff.incomplete.length > 0 || diff.directives.some((d) => d.changes.some((c) => failing.includes(c)));
}

/** Repository text on one terminal line: control characters would otherwise reach the terminal as written. */
function oneLine(text: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function reachWord(reach: string): string {
  return reach === 'on_demand' ? 'on demand' : reach === 'not_loaded' ? 'not loaded' : 'always';
}

function placeLine(place: DirectivePlace): string {
  return `${place.file}:${place.line}  ${place.kind}`;
}

function formatChange(change: DirectiveChange): string[] {
  const lines = [`${change.status.toUpperCase().padEnd(9)} ${placeLine(change.before)}`, `  ${oneLine(change.before.text)}`];
  if (change.after && (change.status !== 'unchanged' || change.match?.how !== 'same_text')) {
    lines.push(`  now ${placeLine(change.after)}`, `  ${oneLine(change.after.text)}`);
  }
  lines.push(`  ${change.agents.map((a) => `${agentLabel(a.agent)}: ${reachWord(a.before)} -> ${reachWord(a.after)}`).join('; ')}`);
  lines.push(`  ${oneLine(change.reason, 400)}`);
  return lines;
}

/** The human report: every directive that is not unchanged, most severe first. */
export function formatDiff(result: DiffJson): string {
  const lines: string[] = [];
  lines.push(`Directive diff: ${baseLabel(result.base)} -> ${result.head.dir}`);
  lines.push(`Agents: ${result.agents.map(agentLabel).join(', ') || 'none'}`);
  const s = result.summary;
  lines.push(
    `Base directives: ${result.directives.length} (${s.unchanged} unchanged, ${s.reworded} reworded, ${s.moved} moved, ${s.weakened} weakened, ${s.lost} lost). ` +
      `New on the head side: ${s.added ?? 'not counted, the comparison is incomplete'}.`,
  );
  if (result.headConfig.differs) {
    lines.push(
      '',
      "Note: the head's .promptci/config.json selects files differently from the base's. Both sides were read with the base's, so a change to it cannot hide a directive from this comparison.",
    );
    for (const left of result.headConfig.leavesOut) {
      lines.push(`  The head's configuration would leave out ${oneLine(left.file)}, which holds ${left.baseDirectives} base directive(s).`);
    }
  }
  const changed = result.directives.filter((d) => d.status !== 'unchanged');
  for (const change of changed) lines.push('', ...formatChange(change));
  if (changed.length === 0) lines.push('', 'Every base directive is still reachable in the same or stronger words.');
  else if (s.unchanged > 0) lines.push('', `${s.unchanged} unchanged directive(s) are not listed; --json lists every one.`);
  for (const note of result.incomplete) lines.push('', `Incomplete: ${note}`);
  if (result.failOn !== undefined) {
    lines.push(
      '',
      result.failed
        ? `Failed: a directive is ${failingStatuses(result.failOn).join(' or ')}${result.incomplete.length > 0 ? ', or the comparison is incomplete' : ''} (--fail-on ${result.failOn}).`
        : `Passed: no directive is ${failingStatuses(result.failOn).join(' or ')} (--fail-on ${result.failOn}).`,
    );
  }
  lines.push('', 'Matching is by wording and is a heuristic: read each entry before acting on it.');
  return lines.join('\n') + '\n';
}

async function configOf(dir: string): Promise<CliConfig> {
  try {
    return await loadConfig(dir);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

export async function runDiff(options: DiffOptions): Promise<void> {
  if ((options.base === undefined) === (options.baseDir === undefined)) {
    console.error('Error: give the base side with exactly one of --base <ref> or --base-dir <dir>.');
    process.exit(1);
  }
  const headDir = path.resolve(options.scanPath ?? process.cwd());
  const headError = await checkDirectory(headDir);
  if (headError !== null) {
    console.error(`Error: ${headError}`);
    process.exit(1);
  }
  const headConfig = await configOf(headDir);

  const compared = await compareWithBase(headDir, headConfig, { base: options.base, baseDir: options.baseDir });
  if (!compared.ok) {
    console.error(`Error: ${compared.error[0]}`);
    for (const line of compared.error.slice(1)) console.error(line);
    process.exit(1);
  }
  const { base, result } = compared;

  const failed = diffFails(result, options.failOn);
  const out: DiffJson = { base, head: { dir: headDir }, ...result, ...(options.failOn !== undefined ? { failOn: options.failOn } : {}), failed };
  process.stdout.write(options.json ? JSON.stringify(out, null, 2) + '\n' : formatDiff(out));
  if (failed) process.exitCode = 1;
}
