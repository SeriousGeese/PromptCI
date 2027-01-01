import type { DirectiveDiff } from './directive-inventory.js';
import type { EffectiveContext } from './effective-context.js';
import type { CostEstimate, PricingInput } from './model-pricing.js';
import type { AgentId } from './load-model.js';
import type { TokenEstimatorInfo } from './token-calibration.js';
import type { UserDataTables } from './data-table-extensions.js';

/** Core data types for PromptCI */

// 'skill' and 'agent' are load-on-demand Claude Code config surfaces
// (`.claude/skills/**`, `.claude/agents/**`). They are audited structurally by
// the ai_config detectors, so they are deliberately excluded from the always-
// loaded prose/bloat detectors — see isOnDemandFileType and buildRepoContext.
//
// 'gemini' (Gemini CLI's GEMINI.md), 'cline' (Cline's `.clinerules` file or
// `.clinerules/` rule directory) and 'persona' (repo-root SOUL.md, USER.md,
// TOOLS.md) are always-loaded instruction prose, handled like 'claude'.
//
// 'kiro' (`.kiro/steering/*.md`), 'roo' (Roo Code's `.roo/rules*/` and
// `.roorules*`), 'amazonq' (`.amazonq/rules/*.md`) and 'junie' (`.junie/`
// guidelines) are one tool's rule files, handled like 'cline'. 'windsurf' also
// covers Devin Local's `.windsurf/rules/*.md` and `.devin/` rules. Whether a
// rule file is loaded on every request or only for some files, modes or
// requests is read from its frontmatter: see rule-activation.ts.
export type FileType =
  | 'claude'
  | 'agents'
  | 'cursor'
  | 'windsurf'
  | 'copilot'
  | 'gemini'
  | 'cline'
  | 'kiro'
  | 'roo'
  | 'amazonq'
  | 'junie'
  | 'persona'
  | 'readme'
  | 'docs'
  | 'prompt'
  | 'command'
  | 'skill'
  | 'agent'
  | 'unknown';

/**
 * Persistent, always-loaded agent instruction file types: the allowlist the
 * prose detectors (negative-instruction overload, buried-critical, within-
 * section dedup, prompt-cache friendliness) target. `context optimize` uses it
 * minus 'persona', which it never rewrites.
 *
 * One shared definition on purpose (BUG-19): each detector used to carry its
 * own copy, so a newly discovered file type was scanned and counted toward
 * context cost but silently skipped by every copy nobody remembered to update.
 * README/docs are human-facing and deliberately excluded.
 */
export const INSTRUCTION_FILE_TYPES: ReadonlySet<FileType> = new Set<FileType>([
  'claude',
  'agents',
  'cursor',
  'windsurf',
  'copilot',
  'gemini',
  'cline',
  'kiro',
  'roo',
  'amazonq',
  'junie',
  'persona',
  'prompt',
  'command',
]);

/**
 * On-demand file types are loaded by an agent only when invoked, not on every
 * turn, so they never count toward always-loaded context cost (#270):
 *
 *  - 'skill' and 'agent': a Claude Code skill or subagent body, loaded when it is used.
 *  - 'command': a Claude Code custom slash command (`.claude/commands/**`), whose
 *    body is loaded when the command is invoked, or an output style
 *    (`.claude/output-styles/**`), loaded when it is selected.
 *  - 'prompt': a file under `ai/` or `prompts/`. No tool loads one by itself; it is
 *    a prompt a person pastes or a command points at, so it is a task prompt, not
 *    the rulebook. A memory file that imports one with `@` still puts it in that
 *    agent's context, which the load model (load-model.ts) counts.
 *
 * Which files ARE in each agent's context is decided in one place, load-model.ts;
 * this set only says which types are never there on their own.
 */
const ON_DEMAND_FILE_TYPES: ReadonlySet<FileType> = new Set<FileType>(['skill', 'agent', 'command', 'prompt']);

export function isOnDemandFileType(fileType: FileType): boolean {
  return ON_DEMAND_FILE_TYPES.has(fileType);
}

/**
 * On-demand types kept out of `RepoContext.files` altogether: skills and subagents
 * are audited structurally by the ai_config detectors. Commands and prompts stay
 * in `files`, so per-file correctness checks (dead references, command validity,
 * inline secrets) still read them; the load model keeps them out of every
 * always-loaded, co-load and coverage question.
 */
