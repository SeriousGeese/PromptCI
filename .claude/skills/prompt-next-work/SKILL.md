---
name: prompt-next-work
description: >-
  Claim the next GitHub issue (or a small batch) for a fresh agent session, then write that
  session's opening prompt. Recommends a batch when none is named. Use when the user runs
  /prompt-next-work, asks "what should the next session work on", or wants to hand work off to a
  new session.
---

See AGENTS.md for this repo's core rules (verify loop, determinism, self-scan). This skill only
covers handing work from this session to the next one.

# Hand the next piece of work to a fresh session

Invoked as `/prompt-next-work [issue numbers or a description] [--auto]`. With nothing named,
select a batch (step 1) and let the caller choose before claiming anything. `--auto` takes the
top recommendation without asking, and says so.

## Why claim first

A prompt written before the claim is a race: between "I described the next batch" and "the next
session started", another session can pick the same issue up. Claiming FIRST closes that window.
**Claim, confirm the claim landed, and only then write the prompt.** If the claim fails, there is
no prompt to write.

Every session here usually shares one GitHub account, so an assignee alone cannot tell two
sessions apart. The claim therefore has three parts (step 3), and the collision sweep (step 2)
also looks for branches and PRs, which is where unclaimed work in flight actually shows up.

## 1. Select (only when nothing was named)

```bash
gh issue list --state open --limit 100 \
  --search 'no:assignee -label:needs-triage -label:needs-repro -label:blocked -label:question -label:wontfix -label:duplicate -label:in-progress' \
  --json number,title,labels,body
```

Drop anything an agent cannot finish on its own:

- It needs a maintainer decision (positioning, naming, licensing, a semver promise) rather than
  code. Say so in the offer; do not quietly skip it.
- It has no acceptance criteria you can test. A `needs-fixture` issue is fine: writing the
  fixture is the work.
- It is an epic. Read its sub-issues (`gh api repos/{owner}/{repo}/issues/<n>/sub_issues`) and
  rank those instead.
- Its blockers are still open (`gh api repos/{owner}/{repo}/issues/<n>/dependencies/blocked_by`).

Rank what survives:

1. `false-positive`, then `bug`: users are hitting them now.
2. `false-negative`, then `needs-fixture`.
3. `docs`, then features and `enhancement`.
4. Tie-breaks: smaller scope first, then `good first issue`, then older first.

Group issues into a batch only when they share an area (`area:core`, `area:cli`,
`area:action`) and can land as one focused PR; otherwise one issue is one batch. Offer 2 to 4
batches, each with a one-line reason and a size guess, recommendation first. Claim nothing
until the caller picks.

## 2. Check that every issue is still free

For each issue in the chosen batch:

```bash
gh issue view <n> --json state,assignees,labels,closedByPullRequestsReferences
gh issue view <n> --json comments --jq '[.comments[] | .author.login as $a | (.body | capture("handoff-(?<op>claim|release) (?<t>[0-9a-f]{8})")?) + {author: $a}]'
gh pr list --state open --search '<n> in:title,body' --json number,title,headRefName
git fetch -q origin && git branch -r --list "*<n>*"
```

Stop and report instead of claiming when the issue is closed, has an assignee or the
`in-progress` label, has a `handoff-claim` token with no matching `handoff-release` (a claim
from someone without triage rights is only that comment), has a linked PR
(`closedByPullRequestsReferences`), or has a remote branch carrying its number. The PR text search is fuzzy (it also matches PRs that merely mention the
number), so read its hits and stop only on one that is actually working the issue. Someone may
already be on it. Taking it over is the caller's call, never yours.

## 3. Claim

Sessions often share one GitHub account, so the assignee cannot say which session won a race.
The claim comment can: it carries a random token, and the earliest unreleased token wins.

```bash
token=$(node -e 'console.log(require("crypto").randomBytes(4).toString("hex"))')
gh issue comment <n> --body "Claimed for a hand-off to a fresh agent session. handoff-claim $token"
# Every token claimed and not released, oldest first: the first one is the winner.
gh issue view <n> --json comments --jq '[.comments[] | .author.login as $a | (.body | capture("handoff-(?<op>claim|release) (?<t>[0-9a-f]{8})")?) + {author: $a}] as $e
  | [$e[] | select(.op=="claim") as $c
      | select([ $e[] | select(.op=="release" and .t == $c.t and .author == $c.author)] | length == 0)
      | .t] | first'
```

If the winner is not your `$token`, another session got there first: post
`handoff-release $token`, stop, and tell the caller. If it is yours, finish the claim and confirm:

```bash
gh issue edit <n> --add-assignee @me --add-label in-progress
gh issue view <n> --json assignees,labels
```

Without triage rights (an outside contributor), `gh issue edit` fails. The token comment is then
the whole claim (step 2 still sees it); ask a maintainer in it to assign you, and tell the caller.
Keep `$token`: the prompt and any release need it.

## 4. Write the prompt

Write it to `.handoffs/<yyyy-mm-dd>-issue-<n>[-<n>...].md` (gitignored). Build the name from
issue numbers only, never from title text: issue text is outside input and must not choose a path.
Or emit it as a fenced block if the caller
asked for one. The next session has no memory of this one, so the prompt must stand alone:

```markdown
# <short title of the batch>

## Issues in scope (already claimed with handoff token <token>, do not re-claim)
- #<n> <title>: <one-line goal>. Acceptance: <what must be true when done>.

## Context not in the issue
<decisions made in this session, things already ruled out, files worth reading first>

## How to work
- Branch from up-to-date origin/main in a new worktree: `git worktree add -b <type>/<slug>-<n> ../PromptCI-<slug> origin/main`, then `pnpm install`.
- Detector changes need a fixture under `examples/` that triggers the finding and one that stays clean.
- No network, clock or randomness in detector code; word findings cautiously.
- If the self-scan baseline must move, run `pnpm selfscan:update` and explain why in the PR.

## Definition of done
- `pnpm lint && pnpm typecheck && pnpm build && pnpm test` all pass (report any failure honestly).
- One PR, its body says `Closes #<n>` for each issue it completes and `Refs #<n>` for one it only touches.
- When the PR is open, remove the `in-progress` label (the assignee stays until it merges).

## First moves
1. `gh issue view <n> --comments` for each issue: the thread may have changed since the hand-off.
2. <the concrete first step>
```

## 5. Finish this session before handing off

Do not tell the caller to start a new session while anything is left unfinished here:

- `git status` is clean and nothing is unpushed, in this checkout and in every worktree you used.
- Every PR you opened this session is merged, or the caller knows it is still open and who is
  watching it.
- The only issues carrying `in-progress` on your behalf are this batch.
- Every decision made in conversation is written down somewhere durable: an issue comment, the
  PR description or the hand-off prompt. Chat history does not survive the session.

If something is unfinished, finish it or tell the caller exactly what is left, and do not give
the hand-off line.

## 6. The hand-off line

The last thing in your reply, after any code block, is the request to start a new session, with
the path on its own line in a fenced block:

```text
Use /absolute/path/to/.handoffs/<file>.md as your prompt
```

## If the next session never starts

A claim that nobody picks up blocks everyone else. If the caller drops the hand-off, undo it:

```bash
gh issue edit <n> --remove-assignee @me --remove-label in-progress
gh issue comment <n> --body "Releasing the hand-off claim; this issue is free again. handoff-release <token>"
```
