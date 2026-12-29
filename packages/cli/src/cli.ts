#!/usr/bin/env node
import { Command, Option } from 'commander';
import { runScan, FORMAT_VALUES, SEVERITY_VALUES } from './commands/scan.js';
import { runScore } from './commands/score.js';
import { runInit } from './commands/init.js';
import { runInitPreCommit } from './commands/pre-commit.js';
import { runFix } from './commands/fix.js';
import { runReviewDiff } from './commands/review-diff.js';
import { runDiff } from './commands/diff.js';
import { runContextAnalyze, runContextOptimize, KEEP_VALUES } from './commands/context.js';
import type { KeepUnit } from '@promptci/core';
import { runDoctor } from './commands/doctor.js';
import { runDoctorChecks } from './commands/doctor-checks.js';
import { runBadge } from './commands/badge.js';
import { runReport } from './commands/report.js';
import { runExplain } from './commands/explain.js';
import { getNewVersionNotice } from './commands/version-notice.js';
import { registerCompletionCommand } from './commands/completion.js';

// Single source of truth for the version: esbuild resolves this require at
// build time and inlines package.json into the CJS bundle, so --version and
// the update-notice comparison can never drift from what was published.
// (require, not import: a JSON import needs resolveJsonModule plus a rootDir
// that includes ../package.json, and the bundle is CJS anyway.)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version: VERSION } = require('../package.json') as { version: string };

export const program = new Command();

program
  .name('promptci')
  .description('Instruction health for AI coding workflows')
  .version(VERSION, '-v, --version', 'print version');

program
  .command('score')
  .description(
    'Print a quick health score and the top 3 findings (writes no files, makes no network calls; also runs when you pass no command)',
  )
  .option('--path <dir>', 'target directory to score (default: current directory)')
  .action(async (opts: { path?: string }) => {
    await runScore({ scanPath: opts.path });
  });

