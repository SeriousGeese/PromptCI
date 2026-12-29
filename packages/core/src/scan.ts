/**
 * Main scan pipeline: discovers files, detects project type, runs detectors,
 * computes health score, and assembles a ScanReport.
 */

import * as path from 'node:path';
import { buildRepoContext, loadModelOf } from './repo-context.js';
import { buildLoadModel } from './load-model.js';
import { buildEffectiveContext } from './effective-context.js';
import type { RepoContext } from './repo-context.js';
import { runDetectors } from './detectors.js';
import { parseSuppressions, buildValidationIssues, resolveSuppressions, blankFileFindingSuppressions } from './suppression.js';
import { parseSections } from './scanner.js';
import type { SuppressionAnnotation } from './suppression.js';
import { LOST_DIRECTIVE_TAG, computeHealthScore, isScored, selectTopFixes } from './health-score.js';
import { filterNewIssues } from './baseline.js';
import { annotateIssueTokens, computeAddressableTokens } from './token-estimates.js';
import { calibrateTokens, headlineContext } from './token-calibration.js';
import { SKILL_SUPPLY_CHAIN_TAG } from './skill-supply-chain.js';
import { estimateCost } from './model-pricing.js';
import {
  applyCheckOverrides,
  dropUnrequestedOptInFindings,
  hasDeferral,
  isActionPinEnabled,
  isScanDate,
  parseCheckOverrides,
  splitDeferredFindings,
  summarizeChecks,
  unreportedChecks,
} from './check-overrides.js';
import { applyEvidencePolicy, isCrossReferenceHint } from './evidence-policy.js';
import { findRule } from './rule-registry.js';
import { parseDataTableExtensions } from './data-table-extensions.js';
import type { DirectiveComparisonInput, InstructionFile, PromptCiIssue, ReportDirectiveComparison, ScanInput, ScanReport } from './types.js';

/** The files the headline token count covers: the largest per-agent context (#270). */
function headlineFiles(context: RepoContext): InstructionFile[] {
  // A hand-built or mocked context may carry no model and no way to build one.
  const model = loadModelOf(context) as ReturnType<typeof loadModelOf> | undefined;
  if (!model) return context.files.filter((file) => !(context.unloadedReferenceDocs ?? []).includes(file));
  // The fallback model has one context too, without commands, prompts or plans.
  return [...(headlineContext(model)?.files ?? [])];
}

/** The agent whose context the headline counts, when the load model names one. */
function headlineAgent(context: RepoContext) {
  const model = loadModelOf(context) as ReturnType<typeof loadModelOf> | undefined;
  return model ? headlineContext(model)?.agent : undefined;
}

/** The effective-context view, or nothing for a hand-built context with no load model. */
function effectiveContextOf(context: RepoContext): Pick<ScanReport, 'effectiveContext'> {
  const model = loadModelOf(context) as ReturnType<typeof loadModelOf> | undefined;
  return model ? { effectiveContext: buildEffectiveContext(model) } : {};
}

/**
 * Inline suppression, with one carve-out: a skill-supply-chain finding is never
 * silenced by an annotation that lives INSIDE a skill directory. That text is
 * the very content under audit — a malicious skill could otherwise ship a
 * `promptci-ignore: security` next to its own payload. Such findings are
 * silenced from outside the skill instead: `exclude` in .promptci/config.json,
 * or the baseline. Every other finding keeps the normal rules.
 */
function applyScanSuppressions(
  issues: PromptCiIssue[],
  annotations: SuppressionAnnotation[],
  context: RepoContext,
  asOf: string | undefined,
): ReturnType<typeof resolveSuppressions> {
  // Tolerates hand-built contexts (older shapes, test doubles) without these lists.
  const skillDirs = (context.aiConfig?.allSkills ?? context.aiConfig?.skills ?? [])
    .map((skillMd) => path.dirname(path.resolve(context.repoRoot, skillMd)) + path.sep);
  const outsideSkills = new Set(
    annotations.filter((ann) => !skillDirs.some((dir) => path.resolve(ann.filePath).startsWith(dir))),
  );
  const isSupplyChain = (issue: PromptCiIssue) => issue.tags?.[0] === SKILL_SUPPLY_CHAIN_TAG;
  // #493: one pass, so the end-date report (`ignores`) sees the carve-out too. Detector order is kept.
  return resolveSuppressions(issues, annotations, {
    asOf,
    allows: (issue, ann) => !isSupplyChain(issue) || outsideSkills.has(ann),
  });
}

