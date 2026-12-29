import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { discoverAiConfigFiles, listFiles, resolveReadableWithinRoot } from './ai-config.js';
import type { AiConfigFiles } from './ai-config.js';
import { detectProjectType, detectProjectTypeFromContent } from './project-type.js';
import micromatch from 'micromatch';
import { MAX_FILE_SIZE, isBinaryText, parseSections, scanFilesWithAliases } from './scanner.js';
import type { ManifestData } from './manifest-consistency.js';
import { discoverWorkspaceManifests } from './workspace-manifests.js';
import type { WorkspaceManifest } from './workspace-manifests.js';
import { readMakefile } from './makefile.js';
import type { MakefileFacts } from './makefile.js';
import { isOnDemandFileType, isSeparatelyAuditedFileType } from './types.js';
import { AGENT_LABELS, agentLoadedFiles, alwaysLoadedFiles, buildLoadModel } from './load-model.js';
import type { LoadExtras } from './load-model.js';
import { inlineImports } from './reference-docs.js';
import { fileIdPath } from './finding-id.js';
import { ruleActivation } from './rule-activation.js';
import type { LoadModel } from './load-model.js';
import { calibrateTokens, headlineContext, tokenEstimatorInfo } from './token-calibration.js';
import { splitReferenceDocs } from './reference-docs.js';
import { realPathWithinRoot } from './path-containment.js';
import { RepoTree } from './repo-tree.js';
import type { DirectiveComparisonInput, InstructionFile, ProjectType, ScanInput, ScanMetrics } from './types.js';
import { budgetForTargetModel } from './model-budgets.js';
import { loadCustomRules } from './custom-rules.js';
import type { CustomRule } from './custom-rules.js';
import type { UserDataTables } from './data-table-extensions.js';
import { COMPOSITE_ACTION_GLOBS } from './discovery.js';

export type PackageManagerName = 'pnpm' | 'npm' | 'yarn' | 'bun' | 'unknown';

export type PackageJsonFacts = {
  raw?: string;
  packageManager?: string;
  packageManagerName: PackageManagerName;
  enginesNode?: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  lockfiles: string[];
};

export type WorkflowCommand = {
  filePath: string;
  command: string;
  line: number;
};

/** Raw text of one GitHub Actions workflow file. */
export type WorkflowSource = {
  /** Repo-relative, forward slashes (e.g. `.github/workflows/ci.yml`). */
  filePath: string;
  content: string;
};

export type WorkflowFacts = {
  files: string[];
  commands: WorkflowCommand[];
  /**
   * Workflow and composite-action (`action.yml`) file contents for detectors
   * that audit the YAML itself (action pinning). These are CI configuration,
   * never instruction files: they are NOT in `RepoContext.files`, so no prose
   * detector ever reads them. Honors the scan's `exclude` patterns. Optional
   * so hand-built contexts without it keep type-checking.
   */
  sources?: WorkflowSource[];
};