program
  .command('scan')
  .description('Scan instruction files and generate a health report')
  .option('--path <dir>', 'target directory to scan (default: current directory)')
  .option('--json', 'print JSON report to stdout (report files are still written: to .promptci/, or to the --output paths)')
  .addOption(
    new Option(
      '--format <format>',
      'output format for stdout and the extra report file: json or sarif (default: human-readable summary; markdown/JSON reports are always written)',
    ).choices(FORMAT_VALUES),
  )
  .option(
    '--output <file>',
    'write markdown report to this path and the JSON report to <file>.json; nothing is written to the scanned repo\'s .promptci/ (SARIF path instead, when --format sarif is set)',
  )
  .option(
    '--json-output <file>',
    'write the JSON report to this path (default: <output>.json with --output, else .promptci/report.json)',
  )
  .addOption(
    new Option(
      '--fail-on <severity>',
      'exit non-zero if any issue meets or exceeds this severity (info|warning|high|critical)',
    ).choices(SEVERITY_VALUES),
  )
  .option('--baseline <path>', 'load baseline from file (relative to scan path)')
  .option('--update-baseline', 'run scan and write result as the new baseline')
  .addOption(
    new Option(
      '--fail-on-new <severity>',
      'exit non-zero only if NEW issues (not in baseline) meet this threshold; requires --baseline',
    ).choices(SEVERITY_VALUES),
  )
  .option(
    '--base <ref>',
    'compare the rules and commands with this branch, tag or commit: one the comparison reports as lost is a scored finding (see promptci diff)',
  )
  .option('--base-dir <dir>', 'the same comparison against another directory instead of a git revision')
  .option('--fail-on-budget', 'exit non-zero if any context bloat issue is found')
  .option('--context-budget <chars>', 'override total context budget (in characters)')
  .option('--file-context-budget <chars>', 'override per-file context budget (in characters)')
  .option(
    '--target-model <model>',
    'scale context-bloat thresholds to a model preset (e.g. claude-opus-5, gpt-5, gemini-2.5-pro); --context-budget overrides it',
  )
  .option(
    '--model <model>',
    'price the estimated-cost section at this model (e.g. claude-sonnet-5-5); overrides pricing.defaultModel',
  )
  .option(
    '--sessions-per-month <n>',
    'add a monthly figure to the estimated-cost section; overrides pricing.sessionsPerMonth',
  )
  .option('--github-annotations', 'print findings as GitHub Actions annotations (workflow commands)')
  .option('--github-summary', 'append a Markdown job summary to the file named by GITHUB_STEP_SUMMARY')
  .option(
    '--cross-reference-hints',
    'list the hints that compare a path, command, version or tool named in the instructions with the repository (set aside by default)',
  )
  .action(async (opts: {
    path?: string;
    json?: boolean;
    format?: string;
    output?: string;
    jsonOutput?: string;
    failOn?: string;
    baseline?: string;
    updateBaseline?: boolean;
    failOnNew?: string;
    failOnBudget?: boolean;
    contextBudget?: string;
    fileContextBudget?: string;
    targetModel?: string;
    model?: string;
    sessionsPerMonth?: string;
    githubAnnotations?: boolean;
    githubSummary?: boolean;
    crossReferenceHints?: boolean;
    base?: string;
    baseDir?: string;
  }) => {
    await runScan({
      base: opts.base,
      baseDir: opts.baseDir,
      scanPath: opts.path,
      json: opts.json,
      format: opts.format as 'json' | 'sarif' | undefined,
      cliVersion: VERSION,
      output: opts.output,
      jsonOutput: opts.jsonOutput,
      failOn: opts.failOn as import('@promptci/core').IssueSeverity | undefined,
      baseline: opts.baseline,
      updateBaseline: opts.updateBaseline,
      failOnNew: opts.failOnNew as import('@promptci/core').IssueSeverity | undefined,
      failOnBudget: opts.failOnBudget,
      contextBudget: opts.contextBudget ? parseInt(opts.contextBudget, 10) : undefined,
      fileContextBudget: opts.fileContextBudget ? parseInt(opts.fileContextBudget, 10) : undefined,
      targetModel: opts.targetModel,
      model: opts.model,
      sessionsPerMonth: opts.sessionsPerMonth !== undefined ? Number(opts.sessionsPerMonth) : undefined,
      githubAnnotations: opts.githubAnnotations,
      githubSummary: opts.githubSummary,
      crossReferenceHints: opts.crossReferenceHints,
    });
  });

program
  .command('fix')
  .description('Resolve deterministic instruction and configuration issues interactively')
  .option('--path <dir>', 'target directory to scan and fix (default: current directory)')
  .option('--issue <id>', 'fix a specific issue by its ID; naming a mirrored-files finding or a script-rename finding opts in to its edit')
  .option('--no-interactive', 'disable interactive prompting and apply all fixes')
  .option('--dry-run', 'print proposed changes without writing to disk')
  .option(
    '--import-subset',
    "with --issue on a mirrored-files finding: also import AGENTS.md into a CLAUDE.md that lacks some of its sections (Claude Code then reads those too)",
  )
  .action(async (opts: {
    path?: string;
    issue?: string;
    interactive?: boolean;
    dryRun?: boolean;
    importSubset?: boolean;
  }) => {
    await runFix({
      scanPath: opts.path,
      issueId: opts.issue,
      interactive: opts.interactive,
      dryRun: opts.dryRun || false,
      importSubset: opts.importSubset === true,
    });
  });

