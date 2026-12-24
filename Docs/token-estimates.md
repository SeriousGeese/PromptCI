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

**Factor version `0` is the current one, and it holds no fitted factor.** Every figure is the plain
characters ÷ 4 estimate. That estimate is not accurate for every agent: in our benchmark runs,
compared with the token usage the agents reported, it was consistently low for Claude Code, and high
and widely spread for Codex. Treat the figures as rough until a later factor version says otherwise.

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

## Where a report states it

- **`report.json`:** `metrics.tokenEstimator` holds `name` (`chars/4`), `factorVersion`, `factors`
  (one entry per detected agent: `agent`, `factor`, `fitted`, and for a fitted factor `ci95`, `iqr`
  and `samples`) and `accuracy`, a plain-language note. `effectiveContext` carries `tokenEstimator`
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
| `group` | Optional. What the row belongs to, usually the repository. Rows of one group are not independent, so the script then resamples whole groups. |

Both token columns must describe the same thing: instruction tokens only. An agent's request also
carries its system prompt and tool definitions, which PromptCI does not estimate. One way to leave
them out is to measure a difference: run the agent on two versions of a repository's instruction
files, and compare the difference in the input tokens it reports for its first request with the
difference in PromptCI's estimate.

### The fit

For each agent the script computes:

- **The factor:** the median of measured ÷ predicted over the rows. `--statistic ratio-of-sums`
  fits total measured ÷ total predicted instead.
- **A 95% interval of the factor:** from a bootstrap, 10,000 resamples by default. The random
  numbers come from a seeded generator, so the same file and options print the same output.
- **The middle half:** the 25th and 75th percentile of measured ÷ predicted. This is the spread a
  single repository can expect, which the interval of the factor does not show.

An agent with fewer than 10 rows (`--min-samples`), or with rows from one group only, is listed and
left out of the constants. It keeps the factor 1.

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
