# AI signals research (#358)

This folder holds the survey of deterministic, repository-level signals beyond instruction text
that plausibly change how well coding agents work. Start with the verdicts.

| Document | Issue | What it holds |
|---|---|---|
| [proposals.md](proposals.md) | #367 | **Verdicts.** S4 is built as an unscored hint (#472). S1 was built, but was 0/6 on holdout and was rejected, as were S2, S3 and S5. Also lists what else the survey produced. |
| [toolchain.md](toolchain.md) | #365 | S1: toolchain pins against instructions and CI |
| [agent-settings.md](agent-settings.md) | #361 | S2: permission rules against required commands; documented rule syntax per harness |
| [verify-loop.md](verify-loop.md) | #364 | S3 and S4: targeted test commands, CI services |
| [code-reading.md](code-reading.md) | #362 | S5: large generated or vendored trees against ignore mechanisms |
| [harness-matrix.md](harness-matrix.md) | #360 | Loader-table gaps filled: agy, ignore semantics, settings scopes, hooks |
| [inventory.md](inventory.md) | #359 | Which repositories have which surfaces, per set |
| [telemetry-failure-modes.md](telemetry-failure-modes.md) | #366 | Pilot telemetry as evidence: failure modes, mapped to S1 to S5 |
| [red-baseline.md](red-baseline.md) | #474 | Follow-up: can repository files predict that a required checker is already red? Four candidates from the issue and two more, measured on train. Verdict: drop, with what would reopen it. |

Each topic's prototype script sits in the folder of the same name. Scripts are offline and
deterministic, and they read the precision bench's clone cache.

Train and holdout: every design choice was made on the train sets (audit, heldout, fresh, fresh2).
fresh3 and fresh4 are holdout. The write-ups record each exposure to holdout material.
