# AI signals: a proxy for "the required checker is already red" (#474)

Follow-up to the AI-signals survey ([#358](https://github.com/SeriousGeese/PromptCI/issues/358)),
for [#474](https://github.com/SeriousGeese/PromptCI/issues/474).

**Question:** the pilot's largest failure mode was a lint or type check that is already red on the
untouched tree: 66 failed calls in 28 of 90 runs
([telemetry-failure-modes.md](telemetry-failure-modes.md), F1). Can repository files alone predict
that the checker the instructions require is not expected to be green?

**Short answer: not well enough to build. Recommendation: drop it as a detector for now.**

- One candidate, **C1** (the instructions document a checker that no CI job runs), agrees with all
  three pilot repositories: it fires on strix and graphify, where the pilot saw a red baseline, and
  stays silent on compose, where it did not.
- That is all the support it has. C1 fires on **3 of 26** train repositories. Two are the
  repositories the hypothesis came from. The third, vercel/ai, is wrong: its CI runs on a system
  the repository's workflows do not show.
- The first version of the reader fired on 9 repositories, and 6 were wrong, each for a different
  reason. Each fix was fitted to one repository. S1 looked the same before it went 0 of 6 on
  holdout ([proposals.md](proposals.md)).
- The other candidates from the issue (C2, C3, C4) fire on no train repository in a red-baseline
  shape.

All numbers are **train data** (audit, heldout, fresh, fresh2). No holdout file was read. They are
prevalence figures, not precision claims.

## Method

- **Corpus:** the 26 train repositories of the precision bench, read-only at their pinned commits.
  Evidence is cited as `org/repo@sha12:path:line`.
- **Prototype:** [`red-baseline/scan.mjs`](red-baseline/scan.mjs), plain Node, offline, no
  dependencies. It names the four train sets explicitly, so it cannot open a holdout directory.
  Its output is [`red-baseline/scan.json`](red-baseline/scan.json), byte-identical on rerun:

  ```sh
  node Docs/research/ai-signals/red-baseline/scan.mjs <cache> > Docs/research/ai-signals/red-baseline/scan.json
  ```

- **Checkers:** 26 lint and type checkers (ruff, mypy, pyright, ty, eslint, oxlint, biome, tsc,
  clippy, golangci-lint and others). Formatters are left out, because F1 is a lint or type check.
- **Documented:** a command in a shell fence or a code span of an agent file (AGENTS.md,
  CLAUDE.md, GEMINI.md, Copilot and Cursor rules) or of CONTRIBUTING.md. README.md is tracked
  apart and never triggers, since a README shows the product in use (ruff's own README runs
  `ruff check`). A bare tool name in a code span is a mention, not a command. A line with "do not"
  or "instead of" is skipped.
- **Expansion:** on both sides a command is followed through Makefile and justfile recipes,
  package scripts (also across workspace packages for `turbo run` and `pnpm -r`), pre-commit and
  prek hooks, and shell scripts, to four levels.
- **CI:** every `run:` and `uses:` step of `.github/workflows/*.yml` and of composite actions,
  with whether the workflow gates a change (the #372 rule) and whether a failure is ignored
  (`continue-on-error: true` on the step or job, `|| true`).
- **Erring toward silence:** a checker counts as "CI names it" when its name appears anywhere
  under `.github/`, in another CI system's config, in any repository file a CI command names, in
  a task runner's config (tox, nox, hatch, mise, Taskfile) or Dockerfile that CI invokes, or, when
  CI builds a target name from a variable (`make ${{ matrix.target }}`), in any recipe or script.
  C1 fires only when CI neither runs nor names the checker.
- **Ground truth is thin.** "Red on the untouched tree" is known for three repositories, from the
  pilot. For the other 23 a finding can only be judged on its literal claim ("no CI job runs
  this"), by reading the files. Nothing was run in the clones.

## Prevalence on train

| | Candidate | Fires (of 26) | Right by reading | Agrees with the pilot |
|---|---|---|---|---|
| C1 | A documented checker that CI neither runs nor names | **3** | 2 (strix, graphify); 1 wrong (vercel/ai) | 3 of 3: strix and graphify fire, compose is silent |
| C1 loose | As C1, but CI names the checker and no step this reads runs it | 8 | 0 of the 6 read | no: fires on compose |
| C2 | A documented checker that CI runs only where a failure is ignored, or in a non-gating workflow | **0** | none | no: silent on strix and graphify |
| C3 | A documented checker that CI runs with another config file, flag or path | 10 with any difference; **0** where the documented run is stricter or wider | none | no |
| C4 | A committed baseline or suppression file the documented command does not apply | **0** | none | no |
| C5 (added) | A checker configured at the repository root that CI neither runs nor names | 4 | 2 (strix, graphify); 1 wrong (vercel/ai); 1 unknown (elysia) | 3 of 3 |
| C6 (added) | A documented checker whose gated CI runs look at changed files only | 0 | none | no |

23 of the 26 repositories document at least one checker command, and all 26 have workflows, so
the input base is wide. The red-baseline shapes inside it are rare.

## C1: a documented checker that no CI job runs

**Trigger.** An agent file or CONTRIBUTING.md documents a command that runs a lint or type
checker, directly or through a make target, package script or pre-commit. No workflow step runs
that checker, and its name appears nowhere in the CI surface listed above.

**Where it fires.**

- **strix, right.** `make check-all` is the documented check
  (`usestrix/strix@3ff18754375a:AGENTS.md:65`). Its `type-check` target runs mypy and then pyright
  (`Makefile:58`, `Makefile:60`), and pyright is set to strict (`pyproject.toml:362`). CI runs
  mypy only (`.github/workflows/ci.yml:29`). Nothing gates pyright, which fits the pilot's account
  of hundreds of existing errors.
- **graphify, right.** CONTRIBUTING.md tells contributors to run `uv run ruff check .` and
  `uv run pyright` before pushing (`Graphify-Labs/graphify@b2d70c5cfb1c:CONTRIBUTING.md:54`,
  `:55`). No workflow runs either. Ruff runs only as a pre-commit hook on changed files
  (`.pre-commit-config.yaml:21`).
- **vercel/ai, wrong.** AGENTS.md documents `pnpm lint:types` and `pnpm type-check`
  (`vercel/ai@2bb952675fb7:AGENTS.md:64`, `:68`), and no GitHub workflow runs them. The workflow
  says why: "Vercel CI runs every task tagged `ci` in turbo.json" (`.github/workflows/ci.yml:1`).
  The gate exists where this cannot see it.

**Counter-examples.** Each is a train repository where an earlier version of the reader fired
wrongly. They are the expected false-positive sources.

| Shape | Repository | Evidence |
|---|---|---|
| CI runs the checker inside a Docker build, with the target named by a matrix variable | compose (clean in the pilot) | `docker/compose@f45c4590a355:.github/workflows/ci.yml:48`, `Makefile:137`, `Dockerfile:35` |
| CI on another system | vercel/ai | above; not fixable from files |
| CI runs it under another name | uv | `uv check` runs ty: `astral-sh/uv@d228b2288777:.github/workflows/check-lint.yml:51` against `CONTRIBUTING.md:187` |
| CI runs an extensionless wrapper script | anthropic-sdk-python | `anthropics/anthropic-sdk-python@aa42e66e3bee:.github/workflows/ci.yml:32` runs `./scripts/lint` |
| Generated workflows run a script in another language | deno | `denoland/deno@e931a3e8eca0:.github/workflows/ci.generated.yml:7177` runs `tools/lint.js` |
| The hook runner is called with a shell array | airflow | `apache/airflow@2b155088f3c0:.github/workflows/basic-tests.yml:384` |
| The file names the tool in prose and does not ask for a run | n8n, deno | `n8n-io/n8n@80410074f1b9:.github/CLAUDE.md:53`, `denoland/deno@e931a3e8eca0:.github/copilot-instructions.md:95` |
| The command is a product demo | ruff, biome | README.md, which is why README never triggers |

Six of these needed a rule of their own. A new repository is likely to bring a seventh way of
reaching a checker (Bazel, Nix, a reusable workflow in another repository, a merge queue bot), and
the reader would report it as a missing gate.

**The loose variant is not usable.** If "CI names it" is dropped and only parsed steps count, C1
fires on 8 more repositories. I read six by hand (compose, gemini-cli, ruff, n8n, uv, deno) and
all six are wrong: CI runs the checker through a step the reader does not follow. Headscale and
pydantic-ai were not read.

**Precision plan (if it were built).**

- Target: unscored `info` hint, one finding per repository at most, extending
  `packages/core/src/ci-alignment.ts` beside `checkServiceUnmentioned`. The strix shape needs
  Makefile recipes, which core does not read yet (#438).
- Fixtures: `examples/fixture-checker-ungated` (AGENTS.md documents `make check`, the Makefile runs
  mypy and pyright, CI runs mypy) and `examples/fixture-checker-gated` (the same, with CI running
  `make check`).
- Holdout: fresh3 and fresh4 together, 24 repositories. At the train rate the expected n is about
  **3**. Reported as a point estimate with its Wilson 95% lower bound, labelled by someone who has
  not seen this note. Even 3 of 3 right gives a lower bound of 0.44. The train figure, 2 of 3, gives
  0.21.
- What a label can judge: only "no CI job runs this checker". Whether the checker is red needs a
  run, which a labeller reading files cannot do either.

## C2: CI runs the checker, but does not gate on it

**Trigger.** A documented checker whose every CI run is in a step or job with
`continue-on-error: true`, ends in `|| true`, or sits in a workflow that does not gate a change.

**Prevalence: 0 of 26.** The input base is small too. One repository has a verified soft checker
step: graphify runs bandit with `continue-on-error: true` and says it is "to avoid breaking CI on
pre-existing findings" (`Graphify-Labs/graphify@b2d70c5cfb1c:.github/workflows/ci.yml:117`,
`:133`). That is a red baseline stated in the repository's own words, but no instruction file
asks anyone to run bandit, so nothing misleads an agent. The prototype also lists airflow, which
I did not confirm by hand; its two linters are undocumented either way.

**Counter-example.** A `continue-on-error` value that is an expression
(`${{ matrix.experimental }}`) is soft in some matrix cells only. The prototype reads it as
gating.

**Precision plan.** None: with no train instance there is nothing to measure, as with S2.

## C3: the documented checker runs with another configuration than CI's

**Trigger.** The same checker is documented and gated, and the two invocations differ in a config
file (`--config`, `-p`), a strictness flag (`--strict`, `-D warnings`, `--select`) or the paths
checked.

**Prevalence.** 10 of 26 show some difference. Read by hand, none is the red-baseline shape,
where the documented run is stricter or wider than the gated one:

- tsc differences are CI building more `tsconfig` projects than the docs name (biome, n8n, cline,
  continue).
- Path differences are placeholders in the docs (`<files>`, `path/to/code`) or extra CI targets
  (n8n, pydantic-ai, ruff, uv, airflow).
- Two flag differences run the other way: CI is stricter than the docs. sqlfluff's CI runs clippy
  with `-D warnings` where the docs say `cargo clippy`, and browser-use's CI adds a `--select`.
  An agent then passes locally and fails in CI. That is a different problem from a red baseline.

**Strix is not this shape.** The telemetry note describes strix as a strict type-checker config
beside a check target that runs a different checker. At the pinned commit the documented target
runs both checkers and CI runs one, which is C1.

**Counter-example.** `pnpm exec biome check --write <files>` in a nested AGENTS.md
(`n8n-io/n8n@80410074f1b9:packages/frontend/AGENTS.md:144`) against package scripts in CI that
check whole packages: different paths, same rules.

**Precision plan.** None. Comparing arguments is the failure class #435 already ran into, and
there is no true instance to anchor on.

## C4: a committed baseline or suppression the documented command does not apply

**Trigger.** A committed baseline file (a mypy or pyright baseline, `eslint-suppressions.json`,
`.eslintcache`, a `*-baseline.*` file for a linter) exists, and the documented command does not
load it, or the documented command turns the committed config off (`--isolated`, `--no-config`).

**Prevalence: 0 of 26** for baseline files, and 0 for a documented command that bypasses the
config. Eight repositories carry ruff `per-file-ignores` or mypy `ignore_errors` sections. Those
live in the config file every invocation reads, so the documented command applies them. They are
ordinary configuration, not a sign of a red tree.

**Counter-example.** strix has 30 lines of `per-file-ignores`
(`usestrix/strix@3ff18754375a:pyproject.toml:233`) and its ruff run is gated and green in CI.

**Precision plan.** None: no train instance.

## C5 and C6 (added)

- **C5, a configured checker that CI never runs.** This drops the "documented" half: the
  repository root configures a checker (`[tool.pyright]`, `.eslintrc.json`, `.oxlintrc.json`) and
  CI neither runs nor names it. It fires on 4 of 26: strix and graphify again, vercel/ai (wrong,
  as for C1) and elysia, whose `.eslintrc.json` no workflow uses
  (`elysiajs/elysia@e212071ad419:.eslintrc.json:1`). Elysia may be a real case, but nothing tells
  an agent to run ESLint there, and a root config kept for editors is common. It adds one
  unverifiable finding to C1 and no evidence.
- **C6, CI checks changed files only.** The documented command checks the whole tree, while CI
  runs with `--new-from-rev`, `--from-ref` or lint-staged. 0 of 26.

## Recommendation: drop, do not file a `[Detector]` issue

The bar from #358 and the S1 result is that a check must help when it fires and stay silent
otherwise. C1 does not meet it on the evidence available:

1. **No independent support.** Its two right findings are the two repositories that produced the
   hypothesis. On the 23 repositories outside the pilot it fires once, wrongly.
2. **The reader was fitted.** 9 first-pass hits became 3 through six repository-specific fixes.
   That is the pattern that took S1 from 3 of 3 on train to 0 of 6 on holdout.
3. **It fires on too few repositories.** 3 of 26, so about 3 expected on the 24 holdout
   repositories. A score needs about 16, and even a hint needs more than two known-good cases.
4. **Files cannot show the thing itself.** "No CI job runs it" is a proxy. The harm is a red tree,
   and only a run shows that. One wrong finding here tells a maintainer their gated checker is
   not gated.
5. **The main shape needs work core does not have.** Strix is visible only through Makefile
   recipes (#438).

C2, C3 and C4 are dropped outright: no train repository shows them in a red-baseline shape.

**What would reopen C1.**

- **Ground truth on more repositories.** The confirmatory benchmark covers all 10 audit
  repositories. Rerunning [`telemetry/extract.mjs`](telemetry/extract.mjs) on it once it is
  unblinded would give F1 counts for 10 repositories against 3 now. C1 predicts strix and
  graphify red and the other eight clean. If that holds, C1 has evidence it lacks today.
- **Measuring instead of inferring.** The benchmark harness can run each repository's documented
  check once at the pinned commit and record the exit status. That gives the red-baseline label
  directly, for every repository, and is the right place to learn how common the problem is.
- **Makefile recipes in core** (#438), so the strix shape is readable without a second parser.

## Limits

- The clones are shallow and nothing was executed, so no finding outside the pilot is confirmed
  red or green.
- For graphify the pilot does not say which checker was red. Ruff's selected rule set there is
  small (`Graphify-Labs/graphify@b2d70c5cfb1c:pyproject.toml:215`), so pyright is the likelier
  one. That is a guess.
- The prototype's instruction-file list is a short approximation of the scanner's discovery
  (agent files to three directories deep, CONTRIBUTING.md, and README.md apart). It reads only
  GitHub Actions as commands.
- The YAML reading is line-based. Anchors, flow mappings and expression-valued
  `continue-on-error` are not resolved.