export type RepoContext = {
  repoRoot: string;
  /**
   * The scan's containment-safe view of the repository (pcic-e6xa): the one
   * way a detector asks whether a path exists, and the carrier of a caller's
   * `knownPaths` inventory (pcic-csf). Built once here so every detector
   * shares its directory listings. Optional so hand-built contexts keep
   * type-checking; `treeFor(context)` gives them a plain one over `repoRoot`.
   */
  tree?: RepoTree;
  files: InstructionFile[];
  projectType: ProjectType;
  /** #411: `projectType` came from the caller (`--project-type`), not from detection. */
  projectTypeFromInput?: boolean;
  manifests: ManifestData;
  packageJson: PackageJsonFacts;
  workflows: WorkflowFacts;
  /**
   * The root package.json plus every workspace package manifest (scripts,
   * dependency names, binaries). Lets the script-validity checks resolve
   * `--filter`/`-r` commands and package binaries the way the package manager
   * would. Optional so hand-built contexts without it keep type-checking.
   */
  workspaces?: WorkspaceManifest[];
  /**
   * Workspace discovery stopped at its manifest cap, so `workspaces` is a
   * sample. Checks that need the complete set (is this binary installed?) stay
   * permissive when this is set.
   */
  workspacesTruncated?: boolean;
  /**
   * Targets of the repo-root Makefile (GNUmakefile / makefile / Makefile).
   * Undefined when the root has no Makefile. #438: command-validity no longer
   * reads this; it asks the repository map (`hasTarget`), for the root and for
   * every other directory alike.
   */
  makefile?: MakefileFacts;
  /**
   * Config files for the ai_config detectors, discovered here so they share
   * the scan's include/exclude and size/binary policy instead of re-walking
   * the repo with a policy of their own. The settings and MCP checks read
   * their JSON through these paths. The Cursor, Copilot, skills and subagents
   * checks judge the scan's text (`files`, `onDemandFiles`, `aliasFiles`)
   * since #520 and use these lists, if at all, only to pick which files.
   */
  aiConfig: AiConfigFiles;
  /** The scan's `exclude` patterns, for detectors that walk the repo themselves. */
  exclude?: string[];
  metrics: ScanMetrics;
  contextBudget?: number;
  fileContextBudget?: number;
  /**
   * FEAT-004: `vagueGuidanceSeverity` config key. `warning` = every vague-guidance
   * finding is a scored warning; undefined or `info` = unscored info hints (#372).
   */
  vagueGuidanceSeverity?: 'info' | 'warning';
  /** #370: the opt-in `action-pinning` check runs only when this is true (`actionPinning` config key). */
  actionPinning?: boolean;
  /**
   * #464: the entries this scan adds to the built-in data tables (`dataTables`
   * config key), already validated. Absent when none were added, and then every
   * detector reads the built-in tables alone.
   */
  dataTables?: UserDataTables;
  /** #398: dead-reference findings may consult git history (see ScanInput.gitHistory). */
  gitHistory?: boolean;
  /** #624: the directive comparison the scan was given (see ScanInput.directiveComparison). Absent without a base. */
  directiveComparison?: DirectiveComparisonInput;
  /**
   * #624: root-relative paths of instruction files the scan selected and was refused when it
   * opened them (permission denied), sorted. Absent when there is none. No finding is about them:
   * the directive inventory reads this to say that it is not whole.
   */
  unreadableFiles?: string[];
  /**
   * Registry ids whose findings the scan drops (`unreportedChecks` in
   * check-overrides.ts): checks turned off and opt-in checks not asked for. A
   * detector whose every check is here may skip its work. Absent, as in a
   * hand-built context, means every detector runs.
   */
  unreportedChecks?: ReadonlySet<string>;
  /**
   * Load-on-demand skill/agent bodies (`.claude/skills/**`, `.claude/agents/**`,
   * a SKILL.md outside the scanner's patterns: `.agents/skills/`, plugin
   * `skills/`, and a skill reached only through a link, under the link's name,
   * #533). Kept out of `files` so the always-loaded prose/bloat detectors
   * never see them, but retained here so the report can still list them and
   * parse their inline suppression annotations. Since #520 this is also the
   * text the skills, skill supply-chain and subagents checks judge: they take
   * each file's content from here and do not read it from disk again.
   * `aiConfig.skills` still says which SKILL.md files the skills check judges.
   */
  onDemandFiles: InstructionFile[];
  /**
   * Symlinked names of files already in `files`/`onDemandFiles` (e.g. `CLAUDE.md`
   * -> `AGENTS.md`), each with `aliasOf` naming the real file. Kept out of
   * `files` so no detector scans the same content twice or reports a file as a
   * duplicate of its own symlink; listed in the report inventory. Optional so
   * hand-built contexts keep type-checking.
   */
  aliasFiles?: InstructionFile[];
  /**
   * README, CONTRIBUTING and similar files in `files` that no always-loaded
   * file imports with `@path`: scanned, but no agent loads them, so they are
   * left out of the always-loaded totals. Optional so hand-built contexts keep
   * type-checking.
   */
  unloadedReferenceDocs?: InstructionFile[];
  /**
   * Validated rules loaded from `.promptci/custom-rules.json` (empty when the
   * file is absent). Interpreted by the `custom-rules` detector.
   */
  customRules: CustomRule[];
  /**
   * Which files each agent holds in context (#270), built once per scan from
   * `files` and `aliasFiles`. Optional so hand-built contexts keep type-checking:
   * `loadModelOf(context)` builds one for them.
   */
  loadModel?: LoadModel;
  /** What the load model counts besides the scanned files (#272): unscanned import targets, skill and command listings. */
  loadExtras?: LoadExtras;
};

