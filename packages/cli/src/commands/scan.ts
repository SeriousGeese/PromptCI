import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  scan,
  generateJsonReport,
  generateSarifReport,
  writeReport,
  createBaseline,
  assertValidBaseline,
  isWithinRoot,
  resolveReadableWithinRoot,
  writeTargetWithinRoot,
  resolveTargetModel,
  TARGET_MODELS,
  PRICED_MODELS,
  isPriceableModel,
} from '@promptci/core';

import type { IssueSeverity, PromptCiIssue, Baseline } from '@promptci/core';
import { loadConfig } from '../config.js';
import { requireDirectoryOrExit } from '../lib/directory.js';
import { formatSummary, anyIssuesMeetThreshold } from '../summary.js';
import { annotationRoot, emitGithubOutput, findingsFromIssues, renderScanSummary } from '../github-output.js';

export type ScanOptions = {
  scanPath?: string;
  json?: boolean;
  /**
   * pcic-aq2f: selects the stdout format (the report files are still always
   * written, like --json already does). 'sarif' also controls where the SARIF file itself is
   * written: --output then means the SARIF path instead of the markdown path.
   */
  format?: 'json' | 'sarif';
  /** The CLI's own package.json version, for the SARIF tool.driver.version field. */
  cliVersion?: string;
  output?: string;
  /** #355: path for the JSON report (default: <output>.json with --output, else .promptci/report.json). */
  jsonOutput?: string;
  failOn?: IssueSeverity;
  baseline?: string;
  updateBaseline?: boolean;
  failOnNew?: IssueSeverity;
  failOnBudget?: boolean;
  contextBudget?: number;
  fileContextBudget?: number;
  targetModel?: string;
  /** #349: price the estimated-cost section at this model (overrides pricing.defaultModel). */
  model?: string;
  /** #349: add a monthly figure to the estimated-cost section (overrides pricing.sessionsPerMonth). */
  sessionsPerMonth?: number;
  /** #468: print findings as GitHub Actions annotations (workflow commands). */
  githubAnnotations?: boolean;
  /** #468: append a Markdown job summary to the file named by GITHUB_STEP_SUMMARY. */
  githubSummary?: boolean;
};

const SEVERITY_VALUES: IssueSeverity[] = ['info', 'warning', 'high', 'critical'];
const FORMAT_VALUES = ['json', 'sarif'] as const;

function isValidSeverity(v: string): v is IssueSeverity {
  return (SEVERITY_VALUES as string[]).includes(v);
}

function isValidFormat(v: string): v is 'json' | 'sarif' {
  return (FORMAT_VALUES as readonly string[]).includes(v);
}