const SEPARATELY_AUDITED_FILE_TYPES: ReadonlySet<FileType> = new Set<FileType>(['skill', 'agent']);

export function isSeparatelyAuditedFileType(fileType: FileType): boolean {
  return SEPARATELY_AUDITED_FILE_TYPES.has(fileType);
}

export type IssueSeverity = 'info' | 'warning' | 'high' | 'critical';

export type IssueCategory =
  | 'duplicate'
  | 'conflict'
  | 'context_bloat'
  | 'missing_context'
  | 'stale_instruction'
  | 'vague_guidance'
  | 'structure'
  | 'command_validity'
  | 'agent_practices'
  | 'ai_config'
  | 'security'
  // Findings produced by the user's own `.promptci/custom-rules.json` rules.
  | 'custom';

export type InstructionSection = {
  id: string;
  filePath: string;
  /**
   * `filePath` relative to the scan root, forward slashes. Set by the scanner;
   * finding ids hash this instead of the absolute path so one repo scanned from
   * two checkout locations yields identical ids (see finding-id.ts).
   */
  relativePath?: string;
  heading?: string;
  startLine: number;
  endLine: number;
  text: string;
  normalizedText: string;
};

export type InstructionFile = {
  path: string;
  /**
   * `path` relative to the scan root, forward slashes. Set by the scanner;
   * finding ids hash this instead of the absolute path (see finding-id.ts).
   * Optional so hand-built test fixtures keep type-checking.
   */
  relativePath?: string;
  /**
   * Set only on a symlink ALIAS: the `relativePath` of the file this name is a
   * symlink to, which is the copy detectors scan (the alias is listed in the
   * report inventory but never scanned, so its content is not double-counted).
   */
  aliasOf?: string;
  /**
   * The repository path (forward slashes) of the file whose text this is, when that is not
   * `relativePath`: a link (or a link stub) read under its own name. A relative reference in
   * the text is relative to this file's directory, not the link's (#410, #411).
   */
  realRelativePath?: string;
  fileType: FileType;
  content: string;
  sections: InstructionSection[];
  lineCount: number;
  charCount: number;
  estimatedTokens: number;
};

/**
 * pcic-oonz: one line-anchored text substitution a mechanical fix recipe
 * applies. The emitting detector computes it while it still has the parsed
 * command or link in hand; `applyFixRecipe` only applies it, so the fix engine
 * never re-derives detection logic (and never walks the repository again).
 *
 * `find` must occur EXACTLY ONCE on line `line` of `filePath`. Both the
 * detector and the fix engine check that: the detector so a finding never
 * carries an edit that is ambiguous, the engine so an
 * edit computed against a file that has since changed is refused rather than
 * applied to the wrong text. An issue whose edits cannot all be applied
 * cleanly produces no change at all — never a partial rewrite.
 */
export type FixEdit = {
  /** File to edit, as written in the issue's `locations[].filePath`. */
  filePath: string;
  /** 1-based line the substitution applies to. */
  line: number;
  /** Exact text to replace; must occur exactly once on that line and contain no newline. */
  find: string;
  /** Text that replaces it. */
  replace: string;
};

/**
 * pcic-k1t3.4: one file operation a format-migration recipe performs. Paths are
 * repo-relative POSIX. The emitting detector computes it; `applyFixRecipe`
 * re-checks it on disk and refuses (no change at all) when it no longer holds.
 *
 * - `move`: write `to` with `from`'s text (after `prepend`, when set) and delete
 *   `from`. Refused when `to` exists or `from` is gone or a symlink.
 * - `delete-copy`: delete `path`, which must still have the same text as
 *   `copyOf` (line endings and trailing whitespace aside).
 */
export type FileMigration =
  | { op: 'move'; from: string; to: string; prepend?: string }
  | { op: 'delete-copy'; path: string; copyOf: string };

/** See `PromptCiIssue.fingerprintBasis`. */
export type FingerprintBasis = {
  title: string;
  evidence: string[];
  /**
   * The file list hashed in place of the shown one, when that changed too: #270
   * measures the total context per agent, so the total finding names the largest
   * agent context's files, while a baseline written before it hashed every
   * always-loaded file.
   */
  filePaths?: string[];
};

