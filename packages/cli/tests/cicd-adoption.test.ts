import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * This repo's PR reviewer is the shared engine in SeriousGeese/ci-tooling,
 * wired by `.github/workflows/pr-auto-review.yml` and configured by `.cicd/`.
 * It replaced this repo's own review script after running beside it as a dry-run
 * shadow on every PR from #261 to #274.
 *
 * These are the failures that produce NO symptom, which is why they are pinned
 * here rather than left to review:
 *
 *  - `CICD_REQUIRED_CHECKS_FALLBACK` naming a check this repo does not have.
 *    `required_contexts()` in the engine fails OPEN, so a wrong value does not
 *    error — every skipped check silently counts as a pass and the merge gate
 *    stops gating. There is no automated link between this file and the branch
 *    ruleset, so the closest available anchor is ci.yml's own job ids.
 *  - The scanner review-signal hold dropping out. It is a config line here and
 *    a regex in auto-merge.yml; losing either merges scanner PRs on green CI.
 *  - The reviewer running fork code, or merging for nobody (an empty allowlist
 *    is the engine's "merge nobody", which is what the shadow ran with).
 *  - The repo's own review prompt going missing, or the deleted script coming back.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p: string[]) => fs.readFileSync(path.join(repoRoot, ...p), 'utf8');

const configEnv = read('.cicd', 'config.env');
const gatesHook = read('.cicd', 'quality-gates.sh');
const reviewYml = read('.github', 'workflows', 'pr-auto-review.yml');
const autoMergeYml = read('.github', 'workflows', 'auto-merge.yml');
const ciYml = read('.github', 'workflows', 'ci.yml');

/** The workflow's COMMAND and KEY lines, with comments dropped. */
const reviewCode = reviewYml
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .join('\n');

function setting(name: string): string | undefined {
  const m = configEnv.match(new RegExp(`^\\s*${name}=(.*)$`, 'm'));
  return m?.[1].replace(/\s*#.*$/, '').trim().replace(/^"(.*)"$/, '$1');
}

describe('.cicd/config.env', () => {
  it('names a required check that ci.yml actually defines', () => {
    const fallback = setting('CICD_REQUIRED_CHECKS_FALLBACK');
    expect(fallback, 'CICD_REQUIRED_CHECKS_FALLBACK must be set').toBeTruthy();

    // Job ids under `jobs:` — the status context GitHub publishes is the job id
    // unless the job carries a `name:`, and this repo's `ci` job does not.
    const jobsBlock = ciYml.slice(ciYml.indexOf('\njobs:'));
    const jobIds = [...jobsBlock.matchAll(/^ {2}([a-z][a-z0-9-]*):/gm)].map((m) => m[1]);
    expect(jobIds).toContain('ci');

    for (const context of fallback!.split(',').map((s) => s.trim())) {
      expect(jobIds, `config.env requires "${context}", which ci.yml does not define`).toContain(
        context,
      );
    }
  });

  it('is NOT strict about skipped checks, because auto-merge.yml skips by design', () => {
    // auto-merge.yml's job carries a job-level `if:`, so it reports SKIPPED on
    // every human-authored PR. Under strict mode the reviewer would wait out its
    // whole poll budget for a check that is already in its final state — on
    // every PR. Non-strict is safe only while the required context itself cannot
    // skip, which the next assertion covers.
    expect(setting('CICD_STRICT_SKIPPED')).toBe('false');
    expect(autoMergeYml).toMatch(/^\s{4}if:/m);
  });

  it("the required `ci` job has no job-level `if:`, so it can never report skipped", () => {
    // The premise the non-strict setting rests on. A job-level `if:` here would
    // publish `ci` as SKIPPED, which GitHub counts as PASSING for branch
    // protection — the required check would stop gating and nothing would say so.
    //
    // Sliced from the `ci:` key to the NEXT top-level job key, not to the first
    // `steps:` in the file: `indexOf` searches from position 0, so with any job
    // declared before `ci` the end index would land BEFORE the start index and
    // `slice` would return the empty string — which passes this assertion
    // without examining anything. (Caught by this repo's own auto-review bot on
    // PR #110.)
    const start = ciYml.indexOf('\n  ci:');
    expect(start, 'ci.yml must declare a `ci` job').toBeGreaterThan(-1);
    const rest = ciYml.slice(start + 1);
    const nextJob = rest.slice(1).search(/^ {2}[a-z][a-z0-9-]*:/m);
    const ciJob = nextJob === -1 ? rest : rest.slice(0, nextJob + 1);
    expect(ciJob.startsWith('  ci:'), 'slice must begin at the ci job').toBe(true);
    expect(ciJob).toMatch(/^\s{4}steps:/m);
    expect(ciJob).not.toMatch(/^\s{4}if:/m);
  });

  it('skips Dependabot PRs, which arrive without the secrets a review needs', () => {
    expect(setting('CICD_FEATURE_DEPENDABOT_SKIP')).toBe('1');
  });

  it('holds scanner and fix-recipe PRs for a review signal', () => {
    // Four scanner PRs merged on green CI within minutes and all four needed
    // follow-up fixes. The engine holds them only when this is set.
    const paths = setting('CICD_REVIEW_SIGNAL_PATHS');
    expect(paths, 'CICD_REVIEW_SIGNAL_PATHS must be set').toBeTruthy();
    const re = new RegExp(paths!);
    expect(re.test('packages/core/src/detectors/x.ts')).toBe(true);
    expect(re.test('packages/cli/src/index.ts')).toBe(true);
    expect(re.test('Docs/ci-automation.md')).toBe(false);
    expect(re.test('packages/core/tests/x.test.ts')).toBe(false);
  });

  it('gates the same paths auto-merge.yml resets the review signal for', () => {
    // auto-merge.yml removes the `reviewed` label on every push to a gated PR.
    // If the two regexes drift, a path is either held with no label reset (the
    // label keeps vouching for unread commits) or reset but never held.
    const autoMergePaths = autoMergeYml.match(/^\s*REVIEW_SIGNAL_PATHS:\s*'([^']+)'/m)?.[1];
    expect(autoMergePaths).toBeTruthy();
    expect(setting('CICD_REVIEW_SIGNAL_PATHS')).toBe(autoMergePaths);
  });
});

describe('.cicd/quality-gates.sh', () => {
  it('is valid bash', () => {
    execFileSync('bash', ['-n', path.join(repoRoot, '.cicd', 'quality-gates.sh')]);
  });

  it('rejects an unknown verb rather than silently passing', () => {
    // The engine reads a 0 exit as "all gates pass". A typo'd verb that exited 0
    // would report a green review for a PR whose gates never ran.
    const r = execFileSync('bash', ['-c', `bash '${path.join(repoRoot, '.cicd', 'quality-gates.sh')}' bogus; echo rc=$?`], { encoding: 'utf8' });
    expect(r).toContain('rc=1');
  });

  it('distinguishes an infra failure (2) from a PR defect (1)', () => {
    // Without the third exit code a registry outage reads as broken code: the
    // engine would discard the review's fixes and merge a PR whose gates never
    // actually ran.
    expect(gatesHook).toMatch(/return 2/);
    expect(gatesHook).toMatch(/PNPM_NETWORK_ERR_RE/);
  });

  it('runs build before test', () => {
    // cli-e2e executes the BUILT cli. ci.yml orders these the same way; a hook
    // that reordered them would fail every review with a stale-artifact error
    // that looks like a real test failure.
    expect(gatesHook.indexOf('gate build')).toBeLessThan(gatesHook.indexOf('gate test'));
  });
});

describe('the PR auto-review workflow', () => {
  it('runs the shared engine, not a script of its own', () => {
    expect(reviewCode).toMatch(/uses: SeriousGeese\/ci-tooling\/actions\/pr-review@/);
    expect(reviewCode).not.toContain('pr-review.sh');
  });

  it('pins every shared action to the same full commit SHA', () => {
    // A tag is a mutable pointer, and this one points at a repo that runs with
    // GH_TOKEN and the OpenRouter key in scope on a self-hosted runner.
    // Anchored: an unanchored /uses:/ also matches the tail of `statuses: read`.
    const uses = [...reviewYml.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) {
      expect(u, `${u} is not pinned to a 40-character SHA`).toMatch(/@[0-9a-f]{40}$/);
    }
    // A half-updated pair would run one action's code against another's engine.
    const shas = new Set(uses.filter((u) => u.startsWith('SeriousGeese/ci-tooling/')).map((u) => u.split('@')[1]));
    expect(shas.size).toBe(1);
  });

  it('has Dependabot move every shared action in one PR', () => {
    // One PR per action fails the pin check above, so neither could ever merge.
    // Dependabot matches the full action path, so a pattern without `/*` matches
    // nothing. The other group must exclude the same path or it takes them.
    const actionsEntry = read('.github', 'dependabot.yml')
      .split(/^ {2}- package-ecosystem: /m)
      .find((e) => e.startsWith('"github-actions"'))!
      .split(/\r?\n/)
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
    const shared = '\\s+- "SeriousGeese/ci-tooling/\\*"$';
    expect(actionsEntry).toMatch(new RegExp(`^ {6}ci-tooling:\\n {8}patterns:${shared}`, 'm'));
    expect(actionsEntry).toMatch(new RegExp(`^ {6}actions-minor-patch:\\n {8}exclude-patterns:${shared}`, 'm'));
  });

  it('acts for real: dry-run off, and the live allowlist passed through', () => {
    // An empty allowlist is the engine's "merge nobody": the shadow ran that way
    // on purpose, and carrying it over would silently stop every merge.
    expect(reviewCode).toMatch(/dry-run:\s*'false'/);
    // The `strickdd` fallback keeps an emptied variable from meaning that too.
    expect(reviewCode).toMatch(
      /automerge-authors: \$\{\{ vars\.AUTO_REVIEW_AUTOMERGE_AUTHORS \|\| 'strickdd' \}\}/,
    );
  });

  it('leaves strict-skipped to .cicd/config.env', () => {
    // An explicit input wins over the config file, so passing one here would
    // make CICD_STRICT_SKIPPED in config.env dead.
    expect(reviewCode).not.toMatch(/^\s*strict-skipped:/m);
  });

  it('never runs fork PRs or Dependabot PRs on the self-hosted runner', () => {
    // A PUBLIC repo on a self-hosted runner: fork code must never execute here.
    // Dependabot runs get no Actions secrets, so a review could only fail red;
    // auto-merge.yml owns those PRs. The dispatch branch carries no Dependabot
    // test, but the engine skips those PRs too (CICD_FEATURE_DEPENDABOT_SKIP).
    const guard = reviewYml.match(/^\s{4}if: (\$\{\{ !github\.event\.pull_request\.draft.*)$/m)?.[1];
    expect(guard).toBe(
      "${{ !github.event.pull_request.draft && (github.event_name == 'workflow_dispatch' || (github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]')) }}",
    );
    // The dispatch path has no pull_request object, so the resolve step repeats
    // the same-repo check against the API's answer.
    expect(reviewCode).toMatch(/\[ "\$HEAD_REPO" != "\$REPO" \]/);
    expect(reviewCode).toContain('runs-on: [self-hosted, pr-review]');
  });

  it('reviews only open PRs, and skips merged, closed and draft ones', () => {
    // REST `state` is only open/closed. A bot fix-push fires `synchronize`, and
    // by then an earlier run may have merged the PR.
    expect(reviewCode).toMatch(/if \[ "\$STATE" != "open" \] \|\| \[ "\$IS_DRAFT" = "true" \]/);
  });

  it('keeps one review per PR at a time', () => {
    // Per-PR, not global: a global group cancels other PRs' queued reviews, and
    // no pull_request trigger re-fires a cancelled one.
    expect(reviewYml).toMatch(/^ {2}group: pr-review-\$\{\{ github\.event\.pull_request\.number \|\| inputs\.pr_number \}\}$/m);
    expect(reviewYml).toMatch(/^ {2}cancel-in-progress: true$/m);
  });

  it('can push fixes, dispatch CI and approve held runs, and nothing more', () => {
    const perms = reviewYml.slice(reviewYml.indexOf('\npermissions:'), reviewYml.indexOf('\njobs:'));
    expect(perms).toContain('contents: write');
    expect(perms).toContain('pull-requests: write');
    expect(perms).toContain('actions: write');
    expect(perms).not.toMatch(/: write-all|^permissions: write/m);
  });

  it("names its job with the prefix the engine excludes from CI", () => {
    // The engine drops the reviewer's own check run by the name prefix
    // `🤖 Auto-Review` (ci-status.jq) and has no other way to tell a reviewer's
    // check run from a CI one. Outside it, the reviewer waits on its own check.
    const name = reviewYml.match(/^ {4}name: (.*)$/m)?.[1];
    expect(name).toBeTruthy();
    expect(name!.startsWith('🤖 Auto-Review'), `job name ${name} must start with the excluded prefix`).toBe(true);
  });

  it('resolves PR context through `gh api`, not `gh pr view --json`', () => {
    // The field list `gh pr view --json` accepts is baked into the gh BINARY,
    // and the runner fleet is heterogeneous: the same command failed on another
    // runner with `Unknown JSON field: "baseRefOid"`. Checked on command lines
    // only, so the comment explaining why may still name it.
    expect(reviewCode).toMatch(/\$GH_CLI api "repos\/\$\{REPO\}\/pulls\/\$\{PR_NUMBER\}"/);
    expect(reviewCode).not.toMatch(/\bpr view\b/);
  });

  it('refuses to review a commit other than the one it reports', () => {
    expect(reviewCode).toContain('got="$(git -C "$WORK_DIR" rev-parse HEAD)"');
    expect(reviewCode).toMatch(/if \[ "\$got" != "\$HEAD_SHA" \]/);
    expect(reviewCode).toMatch(/steps\.checkout\.outputs\.skip != 'true'/);
  });

  it("posts only this run's own comment", () => {
    // The review step's output first; the engine's fixed path only when that
    // step failed, and only after the checkout step deleted any stale copy.
    expect(reviewCode).toContain('path="${COMMENT_PATH:-}"');
    expect(reviewCode).toMatch(/if \[ -z "\$path" \] && \[ "\$REVIEW_OUTCOME" = "failure" \]/);
    const checkout = reviewCode.slice(reviewCode.indexOf('- name: Checkout PR branch'));
    const removal = checkout.indexOf('rm -f "/tmp/pr-review-comment-${PR_NUMBER}.md"');
    expect(removal).toBeGreaterThan(0);
    expect(removal).toBeLessThan(checkout.indexOf('git clone'));
  });

  it('the shadow workflow is gone', () => {
    // Two reviewers on one runner both posting is what the shadow was for, and
    // it is over. Leaving it would double the LLM spend and the runner queue.
    expect(fs.existsSync(path.join(repoRoot, '.github', 'workflows', 'pr-auto-review-next.yml'))).toBe(false);
  });
});

describe('untrusted text never steers the workflow', () => {
  /** The job's steps, each as its own text block, in order. */
  const steps = reviewCode
    .slice(reviewCode.indexOf('\n    steps:'))
    .split(/\n {6}- (?=name:)/)
    .slice(1);
  const stepNamed = (name: string) => steps.find((s) => s.startsWith(`name: ${name}\n`));

  it('validates the PR number before anything uses it', () => {
    // On workflow_dispatch it is free text, and it becomes part of WORK_DIR,
    // which later steps `rm -rf`.
    expect(steps[0]?.startsWith('name: Validate PR number\n')).toBe(true);
    expect(steps[0]).toContain('id: pr');
    expect(steps[0]).toMatch(/''\|\*\[!0-9\]\*\)/);
    expect(steps[0]).toContain('exit 1');
  });

  it('runs no always() step unless the PR number was valid', () => {
    // A failed first step skips every ordinary step, but not an always() one:
    // the cleanup step would otherwise rm -rf a path built from the bad input.
    const always = steps.filter((s) => /^\s*if: \$\{\{ always\(\)/m.test(s));
    expect(always.map((s) => s.split('\n')[0])).toEqual([
      'name: Post PR review comment',
      'name: Cleanup working directory (safety net)',
    ]);
    for (const s of always) expect(s).toContain("steps.pr.outcome == 'success'");
    expect(reviewCode).not.toMatch(/^\s*if: always\(\)\s*$/m);
  });

  it('writes the PR title and body with a delimiter the author cannot guess', () => {
    // A fixed delimiter typed on its own line in a PR body ends the value early,
    // and the lines after it become further outputs (head_sha, base_ref, ...).
    const resolve = stepNamed('Resolve PR context');
    expect(resolve).toBeTruthy();
    expect(resolve).toContain('/dev/urandom');
    expect(resolve).toMatch(/echo "title<<\$\{delim\}"/);
    expect(resolve).toMatch(/echo "body<<\$\{delim\}"/);
    expect(resolve).not.toMatch(/<<[A-Z_]+"/);
  });
});

describe('the previous reviewer is gone', () => {
  // Deleted after two clean weeks on the shared engine. A copy that came back
  // would be a second merge authority nothing here tests.
  for (const f of ['pr-review.sh', 'extract-fixes.py']) {
    it(`has no scripts/${f}`, () => {
      expect(fs.existsSync(path.join(repoRoot, 'scripts', f))).toBe(false);
    });
  }

  it('keeps scripts/review-prompt.md, which the engine loads from the PR checkout', () => {
    // Without it the engine uses its one-line built-in prompt and notes that only
    // in the job log, so this repo's review rules would quietly stop applying.
    expect(read('scripts', 'review-prompt.md').trim().length).toBeGreaterThan(0);
  });
});

/**
 * An unrecognised `permissions:` key does not warn — it INVALIDATES the workflow
 * file. The run then fails with ZERO jobs and no annotation, which reads as a
 * mysterious red check rather than a typo.
 *
 * This is not hypothetical: a first cut of DnD's workflow-push-restriction fix
 * put `administration: read` in a permissions block — a GitHub App /
 * fine-grained-PAT scope, not an Actions permission — and killed two runs that
 * way before anyone worked out why.
 *
 * It lives here rather than in ci-tooling because ci-tooling ships composite
 * actions, which have no permissions block at all. The workflow is the consumer's.
 */
describe('workflow permissions blocks name only real Actions keys', () => {
  // GitHub's fixed set. Anything outside it invalidates the file.
  const VALID = new Set([
    'actions',
    'attestations',
    'checks',
    'contents',
    'deployments',
    'discussions',
    'id-token',
    'issues',
    'models',
    'packages',
    'pages',
    'pull-requests',
    'repository-projects',
    'security-events',
    'statuses',
  ]);

  for (const [label, yml] of [
    ['the PR auto-review workflow', () => reviewYml],
    ['the auto-merge workflow', () => autoMergeYml],
  ] as const) {
    it(`${label} names no key outside GitHub's fixed set`, () => {
      const wf = yml();
      const start = wf.indexOf('\npermissions:');
      expect(start, 'no permissions block found').toBeGreaterThan(-1);
      // To the next top-level key, not to `jobs:`: auto-merge.yml has `env:`
      // between the two.
      const block = wf.slice(start + 1, findBlockEnd(wf, start + 1));
      const keys = block
        .split('\n')
        .slice(1)
        .map((line) => /^\s{2}([a-z-]+):\s*(read|write|none)\s*$/.exec(line))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => m[1]);
      expect(keys.length, 'no permission keys parsed — the block moved or the regex rotted').toBeGreaterThan(0);
      expect(keys.filter((k) => !VALID.has(k))).toEqual([]);
      // `administration` specifically — the one that has already bitten.
      expect(block).not.toMatch(/^\s*administration:/m);
    });
  }
});

/** End of a top-level YAML block: the next line that starts in column 0 and is not a comment. */
function findBlockEnd(src: string, from: number): number {
  const rest = src.slice(from);
  const m = rest.slice(rest.indexOf('\n') + 1).search(/^[a-z]/m);
  return m === -1 ? src.length : from + rest.indexOf('\n') + 1 + m;
}
