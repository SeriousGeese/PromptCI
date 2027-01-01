/** Root export for @promptci/core */
export * from './types.js';
export { scanFiles, scanFilesWithAliases, parseSections } from './scanner.js';
export type { ScanFilesResult } from './scanner.js';
export { detectProjectType, detectProjectTypeFromContent } from './project-type.js';
export { detectDuplicates, detectDuplicateHeadings, normalizeSection } from './duplicates.js';
export { detectConflicts, detectVersionConflicts, detectCompetingTechConflicts } from './conflicts.js';
export { detectDeadReferences } from './dead-references.js';
export { detectAgentPractices, MISSING_PRACTICES_ISSUE_ID } from './agent-practices.js';
export { detectCrossToolParity } from './cross-tool-parity.js';
export { parseSuppressions, buildValidationIssues, applySuppressions, formatFileFindingSuppression } from './suppression.js';
export type { SuppressionAnnotation } from './suppression.js';
// #493: end dates on inline ignores, judged against the scan date the caller passes.
export { resolveSuppressions, ignoreNotes, UNDATED_SECURITY_IGNORE_CUTOVER } from './suppression.js';
export type { SuppressionOptions } from './suppression.js';
export {
  computeHealthScore,
  selectTopFixes,
  isScored,
  UNSCORED_TAG,
  NO_CHANGE_TAG,
  LOST_DIRECTIVE_TAG,
  LOST_COMMAND_TAG,
  LOST_PROHIBITION_TAG,
} from './health-score.js';
export { generateMarkdownReport, generateJsonReport, writeReport, readHistoryIndex, archiveExistingReport, historyIndexPath, scoreLabel } from './report.js';
export type { WriteReportOptions, HistoryEntry } from './report.js';
export { generateSarifReport } from './sarif.js';
export { detectManifestConsistency } from './manifest-consistency.js';
export { detectDependencyStaleness } from './dependency-staleness.js';
export type { ManifestData } from './manifest-consistency.js';
export {
  readNodeEngineVersion,
  readJsLibraryVersion,
  readPythonVersion,
  readPythonLibraryVersion,
  parseVersionSpec,
  isBelowFloor,
} from './manifest-versions.js';
export type { ManifestVersionReading, VersionFloor } from './manifest-versions.js';
export { buildRepoContext, parsePackageJsonFacts } from './repo-context.js';
export type { RepoContext, PackageJsonFacts, WorkflowFacts, WorkflowCommand, WorkflowSource } from './repo-context.js';
export type { MakefileFacts } from './makefile.js';
export { detectActionPinning, extractActionUses } from './action-pinning.js';export { runDetectors } from './detectors.js';
export type { DetectorDefinition } from './detectors.js';
export { detectSkills } from './skills-detector.js';
export { detectSkillSupplyChain } from './skill-supply-chain.js';
export type { SkillSupplyChainRule } from './skill-supply-chain.js';
export { detectSubagents } from './subagents-detector.js';
export { detectHooksSettings } from './hooks-settings-detector.js';
export { detectMcpConfig } from './mcp-config-detector.js';
export { detectCursorRules } from './cursor-rules-detector.js';
export { detectCopilotInstructions } from './copilot-instructions-detector.js';
export { detectWindsurfRules } from './windsurf-detector.js';
export { detectInlineSecrets } from './inline-secrets.js';
export { detectInstructionHiddenText } from './instruction-hidden-text.js';
export { detectAgentPermissions } from './agent-permissions.js';
export { detectRuleActivation } from './rule-activation-detector.js';
export { detectNegativeInstructionOverload } from './negative-instructions.js';
export { detectBuriedCriticalInstructions } from './buried-critical.js';
export { detectWithinSectionDedup } from './within-section-dedup.js';
export { parseFrontmatter, discoverAiConfigFiles, emptyAiConfigFiles } from './ai-config.js';
export type { Frontmatter, FrontmatterValue, AiConfigFiles } from './ai-config.js';
export { analyzeContext } from './context-analysis.js';
export type { ContextAnalysis } from './context-analysis.js';
export { scan } from './scan.js';
export { ADDRESSABLE_CATEGORIES, estimateTokens, annotateIssueTokens, computeAddressableTokens } from './token-estimates.js';
// #625: per-agent token factors, their version, and the estimator a report states.
export {
  TOKEN_ESTIMATOR,
  TOKEN_FACTOR_VERSION,
  AGENT_TOKEN_FACTORS,
  agentTokenFactor,
  calibrateTokens,
  describeTokenEstimator,
} from './token-calibration.js';
export type { FittedTokenFactor, TokenEstimatorInfo, AgentTokenFactorInfo } from './token-calibration.js';
export { computeFingerprint, earlierFingerprints, measurementFingerprint, lineStableFingerprints, createBaseline, filterNewIssues, assertValidBaseline, legacyFingerprint } from './baseline.js';
export { applyFixRecipe, resolveSafePath, isRepairable, isOptInRecipe, isScriptRenameRecipe, isOptInMigration, isKnownFileMigration, requiresOptIn, planMirrorImport } from './fix-engine.js';
export type { MirrorImportPlan } from './fix-engine.js';
export { subsetImportCaveat } from './mirror-import.js';
export { isReferenceDoc, splitReferenceDocs } from './reference-docs.js';
export {
  closestUniqueMatch,
  isMechanicalRename,
  damerauLevenshtein,
  CLOSE_MATCH_MAX_DISTANCE,
  CLOSE_MATCH_MIN_LENGTH,
  MECHANICAL_TWO_EDIT_MIN_LENGTH,
  MECHANICAL_SEGMENT_MIN_LENGTH,
} from './close-match.js';
export type { FileChange } from './fix-engine.js';
export { isWithinRoot, resolveWithinRoot, realPathWithinRoot, resolveReadableWithinRoot, writeTargetWithinRoot } from './path-containment.js';
// pcic-csf: a consumer needs only to BUILD a `knownPaths` list and hand it to
// `scan()` — `KnownPaths` names its shape and `normalizeKnownPath` is the same
// normalization the scan applies, so a caller can canonicalize and de-duplicate
// its own list first. `RepoTree`, `PathInventory` and their types stay internal:
// they are how the scan answers existence questions, not API anyone outside
// calls, and exporting them would freeze that shape. Tests import them from
// `../src/...` directly.
export { normalizeKnownPath } from './known-paths.js';
export type { KnownPaths } from './known-paths.js';
// #623: the directives (rules and commands) of instruction files, who can reach each, and what an edit did to them.
export { classifyLine, extractDirectives, directiveStrength } from './directives.js';
export type { Directive, DirectiveKind } from './directives.js';
export { buildDirectiveInventory, diffDirectiveInventories, agentLabel, DIRECTIVE_FAIL_LEVELS } from './directive-inventory.js';
export type {
  AgentReach,
  DirectiveChange,
  DirectiveDiff,
  DirectiveDiffOptions,
  DirectiveFailLevel,
  DirectiveInventory,
  DirectiveMatch,
  DirectivePlace,
  DirectiveReach,
  DirectiveStatus,
  InventoryDirective,
  InventoryInput,
} from './directive-inventory.js';
export { readDirectiveInventory, diffDirectivesForChanges, checkDirectivesKept } from './directive-check.js';
export type { DirectiveCheck } from './directive-check.js';
export { optimizeContext } from './context-optimizer.js';
export type {
  OptimizeOptions,
  OptimizeResult,
  OptimizedSection,
  OptimizedLine,
  OptimizedFileSize,
  CodexLimitOutcome,
  DirectivePastLimit,
  KeepUnit,
} from './context-optimizer.js';
export {
  TARGET_MODELS,
  MODEL_BUDGETS_REVIEW_BY,
  resolveTargetModel,
  modelBudget,
  budgetForTargetModel,
} from './model-budgets.js';
export type { TargetModel, ModelBudget } from './model-budgets.js';
export {
  MODEL_PRICING_REVIEW_BY,
  PRICE_SNAPSHOT_DATE,
  MODEL_PRICES,
  PRICED_MODELS,
  AGENT_DEFAULT_MODELS,
  resolvePricedModel,
  isPriceableModel,
  estimateCost,
  roundSig2,
} from './model-pricing.js';
export type {
  ModelPrice,
  PricedModel,
  ConfiguredModelPrice,
  PricingInput,
  CostFigures,
  AgentCostEstimate,
  CostEstimate,
  EstimateCostOptions,
} from './model-pricing.js';
export {
  loadCustomRules,
  parseCustomRules,
  runCustomRules,
  CustomRulesError,
  CUSTOM_RULE_TYPES,
  CUSTOM_RULES_FILE,
} from './custom-rules.js';
export type { CustomRule, CustomRuleType } from './custom-rules.js';


