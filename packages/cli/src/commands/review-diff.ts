import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { scan, filterNewIssues, createBaseline, commitHookFilesPattern } from '@promptci/core';
import type { IssueSeverity, PromptCiIssue } from '@promptci/core';
import { loadConfig, type CliConfig } from '../config.js';
import { resolveAsOf } from '../lib/as-of.js';
import { meetsThreshold } from '../summary.js';
import { checkBrokenReferences, brokenReferencesFailed } from './review-diff-gate.js';
import type { BrokenReferenceCheck } from './review-diff-gate.js';
import {
  annotationRoot,
  emitGithubOutput,
  findingsFromBrokenReferences,
  findingsFromIssues,
  renderReviewDiffSummary,
} from '../github-output.js';

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export type ReviewDiffOptions = {
  baseBranch: string;
  scanPath?: string;
  json: boolean;
  failOnRegression: boolean;
  /**
   * Absolute severity gate over the head side, with the same meaning as
   * `scan --fail-on`. Independent of --fail-on-regression: a branch can be
   * regression-free and still sit above the threshold it inherited.
   */
  failOn?: IssueSeverity;
  /**
   * Compare the working tree (including uncommitted edits) instead of the HEAD
   * commit. Useful locally; wrong in CI, where uncommitted noise would be
   * reported as a regression introduced by the PR.
   */
  workingTree?: boolean;
  /**
   * #470: for a commit hook. Exit 0 without scanning unless a staged path is an
   * instruction file, agent config or a manifest. Needs `workingTree`.
   */
  onlyIfStaged?: boolean;
  /** #468: print the new findings as GitHub Actions annotations (workflow commands). */
  githubAnnotations?: boolean;
  /** #468: append a Markdown job summary to the file named by GITHUB_STEP_SUMMARY. */
  githubSummary?: boolean;
  /** List cross-reference hints instead of setting them aside (overrides the `crossReferenceHints` config key). */
  crossReferenceHints?: boolean;
};

/**
 * Runs git with an argument vector — never a shell string. Branch names reach
 * this command from `--base`, and the previous implementation interpolated
 * them into `execSync` strings.
 */
export function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).trim();
}

/**
 * Checks out `commit` into a throwaway worktree.
 *
 * This replaces the old approach of copying an allowlist of "scanner-relevant"
 * files into an otherwise empty temp directory. Detectors like
 * dead-references, command-validity and security-pack do live filesystem
 * existence checks against the scan root, so in a skeleton directory nearly
 * every referenced source file looked missing: the base side fabricated
 * findings, which inflated "resolved" and suppressed real "new" — feeding
 * --fail-on-regression, the GitHub Action's headline gate.
 */
export function addWorktree(repoRoot: string, commit: string, dir: string): void {
  git(['worktree', 'add', '--detach', dir, commit], repoRoot);
}

/**
 * True when the checkout has no full history (`actions/checkout` default, or
 * `git clone --depth`). Both flavours are reported: `--depth` writes
 * .git/shallow, and a partial clone advertises a promisor filter.
 */
export function isShallowClone(repoRoot: string): boolean {
  try {
    return git(['rev-parse', '--is-shallow-repository'], repoRoot) === 'true';
  } catch {
    return false;
  }
}

export function removeWorktree(repoRoot: string, dir: string): void {
  try {
    git(['worktree', 'remove', '--force', dir], repoRoot);
  } catch {
    // Fall through to the plain rm below; `worktree prune` cleans the metadata.
  }
}

/**
 * Variables git exports to a hook that name ONE repository, work tree and index.
 * `git commit` sets GIT_INDEX_FILE (to `.git/index`, or to the lock file it is
 * committing from under `-a`), and GIT_DIR too in a linked worktree.
 */
const GIT_HOOK_ENV = ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX'] as const;

/**
 * #470: makes every git this process starts find its repository from its own
 * working directory, as it does outside a hook.
 *
 * Inherited, those variables follow git into the temporary worktrees: with a
 * relative GIT_INDEX_FILE `git worktree add` fails ("index file open failed"),
 * and with the absolute lock file of `git commit -a` it succeeds by writing the
 * BASE commit's index over the one being committed, so the commit goes through
 * empty. The scans' own git calls (history, symlinks) would read the wrong
 * index the same way. Removed from `process.env` because core starts git too.
 */