export async function runScan(options: ScanOptions): Promise<void> {
  const rawPath = options.scanPath ?? process.cwd();
  const resolvedPath = path.resolve(rawPath);

  // Validate that path exists and is a directory
  await requireDirectoryOrExit(resolvedPath);

  // Load config (missing config is fine; bad JSON is a hard error)
  let config;
  try {
    config = await loadConfig(resolvedPath);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  // CLI flags take precedence over config file values
  const effectiveTargetModel = options.targetModel ?? config.targetModel;
  if (effectiveTargetModel !== undefined && resolveTargetModel(effectiveTargetModel) === undefined) {
    console.error(
      `Error: invalid --target-model value "${effectiveTargetModel}". ` +
        `Must be one of: ${TARGET_MODELS.join(', ')} (or a family alias like "claude"/"gpt"/"gemini").`,
    );
    process.exit(1);
  }

  if (options.model !== undefined && !isPriceableModel(options.model, config.pricing?.models)) {
    console.error(
      `Error: invalid --model value "${options.model}". ` +
        `Must be a model in pricing.models in .promptci/config.json or one of: ${PRICED_MODELS.join(', ')}.`,
    );
    process.exit(1);
  }
  if (
    options.sessionsPerMonth !== undefined &&
    (!Number.isInteger(options.sessionsPerMonth) || options.sessionsPerMonth <= 0)
  ) {
    console.error('Error: invalid --sessions-per-month value. Must be a positive whole number.');
    process.exit(1);
  }
  const pricing =
    options.sessionsPerMonth !== undefined
      ? { ...config.pricing, sessionsPerMonth: options.sessionsPerMonth }
      : config.pricing;

  const effectiveFailOn: IssueSeverity | undefined =
    options.failOn ?? config.severityThreshold;

  if (effectiveFailOn !== undefined && !isValidSeverity(effectiveFailOn)) {
    console.error(
      `Error: invalid --fail-on value "${effectiveFailOn}". Must be one of: ${SEVERITY_VALUES.join(', ')}`,
    );
    process.exit(1);
  }

  if (options.failOnNew !== undefined && !isValidSeverity(options.failOnNew)) {
    console.error(
      `Error: invalid --fail-on-new value "${options.failOnNew}". Must be one of: ${SEVERITY_VALUES.join(', ')}`,
    );
    process.exit(1);
  }

  if (options.format !== undefined && !isValidFormat(options.format)) {
    console.error(
      `Error: invalid --format value "${options.format}". Must be one of: ${FORMAT_VALUES.join(', ')}`,
    );
    process.exit(1);
  }

  // --fail-on-new compares against a baseline; without one there is nothing to
  // diff against and the gate can never fire. Fail loudly rather than running
  // green on a CI check that does not exist.
  if (options.failOnNew && !options.baseline) {
    console.error(
      'Error: --fail-on-new requires a baseline to compare against. ' +
        'Pass --baseline <path> (e.g. --baseline .promptci/baseline.json), ' +
        'or create one first with "promptci scan --update-baseline".',
    );
    process.exit(1);
  }

  // Load baseline if requested
  let baseline: Baseline | undefined;
  if (options.baseline) {
    const baselinePath = path.resolve(resolvedPath, options.baseline);
    // A path the user points outside the scan path is their explicit choice. But
    // a baseline INSIDE the scan path that is a committed symlink to somewhere
    // outside it is not read, like every other file the scanner opens by name.
    if (isWithinRoot(resolvedPath, baselinePath) && resolveReadableWithinRoot(resolvedPath, baselinePath) === null) {
      console.error(
        `Error: baseline file "${baselinePath}" is a symlink that resolves outside the scan path; refusing to read it.`,
      );
      process.exit(1);
    }
    try {
      const content = await fs.readFile(baselinePath, 'utf-8');
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch (jsonErr) {
        console.error(
          `Error: baseline file "${baselinePath}" contains invalid JSON: ` +
            `${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`,
        );
        process.exit(1);
      }
      try {
        assertValidBaseline(parsed);
        baseline = parsed;
      } catch (shapeErr) {
        console.error(
          `Error: baseline file "${baselinePath}" has an unexpected format: ` +
            `${shapeErr instanceof Error ? shapeErr.message : String(shapeErr)}`,
        );
        process.exit(1);
      }
    } catch (err) {
      // ENOENT: baseline file does not exist yet — treat as an *empty* baseline
      // rather than no baseline at all, so --fail-on-new still evaluates (with
      // every finding counting as new) instead of silently doing nothing.
      if ((err as { code?: string }).code !== 'ENOENT') {
        console.error(`Error loading baseline: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
      baseline = [];
    }
  }

  const report = await scan({
    repoPath: resolvedPath,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
    baseline,
    contextBudget: options.contextBudget ?? config.contextBudget,
    fileContextBudget: options.fileContextBudget ?? config.fileContextBudget,
    targetModel: effectiveTargetModel,
    vagueGuidanceSeverity: config.vagueGuidanceSeverity,
    actionPinning: config.actionPinning,
    pricing,
    pricingModel: options.model,
  });

  // Write markdown and JSON files.
  // Default case: pass no path overrides, so writeReport writes
  // <repo>/.promptci/latest.md and report.json and archives the previous run.
  // #355: with --output, nothing is written under the scanned repo's
  // .promptci/. The markdown report goes to --output (or, when --format sarif
  // makes --output the SARIF path, to <output>.md), the JSON report goes to
  // --json-output or <output>.json, and the history archive is skipped.
  // --json-output alone moves only the JSON report.
  const outputPath = options.output ? path.resolve(options.output) : undefined;
  const mdOutputOverride =
    outputPath === undefined ? undefined : options.format === 'sarif' ? `${outputPath}.md` : outputPath;
  const jsonOutputOverride = options.jsonOutput
    ? path.resolve(options.jsonOutput)
    : outputPath !== undefined
      ? `${outputPath}.json`
      : undefined;
  if (jsonOutputOverride !== undefined && (jsonOutputOverride === outputPath || jsonOutputOverride === mdOutputOverride)) {
    console.error(
      `Error: --json-output and --output both name "${jsonOutputOverride}". Give the JSON report its own path.`,
    );
    process.exit(1);
  }
  const written =
    mdOutputOverride !== undefined || jsonOutputOverride !== undefined
      ? await writeReport(report, { mdPath: mdOutputOverride, jsonPath: jsonOutputOverride, archive: false })
      : await writeReport(report);

  // pcic-aq2f: SARIF is an additional file, written alongside the markdown/JSON
  // report rather than replacing them. --output, when --format sarif is set,
  // overrides this path the same way it overrides the markdown path for the
  // default format (the markdown/JSON reports then go beside it, see above).
  let sarifContent: string | undefined;
  if (options.format === 'sarif') {
    const sarifPath = options.output ? path.resolve(options.output) : path.join(resolvedPath, '.promptci', 'report.sarif');
    if (!writeTargetWithinRoot(resolvedPath, sarifPath)) {
      console.error(
        `Error: SARIF output "${sarifPath}" resolves outside the scan path through a symlink; refusing to write it.`,
      );
      process.exit(1);
    }
    await fs.mkdir(path.dirname(sarifPath), { recursive: true });
    sarifContent = generateSarifReport(report, options.cliVersion ?? '0.0.0');
    await fs.writeFile(sarifPath, sarifContent, 'utf8');
  }

  // Update baseline if requested
  if (options.updateBaseline) {
    const newBaseline = createBaseline(report.issues, resolvedPath);
    const baselinePath = options.baseline
      ? path.resolve(resolvedPath, options.baseline)
      : path.join(resolvedPath, '.promptci', 'baseline.json');

    // Mirror of the read policy: a baseline path inside the scan path must not write
    // through a symlink that leaves it (an explicit path outside the scan path is fine).
    if (!writeTargetWithinRoot(resolvedPath, baselinePath)) {
      console.error(
        `Error: baseline file "${baselinePath}" resolves outside the scan path through a symlink; refusing to write it.`,
      );
      process.exit(1);
    }
    await fs.mkdir(path.dirname(baselinePath), { recursive: true });
    await fs.writeFile(baselinePath, JSON.stringify(newBaseline, null, 2));
    // --format json is just --json's stdout shape (see below); either one, or
    // --format sarif, means stdout must parse as that format alone — this
    // notice would otherwise land as a stray non-JSON/non-SARIF line before
    // (or, on some platforms, interleaved with) the machine-readable output.
    if (!options.json && options.format === undefined) {
      process.stdout.write(`\nBaseline updated: ${baselinePath}\n`);
    } else {
      process.stderr.write(`Baseline updated: ${baselinePath}\n`);
    }
  }

  // Output. --format json is equivalent to --json; --format sarif prints
  // SARIF (and, as `sarifContent`, was already written to a file above).
  const effectiveJson = options.json || options.format === 'json';
  if (options.format === 'sarif') {
    process.stdout.write(`${sarifContent}\n`);
  } else if (effectiveJson) {
    // Print JSON to stdout; summary was suppressed
    process.stdout.write(generateJsonReport(report) + '\n');
  } else {
    process.stdout.write(
      formatSummary(report, {
        mdPath: written.mdPath,
        jsonPath: written.jsonPath,
        previousEntry: written.archivedEntry,
      }),
    );
  }

  // #468: opt-in GitHub Actions output, before the gates below can exit. With a
  // baseline loaded, only the findings that are not in it are annotated and listed.
  if (options.githubAnnotations || options.githubSummary) {
    const findings = findingsFromIssues(report.newIssues ?? report.issues, resolvedPath, annotationRoot(resolvedPath));
    await emitGithubOutput({
      annotations: options.githubAnnotations === true,
      summary: options.githubSummary === true,
      stdoutIsReport: effectiveJson === true || options.format === 'sarif',
      findings,
      renderSummary: (plan) =>
        renderScanSummary({
          healthScore: report.healthScore,
          findings,
          baselinedCount: report.newIssues !== undefined ? (report.baselinedIssues?.length ?? 0) : undefined,
          topFixes: report.topFixes,
          plan,
        }),
    });
  }

  // Fail-on check
  if (effectiveFailOn && anyIssuesMeetThreshold(report, effectiveFailOn)) {
    const matching = report.issues.filter(
      (i: PromptCiIssue) =>
        isValidSeverity(i.severity) &&
        anyIssuesMeetThreshold({ ...report, issues: [i] }, effectiveFailOn),
    ).length;
    // Name where the threshold came from. When it was inherited from the config
    // file (no --fail-on flag), an unexpected exit 1 is otherwise a mystery — the
    // user never typed a threshold on the command line.
    const source =
      options.failOn !== undefined
        ? 'from --fail-on'
        : 'from severityThreshold in .promptci/config.json';
    console.error(
      `\nFailed: ${matching} issue(s) at or above the "${effectiveFailOn}" threshold (${source}). ` +
        `See ${written.mdPath} for details.\n` +
        `Raise the gate with --fail-on <severity> or edit severityThreshold to only fail on higher severities.`,
    );
    process.exit(1);
  }

  // Fail-on-new check. A baseline is guaranteed above, so newIssues is always
  // populated here (empty array when nothing is new).
  const failOnNew = options.failOnNew;
  if (failOnNew) {
    const reportedNewIssues = report.newIssues ?? [];
    if (anyIssuesMeetThreshold({ ...report, issues: reportedNewIssues }, failOnNew)) {
      const matching = reportedNewIssues.filter(
        (i: PromptCiIssue) =>
          isValidSeverity(i.severity) &&
          anyIssuesMeetThreshold({ ...report, issues: [i] }, failOnNew),
      ).length;
      console.error(
        `\nFailed: ${matching} NEW issue(s) at or above "${failOnNew}" threshold. ` +
          `See ${written.mdPath} for details.`,
      );
      process.exit(1);
    }
  }

  // Fail-on-budget check
  if (options.failOnBudget) {
    const bloatIssues = report.issues.filter(i => i.category === 'context_bloat');
    if (bloatIssues.length > 0) {
      console.error(
        `\nFailed: ${bloatIssues.length} context bloat issue(s) found and --fail-on-budget is enabled. ` +
          `See ${written.mdPath} for details.`,
      );
      process.exit(1);
    }
  }
}
