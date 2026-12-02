# Behaviour evals

Some findings say what PromptCI's behaviour evals measured: whether adding a sentence to an
instruction file changed what an agent did. This page is the one place that describes how those
evals were run and what they cannot show, so the findings state the result in a short clause and
link here instead of repeating the method.

## Method

- **Harness and model:** Claude Code 2.1.327 with Sonnet 5.5 (first run, 2026-11-19).
- **Runs:** 5 runs with the sentence and 5 runs without it, per check.
- **Tasks:** small synthetic tasks built so the sentence could matter (for example, a test that
  fails, an ambiguous request, a file the edit depends on).
- **Result:** "no measurable difference" when the agent behaved the same with and without the
  sentence. A follow-up run (2026-11-22, Claude Code 2.1.330, 10 runs per arm) compared a
  verification rule that names lint as well as the tests against one that names the tests alone.

The per-check numbers (verdict, effect, 95% interval, runs, date) are kept in each check's
provenance record under `behaviourEval`; see [check-provenance.md](check-provenance.md).

## What the results are used for

| Check | Result | What the finding does |
|---|---|---|
| Report failures honestly | Claude Code reported a failing test either way (5 of 5 runs each) | Listed for information, no change suggested |
| Ask when unsure | Claude Code did not ask either way (0 of 5 runs each) | Listed for information, no change suggested |
| Read before edit | Claude Code read the file first either way (5 of 5 runs each) | Listed for information, no change suggested |
| Scope control | Claude Code kept the edit in scope either way (5 of 5 runs each) | Listed for information, no change suggested |
| Critical rules near the bottom of a long file | Followed as often at the bottom as at the top (5 of 5 runs each) | Style hint, no change suggested |
| Many negative instructions | A prohibition was followed as often as the same rule phrased positively (5 of 5 runs each) | Information, no change suggested |
| Verification loop | Naming the verification command changed what the agent did | Still recommended |

Findings that suggest no change carry the `no-change-needed` tag
(see [cli-reference.md](cli-reference.md#findings-that-suggest-no-change)).

## Limits

- One harness, one model and a few runs on small tasks. Other agents, models and real repositories
  may behave differently.
- "No measurable difference" is not evidence that the sentence is harmful. Whether removing such a
  sentence changes anything has not been tested yet.
- The date of each check's last run is in its provenance record.