export type PromptCiIssue = {
  id: string;
  severity: IssueSeverity;
  category: IssueCategory;
  title: string;
  summary: string;
  filePaths: string[];
  locations: Array<{ filePath: string; startLine?: number; endLine?: number }>;
  evidence: string[];
  recommendation: string;
  /** Advisory, human-readable "here's how to fix it" text. Not machine-applied. */
  fixRecipe?: string;
  /**
   * True only when `applyFixRecipe` implements a mechanical, reversible edit for
   * this issue and it is safe to auto-apply. Gates `promptci fix` (see
   * `isRepairable`). Detectors set this deliberately per recipe — it is never
   * inferred from the presence of `fixRecipe`, which is usually advisory prose.
   */
  autoApplySafe?: boolean;
  /**
   * pcic-oonz: the exact substitutions `applyFixRecipe` performs for this
   * finding, computed by the detector. Present only on the recipes that work
   * this way (a mistyped package script, a moved link target, and since
   * pcic-k1t3.12 a package-manager swap and a stale version the manifest
   * settles, and since pcic-k1t3.13 pip swapped for Poetry and invisible
   * characters removed from a skill document); the older
   * recipes (.gitignore stanzas, duplicate consolidation) are recomputed from
   * the issue inside the fix engine and carry none. Always set together with
   * `autoApplySafe`: `true` for a moved link, a package-manager swap, a
   * version rewrite, the Poetry swap and the invisible-character removal,
   * `false` for a script rename,
   * which is applied only on an explicit opt-in (pcic-1ik0.18, see
   * `isScriptRenameRecipe`).
   */
  fixEdits?: FixEdit[];
  /**
   * pcic-k1t3.4: the file moves and removals a format-migration recipe performs
   * (`.cursorrules` to `.cursor/rules/*.mdc`, a CLAUDE.md copy of AGENTS.md
   * removed); see {@link FileMigration}. `autoApplySafe` is `true` only for the
   * `.junie/guidelines.md` rename. The other migrations are opt-in: the fix engine
   * applies them only when the caller names the finding (`isOptInMigration`,
   * `requiresOptIn`), and only in the shapes the loader detector emits
   * (`isKnownFileMigration`). A consumer must honor `FileChange.delete` and
   * `FileChange.create` on the changes they produce.
   */
  fileMigrations?: FileMigration[];
  confidence: number;
  /**
   * Stable identity for a finding whose evidence is a LIST of members (the
   * repository's missing agent practices, a workflow's unpinned actions). When
   * set, the baseline/SARIF fingerprint hashes `category` and this key instead
   * of the title, files and evidence, so pinning one action or adding one rule
   * keeps the finding's identity rather than reading as resolved plus new.
   * Detectors set it on such grouped findings, on a finding whose evidence
   * states a measurement (a file's size, a count, a similarity), so the same
   * finding with a different measurement keeps its identity, and on a finding
   * whose evidence states a line number, so the same finding on another line
   * keeps its identity (there the key hashes the matched text); every other
   * finding's fingerprint is unchanged.
   */
  fingerprintKey?: string;
  /**
   * Set with `fingerprintKey` on a finding that an earlier release fingerprinted by
   * title, files and evidence (a measurement up to 0.5.2, a line number up to 0.5.3):
   * a baseline entry or previous report carrying that fingerprint still matches the
   * finding, so the move to a key shows nothing as new.
   */
  fingerprintKeySupersedesContent?: boolean;
  /**
   * The title and evidence the baseline/SARIF/trend fingerprint hashes in place of the
   * shown ones. Set only on a finding whose wording changed after a release, carrying the
   * earlier wording, so a baseline committed before the change still matches the same,
   * unchanged finding (a reworded title or evidence line is not a new finding). Absent on
   * every other finding, whose fingerprint is unchanged. On a finding that also carries
   * `fingerprintKey`, the key is the fingerprint and this is what its earlier one hashed.
   */
  fingerprintBasis?: FingerprintBasis;
  tags?: string[];
  impact?: 'high' | 'medium' | 'low';
  /**
   * Estimated tokens in the instruction-file lines this finding covers (same
   * chars/4 estimator as `InstructionFile.estimatedTokens`; whole-file findings
   * use the file's estimate). Set by `scan()`; absent when the finding points at
   * no scanned instruction file. Findings overlap, so do NOT sum this across
   * issues: use `ScanMetrics.estimatedAddressableTokens` for a de-duplicated total.
   */
  estimatedTokens?: number;
};

export type TopFix = {
  title: string;
  reason: string;
  suggestedAction: string;
};

