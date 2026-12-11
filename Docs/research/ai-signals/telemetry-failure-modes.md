# Pilot telemetry: failure modes as evidence for the AI-signal candidates

Part of the AI-signals survey (#358). Issue #366, re-scoped on 2026-12-11 to **evidence only**.
This document feeds the ranking in #367. It proposes no detectors. It reports what the
benchmark pilot's agent transcripts show, and says for each failure mode which repo property it
points to and which of the candidates S1 to S5 it supports or contradicts.

The pilot is small: 90 analysed runs on 3 repos, one agent per repo. Read every finding below as a
hypothesis to test on holdout repos, not as a measured effect.

## Data and method

**Source.** A read-only snapshot of the benchmark pilot (`pilot-snapshot-20261211`): a copy of the
benchmark database with the confirmatory batch removed, plus the pilot runs' transcripts and egress
logs. Nothing from the confirmatory batch was read.

| Batch | Runs | Agents | PromptCI | Role |
|---|---|---|---|---|
| `batch-467f98412f4ee266` | 60 | claude, codex | 0.4.20 | pilot |
| `batch-c8798ab25150ee6c` | 30 | claude, codex | 0.4.20 | pilot |
| `batch-1c3c15f36352565c` | 9 | agy | 0.4.20 | pilot (agy onboarding) |
| `batch-0d0043ff401ed6bb` | 3 | one per agent | 0.5.1 | canary, reported separately at the end |

Of the 99 pilot runs, **9 were excluded**: they are codex runs that ended in about 11 seconds
without a single tool call because the agent's subscription usage limit had been reached. That is
an infrastructure failure, not a repo signal. That leaves **90 analysed pilot runs**:

| Repo | Agent | Runs | Arms A / B / C | Task kinds |
|---|---|---|---|---|
| docker/compose | claude | 45 | 15 / 15 / 15 | 30 PR replay, 15 probe |
| usestrix/strix | codex | 36 | 11 / 10 / 15 | 22 PR replay, 14 probe |
| Graphify-Labs/graphify | agy | 9 | 3 / 3 / 3 | 6 PR replay, 3 probe |

All 90 runs passed their grader.

**Extractor.** [`telemetry/extract.mjs`](telemetry/extract.mjs) is plain Node (it uses the built-in
`node:sqlite` module, Node 22.13 or later; developed on Node 26). It takes the snapshot directory
as its only argument, opens the database read-only, remaps each session's transcript path onto the
snapshot's `runs/` tree, and writes aggregate JSON. It uses no network, clock or randomness and
sorts every collection, so the output is byte-identical on rerun. The committed output is
[`telemetry/pilot-aggregate.json`](telemetry/pilot-aggregate.json):

```sh
node Docs/research/ai-signals/telemetry/extract.mjs <snapshot-dir> --out Docs/research/ai-signals/telemetry/pilot-aggregate.json
```

**What it extracts, per run, joined to repo, agent, arm and task kind:**

- **Tool calls by kind:** shell, file read, edit, write, search, poll and plan. Each shell command
  is also classed by what it does: test, lint or type check, build, setup, edit, search, read,
  list, environment probe, VCS, or ad-hoc script.
- **Files read and repeat reads:** from explicit read tools and from shell read commands (`cat`,
  `sed -n`, `head` and the like). Paths are classed (source, test, config, docs, instruction file,
  generated, vendored, lockfile, outside the repo). Paths are never emitted.
- **Reads and searches of generated or vendored files.**
- **Failed commands by cause** (taxonomy below), using the exit status and the output of the
  command's last segment.
- **Approval or permission blocks**, and other blocks by the harness.
- **Retries:** an exact repeat of a command, and the same command (ignoring env-var prefixes)
  run again after it failed.
- **Time to first test run, and to the first green one:** seconds from the session's first record
  to the first test command, and to the first test command that exited 0 with a pass marker and no
  failure marker in its output.
- **Blocked egress** by host class (agent vendor, code host, package registry, product analytics,
  test-fixture host).

The classifiers are regular expressions over command text and output. They are coarse, and the
caveats section lists their known errors.

## Harness configuration

Every pilot run had approvals switched off:

| Agent | Mode recorded in the transcripts |
|---|---|
| claude | `bypassPermissions` (45 of 45 runs) |
| codex | approval policy `never`, sandbox `danger-full-access` (36 of 36) |
| agy | no mode recorded for the pilot runs |

This matters for S2. See below.

## Overview

| | compose / claude | strix / codex | graphify / agy | All |
|---|---|---|---|---|
| Tool calls (median per run) | 9 | 25 | 28 | 16 |
| Shell commands | 365 | 794 | 132 | 1,291 |
| Failed tool calls | 11 | 166 | 19 | 196 |
| Runs with at least one environment-class failure¹ | 7 of 45 | 21 of 36 | 4 of 9 | 32 of 90 |
| Lint or type-check commands | 27 | 252 | 9 | 288 |
| Test commands, targeted / whole suite² | 79 / 25 | 109 / 8 | 33 / 3 | 221 / 36 |
| Median seconds to first test run | 37 | 93 | 26 | 42 |
| Median seconds to first green test run | 38 (43 runs) | 95 (34 runs) | 33 (9 runs) | 46 (86 runs) |
| Median wall time, seconds | 72 | 149 | 318 | 96 |

¹ Tool not found, read-only file system, permission denied, network, dependency or interpreter
mismatch, or git history unavailable.
² Counted per test invocation. A command that runs two test steps counts twice.

## Failure-mode taxonomy

Counts are failed tool calls, with the number of runs showing the mode in brackets. Descriptions
are paraphrased. No transcript text is quoted.

| # | Failure mode | Calls (runs) | Where | Repo property it points to | Candidate |
|---|---|---|---|---|---|
| F1 | **A lint or type check fails.** This includes repo-wide runs that fail on errors the agent did not cause. | 66 (28) | strix 59 (25), graphify 7 (3) | The checker the agent runs is not clean on the untouched tree. In strix, a strict type-checker configuration in the project config sits beside a check target that runs a different checker, so a whole-tree run of the configured one reports hundreds of errors that were already there. In graphify, a repo-wide lint run trips on errors that predate the task. | **No candidate covers this.** It is nearest to the verification-loop family (S3, S4), but neither is about a red baseline. |
| F2 | **A test fails.** This is mostly the agent's own red-green loop. Some strix runs also hit tests that already failed at HEAD. | 45 (25) | strix 40 (21), compose 2, graphify 3 | Mostly not a repo property: it is normal TDD. The share that already failed at HEAD points to the same property as F1. | None. Mostly expected behaviour. |
| F3 | **A needed tool is not on PATH.** The agent probes for, or calls, the package-manager runner, the language runtime, a formatter or linter, the project's own CLI, or a search utility, and it isn't there. | 28 (25) | strix 18 (16): the runner and the `python` name; compose 8 (7): Go formatter and linter binaries, plus one container CLI; graphify 2 (2): a project CLI the instructions ask agents to run, and a search utility | The documented commands go through tools that the repo's declared setup does not provision. Partly a benchmark-image artefact: the image ships dependencies offline at a non-standard path. | **Nearest is S1**, but S1 as worded (a version pin that disagrees) did not show up. The failures are about whether the tool is there at all, not which version. No candidate covers "documented tool not provisioned". |
| F4 | **A read-only package-manager cache.** The runner cannot take its cache lock. | 13 (10) | strix 9 (7), graphify 4 (3) | Mostly the benchmark harness: the dependency cache is mounted read-only. The repo-side part is that every documented check goes through the runner, so no direct invocation is documented as a fallback. | None. Treat as harness noise. |
| F5 | **A dependency or interpreter mismatch.** A type checker cannot resolve imports because it was not pointed at the project environment. | 7 (7) | strix 6, graphify 1 | The checker's config does not pin the interpreter or environment it should use. | Nearest is S1 (toolchain reproducibility). Weak. |
| F6 | **Network or telemetry dependence.** No command failed with a network error. Instead, agents pre-emptively set the project's telemetry opt-out and offline variables when running tests, and the sandbox blocked outbound product-analytics traffic. | 0 failed calls; opt-out env in 29 of 36 strix runs; 6,378 blocked analytics requests in 16 strix runs | strix | Tests or imports reach the network: product analytics and a remote price table. The opt-out is discoverable only by reading source. Agents searched the code for it, which suggests the instruction files they read did not state it. #364 should confirm this against the pinned files. | **Partly supports S4.** S4 as worded covers services, containers and Docker, not network egress. |
| F7 | **A search finds nothing**, or a path the agent guessed does not exist. | 17 (14) + 5 (5) | mostly strix | None. This is ordinary exploration. | None. |
| F8 | **An ad-hoc script exits non-zero.** Most were scripted comparisons against a pristine copy of HEAD. | 6 (6) | strix | Same property as F1: the agent is establishing a baseline. | No candidate covers this; see F1. |
| F9 | **Shallow git history.** An object is not available. | 1 (1) | graphify | Benchmark clone depth. | None. Harness. |
| F10 | **A long command was moved to the background** by the harness, so its result is unknown. | 8 calls (7 runs) | graphify (agy only) | Full-suite or repo-wide commands run longer than the harness's wait window. | Weakly related to S3. The agents ran targeted tests anyway. |
| F11 | **Approval or permission block.** | **0** | none | None observable. See S2. | S2: not observable. |
| none | A benign non-zero exit (a `diff`-style command), and unclassified failures. | 6 + 2 | | None. | None. |

### Supporting behaviour counts

- **Compared against a pristine copy of HEAD** (stash, worktree or archive of HEAD): 18 runs,
  11 of 36 strix and 7 of 45 compose. In strix, these runs had a median of 30 tool calls and 202 s
  of wall time, against 22 calls and 138 s for the rest. This is the clearest cost signal tied to
  F1. In compose, the same pattern is mostly the agent proving that a new test fails without the
  fix, which is not a red-baseline cost.
- **A check failed before the first edit:** 5 runs (graphify 3, compose 2). In these runs codex
  tended to edit before it ran any check, so this proxy misses strix.
- **Retries:** 33 re-runs of a command after it failed, in 20 runs; 30 of them in strix. Strix runs
  with an environment-class failure account for 23 of those 30.
- **Environment overrides:** 19 runs prefixed commands with toolchain env vars (PATH, the venv, or
  runner settings), 18 of them in strix. 29 runs set telemetry or offline opt-outs, all in strix.
- **Environment failures are cheap.** Strix runs with an environment-class failure had a median of
  24 tool calls and 138 s of wall time, against 25 calls and 164 s for runs without one. Graphify
  shows the same pattern (28 calls against 33), and compose is about even (10 against 9). The
  agents recovered quickly, mostly by finding the preinstalled binaries.

## Code-reading evidence

| | compose | strix | graphify | All |
|---|---|---|---|---|
| File reads | 263 | 408 | 102 | 773 |
| Distinct files (summed over runs) | 202 | 289 | 52 | 543 |
| Reads of a file already read in the run | 61 | 119 | 50 | 230 |
| Exact duplicate reads (same file, same range) | 0 | 6 | 0 | 6 |
| Reads of in-repo **generated or vendored** files | 0 | 0 | 0 | **0** |
| Searches aimed at generated or vendored trees | 0 | 0 | 0 | 0 |
| Runs that read third-party source in the dependency cache, outside the repo | 2 | 13 | 0 | 15 |
| Runs that read an instruction file explicitly | 15 (all probe tasks; 0 of 30 PR replays) | 23 | 0 | 38 |

- **Repeat reads are mostly paging, not waste.** Of the 230 reads of a file already read, only 6
  were exact duplicates. The rest read a different range of the same file. In graphify, 82 of
  102 reads were windows into a longer file. The agy file viewer shows a bounded window, and
  several graphify files run to more than a thousand lines, and one runs past ten thousand. The property this points to is **very large hand-written files**. No candidate covers
  it: S5 is about generated or vendored trees.
- **No generated or vendored reads.** Searches were aimed at source and test paths, and reads
  followed from those searches.
- **Third-party reads were deliberate.** They looked up a dependency's API in the dependency
  cache, outside the repo, so no repo ignore mechanism applies.

## Egress

| Host class | Blocked requests | Runs | Where |
|---|---|---|---|
| Agent vendor (model APIs, the agent's own telemetry) | 2,001 | 90 | all; constant per agent |
| Code host | 327 | 81 | 2 per run in every claude and codex run; more in strix |
| Product analytics | 6,378 | 16 | strix only |
| Test-fixture hosts (reserved example domains) | 323 | 5 | strix only; probably test fixtures |

The agent-vendor and code-host blocks appear at a steady rate in every run, so they come from the
agents rather than the repos. The product-analytics blocks come from the strix code under test.

## Candidates S1 to S5: what this evidence says

| Candidate | Verdict | Evidence |
|---|---|---|
| **S1** A toolchain pin disagrees with the instructions or CI | **Neither supported nor contradicted as worded.** The wider family is supported. | No failure involved a wrong version. The toolchain failures were all about whether a tool was there: F3 (28 calls, 25 runs), F5 (7, 7) and F4 (13, 10, mostly harness). They were cheap. Runs that hit them were no longer than runs that didn't. This pilot gives no reason to rank S1 above or below the others on cost. It does suggest that "a documented tool the repo doesn't provision" happens more often than a version mismatch. |
| **S2** A committed deny or ask rule blocks a required command | **Not observable.** No evidence either way. | 0 approval or permission blocks. Every harness ran with approvals bypassed, so a committed deny or ask rule could not have fired. Only a run with approvals enabled can test S2. |
| **S3** CI runs tests, but no instruction file says how to run one test | **Not supported** for these three repos. | All 90 runs ran a test; 86 reached a green one. Test invocations were 221 targeted against 36 whole-suite. The first test ran at a median of 42 s. No failure mode came from not knowing how to run one test. All three repos use their ecosystem's standard runner, so S3 may matter only for repos with non-standard runners. That is a reason to check S3 on fresh4, not to drop it. |
| **S4** The CI test job needs services or Docker, and the instructions don't say so | **Partly supported, through a neighbouring property.** | No service or container failures: compose's agents ran unit tests that need no daemon, and only one probe looked for a container CLI. But strix's tests reach the network (F6). Agents set telemetry and offline opt-outs in 29 of 36 runs, and the sandbox blocked 6,378 analytics requests. As worded, S4 doesn't cover tests that need network access or an env opt-out. That gap is for #367 to weigh. |
| **S5** A large generated or vendored tree is not excluded by the target agent's ignore mechanism | **Contradicted for this pilot.** | 0 reads of and 0 searches into in-repo generated or vendored files, across 773 reads. Reads outside the repo were deliberate dependency lookups. The read cost that did show up was paging through very large hand-written files, which S5 does not target. Caveat: none of the three repos is known to commit a large generated tree. The evidence is "no harm seen here", not "S5 is never useful". |

**Modes that no candidate covers**, by evidence weight:

1. **F1/F8, a red baseline.** A configured checker is not clean on the untouched tree, or the
   checker that's configured is not the one the check target runs. This is the largest single
   failure class: 66 calls in 28 runs, plus 6 scripted baseline comparisons. It also has the
   clearest cost: strix runs that compared against HEAD had a median of 30 tool calls against 22.
2. **F3, documented tools not provisioned** by the repo's declared setup.
3. **Very large hand-written files** that force paged reads (graphify).

## Arms

The arms here are PromptCI 0.4.20 builds, so arms B and C differ from the confirmatory design's.
Per-arm medians barely move: compose 8 / 8 / 9 tool calls for A / B / C, strix 23 / 26 / 25,
graphify 27 / 28 / 30. The cells are 3 to 15 runs each. This document draws no conclusion about
arms. The per-arm aggregates are in the JSON for completeness only.

## Caveats

- **n is small, and each repo has one agent.** Repo and agent are fully confounded: every compose
  run is claude, every strix run is codex, every graphify run is agy. "Strix has more failures"
  cannot be separated from "codex runs more commands". Each candidate needs holdout evidence
  (fresh3, fresh4) before any threshold or precision claim.
- **The corpus is train data.** These three repos belong to the audit set and the confirmatory
  benchmark, so they can motivate a signal but cannot validate one.
- **Pilot, not confirmatory.** The pilot ran PromptCI 0.4.20 arm builds and a pilot task set. The
  confirmatory batch (0.5.1, locked 2026-12-11) was not read. Nothing here changes its
  configuration.
- **Harness artefacts.** The read-only dependency cache (F4), the offline image with its
  non-standard tool paths (part of F3), shallow clones (F9), backgrounding of long commands (F10)
  and the disabled approvals (S2) all come from the benchmark environment. They inflate some
  counts and hide others.
- **Classifier limits.** Causes come from regular expressions over the command and its output.
  Known errors:
  - Compound commands are attributed to their last segment.
  - Checks run through a script are counted as `script_error`.
  - A type checker's unresolved-import diagnostics count as an interpreter mismatch even when the
    checker was given an interpreter.
  - Reads through `sed -n` ranges count as repeat reads of the same file.
  - "Time to first green test" needs a pass marker in the output, so it undercounts when output
    was piped through a filter.
- **Transcripts drive the repo-property attributions.** The "repo property" column describes what
  the transcripts show the agents running into. Children #364 and #365 should confirm each one
  against the pinned files, citing the repo, pinned commit and path, before #367 relies on it.

## Canary (`batch-0d0043ff401ed6bb`, PromptCI 0.5.1, 3 runs)

Reported separately and never pooled with the pilot. The canary had one run per agent, on ruff
(claude), strix (codex) and graphify (agy). Between them there were 5 failed calls:

- 2 tool-not-found: the runner, and a project CLI.
- 1 lint failure.
- 1 search with no match.
- 1 harness guard: the claude harness refused a long sleep.

The claude ruff run hit 323 blocked requests to the package registry, which suggests the Rust
build tried to fetch dependencies the offline image did not hold. It ended on the agent timeout.
One run per agent supports no conclusion. The canary shows the same F3 pattern, and a
network-dependent build, on a repo the pilot did not cover.