/** The context's load model, built from its files when a hand-built context carries none. */
export function loadModelOf(context: Pick<RepoContext, 'files' | 'aliasFiles' | 'loadModel' | 'loadExtras'>): LoadModel {
  return context.loadModel ?? buildLoadModel(context.files, context.aliasFiles ?? [], context.loadExtras ?? {});
}

const LOCKFILES = [
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
];

function emptyPackageJsonFacts(): PackageJsonFacts {
  return {
    packageManagerName: 'unknown',
    scripts: {},
    dependencies: {},
    devDependencies: {},
    peerDependencies: {},
    lockfiles: [],
  };
}

// Throwing wrapper over the shared null-returning guard in ai-config.ts — one
// implementation of the path-traversal check, two failure styles. Every caller
// reads what it resolves, so it is the symlink-aware variant: a manifest or
// skill committed as a link to a file outside the repo is treated as absent.
function resolveWithinRoot(repoRoot: string, relativePath: string): string {
  const resolved = resolveReadableWithinRoot(repoRoot, relativePath);
  if (resolved === null) {
    throw new Error(`Path escapes repo root: ${relativePath}`);
  }
  return resolved;
}

async function readRootFile(repoRoot: string, relativePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(resolveWithinRoot(repoRoot, relativePath), 'utf-8');
  } catch {
    return undefined;
  }
}

/**
 * pcic-e6xa: which of these fixed root names the repository holds, asked
 * through the tree so a committed link out of the repository cannot make the
 * answer depend on a path outside the scan root — and so a caller's inventory
 * answers it when the files are not on disk (pcic-csf).
 */
function existingRootFiles(tree: RepoTree, relativePaths: string[]): string[] {
  return relativePaths.filter((rel) => tree.isFile(rel));
}

function packageManagerFromString(packageManager: string | undefined): PackageManagerName {
  if (!packageManager) return 'unknown';
  if (packageManager.startsWith('pnpm@')) return 'pnpm';
  if (packageManager.startsWith('npm@')) return 'npm';
  if (packageManager.startsWith('yarn@')) return 'yarn';
  if (packageManager.startsWith('bun@')) return 'bun';
  return 'unknown';
}