// Single source of truth: consumers that need to *validate* a project type at
// runtime (the CLI's config loader, `promptci init`) import this array rather
// than keeping their own copy, which is how `python`/`go`/`rust` previously
// ended up writable by `init` but rejected by `loadConfig`.
export const PROJECT_TYPES = [
  'auto',
  'typescript',
  'nextjs',
  'unity',
  'dotnet',
  'python',
  'go',
  'rust',
  'unknown',
] as const;

export type ProjectType = (typeof PROJECT_TYPES)[number];

export type ScanTrend = {
  previousScanDate?: string;
  scoreDelta: number;
  newIssuesCount: number;
  resolvedIssuesCount: number;
  severityDeltas: Record<string, number>;
  categoryDeltas: Record<string, number>;
  newIssueIds: string[];
  resolvedIssueIds: string[];
  streak: number;
};

export type ScanReport = {
  schemaVersion: '0.1';
  generatedAt: string;
  repoPath: string;
  projectType: ProjectType;
  healthScore: number;
  metrics?: ScanMetrics;
  filesScanned: InstructionFile[];
  issues: PromptCiIssue[];
  topFixes: TopFix[];
  newIssues?: PromptCiIssue[];
  baselinedIssues?: PromptCiIssue[];
  trend?: ScanTrend;
  /**
   * Issues silenced by inline `promptci-ignore` annotations.
   * Not counted in healthScore or topFixes.
   * Absent when there are no suppressions.
   */
  suppressedIssues?: PromptCiIssue[];
  /**
   * Hints from cross-reference checks (a path, command, version or tool the
   * instructions name, compared with the repository), set aside because the scan
   * ran with `hideCrossReferenceHints`. They are unscored, and are in none of
   * `issues`, `topFixes`, `newIssues` and `baselinedIssues`. Absent when the
   * option is off or there are none.
   */
  hiddenHints?: PromptCiIssue[];
  /**
   * #493: what the scan has to say about the end dates (`until=YYYY-MM-DD`) of
   * inline `promptci-ignore` annotations. Absent when no annotation carries an
   * end date and none hides a security finding without one.
   */
  ignores?: ReportIgnores;
  /**
   * pcic-k1t3.2: per agent, the files it loads on every turn in each working
   * directory, where Codex stops reading, tokens per turn, and the scanned files
   * it will not load, with the loader-table reason. Optional: absent on reports
   * built before core 0.5.0 and on hand-built reports.
   */
  effectiveContext?: EffectiveContext;
  /**
   * #349: the API-equivalent cost of each agent's always-loaded context, priced
   * from the bundled snapshot or the repository's `pricing` config. Estimates
   * only, rounded to 2 significant figures; informational, never a gate.
   * Absent when nothing could be priced.
   */
  estimatedCost?: CostEstimate;
  /**
   * #460: which checks applied to this repository and how `checks` (and the older
   * `actionPinning` and `vagueGuidanceSeverity` keys) configured them. Set by
   * every scan, with or without configuration; optional only because reports
   * built before it existed, and hand-built reports, do not carry it.
   */
  checks?: ReportChecks;
  /**
   * #624: what the comparison with a base said, when the scan was given one
   * (`ScanInput.directiveComparison`). Absent without a base: the health score
   * then counts no removed rule.
   */
  directiveComparison?: ReportDirectiveComparison;
};

/**
 * #624: the directive comparison a scan was given, in numbers. A directive is a
 * rule or a command of the instruction files. The comparison matches by wording
 * and is a heuristic.
 */
export type ReportDirectiveComparison = {
  /** What the base side is, as the caller named it: a git ref with its commit, or a directory. */
  base: string;
  /**
   * Base directives no agent can reach in any text that reads like them now,
   * as the comparison counts them. Each is a `lost-directive-<hash>` finding
   * unless it is suppressed, turned off or deferred, or has the same words in
   * the same file as another.
   */
  lost: number;
  /**
   * How many of `lost` are findings of this report that cost health-score
   * points: `lost` less the ones suppressed with a reason, turned off or
   * deferred in `checks`, and the ones that repeat another.
   */
  scored: number;
  /** Base directives now stated as a preference. Counted here and not scored. */
  weakened: number;
  /** Base directives that left the files loaded on every turn and are still reachable on demand. Counted here and not scored. */
  moved: number;
  /** Base directives whose closest text now is worded differently. Counted here and not scored. */
  reworded: number;
  /** Base directives kept in the same or stronger words. */
  unchanged: number;
  /** Why the comparison is not whole, when it is not: a directive it did not reach is not known to be kept. Absent when whole. */
  incomplete?: string[];
};

