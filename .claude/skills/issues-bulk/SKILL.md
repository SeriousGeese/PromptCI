---
name: issues-bulk
description: >-
  Work several GitHub issues at once. The lead session owns every claim, decision and review;
  each issue (or small group of related issues, or each ready child of an epic, in blocker
  order) goes to its own worktree subagent that implements it and opens a draft PR. The lead
  reviews each diff, then marks it ready for CI and the PR reviewer. Use when the user runs
  /issues-bulk, gives a list of issues or an epic to do in bulk, or asks to "spawn subagents for
  these issues".
---

See AGENTS.md for this repo's core rules (verify loop, determinism, fixtures, self-scan). This
skill adds only the orchestration layer. The mechanics (select, check, claim, release) are
scripted in `scripts/issues.mjs`; run `node scripts/issues.mjs help`. Use it instead of
hand-written `gh` calls, so the rules are the same every run and only results enter your context.

Invoked as `/issues-bulk <n...> | <epic> | ready [N]  [process notes]`.

## Roles

- **Lead (you):** selection, the collision check, claims, every product decision, reviewing
  every diff, marking PRs ready, releasing claims. Nothing else touches issue state.
- **Workers (subagents):** implement one unit in their own worktree, run the gates, open a
  **draft** PR. They never claim, comment on issues, mark a PR ready, add labels, or merge.

A subagent cannot be corrected mid-task, so every ambiguous decision is made before launch
(step 4). If most of the selected work is exploratory or interdependent, say this flow is a
poor fit and suggest `/prompt-next-work` or one issue at a time.

## 1. Parse

- **Issue numbers:** each is a unit, unless step 3 groups it with others.
- **One epic number:** `node scripts/issues.mjs tree <epic>` and take the children it marks
  `ready`. That is one wave; when it lands, re-run `tree` for the next. Authorised scope is that
  epic's children only.
- **`ready [N]` or nothing:** `node scripts/issues.mjs ready`, then pick from the top. N is a
  per-wave cap on parallel units (default 3), not a total budget.
- Trailing prose is process notes, not a change to the issues' acceptance.

## 2. Collision check and acceptance audit

```bash
node scripts/issues.mjs check <n...>   # exit 1 if any is assigned, claimed, in-progress, or has a PR or branch
node scripts/issues.mjs show <n...>    # acceptance, blockers, last comment, clipped body
git worktree list                      # local worktrees from other sessions on this machine
```

Also use `ListAgents` and message any live local session whose work might overlap, before you
claim **or ask the user anything**. Every session pushes as the same GitHub account, so a PR's
`author` cannot tell you whose it is; the branch name and the claim token can.

Drop, and say why, any issue that is taken, has no testable acceptance, or needs a maintainer
decision you cannot get in step 4. Do not quietly skip anything.

## 3. Group

Default: one issue, one worker, one branch, one PR. Put issues on one branch only when they
touch the same files or detector and would conflict or review better together. Never group
across `area:core` and `area:cli` unless one change spans both.

## 4. Product-decision gate

Collect every real decision (scope trims, wording of a new finding, severity, scored vs hint,
which of two designs) into **one** `AskUserQuestion` before launching anything. Assume the user
then steps away. Answer what you can first with a cheap `Read`/`Grep`; never re-ask what the
issue already decides. Write each answer to the issue as a comment ("Decision <date>: ...") so it
outlives this session, and into the worker brief.

Non-blocking calls (a name, a minor trim): make them, keep going, and log each for the final
report under **Judgment calls (review/undo)**: what, where (file / PR), how to revert.

## 5. Declare, then claim

One line before claiming, every wave: `claiming X issues in M units (wave K, cap N)`, with
M ≤ N checked. Then:

```bash
node scripts/issues.mjs claim <n...>   # all-or-nothing; prints the token
```

Claim each unit separately so a lost race on one does not release the others. Keep each
token; you need it to release.

## 6. Launch workers

One `Agent` call per unit, all in one message so they run in parallel, each with
`isolation: "worktree"` (or have the worker run `git worktree add -b <type>/<slug>-<n>
../PromptCI-<slug>-<n> origin/main`). The brief is the worker's only context:

```text
Implement GitHub issue(s) #<n> in SeriousGeese/PromptCI. You are a worker: do NOT claim,
comment on issues, add labels, mark the PR ready, or merge.

Issue: <title>. Acceptance (verbatim): <from `show`>.
Decisions already made: <from step 4, or "none">.
Context: <files to read first, things ruled out>.

Setup: work in a worktree branched from origin/main (branch <type>/<slug>-<n>); run `pnpm install`.
Rules: AGENTS.md. Detector changes need a fixture under examples/ that triggers and one that
stays clean; no network, clock or randomness in detector code; cautious wording.
Precision: if a detector's findings change, run `pnpm bench:precision` before and after and
put both tables in the PR. Never read holdout labels.
Gates, all must pass: `pnpm lint && pnpm typecheck && pnpm build && pnpm test && pnpm selfscan`.
If the self-scan baseline must move, `pnpm selfscan:update` and say why in the PR.
Finish: commit, push, `gh pr create --draft` with `Closes #<n>` and the gate results.
Report back: PR URL, what changed, gate results (failures verbatim), anything you were unsure of.
```

Pick the model per unit: mechanical or narrowly scoped work can run on a smaller model;
detector logic, precision work and research run on the lead's model.

## 7. Review, then ready

For each returned PR: read the diff (`gh pr diff <pr>`), check it against the acceptance, the
fixture rule and the precision numbers, and fix or send back what is wrong. A green gate list
from the worker is a claim; confirm it from the PR's checks once CI runs.

Then mark it ready and drop the claim label:

```bash
gh pr ready <pr>
gh issue edit <n> --remove-label in-progress   # the assignee stays until it merges
```

Ready triggers the required `ci` check and the PR auto-reviewer. A PR touching
`packages/(core|cli)/src/` auto-merges only with a review signal (the `reviewed` label or an
approving review of its head), and any new push removes it. **Never merge, and never add
`reviewed` or `automerge` yourself**; those are the user's. If CI or the reviewer goes red,
triage it now, not after the wave.

## 8. Finish

- Every claimed issue has a ready PR, or is released: `node scripts/issues.mjs release <n> --token <t>`.
- `node scripts/issues.mjs stale` shows nothing of yours.
- No worktree of yours has uncommitted or unpushed work.
- Report: per unit, the PR, its CI state, and its precision delta if any; then the
  **Judgment calls (review/undo)** list; then what is left for the next wave
  (`node scripts/issues.mjs tree <epic>` for epics).
