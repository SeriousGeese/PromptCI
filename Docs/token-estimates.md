# Token estimates

PromptCI reports how many tokens of instructions an agent loads. This page says what that figure
counts, how it is estimated, how far to trust it, and how the per-agent factors behind it are fitted.

## What the figure counts

**Instruction tokens per request:** the instruction files an agent sends with every request, in the
working directory where that is largest. `promptci scan` prints it for the agent with the largest
context, and the report lists every detected agent.

- It is per request, not per session. An agent sends its instruction files again with each request,
  usually as a cached read.
- The conversation is not counted. In a long conversation the instructions are a smaller share of
  each request, so a saving in instruction tokens is a smaller share of the whole request too.
- The agent's own system prompt and tool definitions are not counted either.

## How it is estimated

```text
instruction tokens per request = round(characters ÷ 4 × the agent's factor)
```

- **Characters ÷ 4** is the base estimate, the same for every agent. The report names it `chars/4`.
- **The factor** is a fixed number per agent, kept in
  [packages/core/src/token-calibration.ts](../packages/core/src/token-calibration.ts) with a
  **factor version**. An agent with no fitted factor uses 1.
- Nothing is looked up or measured during a scan, so the same files and the same PromptCI version
  give the same figures.

### The current factors

**Factor version `2026-12-25` is the current one.** It has a fitted factor for Claude Code and for
Codex. Every other agent uses 1, the plain characters ÷ 4 estimate.

| Agent | Factor | 95% interval of the factor | Middle half of the repositories | Fitted on |
| --- | --- | --- | --- | --- |
| Claude Code | 1.575 | 1.533 to 1.646 | 1.503 to 1.759 | 178 measurements from 60 repositories |
| Codex | 0.959 | 0.943 to 0.99 | 0.92 to 1.019 | 120 measurements from 60 repositories |
| Any other agent | 1 | not fitted | not fitted | no measurements |

- **Where the factors come from:** fitted on 60 public repositories with a root AGENTS.md,
  2026-12-25, Claude Code 2.1.337 / Codex 0.174.0.
- **What was measured:** the input tokens an agent counted for a session started at the repository
  root, with the repository's instruction files and again without them. The difference is the
  instruction tokens the agent loaded. It is compared with PromptCI's characters ÷ 4 estimate of
  that root context.
- **Why 60 repositories give more measurements than 60:** each repository was measured with more
  than one model per agent. A repository counts once in the fit, however many rows it has.
- **How to read the two ranges:** the 95% interval says how well the factor itself is known. The
  middle half says how far a single repository can be from it: for half of the measured
  repositories, the count Claude Code reported was 1.503 to 1.759 times the characters ÷ 4
  estimate, and for the other half it was outside that range.
- **What a factor covers:** the difference between the vendor's tokenizer and characters ÷ 4, and
  the text an agent wraps around the files it loads. The same factor is applied to every context
  of the agent, a subdirectory's included, though only root sessions were measured.
- **A check against a measured saving:** the same fit was run on a saving measured at the
  repository root: the agent's count before a change to the instruction files minus its count
  after, against the saving PromptCI predicted for that change. It gave Claude Code 1.491 (95%
  interval 1.409 to 1.506, 33 repositories) and Codex 0.929 (0.893 to 0.948, 31 repositories), both
  below the factors above. So a saving PromptCI reports at the root may run above what was
  measured: by about 6% for Claude Code and about 3% for Codex.
- **A median, not a ratio of totals:** each factor is the median over the repositories. The ratio
  of summed tokens over the same repositories was 1.50 for Claude Code and 0.95 for Codex. So a
  total summed over many repositories may run above the measured total: by about 5% for Claude
  Code and about 1% for Codex.
- **An agent with no fitted factor:** its figures are characters ÷ 4 as is, and the count the agent
  reports can differ noticeably.

A newer version of an agent can change what it wraps around its files, so the factors are tied to
the agent versions above. Factor version `0` was the table before any fit: every factor 1.

### Which figures use the factor

| Figure | Uses the agent's factor |
| --- | --- |
| `metrics.estimatedInstructionTokens`, `metrics.largestInstructionFiles`, `metrics.estimatedAddressableTokens` | Yes: the headline agent's (`metrics.largestContextAgent`) |
| `metrics.agentContexts[].estimatedTokens` | Yes: each agent's own |
| `effectiveContext.agents[]`: `tokensPerTurn`, and each context's `estimatedTokens`, `listingTokens` and files | Yes: each agent's own |
| `estimatedCost` | Yes: it is priced from the figures above |
| `filesScanned[].estimatedTokens`, a finding's `estimatedTokens` | No: more than one agent may load the same file |
| `metrics.estimatedOnDemandTokens`, `metrics.estimatedReferenceDocTokens` | No |
| The sizes the context-size checks compare with their budgets | No |