export {
  PROMPTCI_GITIGNORE_LINES,
  PROMPTCI_GITIGNORE_BLOCK,
  renderPromptCiGitignore,
} from './promptci-gitignore.js';

export { selectScanPaths } from './discovery.js';
// #470: the files whose change makes a commit hook worth running, as one portable regular expression.
export { commitHookFilesPattern } from './commit-hook-files.js';
// pcic-k1t3.10: when a tool loads a rule file (every request, or only for some files, modes or requests).
export { ruleActivation } from './rule-activation.js';
export type { RuleActivation } from './rule-activation.js';
export type { ScanPathEntry, SelectScanPathsOptions, SelectScanPathsResult } from './discovery.js';

// pcic-kvv3.1: provenance of every check family (kind, claim, sources, appliesTo, lastVerified).
export * from './provenance/index.js';

// #459: the rule registry, the one source for each check's id, detector, categories,
// default severity, scoring and agents.
export { RULE_REGISTRY, SUPPRESSION_DETECTOR_ID, findRule, matchingRules, rulesForDetector } from './rule-registry.js';
export type { RuleEntry, RuleEvidence, RuleIdForm, RuleScoring } from './rule-registry.js';
export { parseCheckOverrides, suggestCheckId, applyCheckOverrides, resolveChecks, summarizeChecks, isActionPinEnabled, isOptInEnabled } from './check-overrides.js';
export type { CheckState, ResolvedCheck, ResolveChecksInput } from './check-overrides.js';
// #491: time-boxed deferral of a check, judged against a scan date the caller passes.
export {
  MAX_DEFERRAL_DAYS,
  DEFERRAL_NOTICE_DAYS,
  isSecurityCheck,
  isScanDate,
  hasDeferral,
  splitDeferredFindings,
  deferralNotes,
  formatDaysLeft,
  daysUntil,
} from './check-overrides.js';
export type { DeferralState } from './check-overrides.js';
// #464: add-only user entries for the built-in data tables. The table shapes stay internal to the module.
export { EXTENSIBLE_DATA_TABLES, parseDataTableExtensions, dataTablesConfigSchema } from './data-table-extensions.js';
export type { UserDataTables } from './data-table-extensions.js';

