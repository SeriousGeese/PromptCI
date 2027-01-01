# @promptci/core public API

`@promptci/core` exports everything from one entry point, `@promptci/core`. This page splits
those exports into two groups:

- **Supported exports** are the contract. The CLI and the hosted dashboard are built on them, and
  they change only under the [versioning policy](#versioning-policy) below.
- **Internal exports** are exported only because the CLI, the tests or an older consumer reached
  them once. They can change or disappear in any release. Do not build on them.

Nothing is exported from a subpath, and deep imports (`@promptci/core/dist/...`) are not part
of the API: the package's `exports` map does not allow them.

`packages/core/tests/public-api.test.ts` reads the built package's root entry and fails when its
exports differ from the two tables on this page. Adding, removing or renaming an export therefore
means updating this page in the same change, and choosing which table the name belongs in. After
`pnpm build`, refresh the snapshot with
`pnpm vitest run packages/core/tests/public-api.test.ts -u` and review its diff.

## Versioning policy

Before 1.0:

- **Removing a supported export, or changing it incompatibly** (a renamed or removed parameter or
  field, a narrower return type, different behaviour a caller relies on) bumps the **minor**
  version, for example 0.4.x to 0.5.0. The CHANGELOG entry for that release names the symbol and
  says what to use instead.
- **Adding a supported export, or a compatible change** (a new optional parameter or field) can
  ship in a patch release.
- **Internal exports carry no guarantee.** They can change or go in any release, but the
  CHANGELOG still notes a removal so a consumer that reached one is not surprised.

After 1.0 the usual semver rules apply: removing or breaking a supported export is a major
release.

A supported type covers its fields. A type named only inside a supported signature is covered
through that signature even when it is not listed here.

## Supported exports

Kind is `value` for anything that exists at runtime (functions, constants, classes) and `type`
for type-only exports.

### Scanning

Run a scan, or build the context and run the detectors yourself.

| Export | Kind | What it is |
| --- | --- | --- |
| `scan` | value | Scans a repository and returns a `ScanReport`. The main entry point. |
| `ScanInput` | type | What `scan`, `buildRepoContext`, `scanFiles` and `analyzeContext` take. |
| `ScanReport` | type | What `scan` returns. |
| `ScanReportJson` | type | The shape `generateJsonReport` writes. [report.schema.json](report-schema.md) is generated from it. |
| `buildRepoContext` | value | Reads a repository into the context `runDetectors` takes. |
| `RepoContext` | type | The context `buildRepoContext` returns. Pass it to `runDetectors`; its fields are not supported (see below). |
| `runDetectors` | value | Runs every built-in detector on a `RepoContext` and returns the raw findings (no suppressions or scoring). |
| `scanFiles` | value | Finds and reads the instruction files `scan` would scan: each text once, without the symlinked names that lead to it. |
| `scanFilesWithAliases` | value | The same files with the symlinked names of each (`AGENTS.md -> CLAUDE.md`). An agent reads a file by each of its names, so pass `aliases` on to `optimizeContext`. |
| `ScanFilesResult` | type | What `scanFilesWithAliases` returns: `files`, `aliases` and the paths it was refused. |
| `normalizeKnownPath` | value | Normalizes one path for a `ScanInput.knownPaths` list, the way the scan does. |
| `KnownPaths` | type | The shape of `ScanInput.knownPaths`. |
| `selectScanPaths` | value | Chooses which paths of a file inventory a scan should read. |
| `ScanPathEntry` | type | One inventory entry for `selectScanPaths`. |
| `SelectScanPathsOptions` | type | Options for `selectScanPaths`. |
| `SelectScanPathsResult` | type | Result of `selectScanPaths`. |
| `commitHookFilesPattern` | value | A regular expression (Python `re` and POSIX ERE) matching the files whose change makes a commit hook worth running. |
| `detectProjectType` | value | Detects the project type of a repository. |
| `PROJECT_TYPES` | value | Every `ProjectType` value. |
| `ProjectType` | type | A project type (`typescript`, `python`, `go`, ...). |

### Findings

The finding type and the types its fields and the report use.

| Export | Kind | What it is |
| --- | --- | --- |
| `PromptCiIssue` | type | One finding. |
| `IssueCategory` | type | A finding's category. |
| `IssueSeverity` | type | A finding's severity: `info`, `warning`, `high` or `critical`. |
| `FixEdit` | type | One edit of a finding's fix. |
| `FileMigration` | type | A file move or rename a fix proposes. |
| `FingerprintBasis` | type | What a finding's fingerprint is computed from, when it differs from what is shown. |
| `TopFix` | type | One entry of a report's top fixes. |
| `ScanMetrics` | type | A report's metrics. |
| `ScanTrend` | type | A report's change since the previous scan. |
| `InstructionFile` | type | One scanned instruction file. |
| `InstructionSection` | type | One section of an instruction file. |
| `FileType` | type | The kind of an instruction file. |
| `CompactFileSummary` | type | The per-file summary in `ScanReportJson`. |
| `EffectiveContext` | type | What each agent loads, as reported in `ScanReport`. |
| `EffectiveAgentContext` | type | One agent's part of `EffectiveContext`. |
| `EffectiveWorkingDirectory` | type | One working directory in `EffectiveAgentContext`. |
| `EffectiveFile` | type | One loaded file in `EffectiveContext`. |
| `IgnoredInstructionFile` | type | A file an agent does not load, with the reason. |

### Scoring

| Export | Kind | What it is |
| --- | --- | --- |
| `computeHealthScore` | value | The 0-100 health score for a list of findings. |
| `selectTopFixes` | value | The top fixes for a list of findings. |
| `UNSCORED_TAG` | value | The tag on a finding that does not count toward the score. |
| `LOST_DIRECTIVE_TAG` | value | The tag on every possible-lost-rule finding (`lost-directive-<hash>`). Those findings share one deduction bucket, capped at 40 points. |
| `LOST_COMMAND_TAG` | value | The tag on a possible-lost-rule finding whose rule named a command to run. It costs twice the points. |
| `LOST_PROHIBITION_TAG` | value | The tag on a possible-lost-rule finding whose rule was a prohibition. It costs twice the points. |
| `scoreLabel` | value | The label for a score: `Healthy`, `Fair`, `Needs attention` or `Unhealthy`. |

### Reports

| Export | Kind | What it is |
| --- | --- | --- |
| `generateMarkdownReport` | value | Renders a report as Markdown. |
| `generateJsonReport` | value | Renders a report as JSON. |
| `generateSarifReport` | value | Renders a report as SARIF 2.1.0. |
| `writeReport` | value | Writes the Markdown and JSON reports under `.promptci/`, archiving the previous ones. |
| `WriteReportOptions` | type | Options for `writeReport`. |
| `HistoryEntry` | type | One entry of the report history index. |

### Baselines

| Export | Kind | What it is |
| --- | --- | --- |
| `createBaseline` | value | Builds a baseline from findings. |
| `filterNewIssues` | value | Splits findings into new and baselined against a baseline. |
| `computeFingerprint` | value | A finding's fingerprint. |
| `earlierFingerprints` | value | The fingerprints earlier releases gave the same finding, which a baseline entry may still carry. |
| `assertValidBaseline` | value | Throws unless a parsed value is a valid baseline. |
| `Baseline` | type | A baseline file's contents. |
| `BaselineEntry` | type | One baseline entry. |

### Fixes

| Export | Kind | What it is |
| --- | --- | --- |
| `applyFixRecipe` | value | Applies a finding's fix recipe and returns the file changes. |
| `isRepairable` | value | Whether a finding has a fix recipe. |
| `isOptInRecipe` | value | Whether a finding's recipe runs only on request. |
| `isScriptRenameRecipe` | value | Whether a finding's recipe renames a script. |
| `isOptInMigration` | value | Whether a finding's recipe is an opt-in file migration. |
| `requiresOptIn` | value | Whether a finding's fix needs an explicit opt-in. |
| `planMirrorImport` | value | Plans the edits that replace a mirrored copy of `AGENTS.md` with an import. For a finding the user picked. |
| `MirrorImportPlan` | type | Result of `planMirrorImport`. |
| `subsetImportCaveat` | value | The caveat text for an import that covers only part of a file. |
| `FileChange` | type | One file change a fix makes. |

### Custom rules

| Export | Kind | What it is |
| --- | --- | --- |
| `loadCustomRules` | value | Loads `.promptci/custom-rules.json` from a repository. |
| `parseCustomRules` | value | Validates parsed custom-rules JSON. |
| `runCustomRules` | value | Runs custom rules over instruction files. Its optional `model` argument is internal. |
| `CustomRulesError` | value | The error a malformed rules file throws. |
| `CUSTOM_RULES_FILE` | value | The rules file path. |
| `CUSTOM_RULE_TYPES` | value | Every custom rule type. |
| `CustomRule` | type | One custom rule. |
| `CustomRuleType` | type | A custom rule type. |

### Context analysis

| Export | Kind | What it is |
| --- | --- | --- |
| `analyzeContext` | value | Summarizes a repository's instruction context (`promptci context`). |
| `ContextAnalysis` | type | Result of `analyzeContext`. |
| `optimizeContext` | value | Proposes moving the text around the directives of volatile or large sections out of instruction files (`promptci context optimize`). |
| `OptimizeOptions` | type | Options for `optimizeContext`. |
| `OptimizeResult` | type | Result of `optimizeContext`: the file changes, the sections it looked at, each rewritten file's size, and one `CodexLimitOutcome` for each `AGENTS.md` chain that was over Codex's byte limit. |
| `OptimizedSection` | type | One section `optimizeContext` looked at: whether it moved, was split or was left in place, where each line goes, and for a section that moved for Codex's byte limit the session it moved for (`limitCwd`). |
| `OptimizedLine` | type | One line of an `OptimizedSection`: its text, whether it stays, moves or is kept in both files, and the directive that starts on it. |
| `OptimizedFileSize` | type | The size of one rewritten instruction file before and after. |
| `CodexLimitOutcome` | type | What `optimizeContext` did about one `AGENTS.md` chain that was still over Codex's byte limit after the usual moves: its size before and after, how many sections moved for it, and the directives Codex still does not read whole. A file Codex reads twice is in `files` twice, and its bytes count twice. |
| `DirectivePastLimit` | type | One directive Codex does not read whole because of that limit: its file, its line on disk and after the changes, its kind and its text. `cut` is set on the one the limit cuts through, with how many of its bytes Codex reads. |
| `KeepUnit` | type | What `optimizeContext` keeps around a directive: its whole paragraph or list item (`blocks`) or only its sentence (`sentences`). |
| `TARGET_MODELS` | value | Every `TargetModel` name. |
| `TargetModel` | type | A target model name for budget presets. |
| `resolveTargetModel` | value | Resolves a target model name, or `undefined`. |

### Directives

What the instruction files ask of an agent, which agent can reach each rule, and what an edit did
to them (#623). `promptci diff` and the check that `promptci fix` and
`promptci context optimize --write` run on their own output are built on these. Matching is a
heuristic, so the statuses of a given pair of trees can change in a minor release.

| Export | Kind | What it is |
| --- | --- | --- |
| `extractDirectives` | value | Lists the directives of one Markdown file: rule sentences and the commands under command-like headings. |
| `classifyLine` | value | The directive kind of one line, or `null`. |
| `Directive` | type | One directive: kind, text, normalized text, line, file, nearest heading and the commands, paths and flags it names. |
| `DirectiveKind` | type | `must`, `must_not`, `should`, `should_not`, `command` or `sequence`. |
| `directiveStrength` | value | `strong` or `soft`: whether a directive is stated firmly or as a preference. |
| `buildDirectiveInventory` | value | Lists the directives of the given files and of the documents they point at, with each agent's reach. |
| `InventoryInput` | type | What `buildDirectiveInventory` takes. |
| `readDirectiveInventory` | value | Reads a directory with the scan's own discovery and returns its `DirectiveInventory`. |
| `DirectiveInventory` | type | The agents judged, every directive with its reach, the files read, and what was left unread. |
| `InventoryDirective` | type | A `Directive` with its strength and one `AgentReach` per agent. |
| `AgentReach` | type | How one agent comes to a directive: the reach, the reason in words, and the line that points at the file. |
| `DirectiveReach` | type | `always`, `on_demand` or `not_loaded`. |
| `diffDirectiveInventories` | value | Compares a base inventory with a head inventory and gives every base directive a status. |
| `DirectiveDiff` | type | Result of `diffDirectiveInventories`: the changes, the head directives that are new (`null` when the comparison stopped early), and a summary. |
| `DirectiveDiffOptions` | type | Options of a comparison: `maxComparisons`, after which the result is incomplete. |
| `DirectiveChange` | type | One base directive: its status, its place before and after, the match and its reason, and each agent's reach on both sides. |
| `DirectivePlace` | type | Where a directive stands on one side: file, line, heading, kind, strength, text and reach. |
| `DirectiveMatch` | type | Why a head directive was read as the base directive: same text, reworded or the same command. |
| `DirectiveStatus` | type | `unchanged`, `reworded`, `moved`, `weakened` or `lost`. |
| `DirectiveFailLevel` | type | A status a caller can fail on: `reworded`, `moved`, `weakened` or `lost`. |
| `DIRECTIVE_FAIL_LEVELS` | value | The fail levels, least severe first: failing on one fails on every later one. |
| `diffDirectivesForChanges` | value | Compares a directory as it is with the directory as a list of `FileChange`s would leave it. Writes nothing. |
| `checkDirectivesKept` | value | Whether a list of `FileChange`s keeps every directive: the ones it would lose, the ones it would move out of the always-loaded files, and whether the comparison is complete. A command replaced where it stands is not counted as lost. |
| `DirectiveCheck` | type | Result of `checkDirectivesKept`: `lost`, `moved` and `incomplete`. A caller that writes the changes should refuse when `lost` or `incomplete` is not empty. |
| `agentLabel` | value | An agent id of an inventory as people write it ("Claude Code"). |
| `DirectiveComparisonInput` | type | A directive comparison for `ScanInput.directiveComparison`: `base`, a label for the report, and `diff`, what `diffDirectiveInventories` or `diffDirectivesForChanges` returned with the scanned directory as the head side. |
| `ReportDirectiveComparison` | type | The `directiveComparison` block of a `ScanReport`: the base's label, how many base directives are lost, weakened, moved, reworded and unchanged, how many of the lost ones are scored findings, and `incomplete` when the comparison is not whole. |


**A lost directive in the health score (#624).** On its own the score counts no removed rule: a
shorter file has fewer findings, so deleting instructions can raise it. Pass a comparison to
`scan` and every directive it reports as `lost` becomes a scored `lost-directive-<hash>` finding
(`warning`, category `missing_context`):

```ts
import { scan, readDirectiveInventory, diffDirectiveInventories } from '@promptci/core';

const diff = diffDirectiveInventories(
  await readDirectiveInventory({ repoPath: baseDir }),
  await readDirectiveInventory({ repoPath: headDir }),
);
const report = await scan({ repoPath: headDir, directiveComparison: { base: 'origin/main', diff } });
report.directiveComparison; // { base: 'origin/main', lost: 3, scored: 3, weakened: 0, moved: 0, reworded: 0, unchanged: 4 }
```

- An ordinary rule costs 3 points, and a command or a prohibition 6 (`LOST_COMMAND_TAG`,
  `LOST_PROHIBITION_TAG`). All of them together cost at most 40 (`LOST_DIRECTIVE_TAG`).
- `weakened`, `moved` and `reworded` directives are counted in `report.directiveComparison` and are
  not findings.
- `report.directiveComparison.lost` is the comparison's count. `scored` is how many of those are
  findings of the report that cost points: `lost` less the ones suppressed with a reason, turned off
  or deferred, and the ones with the same words in the same file as another.
- `readDirectiveInventory` lists in `incomplete` the instruction files, and the documents they point
  to, that are there and that the system refused to open (permission denied). A comparison made
  from such an inventory is incomplete, and the report says so.
- The finding goes through `checks`, inline `promptci-ignore`, the baseline and `--fail-on` like any
  other. It names the file the rule was in. When the scan does not read that file it names the
  instruction files at the scan root, so an inline ignore there can accept the removal.
- `scan` does not check that the comparison is about the directory it scans. Read both sides with
  the same `include`, `exclude` and `projectType`, the base's, as `promptci scan --base` does.
- Without `directiveComparison` nothing changes: no finding, the same score, no
  `report.directiveComparison`.

### Estimated cost

The API-equivalent cost of each agent's always-loaded context (#349). `scan` sets it as
`ScanReport.estimatedCost`; these exports let a caller price metrics itself.

| Export | Kind | What it is |
| --- | --- | --- |
| `estimateCost` | value | Prices each agent context in `ScanMetrics`, or `undefined` when nothing can be priced. |
| `EstimateCostOptions` | type | Options for `estimateCost`: pricing config, `--model`, `targetModel`. |
| `CostEstimate` | type | Result of `estimateCost`; `ScanReport.estimatedCost`. |
| `AgentCostEstimate` | type | One agent context's model, rates, price source and costs. |
| `CostFigures` | type | A cost uncached and with cache reads, in USD. |
| `PricingInput` | type | The `pricing` block of `.promptci/config.json`. |
| `ConfiguredModelPrice` | type | A repository's own rates for one model. |
| `MODEL_PRICES` | value | The bundled price snapshot, each entry citing its vendor page. |
| `ModelPrice` | type | One snapshot entry. |
| `PricedModel` | type | A model id the snapshot prices. |
| `PRICED_MODELS` | value | Every `PricedModel` id. |
| `PRICE_SNAPSHOT_DATE` | value | The date the snapshot prices were read. |
| `AGENT_DEFAULT_MODELS` | value | The model each agent is priced at when nothing is configured. |
| `isPriceableModel` | value | Whether the snapshot or the configured rates price a model. |
| `resolvePricedModel` | value | Resolves a snapshot model id, or `undefined`. |

### Token estimates

How a report's token figures are estimated (#625): characters ÷ 4, times a per-agent factor from a
versioned table. `scan` and `analyzeContext` set it as `ScanMetrics.tokenEstimator`. See
[token-estimates.md](token-estimates.md).

| Export | Kind | What it is |
| --- | --- | --- |
| `TokenEstimatorInfo` | type | `ScanMetrics.tokenEstimator`: the estimator, the factor version, each detected agent's factor and an accuracy note. |
| `AgentTokenFactorInfo` | type | One agent's factor in `TokenEstimatorInfo`. |
| `TOKEN_ESTIMATOR` | value | The estimator's name, `chars/4`. |
| `TOKEN_FACTOR_VERSION` | value | The version of the bundled factor table, `"2026-12-25"` now; `"0"` means no factor has been fitted. |
| `describeTokenEstimator` | value | A `TokenEstimatorInfo` in one line, as the scan summary prints it. |

### Paths and files

| Export | Kind | What it is |
| --- | --- | --- |
| `isWithinRoot` | value | Whether a path stays inside a root. |
| `resolveReadableWithinRoot` | value | Resolves a path to read inside a root, following symlinks, or `null`. |
| `writeTargetWithinRoot` | value | Whether a write target stays inside a root. |
| `PROMPTCI_GITIGNORE_BLOCK` | value | The `.gitignore` block for PromptCI's report output. |
| `renderPromptCiGitignore` | value | That block with a given line ending. |

### Single detectors and manifest readers

| Export | Kind | What it is |
| --- | --- | --- |
| `detectInlineSecrets` | value | Runs only the inline-secrets detector on a `RepoContext`. |
| `readPythonVersion` | value | Reads the Python version a `pyproject.toml` requires. |
| `readPythonLibraryVersion` | value | Reads the version of one library a `pyproject.toml` requires. |
| `readNodeEngineVersion` | value | Reads the Node.js major version a `package.json` `engines.node` value requires. |
| `readJsLibraryVersion` | value | Reads the major version of one package a `package.json` depends on. |
| `isBelowFloor` | value | Whether a version, given as numbers at the floor's precision, is below a `VersionFloor`. |
| `ManifestVersionReading` | type | Result of the four `read...Version` functions above. |
| `VersionFloor` | type | The version floor in a `ManifestVersionReading`. |

### Check provenance

Where each check's claims come from.

| Export | Kind | What it is |
| --- | --- | --- |
| `CHECK_PROVENANCE` | value | Every provenance record. |
| `provenanceFor` | value | The provenance records of one detector. |
| `provenanceStatus` | value | What a record stands on: `repo-fact`, `sourced`, `unverified`, `contested` or `refuted`. |
| `CheckProvenance` | type | One provenance record. |
| `ProvenanceStatus` | type | Result of `provenanceStatus`. |
| `ProvenanceKind` | type | A record's kind. |
| `ProvenanceSource` | type | One source a record cites. |
| `ProvenanceThreshold` | type | One threshold a record documents. |
| `ProvenanceTool` | type | A tool a record applies to. |
| `SourceStance` | type | How a source bears on a claim: `supports`, `contradicts` or `context`. |

### Rule registry

One entry per check: the one source for a check's id, the detectors that emit it, its categories,
default severity, scored or hint status and the agents it is about. It is metadata, read by
documentation and tooling. No detector reads it; the scan uses it only to match findings to the
ids in [`checks`](#check-configuration) and to count the checks that applied. An entry whose id
stands for several checks lists them in `covers`. [detector-catalog.md](detector-catalog.md)
lists every entry.

An entry stands for one finding-id shape, the finest grain an id resolves to. `idForm` says how a
finding id is built from the entry's `id`: `exact` (the id itself), `hashed` (`<id>-<12 hex digits>`)
or `keyed` (`<id>:<key>`). `defaultSeverity` and `scoring` are `varies` where the check sets them per
finding, and `categories` lists every category it can carry. No finding id matches two entries.

```ts
import { RULE_REGISTRY, findRule } from '@promptci/core';

const rule = findRule(issue.id); // RuleEntry | undefined
if (rule && rule.scoring === 'hint') {
  // reported, but it costs no health-score points
}
for (const entry of RULE_REGISTRY) {
  // fixed order: by detector in scan order, then the suppression check
}
```

| Export | Kind | What it is |
| --- | --- | --- |
| `RULE_REGISTRY` | value | Every check, frozen, in a fixed order. |
| `findRule` | value | The entry for a finding id (`PromptCiIssue.id`), or `undefined` when no check has that id shape. |
| `rulesForDetector` | value | The entries one detector emits, in registry order. |
| `matchingRules` | value | Every entry a finding id matches: at most one. For a consumer that wants to check that itself. |
| `SUPPRESSION_DETECTOR_ID` | value | The detector name of the scan's own `promptci-ignore` annotation check, which is not a detector. |
| `RuleEntry` | type | One registry entry. |
| `RuleIdForm` | type | How a finding id is built from an entry's `id`: `exact`, `hashed` or `keyed`. |
| `RuleScoring` | type | `scored`, `hint` or `varies`. |
| `RuleEvidence` | type | `cross-reference`, the value of `RuleEntry.evidenceType`: the check reads a mention in the prose as a claim and compares it with something else, so the scan reports its findings as hints. See [The evidence policy](#the-evidence-policy). |

### The evidence policy

`scan` applies two rules to every detector's findings, before `checks`, suppression, the baseline
and the score. They apply to every caller and have no option to turn them off.

- **Cross-reference checks are hints.** A registry entry with `evidenceType: 'cross-reference'`
  reads a mention in the prose as a claim (a path, a command, a version, a package, a tool) and
  compares it with the repository's files, another instruction or a table of what is current. Its
  findings carry the `unscored` tag and are reported at `warning` or below. A severity given in
  `checks` still applies afterwards.
- **Reference documents no agent loads.** A finding whose every `filePaths` entry is an
  un-imported reference document (`README.md`, `CONTRIBUTING.md` and the like) is not reported.
  Kept: findings in the `security` or `custom` category, `context-bloat-file`, and everything in
  a repository with no instruction file an agent loads.

`ScanInput.hideCrossReferenceHints` (default `false`) also moves the cross-reference hints out of
`ScanReport.issues` into `ScanReport.hiddenHints`. They are then in none of `topFixes`,
`newIssues` and `baselinedIssues`; the health score and `metrics.estimatedAddressableTokens` do
not change. A check given a severity in `checks` is never moved. The CLI's `scan` and
`review-diff` pass `true` unless `--cross-reference-hints` or the `crossReferenceHints` config key
is set; `score`, `badge`, `fix` and the MCP server do not pass it.

### Check configuration

Turn a check off or change the severity of its findings, by rule-registry id (#460). The CLI reads
this from the `checks` key of `.promptci/config.json`; a library caller passes it to `scan`.
[cli-reference.md](cli-reference.md#checks-config-key) describes the behaviour; this section is the
shape.

**Input: `ScanInput.checks`**, a `CheckOverrides`:

```ts
type CheckDeferral = { until: string; reason: string }; // until: 'YYYY-MM-DD', UTC
type CheckSetting =
  | 'off'
  | { severity: 'info' | 'warning' | 'high' | 'critical'; defer?: CheckDeferral }
  | { defer: CheckDeferral };
type CheckOverrides = Readonly<Record<string, CheckSetting>>; // key: RULE_REGISTRY[n].id
```

`scan` validates it and rejects with an `Error` naming the key when an id is not in the registry
or a setting is malformed. It applies the overrides to the findings before inline suppression,
baseline matching, the health score and top fixes. `"off"` drops the findings. A severity changes
`PromptCiIssue.severity` and nothing else: ids, tags (so scored or hint status) and wording are
unchanged. With `checks` unset or `{}` the findings, score and top fixes are exactly what they
were without it.

**Opt-in checks.** A registry entry with `optIn: true` reports nothing until `checks` gives it a
severity: `action-pin` (also turned on by `actionPinning: true`; `"off"` wins), `dead-ref` and
`ai-config-skill-dead-ref`, plus the hints `per-file-behavior` and `duplicate-heading-prefix` (right
2 of 25 and 3 of 19 times on the train sets, 0 of 77 for the first on the holdouts). The two dead-reference checks read a path in the prose as a claim that
the file is in this checkout; on the precision benchmark's holdout set they were right 0 of 47 and
1 of 111 times, so a default scan leaves them out, not even in `hiddenHints`. Ask for one with, for
example, `checks: { 'dead-ref': { severity: 'warning' } }`. `isOptInEnabled(id, input)` answers
whether one runs, and `report.checks` counts it as applicable only then. A pull request's broken
references (the `gate-*` findings of the instruction-change gate) are a separate check and stay on.

**Security checks (#491).** A registry entry whose `categories` include `security`
(`isSecurityCheck`) cannot be `"off"`, and a severity below its fixed `defaultSeverity` is rejected;
both errors name the key and point to `defer`. A severity that is accepted is a floor: a finding is
reported at the higher of it and the severity the check computed, so it can raise a finding and
never lower one. This is how an entry whose default is `varies` is handled.

**Deferral and the scan date: `ScanInput.asOf` (#491).** `{ defer: { until, reason } }` sets a check
aside, security or not, until a date. `reason` must not be blank and `until` must be a real
`YYYY-MM-DD` date at most 90 days (`MAX_DEFERRAL_DAYS`) after the scan date. Core never reads the
clock, so the scan date is an input:

```ts
const report = await scan({
  repoPath,
  asOf: '2027-01-15', // the scan date, UTC
  checks: { 'inline-secret': { defer: { until: '2027-01-31', reason: 'Rotating the key, OPS-12' } } },
});
report.checks.deferred; // [{ id: 'inline-secret', until, reason, daysLeft: 16, findings: [...] }]
```

- `scan` rejects when `checks` defers a check and `asOf` is missing, and when `asOf` is not a real
  `YYYY-MM-DD` date. `asOf` is not used when nothing is deferred.
- While `asOf` is on or before `until`, the check's findings are taken out before inline
  suppression, baseline matching, the score and top fixes, and listed under `checks.deferred`.
- Once `asOf` is after `until` the deferral has lapsed. That is not an error: the findings are in
  `issues` as usual and the check is listed under `checks.lapsed`.
- The same files and the same `asOf` give the same report, apart from `generatedAt`.

`deferralNotes(report.checks)` returns the sentences the Markdown report and the CLI summary print:
one for each lapsed deferral ("deferral of `<id>` lapsed on `<date>`"), and one for each deferral
within 14 days (`DEFERRAL_NOTICE_DAYS`) of its end, with the days left.

**End dates on inline ignores (#493).** An inline `promptci-ignore` can carry `until=YYYY-MM-DD`,
judged against the same `asOf` with the same 90-day limit. An annotation hides a finding of a
security check only when it carries one.

- `asOf` on or before `until`, and `until` at most 90 days after it: the annotation hides its
  findings, and is listed under `report.ignores.dated` with `daysLeft`.
- Lapsed, or more than 90 days ahead: it hides nothing, the findings are in `issues`, and it is
  listed under `report.ignores.notApplied` with `why` (`lapsed` or `too-far`).
- **No `asOf`: `scan` does not reject.** An annotation with `until` hides nothing and is listed
  under `notApplied` with `why: 'no-scan-date'`. Pass `asOf` to have end dates judged.
- A malformed `until` makes the annotation invalid: a `suppression-invalid` finding quotes it.
- No `until`, covering a security finding: since 0.6.0 the finding is in `issues`, and the
  annotation is listed under `report.ignores.undatedSecurity`. So without `asOf` no inline ignore
  hides a security finding.

`report.ignores` (a `ReportIgnores`) is absent when no annotation has `until` and none covers a
reported security finding without one. `ignoreNotes(report.ignores)` returns the sentences the Markdown
report and the CLI summary print for it.

**Output: `ScanReport.checks`**, a `ReportChecks`, set by every scan and written by
`generateJsonReport` (as `checks`) and `generateSarifReport` (as `runs[0].properties.checks`):

| Field | Type | What it holds |
| --- | --- | --- |
| `detectedAgents` | `AgentId[]` | Agents with an instruction file of their own in the scan, in `AGENT_IDS` order. Empty when none. |
| `applicable` | `number` | Registry entries that are not off and whose `agents` is `all`, includes a detected agent, or that reported a finding in this scan. `action-pin` counts only when turned on. |
| `disabled` | `string[]` | Registry ids set to `"off"`, in registry order. Empty when none. |
| `overridden` | `Array<{ id, severity, defaultSeverity }>` | Each severity in effect, in registry order. `defaultSeverity` is the registry's, `varies` included. `vagueGuidanceSeverity: "warning"` is listed here as `vague`. Empty when none. |
| `asOf` | `string` | The scan date the deferrals were judged against. Present only when `checks` defers a check. |
| `deferred` | `Array<{ id, until, reason, daysLeft, findings }>` | Each deferral that holds on `asOf`, in registry order, with the findings it set aside (`PromptCiIssue[]`, possibly empty). `daysLeft` is 0 on the last day. Absent when none. |
| `lapsed` | `Array<{ id, until, reason }>` | Each deferral whose `until` is before `asOf`, in registry order. Absent when none. |

In SARIF a deferred finding is a result with a `suppressions` entry whose justification gives the
end date and the reason, and `runs[0].properties.checks.deferred[n]` carries `findingCount` in place
of `findings`.

The field is optional on the type only because a report built before it existed, or by hand, has
none; the renderers accept such a report.

```ts
import { scan, resolveChecks } from '@promptci/core';

const report = await scan({ repoPath, checks: { vague: 'off', 'dead-ref': { severity: 'high' } } });
report.checks; // { detectedAgents, applicable, disabled: ['vague'], overridden: [{ id: 'dead-ref', ... }] }

// Every registry entry with its state for this repository:
const resolved = resolveChecks({
  checks,
  agents: report.checks.detectedAgents,
  findingIds: report.issues.map((i) => i.id),
});
```

The MCP server (`packages/mcp`) does not pass `checks` or `asOf` yet.

| Export | Kind | What it is |
| --- | --- | --- |
| `CheckOverrides` | type | The `checks` object: registry id to `CheckSetting`. |
| `CheckSetting` | type | `'off'`, `{ severity }`, `{ defer }` or `{ severity, defer }`. |
| `CheckDeferral` | type | `{ until, reason }`: a deferral's last day (`YYYY-MM-DD`, UTC) and why. |
| `ReportChecks` | type | The `checks` block of a `ScanReport`. |
| `parseCheckOverrides` | value | Validates an unknown value as `CheckOverrides`; throws an `Error` naming the bad key. The optional label starts the message. With the optional scan date it also rejects an `until` more than 90 days after it. |
| `suggestCheckId` | value | Resolves a finding id to its check id, or returns a close check id for a likely typo. |
| `applyCheckOverrides` | value | Applies overrides to a list of findings: drops those of a check that is off, sets the severity of those given one (a floor for a security check). Returns the input array when there is nothing to apply. |
| `splitDeferredFindings` | value | Takes the findings of every check whose deferral holds on a scan date out of a list. Returns `{ issues, deferred }`. |
| `hasDeferral` | value | Whether a `CheckOverrides` defers any check, so that a scan of it needs `asOf`. |
| `isSecurityCheck` | value | Whether a `RuleEntry` lists the `security` category. |
| `isScanDate` | value | Whether a value is a real calendar date written `YYYY-MM-DD`. |
| `deferralNotes` | value | The sentences to show for a report's lapsed deferrals and those about to end. |
| `formatDaysLeft` | value | `3 days left`, `1 day left` or `ends today`, from a `daysLeft` count. |
| `MAX_DEFERRAL_DAYS` | value | `90`: the longest a deferral may run after the scan date. |
| `DEFERRAL_NOTICE_DAYS` | value | `14`: from this many days before a deferral ends, reports say how many days are left. |
| `DeferralState` | type | A `CheckDeferral` judged against a scan date: adds `daysLeft` and `active`. |
| `daysUntil` | value | The days from a scan date to an `until` date (0 on the same day, negative once past), or `undefined` when either is not a real date. |
| `ReportIgnores` | type | The `ignores` block of a `ScanReport`: inline ignores whose end date holds (`dated`), does not (`notApplied`), or is missing on a security finding (`undatedSecurity`). |
| `IgnoreAnnotationRef` | type | `{ file, line }`: where an inline ignore is written, in a `ReportIgnores` entry. |
| `ignoreNotes` | value | The sentences to show for a report's `ignores`: end dates that do not hold, undated ignores on security findings, and ignores about to end. |
| `resolveChecks` | value | Every registry entry with its state (`CheckState`) and any severity in effect, from the overrides, the older keys and the detected agents. |
| `summarizeChecks` | value | The `ReportChecks` for the same input. What `scan` puts in the report. |
| `isActionPinEnabled` | value | Whether the opt-in `action-pin` check runs, given `checks` and `actionPinning`. |
| `isOptInEnabled` | value | Whether a check runs given `checks` (and `actionPinning`): false only for an opt-in check (`RuleEntry.optIn`: `action-pin`, `dead-ref`, `ai-config-skill-dead-ref`, `per-file-behavior`, `duplicate-heading-prefix`) that is not asked for. |
| `ResolvedCheck` | type | One row of `resolveChecks`: the rule, its state, the severity in effect with the key that set it, and its deferral if it has one. |
| `ResolveChecksInput` | type | What `resolveChecks` and `summarizeChecks` take. |
| `CheckState` | type | `on`, `off`, `off-by-default` or `no-agent`. |
| `AgentId` | type | An agent's id (`claude-code`, `codex`, `cursor`, ...), as in `ReportChecks.detectedAgents` and `RuleEntry.agents`. |
| `AGENT_IDS` | value | Every `AgentId`, in report order. |
| `AGENT_LABELS` | value | The display name of each `AgentId` (`Claude Code`, `Codex`, ...). |

### Data-table entries

Add entries to the built-in data tables for one scan (#464). The CLI reads this from the
`dataTables` key of `.promptci/config.json`; a library caller passes it to `scan`.
[cli-reference.md](cli-reference.md#datatables-config-key) describes the tables and the rules;
this section is the shape.

**Input: `ScanInput.dataTables`**, a `UserDataTables`: an object keyed by table name, each value
an array of entries of that table's type (`DeprecatedPackageEntry`, `VaguePhraseEntry` and so on).

`scan` validates it with `parseDataTableExtensions` and rejects with an `Error` naming the entry
when a table is unknown or closed, an entry is malformed, a key is already used or a pattern is
rejected. The entries are held in that scan's context only: nothing is registered globally, so
two scans in one process with different entries do not see each other's. With `dataTables` unset
or `{}` the report is exactly what it was without it.

| Export | Kind | Meaning |
| --- | --- | --- |
| `UserDataTables` | type | The `dataTables` object: table name to the entries added to it. |
| `parseDataTableExtensions` | value | Validates an unknown value as `UserDataTables`; throws an `Error` naming the bad entry. The optional label starts the message. |
| `EXTENSIBLE_DATA_TABLES` | value | The names of the tables that take entries. |
| `dataTablesConfigSchema` | value | Returns the JSON Schema of the `dataTables` key, built from the same table shapes the parser checks entries against. |

### Pull request gate

Compare a pull request's instruction files on its base and head refs, with no model call
(`promptci review-diff` calls it; its other result types stay internal).

| Export | Kind | What it is |
| --- | --- | --- |
| `diffInstructionChanges` | value | Reports what a change does to instruction files: rules removed or weakened, new injections, MCP servers, settings, and references it breaks (#397). |
| `InstructionChangeInput` | type | What `diffInstructionChanges` takes. |
| `InstructionChangeReport` | type | What `diffInstructionChanges` returns. |
| `InstructionChangeFinding` | type | One flat finding of an `InstructionChangeReport`. |
| `GateFile` | type | One file's text at one ref. |
| `GATE_MAX_FILE_BYTES` | value | Files over this size are not read; each is reported as incomplete. |

`RepoContext` is supported as a value you pass from `buildRepoContext` to `runDetectors` or
`detectInlineSecrets`. Its fields are how the detectors see a repository and change whenever a
detector needs something new, so reading them is not supported.

## Internal exports

Exported, with no stability promise. Most are single detectors, parsers and tables the scan uses
internally. The module column names the source file in `packages/core/src/`.

| Export | Kind | Module |
| --- | --- | --- |
| `detectActionPinning` | value | `action-pinning.ts` |
| `extractActionUses` | value | `action-pinning.ts` |
| `detectAgentPermissions` | value | `agent-permissions.ts` |
| `MISSING_PRACTICES_ISSUE_ID` | value | `agent-practices.ts` |
| `detectAgentPractices` | value | `agent-practices.ts` |
| `AiConfigFiles` | type | `ai-config.ts` |
| `Frontmatter` | type | `ai-config.ts` |
| `FrontmatterValue` | type | `ai-config.ts` |
| `discoverAiConfigFiles` | value | `ai-config.ts` |
| `emptyAiConfigFiles` | value | `ai-config.ts` |
| `parseFrontmatter` | value | `ai-config.ts` |
| `legacyFingerprint` | value | `baseline.ts` |
| `lineStableFingerprints` | value | `baseline.ts` |
| `measurementFingerprint` | value | `baseline.ts` |
| `detectBuriedCriticalInstructions` | value | `buried-critical.ts` |
| `CHECK_COMMAND_CHECKED` | value | `check-command.ts` |
| `CHECK_COMMAND_MAX_LENGTH` | value | `check-command.ts` |
| `CHECK_COMMAND_NOTE` | value | `check-command.ts` |
| `CHECK_COMMAND_NOT_CHECKED` | value | `check-command.ts` |
| `CheckCommandInput` | type | `check-command.ts` |
| `CheckCommandResult` | type | `check-command.ts` |
| `CheckCommandStatus` | type | `check-command.ts` |
| `checkCommand` | value | `check-command.ts` |
| `checkCommandIn` | value | `check-command.ts` |
| `CLOSE_MATCH_MAX_DISTANCE` | value | `close-match.ts` |
| `CLOSE_MATCH_MIN_LENGTH` | value | `close-match.ts` |
| `MECHANICAL_SEGMENT_MIN_LENGTH` | value | `close-match.ts` |
| `MECHANICAL_TWO_EDIT_MIN_LENGTH` | value | `close-match.ts` |
| `closestUniqueMatch` | value | `close-match.ts` |
| `damerauLevenshtein` | value | `close-match.ts` |
| `isMechanicalRename` | value | `close-match.ts` |
| `detectCompetingTechConflicts` | value | `conflicts.ts` |
| `detectConflicts` | value | `conflicts.ts` |
| `detectVersionConflicts` | value | `conflicts.ts` |
| `detectCopilotInstructions` | value | `copilot-instructions-detector.ts` |
| `detectCrossToolParity` | value | `cross-tool-parity.ts` |
| `detectCursorRules` | value | `cursor-rules-detector.ts` |
| `detectDeadReferences` | value | `dead-references.ts` |
| `detectDependencyStaleness` | value | `dependency-staleness.ts` |
| `DetectorDefinition` | type | `detectors.ts` |
| `detectDuplicateHeadings` | value | `duplicates.ts` |
| `detectDuplicates` | value | `duplicates.ts` |
| `normalizeSection` | value | `duplicates.ts` |
| `CURSORRULES_MIGRATION_TARGET` | value | `effective-context.ts` |
| `LOADER_TAG` | value | `effective-context.ts` |
| `MIGRATION_TAG` | value | `effective-context.ts` |
| `buildEffectiveContext` | value | `effective-context.ts` |
| `isKnownFileMigration` | value | `fix-engine.ts` |
| `resolveSafePath` | value | `fix-engine.ts` |
| `NO_CHANGE_TAG` | value | `health-score.ts` |
| `isScored` | value | `health-score.ts` |
| `detectHooksSettings` | value | `hooks-settings-detector.ts` |
| `GATE_MAX_FILES` | value | `instruction-change-gate.ts` |
| `GateLine` | type | `instruction-change-gate.ts` |
| `HARMLESS_SETTINGS` | value | `instruction-change-gate.ts` |
| `INSTRUCTION_CHANGE_TAG` | value | `instruction-change-gate.ts` |
| `IncompleteCheck` | type | `instruction-change-gate.ts` |
| `InjectionChange` | type | `instruction-change-gate.ts` |
| `InstructionChangeFindingKind` | type | `instruction-change-gate.ts` |
| `McpServerChange` | type | `instruction-change-gate.ts` |
| `RuleCategory` | type | `instruction-change-gate.ts` |
| `RuleChange` | type | `instruction-change-gate.ts` |
| `RuleChangeKind` | type | `instruction-change-gate.ts` |
| `ScopeChange` | type | `instruction-change-gate.ts` |
| `SettingChange` | type | `instruction-change-gate.ts` |
| `SkillSourceChange` | type | `instruction-change-gate.ts` |
| `detectInstructionHiddenText` | value | `instruction-hidden-text.ts` |
| `AGY_RULE_FILE_MAX_BYTES` | value | `loader-table.ts` |
| `BUGBOT_RULE_MAX_CHARS` | value | `loader-table.ts` |
| `CLAUDE_MEMORY_SKIP_BYTES` | value | `loader-table.ts` |
| `CODEX_PROJECT_DOC_MAX_BYTES` | value | `loader-table.ts` |
| `LOADER_TABLE` | value | `loader-table.ts` |
| `LOADER_TABLE_REVISION` | value | `loader-table.ts` |
| `LoaderContentIgnore` | type | `loader-table.ts` |
| `LoaderHooks` | type | `loader-table.ts` |
| `LoaderLimit` | type | `loader-table.ts` |
| `LoaderRow` | type | `loader-table.ts` |
| `LoaderSettings` | type | `loader-table.ts` |
| `LoaderSettingsFile` | type | `loader-table.ts` |
| `LoaderSurface` | type | `loader-table.ts` |
| `loaderRow` | value | `loader-table.ts` |
| `loaderTableDateProblems` | value | `loader-table.ts` |
| `MakefileFacts` | type | `makefile.ts` |
| `ManifestData` | type | `manifest-consistency.ts` |
| `detectManifestConsistency` | value | `manifest-consistency.ts` |
| `parseVersionSpec` | value | `manifest-versions.ts` |
| `detectMcpConfig` | value | `mcp-config-detector.ts` |
| `MODEL_BUDGETS_REVIEW_BY` | value | `model-budgets.ts` |
| `ModelBudget` | type | `model-budgets.ts` |
| `budgetForTargetModel` | value | `model-budgets.ts` |
| `modelBudget` | value | `model-budgets.ts` |
| `MODEL_PRICING_REVIEW_BY` | value | `model-pricing.ts` |
| `roundSig2` | value | `model-pricing.ts` |
| `detectNegativeInstructionOverload` | value | `negative-instructions.ts` |
| `realPathWithinRoot` | value | `path-containment.ts` |
| `resolveWithinRoot` | value | `path-containment.ts` |
| `BrokenReference` | type | `pr-broken-references.ts` |
| `BrokenReferenceForm` | type | `pr-broken-references.ts` |
| `RemovedCommand` | type | `pr-broken-references.ts` |
| `RemovedCommandTool` | type | `pr-broken-references.ts` |
| `detectProjectTypeFromContent` | value | `project-type.ts` |
| `PROMPTCI_GITIGNORE_LINES` | value | `promptci-gitignore.ts` |
| `PROVENANCE_MAX_AGE_DAYS` | value | `provenance/check.ts` |
| `daysSince` | value | `provenance/check.ts` |
| `provenanceDateProblems` | value | `provenance/check.ts` |
| `provenanceExpiringSoon` | value | `provenance/check.ts` |
| `provenanceProblems` | value | `provenance/check.ts` |
| `provenanceStructureProblems` | value | `provenance/check.ts` |
| `BehaviourEvalResult` | type | `provenance/types.ts` |
| `PROVENANCE_TOOLS` | value | `provenance/types.ts` |
| `isReferenceDoc` | value | `reference-docs.ts` |
| `splitReferenceDocs` | value | `reference-docs.ts` |
| `PackageJsonFacts` | type | `repo-context.ts` |
| `WorkflowCommand` | type | `repo-context.ts` |
| `WorkflowFacts` | type | `repo-context.ts` |
| `WorkflowSource` | type | `repo-context.ts` |
| `parsePackageJsonFacts` | value | `repo-context.ts` |
| `archiveExistingReport` | value | `report.ts` |
| `historyIndexPath` | value | `report.ts` |
| `readHistoryIndex` | value | `report.ts` |
| `detectRuleActivation` | value | `rule-activation-detector.ts` |
| `RuleActivation` | type | `rule-activation.ts` |
| `ruleActivation` | value | `rule-activation.ts` |
| `parseSections` | value | `scanner.ts` |
| `HiddenTextRule` | type | `skill-supply-chain.ts` |
| `SkillSupplyChainRule` | type | `skill-supply-chain.ts` |
| `detectSkillSupplyChain` | value | `skill-supply-chain.ts` |
| `detectSkills` | value | `skills-detector.ts` |
| `detectSubagents` | value | `subagents-detector.ts` |
| `SuppressionAnnotation` | type | `suppression.ts` |
| `SuppressionOptions` | type | `suppression.ts` |
| `UNDATED_SECURITY_IGNORE_CUTOVER` | value | `suppression.ts` |
| `applySuppressions` | value | `suppression.ts` |
| `buildValidationIssues` | value | `suppression.ts` |
| `formatFileFindingSuppression` | value | `suppression.ts` |
| `parseSuppressions` | value | `suppression.ts` |
| `resolveSuppressions` | value | `suppression.ts` |
| `AGENT_TOKEN_FACTORS` | value | `token-calibration.ts` |
| `FittedTokenFactor` | type | `token-calibration.ts` |
| `agentTokenFactor` | value | `token-calibration.ts` |
| `calibrateTokens` | value | `token-calibration.ts` |
| `ADDRESSABLE_CATEGORIES` | value | `token-estimates.ts` |
| `annotateIssueTokens` | value | `token-estimates.ts` |
| `computeAddressableTokens` | value | `token-estimates.ts` |
| `estimateTokens` | value | `token-estimates.ts` |
| `INSTRUCTION_FILE_TYPES` | value | `types.ts` |
| `isOnDemandFileType` | value | `types.ts` |
| `isSeparatelyAuditedFileType` | value | `types.ts` |
| `detectWindsurfRules` | value | `windsurf-detector.ts` |
| `detectWithinSectionDedup` | value | `within-section-dedup.ts` |