/**
 * #493: one inline `promptci-ignore` annotation, by where it is written: `file`
 * is repo-relative with forward slashes (the absolute path for a file a caller
 * built by hand), `line` is the line its comment starts on.
 */
export type IgnoreAnnotationRef = { file: string; line: number };

/**
 * #493: the end dates of inline `promptci-ignore` annotations, judged against
 * the scan date (`ScanInput.asOf`). An annotation may carry `until=YYYY-MM-DD`,
 * the last day it hides anything, at most 90 days after the scan date. One that
 * hides a finding of a security check (a registry entry whose categories
 * include `security`) is expected to carry it. Every list is in file order as
 * scanned, then line order, and is absent when empty. `findings` holds finding
 * ids.
 */
export type ReportIgnores = {
  /** The scan date the end dates were judged against. Present when an annotation has `until` and the scan was given a date. */
  asOf?: string;
  /**
   * Annotations whose `until` holds on `asOf`, with the findings each one hides
   * (a finding two annotations cover is listed under the first). `daysLeft` is
   * `until` minus `asOf` in days, 0 on the last day.
   */
  dated?: Array<IgnoreAnnotationRef & { until: string; daysLeft: number; findings: string[] }>;
  /**
   * Annotations whose `until` does not hold, so they hide nothing: `lapsed`
   * (`until` is before `asOf`), `too-far` (`until` is more than 90 days after
   * `asOf`; `daysAhead` says how many) or `no-scan-date` (the scan was given no
   * `asOf` to judge it against). `findings` are the reported findings the
   * annotation would otherwise hide.
   */
  notApplied?: Array<
    IgnoreAnnotationRef & { until: string; why: 'lapsed' | 'too-far' | 'no-scan-date'; daysAhead?: number; findings: string[] }
  >;
  /**
   * Annotations with no `until` that cover a reported finding of a security check,
   * with those findings. Only an annotation with `until` hides one (since 0.6.0).
   */
  undatedSecurity?: Array<IgnoreAnnotationRef & { findings: string[] }>;
};

/**
 * #491: a time-boxed deferral of one check. While the scan date (`ScanInput.asOf`)
 * is on or before `until`, the check's findings are listed under
 * `checks.deferred` and are not scored, gated on or baselined. After `until` the
 * deferral no longer applies and the findings are reported as usual.
 */
export type CheckDeferral = {
  /** The last day the deferral holds: an absolute UTC date, `YYYY-MM-DD`, at most 90 days after the scan date. */
  until: string;
  /** Why the check is deferred. Required and not blank. */
  reason: string;
};

/**
 * #460: one check's setting in the `checks` config: `"off"` drops its findings
 * (they are not reported, baselined, gated on or scored), and
 * `{ "severity": ... }` reports every one of its findings at that severity.
 *
 * #491: `{ "defer": { "until", "reason" } }` sets a check aside until a date; it
 * may be combined with `severity`, which applies once the deferral has lapsed. A
 * security check (a registry entry whose categories include `security`) cannot
 * be `"off"`, and a severity for it is a floor: a finding is reported at the
 * higher of that and the severity the check computed.
 */
export type CheckSetting =
  | 'off'
  | { severity: IssueSeverity; defer?: CheckDeferral }
  | { severity?: IssueSeverity; defer: CheckDeferral };

/**
 * #460: the `checks` key of `.promptci/config.json`, keyed by rule-registry id
 * (`RULE_REGISTRY[n].id`, the "Finding id" column of Docs/detector-catalog.md
 * without its `-<hash>` or `:<key>` part). Sparse: a check not named keeps its
 * defaults. Validate untrusted input with `parseCheckOverrides`.
 */
export type CheckOverrides = Readonly<Record<string, CheckSetting>>;