export function dropGitHookEnv(env: Record<string, string | undefined> = process.env): void {
  for (const name of GIT_HOOK_ENV) delete env[name];
}

/**
 * #470: the staged paths (repo-relative, POSIX), or `null` when git cannot say.
 *
 * This one call reads the index git NAMED for the hook, so it runs with
 * `hookIndex` put back: under `git commit -a` (and `git commit <paths>`) the
 * staged content is in a temporary index that only GIT_INDEX_FILE points at,
 * and the repository's own index still shows nothing staged. Reading is safe;
 * it was writing through that variable that had to stop.
 */
function stagedPaths(repoRoot: string, hookIndex: string | undefined): string[] | null {
  try {
    const out = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: hookIndex === undefined ? process.env : { ...process.env, GIT_INDEX_FILE: hookIndex },
    });
    return out.split('\0').filter((p) => p !== '');
  } catch {
    return null;
  }
}

export async function runReviewDiff(options: ReviewDiffOptions): Promise<void> {
  if (options.onlyIfStaged && !options.workingTree) {
    console.error(
      'Error: --only-if-staged needs --working-tree. It is for commit hooks, which check the files about to be committed.',
    );
    process.exit(1);
  }
  // A relative GIT_INDEX_FILE is relative to the top of the work tree, which is
  // where git runs a hook and where `stagedPaths` runs git.
  const hookIndex = process.env.GIT_INDEX_FILE;
  dropGitHookEnv();
  const rawPath = options.scanPath ?? process.cwd();
  const resolvedPath = path.resolve(rawPath);

  // --fail-on is validated by Commander (.choices() in cli.ts), before the two
  // scans and the temporary worktrees.

  // 1. Verify git repository and locate its root
  // git names real directories. A scan path that keeps a link ("/home" for "/var/home") is not
  // below the repository root by name, so the base side would be looked for outside the
  // temporary worktree: both paths are compared in their real form.
  let repoRoot: string;
  let realPath: string;
  try {
    realPath = await fs.realpath(resolvedPath);
    repoRoot = await fs.realpath(git(['rev-parse', '--show-toplevel'], realPath));
  } catch {
    console.error(`Error: Path "${resolvedPath}" is not inside a git repository, or git is not installed.`);
    process.exit(1);
  }

  // #470: in a commit hook, most commits touch nothing a scan reads. Say so and
  // stop before resolving the base or building a worktree. When git cannot list
  // the staged paths, run the check: a hook that skips on an error hides one.
  if (options.onlyIfStaged) {
    const staged = stagedPaths(repoRoot, hookIndex);
    const relevant = new RegExp(commitHookFilesPattern());
    if (staged !== null && !staged.some((p) => relevant.test(p))) {
      const message = 'PromptCI: no instruction files, agent config or manifests are staged; skipping review-diff.';
      // Keep stdout clean for --json consumers.
      if (options.json) console.error(message);
      else console.log(message);
      return;
    }
  }

  // Scanning a subdirectory must scan the matching subdirectory on the base
  // side, not the whole checkout.
  const relFromRoot = path.relative(repoRoot, realPath);
  if (relFromRoot === '..' || relFromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relFromRoot)) {
    console.error(`Error: Path "${resolvedPath}" is not below the root of its git repository, "${repoRoot}", so the same directory of the base cannot be found.`);
    process.exit(1);
  }

  // 2. Resolve the base ref to a concrete commit
  let baseCommit: string;
  try {
    baseCommit = git(['rev-parse', '--verify', `${options.baseBranch}^{commit}`], repoRoot);
  } catch {
    // The overwhelmingly common cause in CI is a shallow checkout: actions/checkout
    // defaults to fetch-depth 1 and fetches only the PR head, so origin/main does
    // not exist locally. Say so instead of leaving the consumer to guess.
    const shallow = isShallowClone(repoRoot);
    console.error(`Error: Could not resolve base branch/commit "${options.baseBranch}".`);
    if (shallow) {
      console.error(
        'This checkout is shallow, so the base ref is not present locally. ' +
          'In GitHub Actions, use `actions/checkout` with `fetch-depth: 0`; ' +
          'locally, run `git fetch --unshallow`.',
      );
    } else {
      console.error(
        `Fetch it first (e.g. \`git fetch origin ${options.baseBranch.replace(/^origin\//, '')}\`), ` +
          'or pass a ref that exists in this checkout via --base.',
      );
    }
    process.exit(1);
  }

  // 3. Resolve the head side. Default is the HEAD commit — scanning the working
  //    tree made every uncommitted edit look like a regression the PR introduced.
  let headCommit: string | undefined;
  if (!options.workingTree) {
    try {
      headCommit = git(['rev-parse', '--verify', 'HEAD^{commit}'], repoRoot);
    } catch {
      console.error('Error: Could not resolve HEAD. Use --working-tree to compare uncommitted files.');
      process.exit(1);
    }
  }

  // 4. Load the project config ONCE and scan both sides with it. The base scan
  //    used to hardcode projectType 'auto' with no include/exclude while the
  //    head scan used the project config — asymmetric inputs on two sides of a
  //    diff produce differences that are purely configuration artifacts.
  let config: CliConfig;
  try {
    config = await loadConfig(resolvedPath);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const tempParent = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-review-'));
  const baseWorktree = path.join(tempParent, 'base');
  const headWorktree = path.join(tempParent, 'head');
  const createdWorktrees: string[] = [];

  // Declared outside the try so the gates can fire AFTER the finally has run.
  // process.exit() inside a try skips its finally, so every gated failure used
  // to leave the two temporary worktrees registered in the consumer's repo.
  let failed = false;

  try {
    try {
      addWorktree(repoRoot, baseCommit, baseWorktree);
      createdWorktrees.push(baseWorktree);
      if (headCommit) {
        addWorktree(repoRoot, headCommit, headWorktree);
        createdWorktrees.push(headWorktree);
      }
    } catch (err) {
      console.error(
        `Error: Could not check out a temporary worktree: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      // `return`, not process.exit(): exit() inside the try would skip the
      // finally below, and when the SECOND worktree add is the one that failed
      // the first is already registered — exiting here used to leave it (and
      // the temp directory) behind in the consumer's repository.
      process.exitCode = 1;
      return;
    }

    // A subdirectory named via `--path` may not exist in the base commit (e.g.
    // a newly-added folder). Scanning a path absent on the base side must yield
    // an EMPTY base report — so every finding under it reads as newly introduced
    // — rather than reaching into a directory that isn't there. Point the base
    // scan at a guaranteed-empty directory in that case.
    let baseScanRoot = path.join(baseWorktree, relFromRoot);
    if (relFromRoot !== '' && !(await pathExists(baseScanRoot))) {
      const emptyBase = path.join(tempParent, 'empty-base');
      await fs.mkdir(emptyBase, { recursive: true });
      baseScanRoot = emptyBase;
      console.error(
        `Note: "${relFromRoot.replace(/\\/g, '/')}" does not exist in the base commit ` +
          `(${baseCommit.slice(0, 8)}); every finding under it is reported as new.`,
      );
    }
    const headScanRoot = headCommit ? path.join(headWorktree, relFromRoot) : resolvedPath;

    const scanOptions = {
      projectType: config.projectType,
      include: config.include,
      exclude: config.exclude,
      // Threaded so a `.promptci/config.json` context budget / targetModel
      // preset applies identically in the Action's regression path and a local
      // scan (full CI/local parity).
      contextBudget: config.contextBudget,
      fileContextBudget: config.fileContextBudget,
      targetModel: config.targetModel,
      vagueGuidanceSeverity: config.vagueGuidanceSeverity,
      actionPinning: config.actionPinning,
      hideCrossReferenceHints: !(options.crossReferenceHints ?? config.crossReferenceHints ?? false),
      checks: config.checks,
      asOf: config.asOf ?? resolveAsOf(),
      dataTables: config.dataTables,
    };

    const baseReport = await scan({ repoPath: baseScanRoot, ...scanOptions });
    const currentReport = await scan({ repoPath: headScanRoot, ...scanOptions });

    // #397: references this change breaks (deleted or renamed files, removed scripts), over the
    // whole repository: an instruction file anywhere may point at what the change removed.
    let broken: BrokenReferenceCheck | undefined;
    try {
      broken = await checkBrokenReferences(repoRoot, baseCommit, headCommit, baseWorktree, headCommit ? headWorktree : repoRoot);
    } catch (err) {
      // Fail closed: a check that could not run is a blocking finding, not a silent pass.
      const why = err instanceof Error ? (err.message.split('\n')[0] ?? 'unknown error') : String(err);
      broken = { findings: [brokenReferencesFailed(why)] };
    }
    const brokenFindings = broken?.findings ?? [];
    const blockingBroken = brokenFindings.filter((f) => f.blocking);

    // 5. Compute Deltas
    //
    // Fingerprints include file paths, so both sides must normalise to the
    // same strings. Not every detector reports absolute paths (security-pack
    // emits a bare '.gitignore', for example) — running those through
    // path.relative() resolves them against process.cwd() and produces a
    // different '../..' prefix per scan root, which made identical findings
    // fingerprint differently on the two sides of the diff.
    const toRelative = (filePath: string, rootPath: string): string => {
      const rel = path.isAbsolute(filePath) ? path.relative(rootPath, filePath) : filePath;
      return rel.replace(/\\/g, '/');
    };

    const makeIssuesRelative = (issues: PromptCiIssue[], rootPath: string): PromptCiIssue[] => {
      return issues.map(issue => ({
        ...issue,
        filePaths: issue.filePaths.map(fp => toRelative(fp, rootPath)),
        locations: issue.locations.map(loc => ({
          ...loc,
          filePath: toRelative(loc.filePath, rootPath),
        })),
      }));
    };

    const makeIssuesAbsolute = (issues: PromptCiIssue[], rootPath: string): PromptCiIssue[] => {
      return issues.map(issue => {
        const absoluteFilePaths = issue.filePaths.map(fp => path.resolve(rootPath, fp));
        const absoluteLocations = issue.locations.map(loc => ({
          ...loc,
          filePath: path.resolve(rootPath, loc.filePath),
        }));
        return {
          ...issue,
          filePaths: absoluteFilePaths,
          locations: absoluteLocations,
        };
      });
    };

    const relativeBaseIssues = makeIssuesRelative(baseReport.issues, baseScanRoot);
    const relativeCurrentIssues = makeIssuesRelative(currentReport.issues, headScanRoot);

    const baseScore = baseReport.healthScore;
    const currentScore = currentReport.healthScore;
    const scoreDelta = currentScore - baseScore;

    const baseBaseline = createBaseline(relativeBaseIssues);
    const currentBaseline = createBaseline(relativeCurrentIssues);

    const { newIssues: relativeNewIssues } = filterNewIssues(relativeCurrentIssues, baseBaseline);
    const { newIssues: relativeResolvedIssues } = filterNewIssues(relativeBaseIssues, currentBaseline);

    // Report paths against the user's real checkout, not the temporary worktree.
    const newIssues = makeIssuesAbsolute(relativeNewIssues, resolvedPath);
    const resolvedIssues = makeIssuesAbsolute(relativeResolvedIssues, resolvedPath);

    // 6. Output Results
    if (options.json) {
      const output = {
        baseScore,
        currentScore,
        scoreDelta,
        newIssuesCount: newIssues.length,
        resolvedIssuesCount: resolvedIssues.length,
        newIssues: newIssues.map(i => ({
          id: i.id,
          category: i.category,
          severity: i.severity,
          title: i.title,
          summary: i.summary,
          filePaths: i.filePaths,
          locations: i.locations,
        })),
        resolvedIssues: resolvedIssues.map(i => ({
          id: i.id,
          category: i.category,
          severity: i.severity,
          title: i.title,
        })),
        // #397: repo-relative paths; a `blocking` one counts as a regression.
        brokenReferences: brokenFindings.map((f) => ({
          id: f.id,
          kind: f.kind,
          blocking: f.blocking,
          title: f.title,
          path: f.path,
          ...(f.line !== undefined ? { line: f.line } : {}),
          detail: f.detail,
          ...(f.newPath !== undefined ? { newPath: f.newPath } : {}),
          ...(f.fixEdits ? { fixEdits: f.fixEdits } : {}),
        })),
      };
      process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    } else {
      console.log(`PromptCI Branch Review (compared to ${options.baseBranch})`);
      console.log('--------------------------------------------------');

      let scoreColor = '\x1b[32m'; // green
      if (scoreDelta < 0) scoreColor = '\x1b[31m'; // red
      else if (scoreDelta === 0) scoreColor = '\x1b[0m'; // normal

      console.log(`Health Score:  ${baseScore} -> ${currentScore} (${scoreColor}${scoreDelta >= 0 ? '+' : ''}${scoreDelta}\x1b[0m points)`);
      console.log(`New Issues:    ${newIssues.length}`);
      console.log(`Resolved:      ${resolvedIssues.length}`);
      const hiddenCount = currentReport.hiddenHints?.length ?? 0;
      if (hiddenCount > 0) {
        console.log(`Hidden:        ${hiddenCount} cross-reference hint${hiddenCount === 1 ? '' : 's'}, not compared (--cross-reference-hints compares ${hiddenCount === 1 ? 'it' : 'them'})`);
      }

      if (newIssues.length > 0) {
        console.log('\n[+] New Issues:');
        for (const issue of newIssues) {
          const locStr = issue.locations.length > 0
            ? `${issue.locations[0].filePath}:${issue.locations[0].startLine ?? ''}`
            : issue.filePaths.join(', ');

          const sevColor = issue.severity === 'critical' || issue.severity === 'high' ? '\x1b[31m' : '\x1b[33m';
          console.log(`  - ${sevColor}${issue.severity.toUpperCase()}\x1b[0m: ${issue.title} (${locStr})`);
          console.log(`    Summary:   ${issue.summary}`);
          console.log(`    Recommend: ${issue.recommendation}`);
        }
      }

      if (brokenFindings.length > 0) {
        console.log('\n[!] References this change breaks:');
        for (const f of brokenFindings) {
          const where = `${f.path}${f.line !== undefined ? `:${f.line}` : ''}`;
          const label = f.blocking ? '\x1b[31mBLOCKING\x1b[0m' : '\x1b[33mREVIEW\x1b[0m';
          console.log(`  - ${label}: ${f.title}${where ? ` (${where})` : ''}`);
          console.log(`    ${f.detail}`);
        }
      }

      if (resolvedIssues.length > 0) {
        console.log('\n[-] Resolved Issues:');
        for (const issue of resolvedIssues) {
          console.log(`  - \x1b[32mRESOLVED\x1b[0m: ${issue.title}`);
        }
      }
    }

    // #468: opt-in GitHub Actions output: the new findings and the references the
    // change breaks, never the findings the base already had.
    if (options.githubAnnotations || options.githubSummary) {
      const root = annotationRoot(repoRoot);
      const newFindings = findingsFromIssues(newIssues, resolvedPath, root);
      const brokenReferences = findingsFromBrokenReferences(brokenFindings, repoRoot, root);
      await emitGithubOutput({
        annotations: options.githubAnnotations === true,
        summary: options.githubSummary === true,
        stdoutIsReport: options.json,
        findings: [...newFindings, ...brokenReferences],
        renderSummary: (plan) =>
          renderReviewDiffSummary({
            baseRef: options.baseBranch,
            baseScore,
            currentScore,
            newFindings,
            resolvedCount: resolvedIssues.length,
            brokenReferences,
            topFixes: currentReport.topFixes,
            plan,
          }),
      });
    }

    // 7. Exit Code Enforcement
    //
    // The two gates are independent and both are evaluated: a branch that
    // introduces no regression can still carry pre-existing issues above the
    // --fail-on threshold, and the GitHub Action passes both at once.
    if (options.failOnRegression && (scoreDelta < 0 || newIssues.length > 0 || blockingBroken.length > 0)) {
      failed = true;
      if (!options.json) {
        console.error('\n\x1b[31mFailed: Regression detected in instruction files.\x1b[0m');
      }
    }

    const failOn = options.failOn;
    if (failOn) {
      const matching = currentReport.issues.filter(i => meetsThreshold(i.severity, failOn)).length;
      if (matching > 0) {
        failed = true;
        if (!options.json) {
          console.error(
            `\n\x1b[31mFailed: ${matching} issue(s) at or above "${failOn}" threshold ` +
              `on this branch.\x1b[0m`,
          );
        }
      }
    }

  } finally {
    // 8. Clean up worktrees and the temp directory
    for (const dir of createdWorktrees) {
      removeWorktree(repoRoot, dir);
    }
    try {
      await fs.rm(tempParent, { recursive: true, force: true });
    } catch {
      // ignore
    }
    try {
      git(['worktree', 'prune'], repoRoot);
    } catch {
      // ignore
    }
  }

  // Gates fire only after cleanup has run.
  if (failed) {
    process.exit(1);
  }
}