function packageManagerFromLockfiles(lockfiles: string[]): PackageManagerName {
  if (lockfiles.includes('pnpm-lock.yaml')) return 'pnpm';
  if (lockfiles.includes('package-lock.json')) return 'npm';
  if (lockfiles.includes('yarn.lock')) return 'yarn';
  if (lockfiles.some((f) => f.startsWith('bun.lock'))) return 'bun';
  return 'unknown';
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  // fromEntries defines own properties: assigning `out['__proto__'] = v` would
  // set the prototype instead and drop an entry of that name.
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/**
 * The package manager workspace discovery trusts (#200): the `packageManager` field, else the lockfile;
 * lockfiles of more than one manager with no field is a repository mid-migration, so unknown (both
 * workspace sources are read).
 */
function workspacePackageManager(rawPackageJson: string | undefined, lockfiles: string[]): PackageManagerName {
  const facts = parsePackageJsonFacts(rawPackageJson, lockfiles);
  if (facts.packageManager !== undefined && packageManagerFromString(facts.packageManager) !== 'unknown') {
    return facts.packageManagerName;
  }
  const managers = new Set<string>();
  if (lockfiles.includes('pnpm-lock.yaml')) managers.add('pnpm');
  if (lockfiles.includes('package-lock.json')) managers.add('npm');
  if (lockfiles.includes('yarn.lock')) managers.add('yarn');
  if (lockfiles.some((f) => f.startsWith('bun.lock'))) managers.add('bun');
  return managers.size > 1 ? 'unknown' : facts.packageManagerName;
}

export function parsePackageJsonFacts(raw: string | undefined, lockfiles: string[]): PackageJsonFacts {
  const facts = emptyPackageJsonFacts();
  facts.raw = raw;
  facts.lockfiles = lockfiles;

  if (!raw) {
    facts.packageManagerName = packageManagerFromLockfiles(lockfiles);
    return facts;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    facts.packageManagerName = packageManagerFromLockfiles(lockfiles);
    return facts;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    facts.packageManagerName = packageManagerFromLockfiles(lockfiles);
    return facts;
  }

  const obj = parsed as Record<string, unknown>;
  facts.packageManager = typeof obj.packageManager === 'string' ? obj.packageManager : undefined;
  facts.packageManagerName =
    packageManagerFromString(facts.packageManager) !== 'unknown'
      ? packageManagerFromString(facts.packageManager)
      : packageManagerFromLockfiles(lockfiles);
  facts.scripts = stringRecord(obj.scripts);
  facts.dependencies = stringRecord(obj.dependencies);
  facts.devDependencies = stringRecord(obj.devDependencies);
  facts.peerDependencies = stringRecord(obj.peerDependencies);

  if (typeof obj.engines === 'object' && obj.engines !== null && !Array.isArray(obj.engines)) {
    const engines = obj.engines as Record<string, unknown>;
    facts.enginesNode = typeof engines.node === 'string' ? engines.node : undefined;
  }

  return facts;
}

/** The `run:` scripts of a workflow or composite action, each with the line of its key. */
export function extractWorkflowCommands(filePath: string, content: string): WorkflowCommand[] {
  const lines = content.split(/\r?\n/);
  const commands: WorkflowCommand[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(line);
    if (!match) continue;

    const indent = match[1]!.length;
    const rest = match[2]!.trim();
    if (rest && !/^[|>][+-]?$/.test(rest)) {
      commands.push({ filePath, command: rest, line: i + 1 });
      continue;
    }

    const block: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (next.trim() === '') {
        block.push('');
        continue;
      }
      const nextIndent = next.match(/^\s*/)?.[0].length ?? 0;
      if (nextIndent <= indent) break;
      block.push(next.trim());
    }
    const command = block.filter(Boolean).join('\n').trim();
    if (command) commands.push({ filePath, command, line: i + 1 });
  }

  return commands;
}

async function readWorkflowFacts(repoRoot: string, tree: RepoTree, exclude: string[] = []): Promise<WorkflowFacts> {
  // pcic-e6xa: the workflow directory is a fixed name, listed through the tree
  // so a `.github/workflows` committed as a link out of the repository is not
  // read; pcic-csf: a caller's inventory supplies it when it is not on disk.
  const workflowDir = path.join(repoRoot, '.github', 'workflows');
  const entries = tree.entries(workflowDir);
  if (typeof entries === 'string') {
    return { files: [], commands: [], sources: await readCompositeActionSources(repoRoot, exclude) };
  }

  const files = [...entries.values()]
    .filter((entry) => entry.isFile() && /\.(ya?ml)$/i.test(entry.name))
    .map((entry) => path.join(workflowDir, entry.name))
    .sort();
  const commands: WorkflowCommand[] = [];
  const sources: WorkflowSource[] = [];
  for (const file of files) {
    const relative = path.relative(repoRoot, file);
    if (!realPathWithinRoot(repoRoot, file)) continue; // symlink leaving the repo
    let content: string;
    try {
      content = await fs.readFile(file, 'utf-8');
    } catch {
      continue;
    }
    commands.push(...extractWorkflowCommands(relative, content));

    // Only the YAML-auditing detectors read `sources`, so only they honor
    // `exclude` — ci-alignment's `files`/`commands` keep their existing scope.
    const posix = relative.replace(/\\/g, '/');
    if (content.length <= MAX_FILE_SIZE && !isExcludedPath(posix, exclude)) {
      sources.push({ filePath: posix, content });
    }
  }
  sources.push(...(await readCompositeActionSources(repoRoot, exclude)));

  return {
    files: files.map((file) => path.relative(repoRoot, file)),
    commands,
    sources,
  };
}

async function readCompositeActionSources(repoRoot: string, exclude: string[]): Promise<WorkflowSource[]> {
  const sources: WorkflowSource[] = [];
  for (const rel of listFiles(repoRoot, [...COMPOSITE_ACTION_GLOBS])) {
    if (isExcludedPath(rel, exclude)) continue;
    const abs = resolveReadableWithinRoot(repoRoot, rel);
    if (!abs) continue;
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > MAX_FILE_SIZE) continue;
      sources.push({ filePath: rel, content: await fs.readFile(abs, 'utf-8') });
    } catch {
      // unreadable — skip
    }
  }
  return sources;
}