/** #460: the `checks` block of a scan report. */
export type ReportChecks = {
  /**
   * The agents with an instruction file of their own in the scan, in `AGENT_IDS`
   * order. Empty when none was found (the scan then reads the files as one
   * generic context).
   */
  detectedAgents: AgentId[];
  /**
   * How many checks applied: registry entries that are about every agent or
   * about a detected one, less those turned off. A check that reported a finding
   * in this scan counts even when its agent was not detected (a skill's checks on
   * a repository with skills and no `CLAUDE.md`). The opt-in `action-pin` check
   * counts only when it was turned on.
   */
  applicable: number;
  /** Registry ids turned off in `checks`, in registry order. Empty when none. */
  disabled: string[];
  /**
   * Checks whose findings are reported at a configured severity, in registry
   * order. `defaultSeverity` is the registry's (`varies` when the check sets it
   * per finding). Empty when none. A check that is also `disabled` is not listed.
   */
  overridden: Array<{ id: string; severity: IssueSeverity; defaultSeverity: IssueSeverity | 'varies' }>;
  /**
   * #491: the scan date the deferrals were judged against (`ScanInput.asOf`, a
   * `YYYY-MM-DD` UTC date). Present only when `checks` defers a check.
   */
  asOf?: string;
  /**
   * #491: the deferrals that hold on `asOf`, in registry order, each with the
   * findings it set aside. Those findings are not in `issues`, and are not
   * scored, gated on or baselined. `daysLeft` is `until` minus `asOf` in days (0
   * on the last day). `findings` is empty when the check found nothing. Absent
   * when no deferral holds.
   */
  deferred?: Array<{ id: string; until: string; reason: string; daysLeft: number; findings: PromptCiIssue[] }>;
  /**
   * #491: the deferrals whose `until` is before `asOf`, in registry order. They no
   * longer apply: the check's findings are reported as usual. Absent when none.
   */
  lapsed?: Array<{ id: string; until: string; reason: string }>;
};

export type ScanMetrics = {
  /**
   * The instruction tokens one agent sends with each request: the size of the
   * largest per-agent always-loaded context (see `largestContextAgent`), scaled
   * by that agent's factor (`tokenEstimator`).
   */
  estimatedInstructionTokens: number;
  instructionFileCount: number;
  largestInstructionFiles: Array<{
    path: string;
    estimatedTokens: number;
  }>;
  /**
   * #270: the agent whose context the three figures above describe, the largest
   * per-agent always-loaded context ("Claude Code"), and its working directory
   * when that is not the repository root. Absent when no agent's own
   * instruction file was scanned (the figures then cover every loaded file).
   */
  largestContextAgent?: string;
  largestContextCwd?: string;
  /** #270: each agent's largest always-loaded context. Absent when no agent's own file was scanned. */
  agentContexts?: Array<{ agent: string; cwd?: string; fileCount: number; estimatedTokens: number }>;
  /**
   * #625: how the token figures were estimated: the estimator, the version of the
   * per-agent factor table, each detected agent's factor, and a plain-language
   * accuracy note. The figures given for a named agent (`estimatedInstructionTokens`,
   * `largestInstructionFiles`, `agentContexts`, `estimatedAddressableTokens`, and
   * `effectiveContext` and `estimatedCost` on the report) are scaled by that
   * agent's factor; the on-demand and reference-doc totals, and a file's or a
   * finding's own `estimatedTokens`, are not. Set by every scan and by
   * `context analyze`; optional only because reports built before it existed,
   * and hand-built reports, do not carry it.
   */
  tokenEstimator?: TokenEstimatorInfo;
  // Load-on-demand skill, subagent, command and prompt bodies, reported separately
  // so they do not inflate the always-loaded instruction totals above. Omitted when zero.
  onDemandFileCount?: number;
  estimatedOnDemandTokens?: number;
  // README, CONTRIBUTING and the other human-facing docs that no CLAUDE.md imports:
  // scanned, but no agent loads them on its own, so they are left out of the
  // always-loaded totals above. Omitted when zero.
  referenceDocFileCount?: number;
  estimatedReferenceDocTokens?: number;
  /**
   * Upper bound on tokens that removing or condensing flagged text could save:
   * tokens in the lines flagged by duplicate, context_bloat, stale_instruction,
   * conflict, vague_guidance and structure findings, in always-loaded files only,
   * overlapping ranges counted once. Never exceeds `estimatedInstructionTokens`.
   * Scaled by the headline agent's factor, like that figure (`tokenEstimator`).
   * Whole-file findings (a location with no line range, such as total-size
   * bloat or a version conflict) contribute 0. For a duplicate or conflict with
   * several located sections the largest is excluded, since fixing keeps one
   * copy. Baselined findings count (the text is still there); suppressed
   * findings do not.
   * Set by `scan()`; absent from `context analyze`, which runs no detectors.
   */
  estimatedAddressableTokens?: number;
};

