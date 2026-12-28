/**
 * The rule registry (#459): one entry per check, as the one place to read a
 * check's id, the detector that emits it, its categories, default severity,
 * scored or hint status and the agents it is about.
 *
 * It is metadata only. The checks themselves stay in TypeScript in their own
 * modules and no detector reads it, so adding or changing an entry never changes
 * what a check finds. The scan reads it in one place, `check-overrides.ts` (#460):
 * to match findings to the ids a `checks` config names, and to count the checks
 * that applied for the report's `checks` block. What keeps it true is the
 * registration test (`tests/rule-registry.test.ts`): it scans every fixture under
 * `examples/` and fails on a finding whose id no entry covers, or whose category,
 * severity or scoring disagrees with its entry. `Docs/detector-catalog.md` is
 * generated from it (`pnpm catalog`), and `pnpm catalog:check` fails when the two
 * disagree.
 *
 * An entry describes one finding-id shape, which is the finest grain an id can be
 * resolved to. Several detectors hash the specific check into the id
 * (`missing-context-<hash>` covers the setup, credential, security, rotation and
 * env-var checks alike), so such an entry stands for every check that shares the
 * shape, and says `varies` where they differ.
 */

import type { AgentId } from './load-model.js';
import type { IssueCategory, IssueSeverity } from './types.js';

/**
 * How a finding id is built from the entry's `id`:
 *
 * - `exact`: the finding id is `id`.
 * - `hashed`: `<id>-<12 lowercase hex digits>`, a hash of what the finding is about
 *   (a file, a command, a pair of sections).
 * - `keyed`: `<id>:<key>`, where the key is readable text (a custom rule's id, a
 *   file and a version).
 */
export type RuleIdForm = 'exact' | 'hashed' | 'keyed';

/**
 * Whether a check's findings cost health-score points: `scored`, `hint` (reported,
 * tagged `unscored`, costs nothing), or `varies` when the check decides per finding
 * (for example a duplicate between files no agent loads together is a hint).
 */
export type RuleScoring = 'scored' | 'hint' | 'varies';

/**
 * What a check has to infer to be right. Set where the scan acts on it (see
 * `evidence-policy.ts`): a `cross-reference` check reads a mention in the prose
 * as a claim (a path, a command, a version, a package, a tool) and compares it
 * with the repository's files, another instruction or a table of what is
 * current, so it is right only when the mention really is such a claim. The
 * precision benchmark measures these far below the checks that compute a fact
 * from the files alone, so their findings are hints. Unset means not classified.
 */
export type RuleEvidence = 'cross-reference';

/**
 * The detector name used for the one check the scan pipeline runs itself, outside
 * `DETECTORS`: validating `promptci-ignore` annotations.
 */
export const SUPPRESSION_DETECTOR_ID = 'suppression';

export type RuleEntry = {
  /**
   * The registry key, unique across the registry: the finding id itself, or the
   * part of it before the hash or key (see `idForm`). Lowercase letters, digits
   * and hyphens only.
   */
  readonly id: string;
  readonly idForm: RuleIdForm;
  /**
   * The `DETECTORS` ids (packages/core/src/detectors.ts) that emit it, or
   * {@link SUPPRESSION_DETECTOR_ID}. Almost always one; `duplicate` is shared by
   * `duplicates` and `duplicate-headings`.
   */
  readonly detectors: readonly string[];
  /** Every category a finding of this check can carry. Never empty; the order carries no meaning. */
  readonly categories: readonly IssueCategory[];
  /**
   * The severity every finding of this check has under default configuration, or
   * `varies` when the check computes it per finding (by confidence, by which files
   * load together, by which of the checks sharing the id shape fired). There is
   * no default to state in that case, so none is invented.
   */
  readonly defaultSeverity: IssueSeverity | 'varies';
  /** Under default configuration. A `cross-reference` check is always `hint`. */
  readonly scoring: RuleScoring;
  /** See {@link RuleEvidence}. */
  readonly evidenceType?: RuleEvidence;
  /**
   * The agents whose own files or configuration the check reads, in `AGENT_IDS`
   * order, or `all` when it is not tied to one tool's files.
   */
  readonly agents: 'all' | readonly AgentId[];
  /** What the check reports, in a few plain words. */
  readonly title: string;
  /**
   * Set when the id stands for several checks that share its shape: what each
   * one reports. The `checks` config (#460) is keyed by `id`, so turning such an
   * id off, or giving it a severity, applies to every check listed here.
   */
  readonly covers?: readonly string[];
  /**
   * Set when the check is off unless asked for: a scan reports none of its
   * findings until `checks` gives it a severity (`action-pin` also turns on with
   * the older `actionPinning` key). Unset means on by default. See
   * `check-overrides.ts` for why each opt-in check is off.
   */
  readonly optIn?: true;
};

const SKILL_AGENTS: readonly AgentId[] = ['claude-code', 'codex'];
const MCP_CONFIG_AGENTS: readonly AgentId[] = ['claude-code', 'codex', 'copilot', 'gemini-cli', 'cursor'];

