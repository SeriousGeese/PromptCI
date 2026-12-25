/**
 * pcic-k1t3.9: check one shell command an agent is about to run against the
 * repository, with the rules the command-validity detector applies to commands in
 * instruction files: a package.json script (npm, pnpm, yarn, bun), a make target, a
 * file the command runs. Read-only and deterministic: it reads the repository and
 * runs nothing.
 */

import * as path from 'node:path';
import { buildRepoContext } from './repo-context.js';
import { analyzeCommands } from './command-validity.js';
import { parseSections } from './scanner.js';
import type { InstructionFile, PromptCiIssue } from './types.js';
import type { RepoContext } from './repo-context.js';
import { withoutTrailing } from './linear-readers.js';

export type CheckCommandInput = {
  /** The repository root. */
  repoPath: string;
  /** One command line, for example `pnpm run test:unit` or `make lint`. */
  command: string;
  /** The directory, relative to the repository root, it would run in. Defaults to the root. */
  cwd?: string;
};

/**
 * - `ok`: nothing PromptCI checks in the command appears to be missing (NOT a safety verdict) (`scripts` lists the
 *   package scripts it judged; a command with nothing it checks, such as `ls`, is `ok` with none);
 * - `missing`: a script, make target or file the command needs does not appear to exist;
 * - `wrong-directory`: it appears to exist, but not where the command would run;
 * - `unchecked`: part of the repository could not be read, so the check is incomplete.
 */
export type CheckCommandStatus = 'ok' | 'missing' | 'wrong-directory' | 'unchecked';

export type CheckCommandResult = {
  status: CheckCommandStatus;
  command: string;
  cwd: string;
  /** Package scripts the check judged, by name. */
  scripts: string[];
  /** What the check looks at: {@link CHECK_COMMAND_CHECKED}. */
  checked: string[];
  /** What it never looks at, whatever the status: {@link CHECK_COMMAND_NOT_CHECKED}. */
  notChecked: string[];
  /** What `ok` means, in one sentence, for a caller that reads only the status. */
  note: string;
  /** What it found, worded as a scan words it. Empty when `ok`. */
  findings: Array<{ title: string; summary: string; recommendation: string }>;
};

/** Longer commands are refused. */
export const CHECK_COMMAND_MAX_LENGTH = 2000;
/** What `checkCommand` checks: that these exist where the command would run. */
export const CHECK_COMMAND_CHECKED = ['package-scripts', 'make-targets', 'repository-files'] as const;
/**
 * What it never checks. `ok` is not a safety verdict: `rm -rf /`, `sudo …`,
 * `curl … | sh` and `git push --force` are `ok` when nothing they name is missing.
 */
export const CHECK_COMMAND_NOT_CHECKED = ['safety', 'side-effects', 'system-commands', 'paths-outside-repository', 'arguments'] as const;
/** The `note` on every result. */
export const CHECK_COMMAND_NOTE =
  'ok means the scripts, make targets and repository files the command names exist where it would run. ' +
  'It is not a safety check: a destructive or untrusted command is ok when nothing it names is missing.';

/** The name the command is checked under. Nothing is written. */
const PROBE_FILE = '.promptci-check-command.md';

function probeFile(context: RepoContext, text: string): InstructionFile {
  const filePath = path.join(context.repoRoot, PROBE_FILE);
  return {
    path: filePath,
    relativePath: PROBE_FILE,
    fileType: 'agents',
    content: text,
    sections: parseSections(text, filePath, PROBE_FILE),
    lineCount: text.split('\n').length - 1,
    charCount: text.length,
    estimatedTokens: Math.round(text.length / 4),
  };
}

function statusOf(issues: PromptCiIssue[]): CheckCommandStatus {
  if (issues.length === 0) return 'ok';
  if (issues.some((i) => i.title.startsWith('Possible reference to missing'))) return 'missing';
  if (issues.some((i) => i.title.startsWith('Command may need a working directory'))) return 'wrong-directory';
  return 'unchecked';
}

/**
 * {@link checkCommand} on a repository context already built, for a caller that
 * checks many commands. Throws a `TypeError` for an empty, multi-line or overlong
 * command, or a `cwd` outside the repository.
 */
export function checkCommandIn(context: RepoContext, command: string, cwd = '.'): CheckCommandResult {
  const text = command.trim();
  if (text === '') throw new TypeError('command must not be empty');
  if (text.length > CHECK_COMMAND_MAX_LENGTH) throw new TypeError(`command is longer than ${CHECK_COMMAND_MAX_LENGTH} characters`);
  if (/[\r\n]/.test(text)) throw new TypeError('command must be one line');
  // Three backticks or tildes could end the probe's fence early and hide the command from the check.
  if (/`{3}|~{3}/.test(text)) throw new TypeError('command must not contain a code fence (``` or ~~~)');
  const dir = withoutTrailing(path.posix.normalize(cwd.replace(/\\/g, '/')), '/') || '.';
  if (path.posix.isAbsolute(dir) || dir === '..' || dir.startsWith('../') || /^[A-Za-z]:/.test(dir)) {
    throw new TypeError('cwd must be a directory inside the repository');
  }
  // Spaces are allowed (the directory is quoted below); other whitespace and shell syntax are not.
  if (/[^\S ]|['"`$;&|<>()*?[\]{}~!#%]/.test(dir)) throw new TypeError('cwd must be a plain relative path');
  // One line in a closed shell fence: read exactly as a documented command is.
  const line = dir === '.' ? text : `cd '${dir}' && ${text}`;
  const probe = probeFile(context, `\`\`\`bash\n${line}\n\`\`\`\n`);
  const analysis = analyzeCommands({ ...context, files: [probe] });
  const judged = analysis.evaluatedScripts.get(probe.path) ?? new Set<string>();
  const scripts = [...new Set([...judged].map((s) => s.slice(s.indexOf(':') + 1)))].sort();
  return {
    status: statusOf(analysis.issues),
    command: text,
    cwd: dir,
    scripts,
    checked: [...CHECK_COMMAND_CHECKED],
    notChecked: [...CHECK_COMMAND_NOT_CHECKED],
    note: CHECK_COMMAND_NOTE,
    findings: analysis.issues.map((i) => ({ title: i.title, summary: i.summary, recommendation: i.recommendation })),
  };
}

/** Check one command against the repository at `repoPath`. See {@link CheckCommandStatus}. */
export async function checkCommand(input: CheckCommandInput): Promise<CheckCommandResult> {
  const context = await buildRepoContext({ repoPath: input.repoPath });
  return checkCommandIn(context, input.command, input.cwd);
}