// pcic-k1t3.2: the loader table (what each agent surface loads, with sources and a
// checked-on date) and the per-agent effective context a scan reports.
export {
  LOADER_TABLE,
  LOADER_TABLE_REVISION,
  CODEX_PROJECT_DOC_MAX_BYTES,
  BUGBOT_RULE_MAX_CHARS,
  CLAUDE_MEMORY_SKIP_BYTES,
  AGY_RULE_FILE_MAX_BYTES,
  loaderRow,
  loaderTableDateProblems,
} from './loader-table.js';
export type { LoaderRow, LoaderSurface, LoaderLimit, LoaderContentIgnore, LoaderSettings, LoaderSettingsFile, LoaderHooks } from './loader-table.js';
export { buildEffectiveContext, LOADER_TAG, MIGRATION_TAG, CURSORRULES_MIGRATION_TARGET } from './effective-context.js';
export type {
  EffectiveContext,
  EffectiveAgentContext,
  EffectiveWorkingDirectory,
  EffectiveFile,
  IgnoredInstructionFile,
} from './effective-context.js';
export { AGENT_IDS, AGENT_LABELS } from './load-model.js';
export type { AgentId } from './load-model.js';

// pcic-k1t3.9: check one command against the repository (the MCP server's check_command).
export { checkCommand, checkCommandIn, CHECK_COMMAND_MAX_LENGTH, CHECK_COMMAND_CHECKED, CHECK_COMMAND_NOT_CHECKED, CHECK_COMMAND_NOTE } from './check-command.js';
export type { CheckCommandInput, CheckCommandResult, CheckCommandStatus } from './check-command.js';

// pcic-k1t3.3: the instruction-change gate (base versus head of a PR's instruction files).
export { diffInstructionChanges, INSTRUCTION_CHANGE_TAG, GATE_MAX_FILE_BYTES, GATE_MAX_FILES, HARMLESS_SETTINGS } from './instruction-change-gate.js';
export type {
  GateFile,
  GateLine,
  InstructionChangeInput,
  InstructionChangeReport,
  InstructionChangeFinding,
  InstructionChangeFindingKind,
  RuleChange,
  RuleChangeKind,
  RuleCategory,
  InjectionChange,
  McpServerChange,
  SkillSourceChange,
  SettingChange,
  ScopeChange,
  IncompleteCheck,
} from './instruction-change-gate.js';
export type { BrokenReference, BrokenReferenceForm, RemovedCommand, RemovedCommandTool } from './pr-broken-references.js';
export type { HiddenTextRule } from './skill-supply-chain.js';
