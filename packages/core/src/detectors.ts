import { detectActionPinning } from './action-pinning.js';
import { detectAgentPractices, detectMissingPracticesPerAgent } from './agent-practices.js';
import { detectCanonicalOwner } from './canonical-owner.js';
import { detectCrossToolParity } from './cross-tool-parity.js';
import { detectCiAlignment } from './ci-alignment.js';
import { detectCompetingTechConflicts, detectConflicts, detectVersionConflicts } from './conflicts.js';
import { detectCommandValidity } from './command-validity.js';
import { detectContextBloat } from './context-bloat.js';
import { detectDependencyStaleness } from './dependency-staleness.js';
import { detectDeadReferences } from './dead-references.js';
import { detectMissingImports } from './missing-imports.js';
import { readPathHistory } from './git-history.js';
import { detectDuplicatesInTree, detectDuplicateHeadings } from './duplicates.js';
import { detectManifestConsistency } from './manifest-consistency.js';
import { detectConfigMismatch } from './config-mismatch.js';
import { checkCopilotTopicSilences, detectMissingContext } from './missing-context.js';
import { detectStaleInstructions } from './stale-instructions.js';
import { detectVagueGuidance } from './vague-guidance.js';
import { detectSecurityPack } from './security-pack.js';
import { runFrameworkPacks } from './framework-packs.js';
import { detectPromptCacheFriendliness } from './prompt-cache.js';
import { detectSkills } from './skills-detector.js';
import { detectSkillSupplyChain } from './skill-supply-chain.js';
import { detectSubagents } from './subagents-detector.js';
import { detectHooksSettings } from './hooks-settings-detector.js';
import { detectMcpConfig } from './mcp-config-detector.js';
import { detectCursorRules } from './cursor-rules-detector.js';
import { detectCopilotInstructions } from './copilot-instructions-detector.js';
import { detectWindsurfRules } from './windsurf-detector.js';
import { detectNegativeInstructionOverload } from './negative-instructions.js';
import { detectBuriedCriticalInstructions } from './buried-critical.js';
import { detectWithinSectionDedup } from './within-section-dedup.js';
import { runCustomRules } from './custom-rules.js';
import { detectInlineSecrets } from './inline-secrets.js';
import { detectInstructionHiddenText } from './instruction-hidden-text.js';
import { detectAgentPermissions } from './agent-permissions.js';
import { detectRuleActivation } from './rule-activation-detector.js';
import { detectLostDirectives } from './lost-directives.js';
import { withTypeAliases } from './alias-files.js';
import { INSTRUCTION_FILE_TYPES } from './types.js';
import type { FileType, PromptCiIssue } from './types.js';
import type { RepoContext } from './repo-context.js';
import { loadModelOf } from './repo-context.js';
import { perCoverageGroup } from './load-model.js';
import { detectEffectiveContext } from './effective-context.js';

/**
 * The detectors gated by `INSTRUCTION_FILE_TYPES` read each file on its own, so a
 * symlink alias is scanned for them when its own type is in the set and the
 * real file's is not (`CLAUDE.md -> README.md`). Aliases of a file that is
 * already in the set add nothing: the content is checked once, as the real file.
 */
const isInstructionType = (type: FileType): boolean => INSTRUCTION_FILE_TYPES.has(type);
const instructionFiles = (context: RepoContext) => withTypeAliases(context.files, context.aliasFiles, isInstructionType);

/** #609: package names this repository declares or holds: an `@scope/pkg/...` path is inside one of them. */
function declaredPackageNames(context: RepoContext): Set<string> {
  const names = new Set<string>();
  const pkg = context.packageJson;
  for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) for (const name of Object.keys(deps ?? {})) names.add(name);
  for (const ws of context.workspaces ?? []) {
    if (ws.name) names.add(ws.name);
    for (const name of ws.dependencies) names.add(name);
  }
  return names;
}

export type DetectorDefinition = {
  id: string;
  run: (context: RepoContext) => PromptCiIssue[];
};