program
  .command('review-diff')
  .description('Compare branch instruction file changes against a base branch')
  .option('--base <branch-or-commit>', 'base branch or commit to compare against (default: main)')
  .option('--path <dir>', 'target directory (default: current directory)')
  .option('--json', 'print structured comparison JSON to stdout')
  .option('--fail-on-regression', 'exit non-zero if score decreases or new issues are introduced')
  .addOption(
    new Option(
      '--fail-on <severity>',
      'exit non-zero if any issue on this branch is at or above severity (info/warning/high/critical)',
    ).choices(SEVERITY_VALUES),
  )
  .option(
    '--working-tree',
    'compare the working tree instead of the HEAD commit (includes uncommitted edits)',
  )
  .option(
    '--only-if-staged',
    'for commit hooks, with --working-tree: exit 0 without scanning unless a staged file is an instruction file, agent config or a manifest',
  )
  .option('--github-annotations', 'print new findings as GitHub Actions annotations (workflow commands)')
  .option('--github-summary', 'append a Markdown job summary to the file named by GITHUB_STEP_SUMMARY')
  .option(
    '--cross-reference-hints',
    'compare the hints that check a path, command, version or tool named in the instructions against the repository (set aside by default)',
  )
  .action(async (opts: {
    onlyIfStaged?: boolean;
    base?: string;
    path?: string;
    json?: boolean;
    failOnRegression?: boolean;
    failOn?: string;
    workingTree?: boolean;
    githubAnnotations?: boolean;
    githubSummary?: boolean;
    crossReferenceHints?: boolean;
  }) => {
    await runReviewDiff({
      baseBranch: opts.base || 'main',
      scanPath: opts.path,
      json: opts.json || false,
      failOnRegression: opts.failOnRegression || false,
      failOn: opts.failOn as import('@promptci/core').IssueSeverity | undefined,
      workingTree: opts.workingTree || false,
      onlyIfStaged: opts.onlyIfStaged,
      githubAnnotations: opts.githubAnnotations,
      githubSummary: opts.githubSummary,
      crossReferenceHints: opts.crossReferenceHints,
    });
  });

program
  .command('diff')
  .description('Compare the directives (rules and commands) of the instruction files against a base: which an edit lost, weakened, moved or reworded')
  .option('--base <ref>', 'base branch, tag or commit to compare the directory against')
  .option('--base-dir <dir>', 'compare against another directory instead of a git revision')
  .option('--path <dir>', 'directory to compare, as it is now, uncommitted edits included (default: current directory)')
  .option('--json', 'print every directive with its before and after place and status as JSON')
  .addOption(
    new Option(
      '--fail-on <status>',
      'exit non-zero if a directive is at or above this status (reworded < moved < weakened < lost), or the comparison is incomplete',
    ).choices(['lost', 'weakened', 'moved', 'reworded']),
  )
  .action(async (opts: { base?: string; baseDir?: string; path?: string; json?: boolean; failOn?: string }) => {
    await runDiff({
      base: opts.base,
      baseDir: opts.baseDir,
      scanPath: opts.path,
      json: opts.json || false,
      failOn: opts.failOn as import('@promptci/core').DirectiveFailLevel | undefined,
    });
  });

program
  .command('badge')
  .description('Write a Shields.io endpoint JSON with the health score, for a README badge')
  .option('--path <dir>', 'target directory to scan (default: current directory)')
  .option(
    '--report <file>',
    'read the score from an existing report.json instead of scanning (relative to --path)',
  )
  .option('--output <file>', 'badge JSON path, relative to --path (default: .promptci/health-badge.json)')
  .option('--label <text>', 'badge label (default: "instruction health")')
  .action(async (opts: { path?: string; report?: string; output?: string; label?: string }) => {
    await runBadge({
      scanPath: opts.path,
      report: opts.report,
      output: opts.output,
      label: opts.label,
    });
  });

program
  .command('explain')
  .description('Explain a check or finding id (writes nothing, makes no network calls)')
  .argument('<check-id>', 'check id or finding id from a report')
  .option('--json', 'print stable JSON')
  .action((checkId: string, opts: { json?: boolean }) => {
    runExplain(checkId, opts.json === true);
  });

program
  .command('report')
  .description(
    'Print a prefilled GitHub issue URL for a finding you believe is wrong (reads the last report.json; sends nothing)',
  )
  .argument('<finding-id>', 'the finding\'s `id` from .promptci/report.json')
  .option('--path <dir>', 'directory that was scanned (default: current directory)')
  .option('--report <file>', 'report.json to read, relative to --path (default: .promptci/report.json)')
  .option('--open', 'also open the URL in your default browser')
  .action(async (findingId: string, opts: { path?: string; report?: string; open?: boolean }) => {
    await runReport({
      findingId,
      scanPath: opts.path,
      report: opts.report,
      open: opts.open === true,
      version: VERSION,
    });
  });

