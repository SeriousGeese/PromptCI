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

import type { DirectiveComparisonInput, IssueSeverity, PromptCiIssue, Baseline } from '@promptci/core';
import { baseLabel, compareWithBase } from '../lib/directive-base.js';
import { loadConfig } from '../config.js';
import { resolveAsOf } from '../lib/as-of.js';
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
  /** List cross-reference hints instead of setting them aside (overrides the `crossReferenceHints` config key). */
  crossReferenceHints?: boolean;
  /**
   * #624: a branch, tag or commit to compare the directives (rules and commands) with, as
   * `promptci diff --base` does. A rule the comparison reports as lost is then a scored finding.
   */
  base?: string;
  /** #624: the same comparison against another directory, no git needed. */
  baseDir?: string;
};

// The values --fail-on, --fail-on-new and --format accept. cli.ts declares them
// with Commander's .choices(), which rejects anything else (exit 1, listing
// these) before runScan is called and lets `promptci completion` offer them.
export const SEVERITY_VALUES: IssueSeverity[] = ['info', 'warning', 'high', 'critical'];
export const FORMAT_VALUES = ['json', 'sarif'] as const;

function isValidSeverity(v: string): v is IssueSeverity {
  return (SEVERITY_VALUES as string[]).includes(v);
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

  // #624: with a base, the comparison `promptci diff` prints goes into the scan, where every lost
  // rule is a scored finding. Without one the scan is as it always was.
  let directiveComparison: DirectiveComparisonInput | undefined;
  let headConfigNotes: string[] = [];
  if (options.base !== undefined || options.baseDir !== undefined) {
    if (options.base !== undefined && options.baseDir !== undefined) {
      console.error('Error: give the base side with one of --base <ref> or --base-dir <dir>, not both.');
      process.exit(1);
    }
    const compared = await compareWithBase(resolvedPath, config, { base: options.base, baseDir: options.baseDir });
    if (!compared.ok) {
      console.error(`Error: ${compared.error[0]}`);
      for (const line of compared.error.slice(1)) console.error(line);
      process.exit(1);
    }
    // A base directory is named from the scanned directory, so the report does not carry this
    // machine's path and reads the same in another checkout.
    const base = 'dir' in compared.base ? path.relative(resolvedPath, compared.base.dir).replace(/\\/g, '/') || '.' : baseLabel(compared.base);
    directiveComparison = { base, diff: compared.result };
    if (compared.result.headConfig.differs) {
      headConfigNotes = [
        "the .promptci/config.json here selects files differently from the base's. The comparison read both sides with the base's, so a change to it cannot hide a rule.",
        ...compared.result.headConfig.leavesOut.map((left) => `this configuration leaves out ${left.file}, which holds ${left.baseDirectives} base directive(s).`),
      ];
    }
  }

  const report = await scan({
    repoPath: resolvedPath,
    directiveComparison,
    projectType: config.projectType,
    include: config.include,
    exclude: config.exclude,
    baseline,
    contextBudget: options.contextBudget ?? config.contextBudget,
    fileContextBudget: options.fileContextBudget ?? config.fileContextBudget,
    targetModel: effectiveTargetModel,
    vagueGuidanceSeverity: config.vagueGuidanceSeverity,
    actionPinning: config.actionPinning,
    hideCrossReferenceHints: !(options.crossReferenceHints ?? config.crossReferenceHints ?? false),
    checks: config.checks,
    asOf: config.asOf ?? resolveAsOf(),
    dataTables: config.dataTables,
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
    // Hidden hints are baselined too, so listing them later (--cross-reference-hints) reports none as new.
    const newBaseline = createBaseline([...report.issues, ...(report.hiddenHints ?? [])], resolvedPath);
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
  // On stderr, so a machine-readable stdout stays that format alone.
  for (const note of headConfigNotes) process.stderr.write(`Note: ${note}\n`);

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
