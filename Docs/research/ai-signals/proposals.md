# AI signals: ranked proposals and verdicts (#367)

This closes the AI-signals survey (#358). That epic looked for deterministic, repository-level
signals outside the instruction text that plausibly change how well coding agents work. It
started from five candidates, S1 to S5, chosen for value against false-positive risk. This page
gives each one a verdict, with its evidence, and says what was built.

**Outcome in one line:** all five were selected for low false-positive risk, but they are rare,
and none can reach a scored precision figure on the holdout sets. S4 is built as an
**unscored `info` hint** (#472): it costs nothing when silent and was right where it fired. S1 was
built too, but its first holdout measurement was 0 of 6 right, so it was **rejected** with S2, S3
and S5. The pilot telemetry points at a different failure mode, which is filed for
research (#474).

## How the candidates were judged

Each candidate was measured the same way:

- **Train prevalence:** how many of the 26 train repositories (audit, heldout, fresh, fresh2) it
  fires on, from a deterministic prototype beside its write-up. The 10 epic-corpus repositories
  are the `audit` set, so every design choice was fitted to train data. None of these numbers is a
  precision claim.
- **Expected holdout n:** how many findings fresh3 (6 repositories) and fresh4 (18 repositories,
  #449/#454) should hold at train rates. A check needs about 16 right out of 16 for its Wilson 95%
  lower bound to reach 0.80, the bar for counting toward the score.
- **Pilot evidence** ([telemetry-failure-modes.md](telemetry-failure-modes.md)): 90 runs on
  PromptCI 0.4.20 builds, one agent per repository. It supports or contradicts the harm each
  signal assumes. The sample is small, so it sets direction rather than proving effects.

## Verdicts

| | Signal | Train (of 26) | Expected holdout n | Pilot | Verdict |
|---|---|---|---|---|---|
| S1 | A toolchain pin disagrees with the instructions or with CI | 2 | ~3 | Neutral: failures were missing tools, not wrong versions | Rejected after holdout: built (#478), 3/3 right on train, **0/6 on fresh4** |
| S4 | The CI test job needs a service the instructions never mention | 1 | ~5 to 8 | Partly supported, through network dependence | **Build as an unscored hint** (#472) |
| S3 | No targeted test command documented | 4 to 5 | ~4 to 5 | Not supported: 221 targeted test runs against 36 whole-suite runs | Rejected |
| S5 | A large generated or vendored tree the agent does not ignore | 8 | ~7 to 10 | Contradicted: 0 of 773 file reads were generated or vendored | Rejected |
| S2 | A committed deny or ask rule blocks a required command | 0 | 0 to 3 | Not observable: approvals were bypassed | Rejected |

### S1: rejected after holdout (#471)

> **Update.** S1 was built in #478. Its three train findings below were labelled right. On the
> holdout sets it produced 0 findings on fresh3 and 6 on fresh4, all in one repository. A labeller
> who had not seen S1's design labelled **all 6 wrong**. With its only holdout evidence negative, S1
> does not meet "helps when it fires, silent otherwise", and #478 was closed unmerged. Nobody
> working on S1 read the per-finding reasons. Revisiting S1 against those findings would use up
> fresh4 for it, so its precision would need a new holdout set.

The original case for building it:


- **Evidence:** [toolchain.md](toolchain.md). On train it fires in vercel/ai (CONTRIBUTING says
  to install pnpm v11; the repo pins pnpm 12) and in airflow (CI sets up pnpm 9, while the UI
  packages pin pnpm 10).
- **Why build it:** each finding is concrete and cheap to fix, and both sides are explicit files,
  so the check can be exact. It extends `manifest-versions.ts` and `manifest-consistency.ts`
  rather than adding a module.
- **Why a hint:** the expected holdout n is about 3, far from the ~16 needed to score.
- **Added after the write-up:** the inventory ([#359](inventory.md)) found that ruff and uv pin a
  development toolchain in `rust-toolchain` that legitimately differs from Cargo's
  `rust-version` (the minimum supported version). #471 must not compare the two.

### S4: build (#472)

- **Evidence:** [verify-loop.md](verify-loop.md). On train it fires in sentry-python: the
  documented `tox` command runs in CI jobs with postgres, mysql, redis and Docker, and no
  instruction file mentions any of them.
- **Why build it:** it fires at most once per repository, and when it fires it explains failures
  an agent cannot otherwise diagnose. It also has the largest input base of the five: 10 of 32
  repositories have a test job with services (the [inventory](inventory.md)).
- **Why a hint:** the expected holdout n is about 5 to 8.
- **Holdout exposure:** while designing S3 and S4, a shell glob printed the `container:` lines of
  some holdout workflows. No labels or other holdout files were read. S4's holdout precision is
  reported both with and without the exposed repositories (#472).

### S3: rejected

- **Evidence:** [verify-loop.md](verify-loop.md) and the pilot.
- **Reasons:** about 3 of its 5 train findings are right. In the pilot, agents found targeted
  test runs on their own (221 against 36 whole-suite runs), and no run failed for lack of a
  targeted command. Its remaining misses need make and just targets (#438) and reading prose,
  which is the failure class #412 ran into.

### S5: rejected

- **Evidence:** [code-reading.md](code-reading.md), the pilot and the inventory.
- **Reasons:** it fires on 8 train repositories, but only because large marked trees are common
  and agent ignore files almost never exist (2 of 32 repositories). In the pilot, agents read no
  generated or vendored file. The read cost that did show up was paging through very large
  hand-written files. A finding would describe a tree that costs the agent nothing.

### S2: rejected

- **Evidence:** [agent-settings.md](agent-settings.md) and the inventory.
- **Reasons:** no repository in any set, train or holdout, commits a deny or ask rule. With no
  instances it cannot be measured, and the pilot could not observe it either.
- **What stays:** the documented rule syntax for each harness, and the hook findings, are kept as
  reference. The allow-list variant (S2a) and the hook candidates were hints at most, and are not
  filed now.

## Other candidates

Every other candidate in the child write-ups was either dropped with evidence there or left as a
hint not worth filing now:

- missing lockfiles and several lockfiles (#437 owns the latter);
- curl-pipe-sh setup and global installs;
- network vs sandbox, and undefined env vars;
- pre-commit hooks needing unpinned tools;
- CI checks the instructions never mention (ci-alignment after #438);
- full-suite cost;
- a monorepo package with no local guidance;
- entry-point maps;
- instructions pointing at huge files;
- IDE and editor settings (#363, deferred).

## What the survey produced besides detectors

- **A second, larger holdout set.** fresh4 (#454) has 18 repositories and 565 labelled findings,
  chosen by surface presence before any scan. Every precision issue gains from it, not just this
  epic. #473 adds a per-repository average, because one repository dominates fresh4's findings.
- **Loader-table rows** (#451): agy, ignore semantics, settings scopes and hooks for nine harnesses,
  each sourced. See [harness-matrix.md](harness-matrix.md).
- **A surface inventory** ([inventory.md](inventory.md)) that reruns on new sets.
- **A lead outside S1 to S5** (#474): the pilot's largest failure mode is a lint or type check
  that is already red on the untouched tree. That was 66 failed calls in 28 of 90 runs, and runs
  that compared against a clean HEAD needed more steps. Whether repository files alone can predict
  it is open.

## For the next survey

- Start from telemetry, not from a list of plausible surfaces. Four of the five candidates here
  turned out to address problems the pilot agents did not have.
- Size the holdout first. Repository-level checks need about 16 holdout findings before a score
  is possible. At these prevalences that means well over 100 repositories, so most repo-level
  checks will ship as hints.