program
  .command('init')
  .description('Create a default .promptci/config.json in the target directory')
  .option('--path <dir>', 'target directory (default: current directory)')
  .option(
    '--pre-commit',
    'print the commit hook snippet for the hook manager in use (pre-commit, Husky, Lefthook, git hooks); writes nothing',
  )
  .action(async (opts: { path?: string; preCommit?: boolean }) => {
    if (opts.preCommit) {
      await runInitPreCommit(opts.path ?? process.cwd(), VERSION);
      return;
    }
    await runInit(opts.path ?? process.cwd(), { interactive: process.stdin.isTTY });
  });

program
  .command('doctor')
  .description('Verify local PromptCI configuration, gitignore settings, and system dependencies')
  .option('--path <dir>', 'target directory (default: current directory)')
  .option('--checks', 'print the detected agents, the checks that apply and the overrides in effect, and write nothing')
  .action(async (opts: { path?: string; checks?: boolean }) => {
    if (opts.checks) await runDoctorChecks({ scanPath: opts.path });
    else await runDoctor({ scanPath: opts.path });
  });

const contextCommand = program
  .command('context')
  .description('Analyze instruction context size, cost, and retrieval-readiness');

contextCommand
  .command('analyze')
  .description('Print deterministic context analysis without writing scan reports')
  .option('--path <dir>', 'target directory to analyze (default: current directory)')
  .option('--json', 'print JSON analysis to stdout')
  .action(async (opts: { path?: string; json?: boolean }) => {
    await runContextAnalyze({ scanPath: opts.path, json: opts.json });
  });

contextCommand
  .command('optimize')
  .description(
    'Preview a refactor of instruction files that splits volatile or large sections ' +
      '(previews by default; pass --write to apply)',
  )
  .option('--path <dir>', 'target directory to optimize (default: current directory)')
  .option('--write', 'apply the changes to disk (without this, only a diff is printed)')
  .option('--dry-run', 'print the diff without modifying files (the default)')
  .addOption(
    new Option(
      '--keep <unit>',
      'what stays of a paragraph that holds a rule: "blocks" keeps the paragraph whole, ' +
        '"sentences" keeps only the sentences that are rules',
    )
      .choices(KEEP_VALUES)
      .default('blocks'),
  )
  .action(async (opts: { path?: string; dryRun?: boolean; write?: boolean; keep?: KeepUnit }) => {
    await runContextOptimize({ scanPath: opts.path, dryRun: opts.dryRun, write: opts.write, keep: opts.keep });
  });

registerCompletionCommand(program);

// Commands that must stay fully offline and write nothing. The update probe is
// the CLI's only network touch (and writes ~/.promptci/update-check.json), so
// it never runs for these. `report` builds a feedback URL and must not touch
// the network at all (#413). `completion` prints a script that a shell profile
// evaluates on every start (#467).
const OFFLINE_COMMANDS = new Set(['score', 'report', 'explain', 'completion']);

async function main(): Promise<void> {
  // Start the best-effort update check once the command is known, so its
  // once-a-day registry probe overlaps the command's own work, but print any
  // notice only after the command has produced its output. Commands that call
  // process.exit (and Commander's own --version/--help) skip the notice
  // entirely — it is best-effort by design.
  let notice: Promise<string | null> = Promise.resolve(null);
  program.hook('preAction', (_thisCommand, actionCommand) => {
    // `init --pre-commit` only prints a snippet: no probe, and no update-check file (#470).
    const printsOnly = actionCommand.name() === 'init' && actionCommand.opts().preCommit === true;
    if (!OFFLINE_COMMANDS.has(actionCommand.name()) && !printsOnly) notice = getNewVersionNotice(VERSION);
  });
  // A bare `promptci` / `npx @promptci/cli` runs the zero-config score teaser.
  const argv = process.argv.length <= 2 ? [...process.argv, 'score'] : process.argv;
  await program.parseAsync(argv);
  const message = await notice;
  if (message) process.stderr.write(message);
}

// Run only as the entry point: tests import `program` to walk the real command
// tree (#467) and must not start a scan by doing so.
if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