/** The agents the load model found, or none for a hand-built context with no model. */
function detectedAgentsOf(context: RepoContext) {
  const model = loadModelOf(context) as ReturnType<typeof loadModelOf> | undefined;
  return model?.agents ?? [];
}

/** #624: the comparison a scan was given, as the report states it: the counts, and why it is not whole. */
function summarizeDirectiveComparison(comparison: DirectiveComparisonInput, active: readonly PromptCiIssue[]): ReportDirectiveComparison {
  const { lost, weakened, moved, reworded, unchanged } = comparison.diff.summary;
  return {
    base: comparison.base,
    lost,
    // What the score counts: the findings left after `checks`, deferral and inline ignores.
    scored: active.filter((issue) => issue.tags?.includes(LOST_DIRECTIVE_TAG) === true && isScored(issue)).length,
    weakened,
    moved,
    reworded,
    unchanged,
    ...(comparison.diff.incomplete.length > 0 ? { incomplete: [...comparison.diff.incomplete] } : {}),
  };
}

export async function scan(input: ScanInput): Promise<ScanReport> {
  // #460: validated here too, so a core API caller's typo fails as loudly as the CLI's.
  // #491: the scan date is an input. A malformed one, or a deferral with no date
  // to judge it against, fails here, before any file is read.
  if (input.asOf !== undefined && !isScanDate(input.asOf))
    throw new Error(`asOf must be a calendar date written YYYY-MM-DD (UTC), not ${JSON.stringify(input.asOf)}`);
  const checks = input.checks === undefined ? undefined : parseCheckOverrides(input.checks, 'checks', input.asOf);
  if (checks !== undefined && hasDeferral(checks)) splitDeferredFindings([], checks, input.asOf);
  // A severity for the opt-in `action-pin` check turns it on, and "off" beats `actionPinning: true`.
  // #464: validated here too. The entries live in this scan's context and nowhere else.
  const dataTables = input.dataTables === undefined ? undefined : parseDataTableExtensions(input.dataTables);
  const context = await buildRepoContext({
    ...input,
    ...(checks === undefined ? {} : { actionPinning: isActionPinEnabled({ ...input, checks }) }),
    unreportedChecks: unreportedChecks({ ...input, checks }),
    ...(dataTables === undefined ? {} : { dataTables }),
  });
  // Reasons are metadata, not instructions. Keep the raw files for security
  // checks, suppression parsing, reporting, and token counts.
  const maskFile = (file: InstructionFile) => {
    const content = blankFileFindingSuppressions(file);
    return content === file.content ? file : { ...file, content, sections: parseSections(content, file.path, file.relativePath) };
  };
  const files = context.files.map(maskFile);
  const aliasFiles = context.aliasFiles?.map(maskFile);
  // #270: the prose detectors look their files up in the load model by identity
  // and judge coverage on its files, so they need a model of the masked files:
  // the raw one would miss a masked file in every session (a real conflict
  // demoted to drift) and read a suppression reason as guidance.
  const masked = files.some((f, i) => f !== context.files[i]) || (aliasFiles ?? []).some((f, i) => f !== context.aliasFiles![i]);
  const loadModel = masked && context.loadModel ? buildLoadModel(files, aliasFiles ?? [], context.loadExtras ?? {}) : context.loadModel;
  // Cross-reference checks are hints, and a finding only in documents no agent loads is not reported
  // (evidence-policy.ts). Before per-check config, suppression, the baseline and the score, so all see the same findings.
  // Opt-in checks not asked for (`RuleEntry.optIn`) are dropped here, before anything else sees them.
  const issues = dropUnrequestedOptInFindings(
    applyEvidencePolicy(runDetectors({ ...context, files, aliasFiles, loadModel }, context), context),
    { ...input, checks },
  );

  // On-demand skill/agent bodies are held out of context.files so the prose
  // detectors skip them, but they still appear in the report inventory and can
  // carry inline suppression annotations for ai_config findings on their path.
  const allScannedFiles = [...context.files, ...context.onDemandFiles];

  // Apply inline suppression annotations.
  // Invalid annotations are surfaced as warning issues (count against score).
  // Suppressed issues are excluded from health score and topFixes.
  const annotations = parseSuppressions(allScannedFiles);
  // #460: per-check config first, so suppression, the baseline, the score, top
  // fixes and every report format see the same findings at the same severities.
  const allIssues = applyCheckOverrides([...issues, ...buildValidationIssues(annotations)], checks);
  // #491: a check whose deferral holds on `asOf` has its findings set aside here,
  // so they are not suppressed, baselined, scored or gated on; the report lists
  // them under `checks.deferred`.
  const { issues: reportable, deferred: deferredRaw } = splitDeferredFindings(allIssues, checks, input.asOf);
  const deferred = annotateIssueTokens(deferredRaw, allScannedFiles, context.aliasFiles);
  const { active: activeRaw, suppressed: suppressedRaw, ignores } = applyScanSuppressions(reportable, annotations, context, input.asOf);
  const activeAll = annotateIssueTokens(activeRaw, allScannedFiles, context.aliasFiles);
  // Cross-reference hints are set aside on request: out of the findings, the top fixes and the baseline split.
  // One whose check `checks` gives a severity stays: the repository asked for it.
  const isHidden = (issue: PromptCiIssue): boolean => {
    if (!input.hideCrossReferenceHints || !isCrossReferenceHint(issue)) return false;
    const setting = checks?.[findRule(issue.id)!.id];
    return setting === undefined || setting === 'off' || setting.severity === undefined;
  };
  const hiddenHints = activeAll.filter(isHidden);
  const active = hiddenHints.length > 0 ? activeAll.filter((issue) => !isHidden(issue)) : activeAll;
  const suppressed = annotateIssueTokens(suppressedRaw, allScannedFiles, context.aliasFiles);

  const healthScore = computeHealthScore(active);
  const topFixes = selectTopFixes(active);

  let newIssues;
  let baselinedIssues;

  if (input.baseline) {
    const filtered = filterNewIssues(active, input.baseline, context.repoRoot);
    newIssues = filtered.newIssues;
    baselinedIssues = filtered.baselinedIssues;
  }

  const metrics = {
    ...context.metrics,
    // #270: flagged text in the same context the headline counts. Capped at the
    // headline: Codex may load only the start of the file that crosses its
    // 32 KiB limit, while a flagged section is counted whole.
    estimatedAddressableTokens: Math.min(
      // Over every active finding, hidden hints included: a display option does not change a metric.
      // #625: scaled by the headline agent's factor, like the headline it is a part of.
      calibrateTokens(computeAddressableTokens(activeAll, headlineFiles(context), context.aliasFiles), headlineAgent(context)),
      context.metrics.estimatedInstructionTokens,
    ),
  };
  const estimatedCost = estimateCost(metrics, {
    pricing: input.pricing,
    model: input.pricingModel,
    targetModel: input.targetModel,
  });

  return {
    schemaVersion: '0.1',
    generatedAt: new Date().toISOString(),
    repoPath: context.repoRoot,
    projectType: context.projectType,
    healthScore,
    metrics,
    // Symlink aliases are inventory only (see RepoContext.aliasFiles): they are
    // not scanned, so they carry no annotations to parse above. Their content and
    // counts are zeroed so a consumer summing filesScanned does not count the
    // same text twice; `aliasOf` says which real file they stand for.
    filesScanned: [
      ...allScannedFiles,
      ...(context.aliasFiles ?? []).map((alias) => ({
        ...alias,
        content: '',
        sections: [],
        lineCount: 0,
        charCount: 0,
        estimatedTokens: 0,
      })),
    ],
    issues: active,
    topFixes,
    // pcic-k1t3.2: what each agent loads, per working directory, and what it ignores.
    ...effectiveContextOf(context),
    ...(estimatedCost ? { estimatedCost } : {}),
    ...(input.directiveComparison ? { directiveComparison: summarizeDirectiveComparison(input.directiveComparison, active) } : {}),
    checks: summarizeChecks({
      checks,
      actionPinning: input.actionPinning,
      vagueGuidanceSeverity: input.vagueGuidanceSeverity,
      agents: detectedAgentsOf(context),
      findingIds: allIssues.map((issue) => issue.id),
      asOf: input.asOf,
      deferredFindings: deferred,
    }),
    newIssues,
    baselinedIssues,
    suppressedIssues: suppressed.length > 0 ? suppressed : undefined,
    ...(hiddenHints.length > 0 ? { hiddenHints } : {}),
    // #493: what the end dates of inline ignores did. Absent when there is nothing to say.
    ...(ignores ? { ignores } : {}),
  };
}