/** The frontmatter-structure checks every frontmatter-bearing surface shares (see `frontmatterStructureIssues`). */
function frontmatterRules(
  surface: string,
  detector: string,
  noun: string,
  agents: readonly AgentId[],
  noFrontmatter: Pick<RuleEntry, 'defaultSeverity' | 'scoring'>,
): RuleEntry[] {
  const shared = { idForm: 'hashed', detectors: [detector], categories: ['ai_config'], agents } as const;
  return [
    { ...shared, id: `ai-config-${surface}-no-frontmatter`, ...noFrontmatter, title: `${noun} has no YAML frontmatter` },
    { ...shared, id: `ai-config-${surface}-unterminated`, defaultSeverity: 'high', scoring: 'scored', title: `${noun} frontmatter is not closed` },
    { ...shared, id: `ai-config-${surface}-fm-error`, defaultSeverity: 'warning', scoring: 'scored', title: `${noun} frontmatter has a structural problem` },
  ];
}

/** One `skill-supply-chain-<rule>-<hash>` entry; severity is set per match, by what was found and where. */
function skillSupplyChainRule(rule: string, title: string, category: IssueCategory = 'security'): RuleEntry {
  return {
    id: `skill-supply-chain-${rule}`,
    idForm: 'hashed',
    detectors: ['skill-supply-chain'],
    categories: [category],
    defaultSeverity: 'varies',
    scoring: 'scored',
    agents: SKILL_AGENTS,
    title,
  };
}

/** One framework-pack check: a fixed id, always scored, about the repository's stack and not one agent. */
function packRule(id: string, category: IssueCategory, defaultSeverity: IssueSeverity, title: string): RuleEntry {
  return { id, idForm: 'exact', detectors: ['framework-packs'], categories: [category], defaultSeverity, scoring: 'scored', agents: 'all', title };
}

/** A framework-pack check that compares what the instructions say with the project's manifest or config: a hint (see {@link RuleEvidence}). */
function packCrossReferenceRule(id: string, category: IssueCategory, defaultSeverity: IssueSeverity, title: string): RuleEntry {
  return { ...packRule(id, category, defaultSeverity, title), scoring: 'hint', evidenceType: 'cross-reference' };
}

/** A config-mismatch check (#610): an instruction against a setting of the repository's own config. */
function configMismatchRule(setting: string, title: string): RuleEntry {
  return {
    id: `config-mismatch-${setting}`,
    idForm: 'hashed',
    detectors: ['config-mismatch'],
    categories: ['conflict'],
    defaultSeverity: 'warning',
    scoring: 'hint',
    evidenceType: 'cross-reference',
    agents: 'all',
    title,
  };
}

/** A hint the prompt-cache check reports per file. */
function promptCacheRule(kind: string, title: string): RuleEntry {
  return {
    id: `prompt-cache-${kind}`,
    idForm: 'hashed',
    detectors: ['prompt-cache-friendliness'],
    categories: ['context_bloat'],
    defaultSeverity: 'info',
    scoring: 'hint',
    agents: 'all',
    title,
  };
}

/** A Windsurf or Kiro rule file whose frontmatter cannot load it as written. */
function ruleActivationRule(kind: string, agent: AgentId, title: string, defaultSeverity: IssueSeverity = 'warning'): RuleEntry {
  return {
    id: `ai-config-rule-activation-${kind}`,
    idForm: 'hashed',
    detectors: ['ai-config-rule-activation'],
    categories: ['ai_config'],
    defaultSeverity,
    scoring: 'scored',
    agents: [agent],
    title,
  };
}

/**
 * Every check, grouped by detector in `DETECTORS` order, then the scan pipeline's
 * own check. The order is part of the contract: generated documents follow it.
 */