/**
 * True when a repo-relative POSIX path is covered by an `exclude` pattern —
 * matched against the file itself AND each ancestor directory (bare and with a
 * trailing slash), the way discovery's glob ignore treats a directory pattern:
 * `exclude: [".github"]` or `[".github/workflows/"]` silences every file under it.
 */
export function isExcludedPath(posix: string, exclude: string[]): boolean {
  if (exclude.length === 0) return false;
  const candidates = [posix];
  const parts = posix.split('/');
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    candidates.push(dir, `${dir}/`);
  }
  return candidates.some((c) => micromatch.isMatch(c, exclude, { dot: true }));
}

/**
 * Read a discovered SKILL.md into the same InstructionFile shape scanFiles
 * produces, under the same size/binary guards (the supply-chain detector reads
 * and reports oversized or binary skills on its own).
 */
function readSkillFile(tree: RepoTree, relativePath: string, absPath: string): InstructionFile | undefined {
  return readTextFileAs(tree, relativePath, absPath, 'skill');
}

/** How many unscanned import targets one scan reads at most (#272). */
const MAX_EXTERNAL_IMPORTS = 100;
/** Import hops followed from an always-loaded file: Gemini CLI's five, which covers Claude Code's four. */
const EXTERNAL_IMPORT_HOPS = 5;

/**
 * #272: files an `@` import pulls in that discovery did not find (`@docs/architecture.md`),
 * read inside the repository root under the scanner's size and binary guards and the
 * `exclude` list. The load model decides which agent loads each; detectors never see them.
 *
 * A scanned file the chain reaches (`b.md` imports `@../README.md`) is not read again, but the walk goes on
 * through its imports in the same hop count (#330): an agent loads what it imports, even when no
 * always-loaded file imports it directly.
 */