/**
 * R1: report.json intentionally omits InstructionFile's `content` and
 * `sections` fields for each scanned file (they'd bloat the JSON with
 * duplicated file content). The old JSON serializer built this compact shape
 * ad hoc while still stamping `schemaVersion: '0.1'` (ScanReport's version),
 * so any consumer that parsed report.json and typed it as `ScanReport` got
 * `undefined` for `.filesScanned[i].content`/`.sections` despite TypeScript
 * saying those fields are required strings/arrays.
 *
 * This type names the ACTUAL compact shape `generateJsonReport` produces, so
 * consumers (the web dashboard, eval tooling) can import and use the type
 * that matches what's really on disk, instead of the full in-memory
 * `ScanReport`/`InstructionFile` types.
 */
export type CompactFileSummary = Pick<InstructionFile, 'path' | 'fileType' | 'lineCount' | 'charCount' | 'estimatedTokens'> & {
  /** Repo-relative path of the file this entry is a symlink to (aliases only). */
  aliasOf?: string;
};

/**
 * `newIssues` and `baselinedIssues` are left out as well: they exist on the
 * in-memory report of a scan run with a baseline, and `generateJsonReport` does
 * not write them. report.schema.json is generated from this type (#462), so a
 * key listed here is a key the published schema promises.
 */
export type ScanReportJson = Omit<ScanReport, 'filesScanned' | 'newIssues' | 'baselinedIssues'> & {
  filesScanned: CompactFileSummary[];
};

export type BaselineEntry = {
  id: string;
  category: string;
  title: string;
  filePaths: string[];
  /**
   * Severity recorded when the issue was baselined.
   * If the current scan produces the same fingerprint but a higher severity,
   * the issue is treated as worsened (i.e. new).
   */
  severity: string;
  fingerprint: string;
};

export type Baseline = BaselineEntry[];

/**
 * #624: a directive comparison for `ScanInput.directiveComparison`. `diff` is
 * what `diffDirectiveInventories` or `diffDirectivesForChanges` returns, with
 * the scanned directory as the head side; the scan does not check that it is
 * about the scanned directory. A file path in it is relative to the scan root.
 */
export type DirectiveComparisonInput = {
  /** What the base side is, for the report: "origin/main (1a2b3c4d)", a directory. */
  base: string;
  diff: Pick<DirectiveDiff, 'directives' | 'summary' | 'incomplete'>;
};