The headline agent is the one with the largest context after its factor is applied.

Each figure is rounded on its own. With a fitted factor, an agent's total can therefore differ by a
token or two from the sum of the files listed under it.

The context-size checks compare characters, so a new factor version changes no finding and no health
score. The total-size finding ("Total instruction context may be too large") is about the largest
per-agent context by characters. Once factors are fitted, that can be another agent's context than
the headline's, and its token figure is characters ÷ 4 with no per-agent factor. The finding says so.

## Where a report states it

- **`report.json`:** `metrics.tokenEstimator` holds `name` (`chars/4`), `factorVersion`, `factors`
  (one entry per detected agent: `agent`, `factor`, `fitted`, and for a fitted factor `ci95`, `iqr`,
  `samples` and, when the measurements were grouped by repository, `groups`) and `accuracy`, a
  plain-language note. `effectiveContext` carries `tokenEstimator`
  and `tokenFactorVersion`. `promptci context analyze --json` has the same `metrics.tokenEstimator`.
- **The Markdown report:** a **Token estimate** line in the header, with the estimator, the factor
  version and the accuracy note.
- **The scan summary and `context analyze`:** a `Token estimate:` line.

## Fitting the factors

[scripts/fit-token-factors.mjs](../scripts/fit-token-factors.mjs) reads measurements and prints the
constants to paste into `token-calibration.ts`. It is not part of a scan.

### The measurements

A CSV file with a header line and one row per measurement. Lines that start with `#` are skipped.

| Column | Holds |
| --- | --- |
| `agent` | The agent's id, as in a report's `effectiveContext.agents[].agent`: `claude-code`, `codex`, ... |
| `predicted_tokens` | PromptCI's characters ÷ 4 estimate of the instruction tokens measured |
| `measured_tokens` | The instruction tokens the agent reported |
| `group` | Optional. The repository the row was measured in. Rows of one repository are not independent, so with this column the repository is the unit: the factor is the median of each group's median, the script resamples whole groups, takes the middle half across groups, and needs rows from at least 5 groups. |

Both token columns must describe the same thing: instruction tokens only. An agent's request also
carries its system prompt and tool definitions, which PromptCI does not estimate. One way to leave
them out is to measure a difference: run the agent on two versions of a repository's instruction
files, and compare the difference in the input tokens it reports for its first request with the
difference in PromptCI's estimate.

### The fit

For each agent the script computes:

- **The factor:** with a `group` column, the median of measured ÷ predicted in each group, then the
  median of those medians. A repository then counts once, however many rows it has (several models
  measured on the same files, say). Without a `group` column it is the median over the rows.
  `--statistic ratio-of-sums` fits total measured ÷ total predicted over all rows instead, grouped
  or not.
- **A 95% interval of the factor:** from a bootstrap, 10,000 resamples by default. With a `group`
  column a resample draws whole groups, and the factor of a resample is computed the same way. The random numbers come from a seeded generator, so the same
  file and options print the same output.
- **The middle half:** with a `group` column, the median of measured ÷ predicted in each group, then
  the 25th and 75th percentile of those medians. This is the spread a single repository can expect,
  which the interval of the factor does not show. Without a `group` column it is the 25th and 75th
  percentile over the rows, and a repository with many rows weighs more.

An agent is listed and left out of the constants, and keeps the factor 1, when it has:

- fewer than 10 rows (`--min-samples`); or
- with a `group` column, rows from fewer than 5 groups (`--min-groups`). Thirty rows from two
  repositories are the evidence of two repositories, however many rows there are.

A fitted factor records its row count (`samples`) and its group count (`groups`), and a report's
accuracy note states both: "fitted on 30 measurements from 6 repositories". The check of the pasted
table refuses a factor with fewer than 5 groups, whatever `--min-groups` was.

```bash
node scripts/fit-token-factors.mjs measurements.csv --factor-version 2027-01
```

### Landing new factors

1. Run the script and paste the block it prints over `TOKEN_FACTOR_VERSION` and
   `AGENT_TOKEN_FACTORS` in `token-calibration.ts`. Every change to a factor needs a new version.
2. Update the pinned table in `packages/core/tests/token-calibration.test.ts`. The same file checks
   that the table is sound.
3. Say in this page which measurements the factors were fitted on, and add a CHANGELOG entry: the
   token figures of every report change.
4. Run `pnpm lint && pnpm typecheck && pnpm build && pnpm test` and the self-scan.