const ENTRIES: readonly RuleEntry[] = [
  // duplicates, duplicate-headings: both build `duplicate-<hash>` from the sections involved.
  { id: 'duplicate', idForm: 'hashed', detectors: ['duplicates', 'duplicate-headings'], categories: ['duplicate'], defaultSeverity: 'varies', scoring: 'varies', agents: 'all', title: 'Duplicate or near-duplicate sections, mirrored files, and a heading repeated in one file' },
  { id: 'duplicate-heading-prefix', idForm: 'hashed', detectors: ['duplicate-headings'], categories: ['duplicate'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', optIn: true, title: 'One section heading is a prefix of another in the same file' },
  // within-section-dedup
  { id: 'within-section-dup', idForm: 'hashed', detectors: ['within-section-dedup'], categories: ['duplicate'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'One section restates the same point in several paragraphs' },
  // conflicts
  { id: 'conflict', idForm: 'hashed', detectors: ['conflicts'], categories: ['conflict'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Possible contradictory directives' },
  // version-conflicts
  { id: 'version-conflict', idForm: 'hashed', detectors: ['version-conflicts'], categories: ['conflict'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instruction files name different versions of one framework or runtime' },
  // competing-tech-conflicts
  { id: 'competing-tech', idForm: 'hashed', detectors: ['competing-tech-conflicts'], categories: ['conflict'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instruction files recommend mutually exclusive technologies' },
  // effective-context
  { id: 'loader-claude-agents-md-not-read', idForm: 'hashed', detectors: ['effective-context'], categories: ['structure'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'Claude Code does not read an AGENTS.md beside a CLAUDE.md' },
  { id: 'loader-cursor-md-rule-ignored', idForm: 'hashed', detectors: ['effective-context'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['cursor'], title: 'Cursor ignores a `.md` file under `.cursor/rules`' },
  { id: 'migrate-cursorrules-to-mdc', idForm: 'hashed', detectors: ['effective-context'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['cursor'], title: 'A `.cursorrules` file can move to `.cursor/rules`' },
  { id: 'loader-junie-guidelines-not-read', idForm: 'hashed', detectors: ['effective-context'], categories: ['structure'], defaultSeverity: 'info', scoring: 'scored', agents: ['junie'], title: 'Junie guidelines shadowed by an AGENTS.md' },
  { id: 'migrate-junie-guidelines-to-agents', idForm: 'hashed', detectors: ['effective-context'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['junie'], title: '`.junie/guidelines.md` can be renamed to `.junie/AGENTS.md`' },
  { id: 'migrate-claude-md-mirror', idForm: 'hashed', detectors: ['effective-context'], categories: ['structure'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'A CLAUDE.md copies AGENTS.md word for word' },
  // context-bloat
  { id: 'context-bloat-file', idForm: 'hashed', detectors: ['context-bloat'], categories: ['context_bloat'], defaultSeverity: 'varies', scoring: 'varies', agents: 'all', title: 'One instruction file exceeds a size, line or per-tool limit' },
  { id: 'context-bloat-total', idForm: 'exact', detectors: ['context-bloat'], categories: ['context_bloat'], defaultSeverity: 'varies', scoring: 'varies', agents: 'all', title: 'The largest always-loaded context exceeds the total budget' },
  // stale-instructions
  { id: 'stale', idForm: 'hashed', detectors: ['stale-instructions'], categories: ['stale_instruction'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Possibly stale content: old years, dated TODOs, deprecated wording, outdated versions' },
  // command-validity
  { id: 'cmd-validity', idForm: 'hashed', detectors: ['command-validity'], categories: ['command_validity'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'A documented command may not exist or may disagree with CI' },
  // missing-context
  { id: 'missing-context', idForm: 'hashed', detectors: ['missing-context'], categories: ['missing_context'], defaultSeverity: 'varies', scoring: 'varies', agents: 'all', title: 'Setup, security, environment or project-type guidance not found',
    covers: [
      'No setup or validation commands',
      'A documented credential (how it is obtained, where it is kept, which one a task needs) with no scope, validation or expiry guidance, an unscored hint',
      'No security or secret-handling rules',
      'No secret-rotation or incident-response guidance in a security-sensitive project',
      'Environment variables referenced with no list of them',
      'A topic the other instruction files cover that the Copilot instructions do not',
      'No guidance specific to the detected project type',
    ] },
  // manifest-consistency
  { id: 'manifest', idForm: 'hashed', detectors: ['manifest-consistency'], categories: ['stale_instruction', 'conflict'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'A Python or library version, or pip versus Poetry, disagrees with the manifest' },
  { id: 'manifest-package-manager-mismatch', idForm: 'exact', detectors: ['manifest-consistency'], categories: ['conflict'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions use a different package manager than the manifest declares' },
  { id: 'manifest-missing-script', idForm: 'keyed', detectors: ['manifest-consistency'], categories: ['stale_instruction'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions name a package script the manifest does not define' },
  { id: 'manifest-node-version-mismatch', idForm: 'keyed', detectors: ['manifest-consistency'], categories: ['stale_instruction'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'A stated Node.js version disagrees with `engines.node`' },
  { id: 'manifest-js-tooling-mismatch', idForm: 'keyed', detectors: ['manifest-consistency'], categories: ['conflict'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions name a JavaScript tool the manifest does not install' },
  // config-mismatch (#610): one id per setting, each an unscored hint until measured.
  configMismatchRule('indent', 'A stated indentation disagrees with Prettier or EditorConfig'),
  configMismatchRule('quotes', 'A stated quote style disagrees with Prettier `singleQuote`'),
  configMismatchRule('semicolons', 'Stated semicolon use disagrees with Prettier `semi`'),
  configMismatchRule('dev-port', 'A stated dev-server port disagrees with the `--port` of the script that starts it'),
  configMismatchRule('coverage', 'A stated coverage gate disagrees with the configured coverage threshold'),
  configMismatchRule('import-alias', 'Instructions name an import alias no config in the repository defines'),
  // dependency-staleness
  { id: 'dep-staleness-deprecated', idForm: 'hashed', detectors: ['dependency-staleness'], categories: ['stale_instruction'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions recommend an end-of-life package' },
  { id: 'dep-staleness-missing-package', idForm: 'hashed', detectors: ['dependency-staleness'], categories: ['stale_instruction'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions name a package no `package.json` declares' },
  { id: 'dep-staleness-react-dom-render', idForm: 'hashed', detectors: ['dependency-staleness'], categories: ['stale_instruction'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: '`ReactDOM.render` guidance on React 18 or later' },
  { id: 'dep-staleness-get-initial-props', idForm: 'hashed', detectors: ['dependency-staleness'], categories: ['stale_instruction'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: '`getInitialProps` guidance in an app-router Next.js project' },
  { id: 'dep-staleness-ngmodule', idForm: 'hashed', detectors: ['dependency-staleness'], categories: ['stale_instruction'], defaultSeverity: 'info', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'NgModule-centric guidance in an Angular project with no modules' },
  // vague-guidance: `vagueGuidanceSeverity: "warning"` in the config makes it a scored warning.
  { id: 'vague', idForm: 'hashed', detectors: ['vague-guidance'], categories: ['vague_guidance'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'Guidance too generic to act on' },
  // dead-references
  { id: 'dead-ref', idForm: 'hashed', detectors: ['dead-references'], categories: ['structure'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', optIn: true, title: 'A referenced local file or directory may not exist' },
  { id: 'missing-import', idForm: 'hashed', detectors: ['dead-references'], categories: ['structure'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code', 'gemini-cli'], title: 'An `@` import in CLAUDE.md or GEMINI.md names a file that may not exist' },
  // agent-practices
  { id: 'agent-practice', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'Common agent-practice guidance not found' },
  { id: 'per-file-behavior', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', optIn: true, title: 'One tool\'s instruction files hold no behavioural guidance' },
  { id: 'per-file-behavioral-gap', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'One tool-specific file lacks a practice the other files state' },
  { id: 'copilot-agent-behavior', idForm: 'hashed', detectors: ['agent-practices'], categories: ['structure'], defaultSeverity: 'warning', scoring: 'scored', agents: ['copilot'], title: 'General or agent-behaviour guidance placed only in Copilot instructions' },
  { id: 'do-not-edit', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'A "do not edit" header on a human-maintained instruction file' },
  { id: 'claude-xml-tag', idForm: 'hashed', detectors: ['agent-practices'], categories: ['structure'], defaultSeverity: 'warning', scoring: 'scored', agents: 'all', title: 'A Claude-specific XML tag in a file that is not Claude\'s' },
  { id: 'prose-pointer', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', evidenceType: 'cross-reference', agents: ['claude-code'], title: 'A CLAUDE.md points at AGENTS.md in words, not with an import' },
  { id: 'unread-import', idForm: 'hashed', detectors: ['agent-practices'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', agents: ['claude-code'], title: 'An imported file the scan could not read, so its guidance was not checked' },
  // canonical-owner
  { id: 'canonical-ambiguous-authority', idForm: 'hashed', detectors: ['canonical-owner'], categories: ['structure'], defaultSeverity: 'varies', scoring: 'varies', agents: 'all', title: 'Several instruction files each claim to be the canonical source' },
  { id: 'behavior-duplication', idForm: 'hashed', detectors: ['canonical-owner'], categories: ['duplicate'], defaultSeverity: 'info', scoring: 'scored', agents: 'all', title: 'Large duplicated behaviour guidance in a tool-specific file' },
  // cross-tool-parity
  { id: 'cross-tool-parity', idForm: 'hashed', detectors: ['cross-tool-parity'], categories: ['conflict'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'Instruction files for different tools have drifted apart' },
  // ci-alignment
  { id: 'ci-align', idForm: 'hashed', detectors: ['ci-alignment'], categories: ['missing_context', 'conflict', 'stale_instruction'], defaultSeverity: 'varies', scoring: 'hint', evidenceType: 'cross-reference', agents: 'all', title: 'Instructions disagree with, or do not mention, what CI runs',
    covers: [
      'A task CI runs that no instruction file includes',
      'Instructions use a different package manager than CI',
      'A script the instructions name that neither CI nor the manifest defines',
      'A service the CI tests need that no instruction file mentions',
    ] },
  // security-pack
  { id: 'security-pack', idForm: 'hashed', detectors: ['security-pack'], categories: ['security'], defaultSeverity: 'varies', scoring: 'scored', agents: 'all', title: 'A secret-handling, service-role, upload or report safeguard is not stated',
    covers: [
      'No instruction against committing or printing secrets',
      'No safeguard for a Supabase service-role key',
      'No data-boundary guidance for uploads',
      'No safeguard for generated `.promptci/` reports',
    ] },
  { id: 'destructive-command', idForm: 'hashed', detectors: ['security-pack'], categories: ['security'], defaultSeverity: 'varies', scoring: 'hint', agents: 'all', title: 'A destructive command is documented without a safeguard' },
  { id: 'security-pack-no-promptci-gitignore', idForm: 'exact', detectors: ['security-pack'], categories: ['security'], defaultSeverity: 'info', scoring: 'scored', agents: 'all', title: '`.promptci/` output is not ignored by git' },
  { id: 'security-pack-unignored-dirs', idForm: 'exact', detectors: ['security-pack'], categories: ['context_bloat'], defaultSeverity: 'warning', scoring: 'hint', agents: 'all', title: 'Build, output or coverage directories are not ignored' },
  { id: 'security-pack-broad-include', idForm: 'exact', detectors: ['security-pack'], categories: ['context_bloat'], defaultSeverity: 'warning', scoring: 'scored', agents: 'all', title: 'A broad include pattern that scans generated directories' },
  { id: 'security-pack-inspect-reports-first', idForm: 'hashed', detectors: ['security-pack'], categories: ['context_bloat'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'An instruction that prioritizes generated reports over source docs' },
  // action-pinning (off by default)
  { id: 'action-pin', idForm: 'hashed', detectors: ['action-pinning'], categories: ['security'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', optIn: true, title: 'GitHub Actions in one workflow are not pinned to a commit SHA' },
  // framework-packs
  { ...packRule('nextjs-missing-app-router-guidance', 'structure', 'warning', 'Next.js app router in use with no guidance for it'), scoring: 'hint' },
  packCrossReferenceRule('nextjs-stale-pages-router-guidance', 'stale_instruction', 'warning', 'Pages-router guidance in an app-router Next.js project'),
  packRule('python-missing-pytest-guidance', 'structure', 'info', 'pytest is configured with no guidance on running it'),
  packRule('python-multiple-env-managers', 'conflict', 'warning', 'Instructions name more than one Python environment manager'),
  packRule('rust-missing-verification-commands', 'structure', 'warning', 'No cargo verification commands in a Rust project'),
  packCrossReferenceRule('rust-version-mismatch', 'stale_instruction', 'warning', 'A stated Rust version disagrees with the manifest'),
  packRule('go-missing-testing-commands', 'structure', 'warning', 'No `go test` guidance in a Go project'),
  packRule('dotnet-missing-validation-commands', 'structure', 'warning', 'No `dotnet` build or test commands in a .NET project'),
  packCrossReferenceRule('dotnet-obsolete-framework-reference', 'stale_instruction', 'warning', 'Instructions name an obsolete .NET framework'),
  packCrossReferenceRule('jvm-build-tool-mismatch', 'conflict', 'warning', 'Instructions use a different JVM build tool than the project'),
  packRule('jvm-missing-test-commands', 'structure', 'warning', 'No test commands in a JVM project'),
  packCrossReferenceRule('jvm-java-version-mismatch', 'stale_instruction', 'warning', 'A stated Java version disagrees with the build file'),
  packRule('php-missing-test-commands', 'structure', 'warning', 'No test commands in a PHP project'),
  packCrossReferenceRule('php-version-mismatch', 'stale_instruction', 'warning', 'A stated PHP version disagrees with `composer.json`'),
  packRule('ruby-missing-test-commands', 'structure', 'warning', 'No test commands in a Ruby project'),
  packCrossReferenceRule('ruby-version-mismatch', 'stale_instruction', 'warning', 'A stated Ruby version disagrees with the project'),
  packRule('typescript-missing-typecheck-guidance', 'missing_context', 'warning', 'No type-check command in a TypeScript project'),
  packCrossReferenceRule('typescript-strictness-mismatch', 'conflict', 'warning', 'Stated TypeScript strictness disagrees with `tsconfig.json`'),
  packCrossReferenceRule('typescript-module-system-mismatch', 'conflict', 'warning', 'Stated module system disagrees with the project'),
  packCrossReferenceRule('typescript-import-extension-mismatch', 'conflict', 'warning', 'Stated import-extension rule disagrees with the project'),
  packRule('unity-missing-monobehaviour-guidance', 'structure', 'warning', 'No MonoBehaviour guidance in a Unity project'),
  packRule('unity-missing-serialization-guidance', 'structure', 'warning', 'No serialization guidance in a Unity project'),
  packRule('unity-missing-test-guidance', 'structure', 'info', 'No test guidance in a Unity project'),
  // prompt-cache-friendliness
  promptCacheRule('volatile-timestamp', 'A timestamp or date that changes between turns'),
  promptCacheRule('pasted-report', 'A pasted report or log in an always-loaded file'),
  promptCacheRule('volatile-branch-task', 'Branch or task state in an always-loaded file'),
  promptCacheRule('local-paths', 'Machine-specific absolute paths'),
  promptCacheRule('large-table', 'A large table in an always-loaded file'),
  // ai-config-skills
  ...frontmatterRules('skill', 'ai-config-skills', 'Skill', SKILL_AGENTS, { defaultSeverity: 'info', scoring: 'hint' }),
  { id: 'ai-config-skill-missing-name', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Skill frontmatter has no `name`' },
  { id: 'ai-config-skill-name-dir-mismatch', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Skill `name` does not match its directory' },
  { id: 'ai-config-skill-missing-description', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Skill frontmatter has no `description`' },
  { id: 'ai-config-skill-empty-description', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Skill `description` is too short to trigger reliably' },
  { id: 'ai-config-skill-dead-ref', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', evidenceType: 'cross-reference', agents: SKILL_AGENTS, optIn: true, title: 'Skill references a bundled file that may not exist' },
  { id: 'ai-config-skill-large-body', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Skill body is larger than the Agent Skills specification recommends' },
  { id: 'ai-config-skill-overlap', idForm: 'hashed', detectors: ['ai-config-skills'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: SKILL_AGENTS, title: 'Several skills share the same trigger description' },
  // skill-supply-chain
  skillSupplyChainRule('remote-exec', 'Skill may download and execute remote code'),
  skillSupplyChainRule('encoded-exec', 'Skill may decode and execute an encoded payload'),
  { ...skillSupplyChainRule('remote-eval', 'Skill may evaluate code fetched at run time'), scoring: 'hint' },
  skillSupplyChainRule('dynamic-eval', 'Skill may evaluate dynamically built code'),
  skillSupplyChainRule('credential-exfil', 'Skill may read credentials and send them out'),
  skillSupplyChainRule('exfil-instruction', 'Skill text may instruct the agent to send data out'),
  skillSupplyChainRule('instruction-override', 'Skill text may try to override the agent\'s instructions'),
  skillSupplyChainRule('conceal-from-user', 'Skill text may tell the agent to hide something from the user'),
  skillSupplyChainRule('permission-bypass', 'Skill may run an agent with approval prompts turned off'),
  skillSupplyChainRule('hidden-unicode', 'Invisible Unicode characters in a skill'),
  skillSupplyChainRule('hidden-html-comment', 'Instruction-like text in an HTML comment in a skill'),
  skillSupplyChainRule('hidden-html-element', 'Instruction-like text in a hidden HTML element in a skill'),
  skillSupplyChainRule('encoded-blob', 'A large encoded blob in a skill'),
  { ...skillSupplyChainRule('unpinned-remote-dep', 'Skill depends on a remote resource with no pinned version'), scoring: 'varies' },
  { ...skillSupplyChainRule('missing-script', 'Skill runs a bundled script that may not exist', 'ai_config'), scoring: 'hint', evidenceType: 'cross-reference' },
  skillSupplyChainRule('unscanned-files', 'Part of a skill could not be scanned'),
  // ai-config-subagents
  ...frontmatterRules('agent', 'ai-config-subagents', 'Subagent', ['claude-code'], { defaultSeverity: 'high', scoring: 'scored' }),
  { id: 'ai-config-agent-missing-name', idForm: 'hashed', detectors: ['ai-config-subagents'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Subagent frontmatter has no `name`' },
  { id: 'ai-config-agent-missing-description', idForm: 'hashed', detectors: ['ai-config-subagents'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Subagent frontmatter has no `description`' },
  { id: 'ai-config-agent-unknown-model', idForm: 'hashed', detectors: ['ai-config-subagents'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'Subagent names a model that is not recognized' },
  { id: 'ai-config-agent-unknown-tools', idForm: 'hashed', detectors: ['ai-config-subagents'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'Subagent grants tools that may not exist' },
  { id: 'ai-config-agent-dup-prompt', idForm: 'hashed', detectors: ['ai-config-subagents'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Two subagents share near-identical system prompts' },
  // ai-config-hooks-settings
  { id: 'ai-config-hook-invalid-json', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'high', scoring: 'scored', agents: ['claude-code'], title: 'A settings file is not valid JSON' },
  { id: 'ai-config-hook-curl-pipe-sh', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'high', scoring: 'scored', agents: ['claude-code'], title: 'A hook pipes a download into a shell' },
  { id: 'ai-config-hook-unquoted-project-dir', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'A hook uses `$CLAUDE_PROJECT_DIR` unquoted' },
  { id: 'ai-config-hook-exec-unbraced-project-dir', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['claude-code'], title: 'An exec-form hook uses `$CLAUDE_PROJECT_DIR` without braces' },
  { id: 'ai-config-hook-missing-script', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'A hook runs a script that does not exist' },
  { id: 'ai-config-hook-unknown-event', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'A hook is registered under an unknown event' },
  { id: 'ai-config-hook-unknown-type', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'A hook handler has an unknown `type`' },
  { id: 'ai-config-hook-unknown-matcher', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'A hook matcher names no Claude Code tool' },
  { id: 'ai-config-permission-malformed', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'A permission rule Claude Code cannot read' },
  { id: 'ai-config-permission-unknown-tool', idForm: 'hashed', detectors: ['ai-config-hooks-settings'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'A permission rule names an unknown tool' },
  // ai-config-mcp
  { id: 'ai-config-mcp-invalid-json', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'high', scoring: 'scored', agents: ['claude-code'], title: '`.mcp.json` is not valid JSON' },
  { id: 'ai-config-mcp-duplicate-name', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Duplicate MCP server name' },
  { id: 'ai-config-mcp-no-command-or-url', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'MCP server has neither a command nor a url' },
  { id: 'ai-config-mcp-url-without-type', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: ['claude-code'], title: 'MCP server has a url but no type' },
  { id: 'ai-config-mcp-placeholder-env', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'MCP server env value is an unfilled placeholder' },
  { id: 'ai-config-mcp-missing-command', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'MCP server command path does not exist' },
  { id: 'ai-config-mcp-unparsed-config', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['security'], defaultSeverity: 'info', scoring: 'hint', agents: MCP_CONFIG_AGENTS, title: 'An MCP config could not be read for unpinned launches' },
  { id: 'ai-config-mcp-unpinned-launch', idForm: 'hashed', detectors: ['ai-config-mcp'], categories: ['security'], defaultSeverity: 'warning', scoring: 'scored', agents: MCP_CONFIG_AGENTS, title: 'MCP server launched from a package or image with no pinned version' },
  // ai-config-cursor-rules
  ...frontmatterRules('cursor', 'ai-config-cursor-rules', 'Cursor rule', ['cursor'], { defaultSeverity: 'warning', scoring: 'scored' }),
  { id: 'ai-config-cursor-no-trigger', idForm: 'hashed', detectors: ['ai-config-cursor-rules'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['cursor'], title: 'Cursor rule is manual-only: nothing makes it apply automatically' },
  { id: 'ai-config-cursor-dead-glob', idForm: 'hashed', detectors: ['ai-config-cursor-rules'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['cursor'], title: 'Cursor rule glob matches no files' },
  // ai-config-copilot-instructions
  ...frontmatterRules('copilot', 'ai-config-copilot-instructions', 'Copilot instructions file', ['copilot'], { defaultSeverity: 'info', scoring: 'scored' }),
  { id: 'ai-config-copilot-no-applyto', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['copilot'], title: 'Copilot instructions file has no `applyTo` glob or description' },
  { id: 'ai-config-copilot-dead-glob', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['copilot'], title: 'Copilot `applyTo` glob matches no files' },
  { id: 'ai-config-copilot-ignored-glob', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['copilot'], title: 'Copilot `applyTo` glob matches only ignored files' },
  { id: 'ai-config-copilot-not-instructions-md', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'hint', agents: ['copilot'], title: 'A Copilot path-specific instructions file is not named `*.instructions.md`' },
  { id: 'ai-config-copilot-prompt-unterminated', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['copilot'], title: 'Copilot prompt file frontmatter is not closed' },
  { id: 'ai-config-copilot-chatmode-unterminated', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['copilot'], title: 'Copilot chat mode file frontmatter is not closed' },
  { id: 'ai-config-copilot-agent-unterminated', idForm: 'hashed', detectors: ['ai-config-copilot-instructions'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'scored', agents: ['copilot'], title: 'Copilot custom agent file frontmatter is not closed' },
  // ai-config-windsurf-rules
  { id: 'ai-config-windsurf-scope', idForm: 'hashed', detectors: ['ai-config-windsurf-rules'], categories: ['ai_config'], defaultSeverity: 'info', scoring: 'scored', agents: ['windsurf'], title: '`.windsurfrules` mixes language-specific rules into a workspace-wide file' },
  // ai-config-rule-activation
  ruleActivationRule('windsurf-unknown-trigger', 'windsurf', 'Windsurf rule has an unknown trigger'),
  ruleActivationRule('windsurf-glob-without-globs', 'windsurf', 'Windsurf glob rule names no files'),
  ruleActivationRule('windsurf-model-decision-without-description', 'windsurf', 'Windsurf model_decision rule has no description', 'info'),
  ruleActivationRule('kiro-frontmatter-not-first', 'kiro', 'Kiro steering frontmatter is not the first content'),
  ruleActivationRule('kiro-unknown-inclusion', 'kiro', 'Kiro steering file has an unknown inclusion mode'),
  ruleActivationRule('kiro-filematch-without-pattern', 'kiro', 'Kiro fileMatch steering file names no files'),
  ruleActivationRule('kiro-auto-missing-fields', 'kiro', 'Kiro auto steering file lacks a required field'),
  ruleActivationRule('kiro-file-ref-missing', 'kiro', 'Kiro `#[[file:...]]` reference to a missing file'),
  { id: 'ai-config-claude-rule-dead-glob', idForm: 'hashed', detectors: ['ai-config-rule-activation'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'Claude Code rule `paths` match no files' },
  { id: 'ai-config-claude-rule-invalid-glob', idForm: 'hashed', detectors: ['ai-config-rule-activation'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'Claude Code rule has an invalid `paths` pattern' },
  { id: 'ai-config-claude-rule-unknown-field', idForm: 'hashed', detectors: ['ai-config-rule-activation'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'Claude Code rule is scoped by a field Claude Code does not read' },
  { id: 'ai-config-claude-rule-fm-error', idForm: 'hashed', detectors: ['ai-config-rule-activation'], categories: ['ai_config'], defaultSeverity: 'warning', scoring: 'hint', agents: ['claude-code'], title: 'Claude Code rule frontmatter does not parse' },
  // inline-secrets
  { id: 'inline-secret', idForm: 'hashed', detectors: ['inline-secrets'], categories: ['security'], defaultSeverity: 'high', scoring: 'scored', agents: 'all', title: 'A credential-shaped string in an instruction or agent config file' },
  // instruction-hidden-text: severity is set per match, as in the skill scan.
  { id: 'instruction-hidden-text-hidden-unicode', idForm: 'hashed', detectors: ['instruction-hidden-text'], categories: ['security'], defaultSeverity: 'varies', scoring: 'scored', agents: 'all', title: 'Invisible Unicode characters in an instruction file' },
  { id: 'instruction-hidden-text-instruction-override', idForm: 'hashed', detectors: ['instruction-hidden-text'], categories: ['security'], defaultSeverity: 'varies', scoring: 'scored', agents: 'all', title: 'Text that may try to override the agent\'s instructions' },
  { id: 'instruction-hidden-text-conceal-from-user', idForm: 'hashed', detectors: ['instruction-hidden-text'], categories: ['security'], defaultSeverity: 'varies', scoring: 'scored', agents: 'all', title: 'Text that may tell the agent to hide something from the user' },
  // agent-permissions
  { id: 'agent-permissions-claude-bypass-mode', idForm: 'hashed', detectors: ['agent-permissions'], categories: ['security'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Shared Claude Code settings turn on `bypassPermissions`' },
  { id: 'agent-permissions-claude-allow-all-shell', idForm: 'hashed', detectors: ['agent-permissions'], categories: ['security'], defaultSeverity: 'warning', scoring: 'scored', agents: ['claude-code'], title: 'Shared Claude Code settings allow every `Bash` command' },
  { id: 'agent-permissions-codex-no-approval-no-sandbox', idForm: 'hashed', detectors: ['agent-permissions'], categories: ['security'], defaultSeverity: 'warning', scoring: 'scored', agents: ['codex'], title: 'A project Codex config has no approval and no sandbox' },
  // negative-instructions
  { id: 'negative-overload', idForm: 'hashed', detectors: ['negative-instructions'], categories: ['agent_practices'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'A file whose directives are mostly prohibitions' },
  // buried-critical
  { id: 'buried-critical', idForm: 'hashed', detectors: ['buried-critical'], categories: ['structure'], defaultSeverity: 'info', scoring: 'hint', agents: 'all', title: 'High-stakes instructions concentrated late in a long file' },
  // custom-rules: `custom:<rule id>`, or `custom:<rule id>:<hash>` per file. Severity is the rule's own.
  { id: 'custom', idForm: 'keyed', detectors: ['custom-rules'], categories: ['custom'], defaultSeverity: 'varies', scoring: 'scored', agents: 'all', title: 'A repository-defined rule from `.promptci/custom-rules.json`' },
  // lost-directives: only with a directive comparison (`ScanInput.directiveComparison`, `promptci scan --base`).
  { id: 'lost-directive', idForm: 'hashed', detectors: ['lost-directives'], categories: ['missing_context'], defaultSeverity: 'warning', scoring: 'scored', agents: 'all', title: 'A rule or command of the base revision that may be lost' },
  // The scan pipeline's own check, outside DETECTORS.
  { id: 'suppression-invalid', idForm: 'hashed', detectors: [SUPPRESSION_DETECTOR_ID], categories: ['structure'], defaultSeverity: 'warning', scoring: 'scored', agents: 'all', title: 'A `promptci-ignore` annotation that suppresses nothing' },
];

function freezeEntry(entry: RuleEntry): RuleEntry {
  return Object.freeze({
    ...entry,
    detectors: Object.freeze([...entry.detectors]),
    categories: Object.freeze([...entry.categories]),
    agents: entry.agents === 'all' ? 'all' : Object.freeze([...entry.agents]),
    ...(entry.covers ? { covers: Object.freeze([...entry.covers]) } : {}),
  });
}

/**
 * Every check PromptCI can report, in a fixed order: by detector in `DETECTORS`
 * order, then the suppression check. Frozen; enumerate it directly.
 */
export const RULE_REGISTRY: readonly RuleEntry[] = Object.freeze(ENTRIES.map(freezeEntry));

const HASH_SUFFIX_RE = /^(.+)-[0-9a-f]{12}$/;

const BY_FORM: Readonly<Record<RuleIdForm, ReadonlyMap<string, RuleEntry>>> = {
  exact: new Map(RULE_REGISTRY.filter((e) => e.idForm === 'exact').map((e) => [e.id, e])),
  hashed: new Map(RULE_REGISTRY.filter((e) => e.idForm === 'hashed').map((e) => [e.id, e])),
  keyed: new Map(RULE_REGISTRY.filter((e) => e.idForm === 'keyed').map((e) => [e.id, e])),
};

/**
 * Every entry whose id shape `findingId` has. The registry is built so this is
 * never more than one (the registration test proves it); {@link findRule} is the
 * lookup to use. Exposed so that proof, and a consumer's own check, can count.
 */
export function matchingRules(findingId: string): RuleEntry[] {
  const matches: RuleEntry[] = [];
  const exact = BY_FORM.exact.get(findingId);
  if (exact) matches.push(exact);
  const stem = HASH_SUFFIX_RE.exec(findingId)?.[1];
  const hashed = stem === undefined ? undefined : BY_FORM.hashed.get(stem);
  if (hashed) matches.push(hashed);
  const colon = findingId.indexOf(':');
  const keyed = colon > 0 && colon < findingId.length - 1 ? BY_FORM.keyed.get(findingId.slice(0, colon)) : undefined;
  if (keyed) matches.push(keyed);
  return matches;
}

/** The entry for a finding id (`PromptCiIssue.id`), or `undefined` when no check has that id shape. */
export function findRule(findingId: string): RuleEntry | undefined {
  return matchingRules(findingId)[0];
}

/** The entries one detector emits (`DETECTORS` id, or {@link SUPPRESSION_DETECTOR_ID}), in registry order. */
export function rulesForDetector(detectorId: string): readonly RuleEntry[] {
  return RULE_REGISTRY.filter((entry) => entry.detectors.includes(detectorId));
}