export type ScanInput = {
  repoPath: string;
  projectType?: ProjectType;
  include?: string[];
  exclude?: string[];
  baseline?: Baseline;
  contextBudget?: number;
  fileContextBudget?: number;
  /**
   * FEAT-012: a target-model preset name (e.g. `claude-opus-5`) that scales the
   * context-bloat thresholds to that model's context window. An explicit
   * `contextBudget`/`fileContextBudget` always overrides the preset. Surfaced
   * as the `targetModel` config key and `--target-model` flag.
   */
  targetModel?: string;
  /**
   * FEAT-004: `warning` reports every vague-guidance finding as a scored warning.
   * Unset or `info`, vague guidance is an unscored info hint (#372). Surfaced as
   * the `vagueGuidanceSeverity` config key.
   */
  vagueGuidanceSeverity?: 'info' | 'warning';
  /**
   * #370: run the `action-pinning` check (GitHub Actions `uses:` refs not
   * pinned to a commit SHA). Off by default: it reads CI configuration, not the
   * instruction files an agent loads. Surfaced as the `actionPinning` config key.
   */
  actionPinning?: boolean;
  /**
   * Set aside the hints of cross-reference checks (rule-registry entries with
   * `evidenceType: 'cross-reference'`): they move from `issues` to
   * `ScanReport.hiddenHints`. Off by default, so a library caller gets every
   * finding; the CLI's `scan` turns it on unless `crossReferenceHints` is set.
   */
  hideCrossReferenceHints?: boolean;
  /**
   * #460: per-check configuration, keyed by rule-registry id: `"off"`, or
   * `{ severity }` or `{ defer }` (#491, which needs `asOf`). Applied to the
   * findings before inline suppression, baseline matching, the health score and
   * top fixes, so every consumer of the report sees the same severities. An id that is not in the registry, or a malformed
   * setting, makes `scan` reject with an `Error` naming the key. A severity for
   * `action-pin` also turns that opt-in check on; `"off"` wins over
   * `actionPinning: true`. Surfaced as the `checks` config key.
   */
  checks?: CheckOverrides;
  /**
   * #491: the scan date, a `YYYY-MM-DD` UTC date, which every `defer` in `checks`
   * is judged against. Core never reads the clock, so the caller states the date:
   * the same files and the same `asOf` give the same findings. Required when
   * `checks` defers a check (`scan` rejects otherwise).
   *
   * #493: also what the `until=` of an inline `promptci-ignore` is judged
   * against. A scan with no `asOf` does not reject for that: an annotation with
   * `until` then hides nothing, and `report.ignores.notApplied` says so. Unused
   * when nothing is deferred and no annotation has `until`. The CLI passes
   * today's UTC date, or `PROMPTCI_AS_OF`.
   */
  asOf?: string;
  /**
   * #624: a comparison of this directory's directives (rules and commands) with
   * a base: an earlier revision, or the files before an edit. Every directive
   * the comparison reports as `lost` becomes a scored `lost-directive-<hash>`
   * finding, so an edit that deletes rules lowers the health score. Without it
   * the score counts no removed rule. See {@link DirectiveComparisonInput}.
   */
  directiveComparison?: DirectiveComparisonInput;
  /**
   * #464: entries added to the built-in data tables, by table name. Add-only: a
   * built-in entry cannot be removed or changed. The entries belong to this scan
   * alone. An unknown table, a malformed entry or a key a built-in entry already
   * uses makes `scan` reject with an `Error` naming it. A finding an added entry
   * produces says so in its evidence. Surfaced as the `dataTables` config key.
   */
  dataTables?: UserDataTables;
  /**
   * #398: read the repository's git history (one local `git log`, no network)
   * so a dead-reference finding can say where a renamed file went, with an
   * edit, or in which commit it was removed. On by default; it only runs when
   * a dead reference is found, the scan root is the top of a git work tree and
   * the clone is not shallow. `false` never runs git. Always off with
   * `knownPaths`, whose directory on disk is not the repository.
   */
  gitHistory?: boolean;
  /**
   * #349: the `pricing` block of `.promptci/config.json` (default model, the
   * repository's own rates, sessions per month) for the estimated-cost section.
   */
  pricing?: PricingInput;
  /**
   * #349: the `--model` flag, pricing every agent's context at this model for
   * one run. Overrides `pricing.defaultModel`.
   */
  pricingModel?: string;
  /**
   * pcic-csf: the repo-relative POSIX paths the repository holds, as a file
   * inventory the scan consults BEFORE the filesystem for every existence
   * check (a documented command's script, a dead reference, a skill's bundled
   * file, `.env`, `supabase/migrations`, a build directory, `.gitignore`).
   *
   * For a caller that does not have the repository on disk: a hosted scan
   * fetches the instruction files into a temp directory and leaves everything
   * else unfetched, so without this every other path reads as missing and the
   * scan reports references and commands as broken that are merely absent from
   * the temp dir. Listing files is enough — every directory on the way to a
   * listed file is implied.
   *
   * Paths are normalized (backslashes read as separators, `./` dropped); an
   * absolute path, or one climbing out of the repository with `..`, is ignored.
   * An entry with a trailing slash names a directory that holds no files of its
   * own. Leave unset for an ordinary scan of a checkout.
   *
   * One caveat worth knowing: a file LISTED here but not fetched is "known to
   * exist, contents unavailable", and the checks that need its contents go
   * quiet rather than guess. For `.gitignore` that is every reference the
   * repository's ignore rules could have covered — so fetch `.gitignore`
   * alongside the instruction files rather than only listing it, or the
   * dead-reference findings go with it. The same holds for `package.json` and
   * `Makefile`: listed-and-fetched gives full checking, listed-only gives
   * silence, and omitted-from-a-complete-list means "absent".
   */
  knownPaths?: ReadonlySet<string> | readonly string[];
  /**
   * True when `knownPaths` is the WHOLE repository: a path it does not list is
   * then genuinely absent and the filesystem is never consulted for one.
   * False/unset treats the list as a partial view — a listed path is known to
   * exist, and an unlisted one is still looked for on disk. Ignored without
   * `knownPaths`.
   */
  knownPathsComplete?: boolean;
};