async function readExternalImports(
  tree: RepoTree,
  seeds: readonly InstructionFile[],
  known: ReadonlyMap<string, InstructionFile>,
  exclude: string[],
): Promise<InstructionFile[]> {
  const out: InstructionFile[] = [];
  const seen = new Set<string>(seeds.map((f) => fileIdPath(f)));
  let frontier = [...seeds];
  for (let hop = 1; hop <= EXTERNAL_IMPORT_HOPS && frontier.length > 0; hop++) {
    const next: InstructionFile[] = [];
    for (const file of frontier) {
      for (const target of inlineImports(fileIdPath(file), file.content)) {
        if (seen.has(target) || target.startsWith('../') || isExcludedPath(target, exclude)) continue;
        seen.add(target);
        const scannedFile = known.get(target);
        if (scannedFile) {
          next.push(scannedFile);
          continue;
        }
        if (out.length >= MAX_EXTERNAL_IMPORTS) return out;
        // Read through the tree (#410): a committed link, or its stub on a checkout without link
        // support, reads as the file it links to, and one whose target leaves the repository is not read.
        const read = readTextFileAs(tree, target, path.resolve(tree.root, target), 'unknown');
        if (!read) continue;
        out.push(read);
        next.push(read);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Read an instruction file the scanner's patterns did not discover, through the
 * scan's tree (#410): inside the root only, under the scanner's size and binary
 * guards, and a link stub reads as the file it links to.
 */
function readTextFileAs(
  tree: RepoTree,
  relativePath: string,
  absPath: string,
  fileType: InstructionFile['fileType'],
): InstructionFile | undefined {
  const read = tree.readText(relativePath, { maxBytes: MAX_FILE_SIZE });
  if (read.state !== 'found') return undefined;
  const content = read.content;
  if (isBinaryText(content)) return undefined;
  const lines = content.split('\n');
  if (content.endsWith('\n')) lines.pop();
  return {
    path: absPath,
    relativePath,
    fileType,
    content,
    sections: parseSections(content, absPath, relativePath),
    lineCount: lines.length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

/**
 * Headline numbers (#270): the always-loaded figure is the LARGEST per-agent
 * context, not the sum of every tool's files, with the agent named; on-demand
 * files (skills, subagents, commands, prompts) and files no agent loads on its
 * own are reported apart.
 */
export function buildMetrics(
  files: InstructionFile[],
  onDemandFiles: InstructionFile[],
  model: LoadModel,
): ScanMetrics {
  // #625: the headline is one agent's context, so its figures carry that agent's factor.
  const largest = headlineContext(model);
  // Imported files the scan did not discover are loaded every turn too (#272).
  const contextFiles = [...(largest?.files ?? []), ...(largest?.external ?? [])];
  const metrics: ScanMetrics = {
    estimatedInstructionTokens: calibrateTokens(largest?.tokens ?? 0, largest?.agent),
    instructionFileCount: contextFiles.length,
    largestInstructionFiles: [...contextFiles]
      .sort((a, b) => b.estimatedTokens - a.estimatedTokens)
      .slice(0, 5)
      .map((file) => ({ path: file.path, estimatedTokens: calibrateTokens(file.estimatedTokens, largest?.agent) })),
  };
  if (largest?.agent) {
    metrics.largestContextAgent = AGENT_LABELS[largest.agent];
    if (largest.cwd !== '') metrics.largestContextCwd = largest.cwd;
  }
  if (!model.fallback) {
    // Each agent's largest context, so a multi-tool repository shows them all.
    metrics.agentContexts = model.agents.map((agent) => {
      const own = model.contexts.filter((c) => c.agent === agent).sort((a, b) => b.chars - a.chars)[0]!;
      return {
        agent: AGENT_LABELS[agent],
        ...(own.cwd !== '' ? { cwd: own.cwd } : {}),
        fileCount: own.files.length + (own.external?.length ?? 0),
        estimatedTokens: calibrateTokens(own.tokens, agent),
      };
    });
  }
  metrics.tokenEstimator = tokenEstimatorInfo(model.fallback ? [] : model.agents);
  const onDemand = [...onDemandFiles, ...files.filter((file) => isOnDemandFileType(file.fileType))];
  if (onDemand.length > 0) {
    metrics.onDemandFileCount = onDemand.length;
    metrics.estimatedOnDemandTokens = onDemand.reduce((sum, file) => sum + file.estimatedTokens, 0);
  }
  // Files no agent loads on its own: un-imported README/CONTRIBUTING (pcic-5rop.110)
  // and other documents such as `.claude/plans/` notes. A scoped rule is the
  // agent's own file; what only a scoped rule imports is still a reference doc.
  const always = alwaysLoadedFiles(model);
  const loadedByAgent = agentLoadedFiles(model);
  const referenceDocs = model.fallback
    ? splitReferenceDocs(files).reference
    : files.filter(
        (file) =>
          !isOnDemandFileType(file.fileType) &&
          !always.has(file) &&
          !(loadedByAgent.has(file) && ruleActivation(file) === 'scoped'),
      );
  if (referenceDocs.length > 0) {
    metrics.referenceDocFileCount = referenceDocs.length;
    metrics.estimatedReferenceDocTokens = referenceDocs.reduce((sum, file) => sum + file.estimatedTokens, 0);
  }
  return metrics;
}

export async function buildRepoContext(
  input: ScanInput & { /** See RepoContext.unreportedChecks; set by `scan`. */ unreportedChecks?: ReadonlySet<string> },
): Promise<RepoContext> {
  const repoRoot = path.resolve(input.repoPath);
  // One tree per scan (pcic-e6xa): every existence check any detector makes
  // goes through it, so listings are read once and nothing outside the root is
  // touched. It carries the caller's file inventory when one was given (pcic-csf).
  const tree = new RepoTree(repoRoot, {
    ...(input.knownPaths !== undefined ? { knownPaths: input.knownPaths } : {}),
    ...(input.knownPathsComplete !== undefined ? { knownPathsComplete: input.knownPathsComplete } : {}),
  });
  const { files: scanned, aliases: aliasFiles, unreadable: unreadableFiles } = await scanFilesWithAliases({ ...input, repoPath: repoRoot }, tree);

  // Split load-on-demand skill/agent bodies out of the always-loaded set the
  // prose/bloat detectors consume via `context.files`. They stay available on
  // `onDemandFiles` for reporting and suppression parsing.
  const files: InstructionFile[] = [];
  const onDemandFiles: InstructionFile[] = [];
  for (const file of scanned) {
    (isSeparatelyAuditedFileType(file.fileType) ? onDemandFiles : files).push(file);
  }

  // Skills discovered outside the scanner's patterns (`.agents/skills/`, plugin
  // `skills/<name>/`) still belong in the report inventory. Load-on-demand, so
  // never in `files`. (Inline annotations inside a skill directory do NOT
  // suppress skill-supply-chain findings — see scan.ts.)
  const aiConfig = discoverAiConfigFiles(repoRoot, input, tree.gitSymlinks(), tree);
  const scannedPaths = new Set(scanned.map((file) => file.path));
  for (const rel of aiConfig.allSkills ?? []) {
    const abs = path.resolve(repoRoot, rel);
    if (scannedPaths.has(abs)) continue;
    const skillFile = readSkillFile(tree, rel, abs);
    if (skillFile) onDemandFiles.push(skillFile);
  }
  // #533: a skill reached only through a link is read under the link's name, the name an agent
  // opens it by, and keeps where its text lives. One the scanner's own patterns already read
  // (a linked SKILL.md under `.claude/`) is not read twice.
  const heldPaths = new Set([...scanned, ...aliasFiles].map((file) => file.path));
  for (const linked of aiConfig.linkedSkills ?? []) {
    const abs = path.resolve(repoRoot, linked.path);
    if (heldPaths.has(abs)) continue;
    const skillFile = readSkillFile(tree, linked.path, abs);
    if (skillFile) onDemandFiles.push({ ...skillFile, realRelativePath: linked.source });
  }
  onDemandFiles.sort((a, b) => a.path.localeCompare(b.path));

  let projectType =
    input.projectType && input.projectType !== 'auto'
      ? input.projectType
      : await detectProjectType(repoRoot, tree);

  if (projectType === 'unknown') {
    projectType = detectProjectTypeFromContent(files);
  }

  const [packageJson, pyproject, requirements, lockfiles, workflows, customRules] = await Promise.all([
    readRootFile(repoRoot, 'package.json'),
    readRootFile(repoRoot, 'pyproject.toml'),
    readRootFile(repoRoot, 'requirements.txt'),
    Promise.resolve(existingRootFiles(tree, LOCKFILES)),
    readWorkflowFacts(repoRoot, tree, input.exclude),
    // Throws a clear CustomRulesError on malformed config, surfaced at scan time.
    loadCustomRules(repoRoot),
  ]);

  const workspaceDiscovery = await discoverWorkspaceManifests(
    repoRoot,
    packageJson,
    (posix) => isExcludedPath(posix, input.exclude ?? []),
    // pnpm and npm/yarn declare workspaces in different files (#200).
    workspacePackageManager(packageJson, lockfiles),
  );

  const makefile = readMakefile(repoRoot, '.', tree);

  const manifests: ManifestData = {};
  if (packageJson) manifests.packageJson = packageJson;
  if (pyproject) manifests.pyproject = pyproject;
  if (requirements !== undefined) manifests.requirements = requirements;

  // Unknown targetModel names are ignored here (no preset); the CLI config
  // loader validates the name up front and raises a clear error instead.
  const modelPreset = input.targetModel ? budgetForTargetModel(input.targetModel) : undefined;

  // A README or CONTRIBUTING no always-loaded file imports is scanned but never loaded by an agent (pcic-5rop.110): walked once per scan.
  const referenceSplit = splitReferenceDocs(files, aliasFiles);
  // #272: import targets discovery did not find, and the skills and commands an agent lists every turn.
  const known = new Map([...scanned, ...aliasFiles, ...onDemandFiles].map((f) => [fileIdPath(f), f] as const));
  const held = [...files, ...onDemandFiles].filter((f) => f.fileType === 'command' || f.fileType === 'skill');
  // #545: a link to a skill that is already judged is not read a second time, but an agent that
  // reaches the skill only by that link lists it under the link's name. The load model takes
  // the name with the text the scan already holds, and counts one text once per agent.
  const heldNames = new Set(held.map((f) => fileIdPath(f)));
  const textOf = new Map<string, InstructionFile>();
  for (const f of held) {
    const real = f.realRelativePath ?? fileIdPath(f);
    if (f.fileType === 'skill' && !textOf.has(real)) textOf.set(real, f);
  }
  const linkNames: InstructionFile[] = [];
  for (const link of aiConfig.skillLinks ?? []) {
    const text = heldNames.has(link.path) ? undefined : textOf.get(link.source);
    if (text) linkNames.push({ ...text, path: path.resolve(repoRoot, link.path), relativePath: link.path, realRelativePath: link.source });
  }
  // #551: an ordinary SKILL.md at a nested skill location (`pkg/.claude/skills/x/SKILL.md`) is
  // counted in the listing of an agent working inside `pkg`. Since #553 it is judged, so it is
  // among the skills held above (`aiConfig.allSkills`) and needs no read of its own.
  // #550: a link at a nested skill location (`pkg/.claude/skills/x`) is counted the same way.
  // One that is judged (#553) is held under its own name already. A second name of a text the
  // scan holds reuses that text, so the load model counts it once per agent; only when the scan
  // holds neither is the text read here, for its description.
  for (const link of aiConfig.nestedSkillLinks ?? []) {
    if (heldNames.has(link.path)) continue;
    let text = textOf.get(link.source);
    if (!text) {
      text = readSkillFile(tree, link.path, path.resolve(repoRoot, link.path));
      if (!text) continue;
      textOf.set(link.source, text);
    }
    linkNames.push({ ...text, path: path.resolve(repoRoot, link.path), relativePath: link.path, realRelativePath: link.source });
  }
  const listed = [...held, ...linkNames];
  // Which files each agent holds in context (#270): built once, shared by every detector. Imports are
  // followed only from files some agent loads on every turn (#319): a README or another tool's rule file
  // nothing loads would spend the read cap on targets no context counts.
  const scannedModel = buildLoadModel(files, aliasFiles, { listed });
  const seeds = [...new Set(scannedModel.contexts.flatMap((c) => c.files))];
  const external = await readExternalImports(tree, seeds, known, input.exclude ?? []);
  const loadExtras: LoadExtras = { ...(external.length > 0 ? { external } : {}), listed };
  const loadModel = external.length > 0 ? buildLoadModel(files, aliasFiles, loadExtras) : scannedModel;

  return {
    repoRoot,
    tree,
    files,
    projectType,
    ...(input.projectType && input.projectType !== 'auto' ? { projectTypeFromInput: true } : {}),
    manifests,
    packageJson: parsePackageJsonFacts(packageJson, lockfiles),
    workflows,
    workspaces: workspaceDiscovery.manifests,
    workspacesTruncated: workspaceDiscovery.truncated,
    ...(makefile ? { makefile } : {}),
    aiConfig,
    ...(input.exclude && input.exclude.length > 0 ? { exclude: input.exclude } : {}),
    unloadedReferenceDocs: referenceSplit.reference,
    metrics: buildMetrics(files, onDemandFiles, loadModel),
    loadModel,
    loadExtras,
    // A targetModel preset scales the context-bloat thresholds to that model's
    // window, but an explicit budget (flag or config) always wins over it.
    contextBudget: input.contextBudget ?? modelPreset?.contextBudget,
    fileContextBudget: input.fileContextBudget ?? modelPreset?.fileContextBudget,
    vagueGuidanceSeverity: input.vagueGuidanceSeverity,
    ...(input.actionPinning === true ? { actionPinning: true } : {}),
    ...(input.dataTables && Object.keys(input.dataTables).length > 0 ? { dataTables: input.dataTables } : {}),
    ...(input.gitHistory !== false && input.knownPaths === undefined ? { gitHistory: true } : {}),
    ...(input.unreportedChecks && input.unreportedChecks.size > 0 ? { unreportedChecks: input.unreportedChecks } : {}),
    ...(input.directiveComparison ? { directiveComparison: input.directiveComparison } : {}),
    ...(unreadableFiles ? { unreadableFiles } : {}),
    onDemandFiles,
    ...(aliasFiles.length > 0 ? { aliasFiles } : {}),
    customRules,
  };
}
