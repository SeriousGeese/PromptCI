# CI Automation — Operator Guide

PromptCI's PR reviewer is the shared engine in
[SeriousGeese/ci-tooling](https://github.com/SeriousGeese/ci-tooling) (its
`actions/pr-review` composite action, pinned by commit SHA). The design came
from SeriousGeese/DnD, where it was battle-tested; the `DnD-xxxxx` references
in `.cicd/` are that repo's issue tracker IDs, kept as provenance for
the incidents that shaped it. The engine's own guide is
[`docs/CONSUMER-GUIDE.md`](https://github.com/SeriousGeese/ci-tooling/blob/main/docs/CONSUMER-GUIDE.md)
in that repo.

## The moving parts

| Piece | File | Runs on | Purpose |
|---|---|---|---|
| CI | `.github/workflows/ci.yml` | GitHub-hosted | lint / typecheck / build / test / version-sync / self-scan. The `ci` check is required by the `main` ruleset. |
| PR Auto-Review | `.github/workflows/pr-auto-review.yml` → `SeriousGeese/ci-tooling/actions/pr-review`, configured by `.cicd/config.env` (read from the base commit) and `.cicd/quality-gates.sh`; prompt in `scripts/review-prompt.md` | **self-hosted, label `pr-review`** | LLM review of every same-repo PR; auto-fix + squash-merge for allow-listed authors. |
| Auto-merge | `.github/workflows/auto-merge.yml` | GitHub-hosted | LLM-free path that squash-merges Dependabot and `automerge`-labeled PRs once required checks pass. Deliberately disjoint from the review bot. |
| Labels | `scripts/setup-labels.sh` | one-time | merge-control labels (`do-not-merge`, `hold`, `blocked`, `automerge`, `reviewed`) + changelog categories. |
| Release notes | `.github/release.yml` | GitHub | maps changelog labels into generated release notes. |

## Behavior summary

- Every non-draft, **same-repo** PR gets an LLM review comment. Fork PRs are
  never reviewed — this is a public repo and the job runs on a self-hosted
  runner, so fork code must not execute there (job-level guard in the
  workflow).
- Authors listed in the `AUTO_REVIEW_AUTOMERGE_AUTHORS` repo variable
  additionally get: base-branch sync merges, auto-applied review fixes
  (quality-gated by `.cicd/quality-gates.sh`: typecheck, lint, build, then
  test),
  and a squash-merge once CI is green. Everyone else is comment-only.
- A `do-not-merge`, `hold`, or `blocked` label (case-insensitive) stops the
  bot from merging or pushing fixes, regardless of author. The label check
  **fails closed**: if labels can't be read, nothing merges.
- **Scanner and fix-recipe PRs wait for a review signal** (pcic-lb52). A PR
  that changes any path under `packages/core/src/` or `packages/cli/src/`
  (`CICD_REVIEW_SIGNAL_PATHS` in `.cicd/config.env`, the same regex as
  `REVIEW_SIGNAL_PATHS` in `auto-merge.yml`) is merged by the bot only
  when it carries the `reviewed` label or an approving review of its head
  commit (from an owner, member or collaborator, and still that reviewer's
  latest review). Until then the run ends green with "Auto-merge waits for a
  review signal" in its comment, and the bot pushes no fixes of its own to the
  PR. Set `reviewed` only after a second reviewer (a person, or an agent on a
  different model than the author) gave its verdict on the current head.
  `auto-merge.yml` removes the label, and turns off auto-merge already queued
  on such a PR, on every push a person makes; the bot's own base-sync merges
  (main into the branch, nothing to review) fire no workflow and leave it.
  Then re-run the review (`gh run rerun <run-id>`) or merge by hand. A merge already queued by hand
  before the gate existed, or with `--auto` after the label, is not undone by
  this; `--match-head-commit` pins it to the reviewed head.
  Docs-only and dependency PRs are unchanged. The check fails closed: an
  unreadable PR, or one with more changed files than gh lists, needs the
  signal.
- Dependabot and `automerge`-labeled PRs merge via `auto-merge.yml` using
  GitHub's native auto-merge, gated on the ruleset's required `ci` check. Do
  **not** add `dependabot[bot]` to `AUTO_REVIEW_AUTOMERGE_AUTHORS`.
- The `main` ruleset requires the `ci` status check and blocks non-FF pushes
  and branch deletion. Note this means direct pushes to `main` are effectively
  blocked (a fresh commit has no green check at push time) — use PRs.

## Level 1 — self-hosted `pr-review` runner

The bot workflow is `runs-on: [self-hosted, pr-review]` — the bare
`self-hosted` label is NOT enough. Required on PATH: `git`, `gh`, `jq`,
`python3`, Node 22.12+, `pnpm`. No production secrets belong on this host; the
job gets repo write via the automatic GITHUB_TOKEN and the OpenRouter key via
workflow env.

Current runner: **artemis-promptci-pr-review** on the Artemis host
(`~/promptci-actions-runner`, user-level systemd unit
`actions.runner.SeriousGeese-PromptCI.artemis-promptci-pr-review.service`),
alongside the DnD repo's runner in `~/github-actions-runner`.

To provision a new one:

```bash
mkdir -p ~/promptci-actions-runner && cd ~/promptci-actions-runner
# download + extract the latest actions-runner linux-x64 tarball, then:
TOKEN="$(gh api -X POST repos/SeriousGeese/PromptCI/actions/runners/registration-token --jq .token)"
./config.sh --url https://github.com/SeriousGeese/PromptCI --token "$TOKEN" \
  --name <host>-promptci-pr-review --labels pr-review --unattended
# run as a user systemd service (see the unit file above for a template)
```

## Level 2 — secrets & variables (repo level)

Secret:

- `OPENROUTER_API_KEY` — mint at https://openrouter.ai/keys, then:
  `gh secret set OPENROUTER_API_KEY -R SeriousGeese/PromptCI`

Variables (`gh variable set <NAME> -R SeriousGeese/PromptCI --body <value>`):

- `OPENROUTER_MODEL` — primary reviewer model (e.g. `z-ai/glm-5.2`)
- `OPENROUTER_FALLBACK_MODEL` — free fallback (e.g.
  `nvidia/nemotron-3-super-120b-a12b:free`)
- `AUTO_REVIEW_AUTOMERGE_AUTHORS` — comma-separated GitHub logins the bot may
  auto-fix/auto-merge. Empty = review-only for everyone. No `dependabot[bot]`
  here (see above).
- `GH_CLI_PATH` (optional) — hint to the gh binary location; the workflow
  falls back through PATH and known install locations if the hint is wrong
  for the runner that picked up the job.

## Level 3 — labels (one-time)

```bash
bash scripts/setup-labels.sh
```

Idempotent; safe to re-run after adding categories.

## Level 4 — ruleset + auto-merge (repo settings)

- Repository ruleset **main**: active; requires the `ci` status check;
  blocks force-pushes and deletion.
- **Allow auto-merge** enabled in repo settings (needed by `auto-merge.yml`).
- Actions fork-PR approval policy: require approval for **all outside
  collaborators** (Settings → Actions → General) — defense in depth on top of
  the workflow's same-repo guard.

## Verify end-to-end

Open a test PR from an allow-listed author. Expect:

1. The "🤖 Auto-Review PR #N" check runs on the `pr-review` runner.
2. A review comment appears (with a metadata YAML block).
3. If the author is in `AUTO_REVIEW_AUTOMERGE_AUTHORS` and `ci` is green, the
   PR squash-merges and the branch is deleted.
4. A Dependabot or `automerge`-labeled PR merges via `auto-merge.yml` without
   touching the self-hosted runner.

## Troubleshooting

- **"🤖 Auto-Review PR" check pending forever** — no online runner carries
  the `pr-review` label. It is not a required check, so it never blocks
  manual merges.
- **Every PR held on `<label lookup failed>`** — the runner's `gh` is missing
  or crashes on launch, or every `gh` call lacks `--repo`. The "Resolve gh CLI"
  step (`SeriousGeese/ci-tooling/actions/resolve-gh`) probes each candidate with
  `gh --version`, falls back to a pinned static gh release, and lists why each
  candidate was rejected; see also the fail-closed design notes in the
  engine (`engine/pr-review.sh` in SeriousGeese/ci-tooling).
- **Bot pushed a fix but CI never ran on it** — GITHUB_TOKEN pushes fire no
  workflows; the script dispatches `ci.yml` explicitly and fails closed if
  that dispatch fails (usually: the PR branch predates ci.yml's
  `workflow_dispatch` trigger — merge main into the branch).
- **Reviewer down / out of credits** — the run goes red with bypass
  instructions in the PR comment; merge manually with
  `gh pr merge <n> --squash --delete-branch` once CI is green.
- **The shared engine misbehaves** — set every ci-tooling pin in
  `.github/workflows/pr-auto-review.yml` back to the last good commit SHA, the
  same one for each, and never one older than the engine's support for
  `CICD_REVIEW_SIGNAL_PATHS`: scanner PRs would then merge on green CI alone.
  To pick up an engine fix instead, bump them all to the same new SHA.

## Rollout log

- 2026-08-19 — stack merged (PR #77); runner artemis-promptci-pr-review online; ruleset + labels + variables live. This PR is the end-to-end verification of the review pipeline.
- 2026-09 to 2026-12 — the shared engine ran beside `scripts/pr-review.sh` as a dry-run shadow (`pr-auto-review-next.yml`, from PR #110; repointed from SeriousGeese/CICD to SeriousGeese/ci-tooling in #261). On the 12 PRs from #261 to #274 the verdicts agreed, apart from the scanner review-signal hold, which the engine lacked; ci-tooling gained it (`CICD_REVIEW_SIGNAL_PATHS`) before the switch. Finding-level differences were model sampling: the incumbent disagreed with itself as often on re-runs of the same commit.
- 2026-12-07 — `pr-auto-review.yml` switched to the shared engine and the shadow deleted. `scripts/pr-review.sh` stays for rollback until two clean weeks have passed.
- 2026-12-25 — the previous reviewer (`scripts/pr-review.sh`, `scripts/extract-fixes.py`) deleted. In the PRs merged since the switch the bot merged no scanner PR without a review signal, and it held the others with `held_awaiting_review`. Its refusals were failing checks, conflicts, stacked bases, or GitHub not reporting a merge state in time.
