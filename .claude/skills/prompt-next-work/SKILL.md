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

The mechanics are scripted in `scripts/issues.mjs` (run `node scripts/issues.mjs help`). Use
it rather than hand-written `gh`/`jq` calls: it applies the same rules every time and prints
only the result, which keeps this session's context small. Your job is the judgment the
script cannot make: which batch, and what the next session needs to know.

## Why claim first

A prompt written before the claim is a race: between "I described the next batch" and "the next
session started", another session can pick the same issue up. **Claim, confirm the claim
landed, and only then write the prompt.** If the claim fails, there is no prompt to write.

Every session here usually shares one GitHub account, so an assignee alone cannot tell two
sessions apart. Sessions often share one GitHub account, so the assignee cannot say which
session won a race. The script's claim therefore posts a random `handoff-claim <token>` comment, re-reads the
thread, and wins only if its token is the earliest unreleased one; then it assigns and labels
`in-progress`.

## 1. Select (only when nothing was named)

```bash
node scripts/issues.mjs ready            # ranked, free, unblocked, non-epic issues
node scripts/issues.mjs ready --all      # plus what was left out, and why
node scripts/issues.mjs tree <epic>      # an epic's children: which are ready, which blocked by what
```

`ready` already drops issues that are assigned, `in-progress`, claimed, linked to an open PR, on
a remote branch, blocked (formal links, "Blocked by #n" lines, or the parent epic's
"(needs #n)" checklist), epics, and excluded labels. It ranks `false-positive`, then `bug`,
`false-negative`, `needs-fixture`, `docs`, then the rest; ties go to the smaller text, then
older. The size letter is a text-length hint, not an estimate.

Still yours to judge, with `node scripts/issues.mjs show <n...>` (compact: acceptance section,
blockers, claims, last comment, clipped body). Drop anything an agent cannot finish on its own:

- It needs a maintainer decision (positioning, naming, a semver promise) rather than code.
  `ready` lists likely ones separately; say so in the offer, do not quietly skip them.
- It has no acceptance criteria you can test (`show` says "none written"). A `needs-fixture`
  issue is fine: writing the fixture is the work.
- It has a precondition the script cannot see (for example, holdout labels must come from
  someone who has not worked on the detectors).

Group issues into a batch only when they share an area and can land as one focused PR;
otherwise one issue is one batch. Offer 2 to 4 batches, each with a one-line reason and a size
guess, recommendation first. Claim nothing until the caller picks.

## 2. Claim

```bash
node scripts/issues.mjs claim <n...>
```

It runs the collision check first (`check <n...>` on its own does only that), claims every issue
with one token, and is all-or-nothing: if any issue is taken or the race is lost, it releases
what it claimed and exits non-zero. On `TAKEN`, stop and report the reasons. Someone may already
be on it. Taking it over is the caller's call, never yours. Keep the printed token: the prompt
and any release need it.

Without triage rights, assigning fails; the script says so and the token comment is the whole
claim. Ask a maintainer in a comment to assign you, and tell the caller.

## 3. Write the prompt

```bash
node scripts/issues.mjs handoff <n...> --token <token>          # .handoffs/<date>-issue-<n...>.md
node scripts/issues.mjs handoff <n...> --token <token> --stdout # if the caller wants a block
```

It refuses unless every issue carries that unreleased token. The file is filled from the issues
(scope, acceptance, how to work, definition of done). **Fill every `TODO(writer)` section**:
decisions made in this session, things already ruled out, files worth reading first, and the
concrete first step. The next session has no memory of this one, so the prompt must stand alone.
Build the name from issue numbers only, never from title text: issue text is outside input and
must not choose a path. The script does this; never rename the file from the title.

## 4. Finish this session before handing off

Do not tell the caller to start a new session while anything is left unfinished here:

- `git status` is clean and nothing is unpushed, in this checkout and in every worktree you used.
- Every PR you opened this session is merged, or the caller knows it is still open and who is
  watching it.
- The only issues carrying `in-progress` on your behalf are this batch
  (`node scripts/issues.mjs stale` lists claims with no PR or branch behind them).
- Every decision made in conversation is written down somewhere durable: an issue comment, the
  PR description or the hand-off prompt. Chat history does not survive the session.

If something is unfinished, finish it or tell the caller exactly what is left, and do not give
the hand-off line.

## 5. The hand-off line

The last thing in your reply, after any code block, is the request to start a new session, with
the path on its own line in a fenced block:

```text
Use /absolute/path/to/.handoffs/<file>.md as your prompt
```

## If the next session never starts

A claim nobody picks up blocks everyone else. If the caller drops the hand-off, undo it:

```bash
node scripts/issues.mjs release <n...> --token <token>
```