export const DETECTORS: DetectorDefinition[] = [
  {
    id: 'duplicates',
    run: (context) => detectDuplicatesInTree(context.files, loadModelOf(context), context.tree),
  },
  {
    id: 'duplicate-headings',
    run: (context) => detectDuplicateHeadings(context.files),
  },
  {
    id: 'within-section-dedup',
    run: (context) => detectWithinSectionDedup(instructionFiles(context)),
  },
  {
    id: 'conflicts',
    run: (context) => detectConflicts(context.files, loadModelOf(context)),
  },
  {
    id: 'version-conflicts',
    run: (context) => detectVersionConflicts(context.files, loadModelOf(context)),
  },
  {
    id: 'competing-tech-conflicts',
    run: (context) => detectCompetingTechConflicts(context.files, loadModelOf(context), context.dataTables?.['competing-technologies']),
  },
  {
    // pcic-k1t3.2/.4: files an agent will not load (precedence, ignored paths) and format migrations.
    id: 'effective-context',
    run: (context) => detectEffectiveContext(loadModelOf(context)),
  },
  {
    id: 'context-bloat',
    run: (context) => detectContextBloat(context.files, {
      totalWarning: context.contextBudget,
      totalHigh: context.contextBudget ? context.contextBudget * 2 : undefined,
      fileWarning: context.fileContextBudget,
      fileHigh: context.fileContextBudget ? context.fileContextBudget * 2.5 : undefined,
    }, context.aliasFiles, context.unloadedReferenceDocs, loadModelOf(context)),
  },
  {
    id: 'stale-instructions',
    run: (context) => detectStaleInstructions(context.files, { extraOldVersionPatterns: context.dataTables?.['old-version-patterns'] }),
  },
  {
    id: 'command-validity',
    run: (context) => detectCommandValidity(context),
  },
  {
    id: 'missing-context',
    // #270: coverage questions are asked of what each agent reads.
    run: (context) => [
      ...perCoverageGroup(loadModelOf(context), (files) =>
        detectMissingContext(files, context.projectType, { copilotSilences: false }),
      ),
      // Compares Copilot's files with the other tools' files, so it sees them all.
      ...checkCopilotTopicSilences(context.files),
    ],
  },
  {
    id: 'manifest-consistency',
    run: (context) => detectManifestConsistency(context),
  },
  {
    // #610: a setting an instruction states that the repository's own config sets differently.
    id: 'config-mismatch',
    run: (context) => detectConfigMismatch(context),
  },
  {
    id: 'dependency-staleness',
    run: (context) => detectDependencyStaleness({ ...context, files: instructionFiles(context) }),
  },
  {
    id: 'vague-guidance',
    run: (context) =>
      detectVagueGuidance(context.files, {
        severityOverride: context.vagueGuidanceSeverity,
        extraPhrases: context.dataTables?.['vague-phrases'],
      }),
  },
  {
    id: 'dead-references',
    // `dead-ref` is off by default (an opt-in check, see check-overrides.ts), so a
    // scan that drops its findings skips that work. `missing-import` (#609) is on
    // by default. With both on, an import `dead-ref` reports is left to it: one
    // missing import is one finding, and `dead-ref`'s id and fix edit stay as before.
    run: (context) => {
      const reported = new Set<string>();
      const deadRefOn = !context.unreportedChecks?.has('dead-ref');
      const deadRefs = deadRefOn
        ? detectDeadReferences(
            context.files,
            context.repoRoot,
            context.tree,
            context.workspaces,
            // #398: opt-out (`gitHistory: false`), and never for a hand-built context.
            context.gitHistory === true ? () => readPathHistory(context.repoRoot) : undefined,
            reported,
          )
        : [];
      if (context.unreportedChecks?.has('missing-import')) return deadRefs;
      const missingImports = detectMissingImports(context.files, context.repoRoot, context.tree, {
        aliasFiles: context.aliasFiles,
        reportedByDeadRef: reported,
        // `dead-ref`'s own notice already names what could not be read.
        reportIncomplete: !deadRefOn,
        packageNames: declaredPackageNames(context),
      });
      return [...deadRefs, ...missingImports];
    },
  },
  {
    id: 'agent-practices',
    run: (context) => [
      // #270: "is this practice stated?" is answered by each agent's own files.
      ...detectMissingPracticesPerAgent(loadModelOf(context)),
      ...detectAgentPractices(context.files, context.aliasFiles, context.tree, { combined: false, model: loadModelOf(context) }),
    ],
  },
  {
    id: 'canonical-owner',
    run: (context) => detectCanonicalOwner(context.files, loadModelOf(context)),
  },
  {
    id: 'cross-tool-parity',
    run: (context) => detectCrossToolParity(context.files, { manifestPackageManager: context.packageJson.packageManagerName }),
  },
  {
    id: 'ci-alignment',
    run: (context) => detectCiAlignment(context),
  },
  {
    id: 'security-pack',
    run: (context) => perCoverageGroup(loadModelOf(context), (files) => detectSecurityPack({ ...context, files })),
  },
  {
    id: 'action-pinning',
    // #370: opt-in (`actionPinning` config key). Unpinned `uses:` refs are CI
    // configuration, not instruction health, so the default scan leaves them out.
    run: (context) => (context.actionPinning === true ? detectActionPinning(context) : []),
  },
  {
    id: 'framework-packs',
    run: (context) => perCoverageGroup(loadModelOf(context), (files) => runFrameworkPacks({ ...context, files })),
  },
  {
    id: 'prompt-cache-friendliness',
    run: (context) => detectPromptCacheFriendliness(instructionFiles(context)),
  },
  {
    id: 'ai-config-skills',
    run: (context) => detectSkills(context),
  },
  {
    id: 'skill-supply-chain',
    run: (context) => detectSkillSupplyChain(context),
  },
  {
    id: 'ai-config-subagents',
    run: (context) => detectSubagents(context),
  },
  {
    id: 'ai-config-hooks-settings',
    run: (context) => detectHooksSettings(context),
  },
  {
    id: 'ai-config-mcp',
    run: (context) => detectMcpConfig(context),
  },
  {
    id: 'ai-config-cursor-rules',
    run: (context) => detectCursorRules(context),
  },
  {
    id: 'ai-config-copilot-instructions',
    run: (context) => detectCopilotInstructions(context),
  },
  {
    id: 'ai-config-windsurf-rules',
    run: (context) => detectWindsurfRules(context),
  },
  {
    id: 'ai-config-rule-activation',
    run: (context) => detectRuleActivation(context),
  },
  {
    id: 'inline-secrets',
    run: (context) => detectInlineSecrets(context),
  },
  {
    id: 'instruction-hidden-text',
    run: (context) => detectInstructionHiddenText(context),
  },
  {
    id: 'agent-permissions',
    run: (context) => detectAgentPermissions(context),
  },
  {
    id: 'negative-instructions',
    run: (context) => detectNegativeInstructionOverload(instructionFiles(context)),
  },
  {
    id: 'buried-critical',
    run: (context) => detectBuriedCriticalInstructions(instructionFiles(context)),
  },
  {
    id: 'custom-rules',
    run: (context) => runCustomRules(context.files, context.customRules, context.repoRoot, loadModelOf(context)),
  },
  {
    // #624: reports what a directive comparison says; nothing without `ScanInput.directiveComparison`.
    id: 'lost-directives',
    run: (context) => detectLostDirectives(context),
  },
];

// Opt in only prose checks. New detectors read raw source by default.
const PROSE_DETECTORS = new Set([
  'duplicates', 'duplicate-headings', 'within-section-dedup', 'conflicts', 'version-conflicts',
  'competing-tech-conflicts', 'stale-instructions', 'command-validity', 'missing-context',
  'manifest-consistency', 'config-mismatch', 'dependency-staleness', 'vague-guidance', 'dead-references',
  'agent-practices', 'canonical-owner', 'cross-tool-parity', 'ci-alignment', 'framework-packs',
  'prompt-cache-friendliness', 'negative-instructions', 'buried-critical',
]);

export function runDetectors(proseContext: RepoContext, rawContext = proseContext): PromptCiIssue[] {
  return DETECTORS.flatMap((detector) => detector.run(PROSE_DETECTORS.has(detector.id) ? proseContext : rawContext));
}
