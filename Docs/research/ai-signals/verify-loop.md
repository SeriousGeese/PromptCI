# AI signals: the verification loop (S3, S4)

Part of [#358](https://github.com/SeriousGeese/PromptCI/issues/358), for
[#364](https://github.com/SeriousGeese/PromptCI/issues/364).

**Question:** can an agent verify its own work in a repository the way CI will, and do the
instruction files tell it how? The behaviour evals found that naming the verification command
changed what an agent did ([behaviour-evals.md](../../behaviour-evals.md), "Verification loop").
This note looks at two gaps in that loop that the instruction text alone cannot show: the agent has
no documented way to run one test (S3), and the tests need a service that the docs never mention (S4).

**Short answer:**

- **S4** (the CI job that runs the documented test command needs a service, and no instruction
  file mentions it, Docker or the database) fires on **1 of 26** train repos: sentry-python. That
  finding reads as right. Three more repos have such a job but the docs mention the service, so
  S4 stays silent there, which is also right. One more true case (langgraph) can only be seen by
  reading Makefile recipes, which waits on #438. Proposed as an **unscored hint**.
- **S3** (CI runs tests, and no instruction file documents a way to run one test or one package)
  fires on **5 of 26** with npm scripts and CI steps only (the #438 limitation), and on **4 of 26**
  once justfile recipes are read. By my reading, 3 of the 5 are right. Proposed as an **unscored
  hint**.
- **The other three candidates are dropped.** Each section below gives the reason: pre-commit
  hooks that need unpinned tools, CI checks the instructions never mention, and full-suite cost
  read from CI config.

All numbers here are **train data** (the four train sets of the precision bench). They were used to
design the signals and are not precision claims. Precision comes from the holdout plan at the end.

## Method

- **Corpus:** the 26 repositories of the precision bench's train sets: `audit` (the 10 benchmark
  repos), `heldout`, `fresh` and `fresh2`. Each is read-only at the commit pinned in
  `benchmarks/precision/corpus/<set>/<name>.json`. Evidence is cited as `org/repo@sha12:path:line`.
- **Prototype:** [`verify-loop/s3-s4-scan.mjs`](verify-loop/s3-s4-scan.mjs). It is plain Node
  with no dependencies and runs offline. It takes the clone cache directory as its argument and
  reads only the four train sets.
  - Its committed output is [`verify-loop/s3-s4-scan.json`](verify-loop/s3-s4-scan.json).
  - Two runs give byte-identical output: every list is sorted, and there is no clock or randomness.
  - Reproduce with
    `node Docs/research/ai-signals/verify-loop/s3-s4-scan.mjs <cache> > Docs/research/ai-signals/verify-loop/s3-s4-scan.json`.
- **Not a detector.** Nothing under `packages/` changes. The script copies the small parts of
  `@promptci/core` it needs and does not import them. The copied parts are the discovery patterns,
  the reference-doc split and the gating-workflow rule (#372). The next section checks the copy
  against the real scan.
- **Clones:** the clones use `core.autocrlf=true` and `core.symlinks=false`. Every file is split on
  `\r?\n`. A committed symlink is a one-line stub file holding its target path. The script treats a
  file as a stub when it is one short line with no spaces that names an existing file. Like the
  scanner, it then reads the stub as an alias of its target.
- **YAML:** the script has a small block-YAML subset parser. It reads block mappings and sequences,
  `- key: v` items, `|` and `>` block scalars, flow `[...]` and `{...}`, quoted and plain scalars,
  and comments. It does not resolve anchors or aliases (`*a` stays as literal text), tags, multiple
  documents or complex keys. Workflows are read from the top level of `.github/workflows/*.y(a)ml`,
  as `repo-context.ts` reads them. Local composite actions (`uses: ./path`) are followed into
  their `runs.steps`. Only GitHub Actions is read: vercel/ai runs most of its tests on Vercel's own
  CI (`vercel/ai@2bb952675fb7:.github/workflows/ci.yml:1`), which this cannot see.

### What counts as an instruction file

"No instruction file mentions X" is the risky half of both signals. The definition reuses the
scanner's own discovery and load model and adds nothing new:

- **Instruction files** are the files PromptCI scans into `context.files`. These are
  `DEFAULT_INSTRUCTION_PATTERNS` plus the nested memory walk (`NESTED_MEMORY_PATTERNS`, minus
  `NESTED_MEMORY_IGNORE_GLOBS`), under `SCAN_IGNORE_DIRS`, with the 500 KiB cap, all from
  `packages/core/src/discovery.ts`. A symlinked name counts once, as its target.
  - The set includes the agent-loaded files (AGENTS.md, CLAUDE.md, GEMINI.md, Copilot, Cursor,
    Cline and the other rule files, nested memory files).
  - It also includes the **reference docs**: README.md, CONTRIBUTING.md and the other root docs
    that `splitReferenceDocs` marks as on-request. The load model grades these `on-request`:
    agents open them on their own but do not load them.
  - This is the same set `ci-alignment.ts`'s "CI runs a task no instruction file mentions" check
    reads.
- **Skills and subagents** (on-demand, `SEPARATELY_AUDITED_FILE_TYPES`) are **not** counted. The
  agent loads them only when one is invoked. A sensitivity run counts them (below).
- **Why reference docs count:** they lower the false-positive rate. A mention in CONTRIBUTING.md
  silences S3 or S4. This errs toward silence. An agent may well find CONTRIBUTING.md, and on the
  four train repos where the only targeted command sits in CONTRIBUTING.md, an agent that opened
  it would have the answer.
- **Agreement with the real scan:** I compared the prototype's file list with
  `buildRepoContext` + `loadModelOf` from the built `@promptci/core` (a scratch script, not
  committed).
  - The scanned set and its agent or reference split agree on **26 of 26** repos, symlink aliases
    included.
  - On-demand skills agree on 22 of 26. The four differences are skill bundles reached through
    stubs or plugin directories. They do not affect either signal, because skills do not count.

### What counts as a mention (S4)

A need is a service the CI test job declares (`services:`), a non-toolchain `container:` image, or a
`docker compose up|run|start` the job runs (steps and local composite actions).

- **Terms for each need:**
  - the service key name, when it is specific (`postgres`, not `db` or `service`);
  - a synonym list from the image (`postgres:18-alpine` gives postgres, postgresql, psql,
    pgvector, postgis; `mysql` gives mysql; `redis` gives redis, valkey);
  - the Docker words: docker, docker compose, docker-compose, podman, testcontainers, devcontainer.
- **Match:** a term matches case-insensitively at word boundaries, anywhere in an instruction file,
  in prose or code.
  - The bare word `container` does not count. On n8n it matches "IoC container", "reactive
    container" and the like.
  - The generic word "database" does not count either. It is reported separately.
- **One match is enough.** A mention of any term silences S4 for the repository. This is the
  issue's wording ("no instruction file mentions the service, Docker or the database").

### What counts as documenting a targeted run (S3)

The prototype reads commands from inline code spans and fenced blocks, as command-validity does
(`$ ` prompts stripped, HTML comments skipped, `# comments` dropped). It reduces each command to a
test key (`pytest`, `cargo test`, `go test`, `npm-script:test`, `make test`, `tox`,
`script:scripts/test`, ...). It then asks whether the arguments select a part of the suite. These
forms count:

| Form | Example on train |
| --- | --- |
| a name filter | `pytest -k`, `go test -run`, `vitest -t`, `cargo nextest -E`, `--grep` |
| a node id | `pytest path/to/test.py::test_name` (`pydantic/pydantic-ai@baef6a404b5c:AGENTS.md:149`) |
| a file or directory below the suite root | `uv run pytest tests/ci` (`browser-use/browser-use@8e6a1c11b8f8:AGENTS.md:35`) |
| a package selector | `cargo test -p`, `npm test -w`, `pnpm --filter`, `bun -F` |
| an env var that selects tests | `TEST=path/to/test.py make test` (`langchain-ai/langgraph@2415150f2b93:AGENTS.md:14`) |
| a placeholder argument (#435's shapes) | `pnpm test <suite-name>` (`sveltejs/svelte@a096d546d72f:CONTRIBUTING.md:102`) |
| `cd <dir>` first, `<dir>` a directory of the repo | `cd packages/tldraw && pnpm test run -t ...` (`tldraw/tldraw@e51ff9807f92:AGENTS.md:92`) |
| a test command in a nested memory file | `npm test` in `continuedev/continue@5522c6f44ca0:extensions/cli/AGENTS.md:8` |
| "run these from within a package directory" within 20 lines above | `vercel/ai@2bb952675fb7:AGENTS.md:73` |

- **Placeholders (#435):** a placeholder stands for "your test", so it documents a way. S3 never
  reports that a command is missing or wrong, and never reports a placeholder. Checking that a
  command exists is command-validity's job.
- **Prose alone does not count.** "6. Run targeted tests" (`Graphify-Labs/graphify@b2d70c5cfb1c:CONTRIBUTING.md:76`)
  and "Run the narrowest relevant tests first" (`biomejs/biome@025a9d7182be:AGENTS.md:24`) tell
  the agent to do it but not how. Counting such prose (the `firesProseCounts` variant) would
  silence graphify, which reads as a right finding.
- **CI's own path is not a part.** A path argument that CI itself passes is the suite, not one part
  of it.
- **A `cd` straight after `git clone`** enters the clone, not a package.

### Measured error of both definitions on train

I read every case below against the source.

**S4 mention, decided per repository** (n = 7: the six repos with a CI test job that needs a
service, plus langgraph's Makefile recipe).

| Repo | Verdict | Right? | Evidence |
| --- | --- | --- | --- |
| sqlfluff | mentioned | yes | `sqlfluff/sqlfluff@6e1f56ea0fd2:CONTRIBUTING.md:320` "The dbt templater tests require a locally running Postgres instance" |
| n8n | mentioned | yes | `n8n-io/n8n@80410074f1b9:CONTRIBUTING.md:398` Testcontainers |
| temporal | mentioned | yes | `temporalio/temporal@39179ac18a66:CONTRIBUTING.md:28` "... via `docker compose`" |
| sentry-python | not mentioned | yes | the only near miss is "Don't make extra DB or HTTP requests" (`getsentry/sentry-python@9df98db50269:AGENTS.md:51`) |
| zed | not mentioned | yes | no service, Docker or database word in AGENTS.md or CONTRIBUTING.md |
| langgraph | not mentioned (Docker terms) | yes | see the note below |
| fastmcp | (need is `docker run`, not counted) | n/a | an agent sandbox (`jlowin/fastmcp@fc89ea326a32:.github/workflows/agentic-checks.yml:19`), not a test service |

- **Per repository, 0 of 6 decisions were wrong** when all scanned files count.
- **Per line, the definition is far noisier.** Of the 22 term hits on sqlfluff, n8n and temporal,
  only 6 say that tests need the service. The other 16 are domain words or unrelated Docker text:
  - sqlfluff's PostgreSQL **dialect** (`sqlfluff/sqlfluff@6e1f56ea0fd2:AGENTS.md:5`, `README.md:60`,
    `src/sqlfluff/dialects/AGENTS.md:25`);
  - n8n's "Docker images" section (`n8n-io/n8n@80410074f1b9:AGENTS.md:160`);
  - a Docker Pulls badge (`sqlfluff/sqlfluff@6e1f56ea0fd2:README.md:14`).
- **The noise only errs toward silence.** A false hit can only hide a finding.
- **Agent-loaded files only (sensitivity):** 2 of 6 decisions go wrong. sqlfluff is silenced by the
  dialect name in AGENTS.md, and n8n by "Docker images". That is why reference docs count.
- **langgraph:** its AGENTS.md says "checkpoint-postgres – Postgres implementation of the
  checkpoint saver" (`langchain-ai/langgraph@2415150f2b93:AGENTS.md:58`). If its compose services
  were turned into terms, that domain word would silence a right finding. A detector that reads
  recipe needs (after #438) should match only the Docker terms for them, or should require the
  term near a test command.

**S3 targeted-run detection, decided per repository** (n = 26, all run tests in CI):

- **Base reader (npm scripts and CI only): 2 of 26 wrong.**
  - **biome:** the targeted run is `just test-crate biome_cli`
    (`biomejs/biome@025a9d7182be:CONTRIBUTING.md:203`). Without the justfile, the reader cannot
    tell that `biome_cli` is a recipe argument. That is the #438 limitation.
  - **anthropic-sdk-python:** CLAUDE.md says to "pass pytest arguments through `./scripts/test`"
    (`anthropics/anthropic-sdk-python@aa42e66e3bee:CLAUDE.md:42`) and shows no example. That is a
    way, in prose the rule cannot read.
- **With justfile recipes read: 1 of 26 wrong** (anthropic-sdk-python).
- **One borderline:** browser-use's `uv run pytest tests/ci` is counted as targeted. `tests/ci` is
  the subset the docs recommend, while CI runs `pytest tests`
  (`browser-use/browser-use@8e6a1c11b8f8:.github/workflows/test.yaml:49`). It shows that a path
  can be passed, so I left it as targeted.
- **Rules fixed during design** (train-only, listed so the holdout labeller knows what was tuned):
  - `cd graphify` after `git clone` (`Graphify-Labs/graphify@b2d70c5cfb1c:CONTRIBUTING.md:40`)
    was first read as a package directory.
  - `MDTEST_UPDATE_SNAPSHOTS=1` (`astral-sh/ruff@45661135bba3:AGENTS.md:74`) was first read as a
    test-selecting env var.
  - `pytest.raises` and `tox.ini` were first read as commands.
  - `cargo test --release  # Optimized build` was first read as a name filter.

## Findings per repo

Columns:

- **CI tests:** test keys a gating workflow runs (#372 gating rule), base reader.
- **Targeted:** the first targeted command, preferring agent-loaded files.
- **S3:** base reader / with Makefile and justfile targets.
- **Needs:** service needs of CI test jobs.
- **Lint/build:** whether any instruction file shows a lint or a build command.
- **Hooks:** hook manager, and local hooks needing a tool from outside the project's toolchain.
- **Secrets:** CI test jobs that reference `secrets.*` (other than `GITHUB_TOKEN` and
  `CODECOV_TOKEN`) / all CI test jobs.

| Repo | CI tests | Targeted | S3 | Needs | S4 | Lint / build | Hooks | Secrets |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `biomejs/biome@025a9d7182be` | `cargo nextest`, `cargo test` +2 | none (`just test-crate` needs #438) | **fires** / - | - | - | yes / yes | - | 0/5 |
| `docker/compose@f45c4590a355` | `make e2e-compose` +1 | package path, `AGENTS.md:10` | - / - | - | - | yes / yes | - | 0/1 |
| `elysiajs/elysia@e212071ad419` | `npm-script:test` +1 | file argument, `CONTRIBUTING.md:24` | - / - | - | - | no / no | - | 0/1 |
| `google-gemini/gemini-cli@47337ee168e8` | `npm-script:test:ci` +5 | package filter, `GEMINI.md:54` | - / - | - | - | yes / yes | .husky | 5/8 |
| `Graphify-Labs/graphify@b2d70c5cfb1c` | `bun test`, `pytest` | none | **fires** / **fires** | - | - | yes / no | pre-commit | 0/2 |
| `juanfont/headscale@86fed2d94b08` | `go test` | name filter (-run), `AGENTS.md:17` | - / - | - | - | yes / yes | pre-commit (nix, mdformat) | 1/3 |
| `astral-sh/ruff@45661135bba3` | `cargo nextest`, `cargo test` +2 | package (-p), `AGENTS.md:69` | - / - | - | - | yes / yes | pre-commit (rustfmt) | 0/4 |
| `sqlfluff/sqlfluff@6e1f56ea0fd2` | `tox`, `pytest`, `cargo test` | name filter (-k), `AGENTS.md:195` | - / - | postgres | silent (mentioned) | yes / yes | pre-commit | 0/8 |
| `usestrix/strix@3ff18754375a` | `pytest`, `go test` | none | **fires** / **fires** | - | - | no / no | pre-commit | 0/2 |
| `sveltejs/svelte@a096d546d72f` | `npm-script:test` | placeholder argument, `CONTRIBUTING.md:102` | - / - | - | - | yes / yes | - | 0/2 |
| `apache/airflow@2b155088f3c0` | `pytest`, `gotestsum` +2 | node id (::), `AGENTS.md:38` | - / - | - | - | yes / no | pre-commit | 0/9 |
| `n8n-io/n8n@80410074f1b9` | `npm-script:test` +9 | placeholder argument, `AGENTS.md:392` | - / - | compose | silent (mentioned) | yes / yes | lefthook (actionlint) | 3/11 |
| `pydantic/pydantic-ai@baef6a404b5c` | `pytest` +3 | node id (::), `AGENTS.md:149` | - / - | - | - | yes / yes | pre-commit | 0/7 |
| `temporalio/temporal@39179ac18a66` | `make test` +3 | name filter (-run), `CONTRIBUTING.md:124` | - / - | compose | silent (mentioned) | no / yes | - | 0/4 |
| `tldraw/tldraw@e51ff9807f92` | `npm-script:test-ci` +6 | name filter, `AGENTS.md:76` | - / - | - | - | yes / yes | .husky | 3/7 |
| `astral-sh/uv@d228b2288777` | `cargo nextest`, `cargo test` | filterset (-E), `CONTRIBUTING.md:70` | - / - | - | - | yes / yes | - | 0/4 |
| `vercel/ai@2bb952675fb7` | `npm-script:test:windows` | package-directory prose, `AGENTS.md:79` | - / - | - | - | yes / yes | .husky | 0/1 |
| `anthropics/anthropic-sdk-python@aa42e66e3bee` | `script:scripts/test` (pytest) | none | **fires** / **fires** | - | - | yes / yes | - | 0/1 |
| `denoland/deno@e931a3e8eca0` | `cargo nextest`, `cargo test` | test name filter, `.github/copilot-instructions.md:105` | - / - | - | - | yes / yes | - | 0/16 |
| `langchain-ai/langgraph@2415150f2b93` | `make test` +2 | env var selects tests, `AGENTS.md:14` | - / - | compose | silent (fires on Makefile recipe) | yes / no | - | 1/3 |
| `zed-industries/zed@9d8742092a52` | `cargo nextest`, `cargo test` | none (no test command at all) | **fires** / **fires** | postgres | silent (no documented test command) | yes / no | - | 4/7 |
| `browser-use/browser-use@8e6a1c11b8f8` | `pytest` | directory argument, `AGENTS.md:35` | - / - | - | - | yes / no | pre-commit | 0/2 |
| `cline/cline@271201e0432e` | `npm-script:test` +13 | package filter, `AGENTS.md:15` | - / - | - | - | yes / yes | .husky (gitleaks) | 0/6 |
| `continuedev/continue@5522c6f44ca0` | `npm-script:test` +6 | nested AGENTS.md, `extensions/cli/AGENTS.md:8` | - / - | - | - | yes / yes | .husky | 8/9 |
| `jlowin/fastmcp@fc89ea326a32` | `pytest`, `npm-script:test` +3 | file argument, `AGENTS.md:19` | - / - | - | - | yes / no | pre-commit (gitleaks) | 1/12 |
| `getsentry/sentry-python@9df98db50269` | `script:scripts/runtox.sh` (tox) | env var selects tests, `AGENTS.md:14` | - / - | docker, postgres, mysql, redis | **fires** | yes / no | pre-commit | 0/16 |

What the table says about the issue's per-repo questions:

- **One command each for test, lint and build:**
  - Test: 25 of 26 repos document a test command. zed documents none.
  - Lint: 23 of 26 document one.
  - Build: 17 of 26 document one. Python repos often have no build step to document.
- **A targeted loop:** documented on 21 of 26. Of those, 4 have it only in CONTRIBUTING.md: elysia,
  svelte, temporal and uv.
- **Documented commands that match the real ones:**
  - This is command-validity's job (npm scripts, with make, just, pyproject and cargo once #438
    lands) and ci-alignment's (CI steps). This study does not re-report it.
  - Two mismatches mattered for matching CI to docs, and the prototype handles both:
    - temporal documents `make integration-test`, while CI runs `make integration-test-coverage`
      (`temporalio/temporal@39179ac18a66:.github/workflows/run-tests.yml:360`), so a documented
      make target with a suffix counts as the same command;
    - sentry-python documents `tox`, while CI runs `./scripts/runtox.sh`, whose body runs `tox`
      (`getsentry/sentry-python@9df98db50269:scripts/runtox.sh:34`), so a script is followed one
      level.
- **Tests that need services:** 6 of 26 repos have a CI test job with `services:` or a
  `docker compose` start. 3 of the 6 mention it in their docs.
  - **Secrets:** CI test jobs reference secrets in 8 of 26 repos (gemini-cli, headscale, n8n,
    tldraw, langgraph, zed, continue, fastmcp). Most are API keys for integration or e2e jobs.
    Telling "this job needs a secret" apart from "the unit tests need a secret" requires reading
    the test code. This is not proposed.
- **Hooks:** 16 of 26 repos have pre-commit, lefthook or husky hooks. See the hooks candidate below.
- **Full-suite cost:** see the cost candidate below.

## S4: the CI test job needs a service the instructions never mention

**Signal.** A gating CI job runs the documented test command and needs a service, and no
instruction file mentions that service, Docker or the database:

- "the documented test command" means the job runs a test key that an instruction file also
  documents. The keys match when they are equal, or when the CI target is the documented make or
  just target with a suffix (`make integration-test` matches `make integration-test-coverage`).
  A repository script (`./scripts/runtox.sh`) is followed one level to its own test key;
- "needs a service" means the job declares `services:`, a `container:` image that is not a
  language toolchain or base OS, or a `docker compose up|run|start` in its steps or local
  composite actions;
- "no mention" is defined in "What counts as a mention (S4)" above.

Agents run the documented command locally. When it needs a database the docs never mention, the
agent sees connection errors or silently skipped tests, and cannot tell why.

**Trigger (train).** `getsentry/sentry-python@9df98db50269`:

- The documented commands:
  - `uv run tox -e py3.14-{integration}-v{version}` (`AGENTS.md:12`);
  - `TESTPATH=... uv run tox -e py3.14-common -- -k ...` (`AGENTS.md:15`).
- CI runs `./scripts/runtox.sh` (which runs `tox`) in jobs that declare these services:
  - `postgres` and `mysql`: `.github/workflows/test-integrations-dbs.yml:23`, `:36`;
  - `redis`: `test-integrations-tasks.yml:23`;
  - `postgres`: `test-integrations-web-1.yml:23`;
  - `docker:dind`: `test-integrations-cloud.yml:23`.
- No instruction file says postgres, mysql, redis, docker or database.
- The test file itself says what the docs do not: "Tests need a local postgresql instance running,
  this can best be done using `docker run ...`" (`tests/integrations/asyncpg/test_asyncpg.py:4`).

**Clean counter-examples (train):**

- **Mentioned in CONTRIBUTING.md:**
  - `sqlfluff/sqlfluff@6e1f56ea0fd2`: the `tox` job declares `postgres`
    (`.github/workflows/ci-test-dbt.yml:42`), and CONTRIBUTING.md:320 says the dbt tests need a
    local Postgres;
  - `temporalio/temporal@39179ac18a66`: `docker compose` via a composite action
    (`.github/actions/docker-compose-start`), mentioned at CONTRIBUTING.md:28.
- **CI test job with services, but it runs no documented test command:**
  - `zed-industries/zed@9d8742092a52:.github/workflows/run_tests.yml:374` (`cargo nextest`,
    `postgres` at `:434`), and zed documents no test command at all. S3 reports zed instead, and
    S4 needs a documented command to tie the service to what the agent runs.
  - n8n's smoke-test compose job (`n8n-io/n8n@80410074f1b9:.github/workflows/test-release-smoke.yml:275`)
    runs `test:smoke`, which no instruction file documents.
- **A `container:` that is only a toolchain:** every literal `container:` image on train is a
  toolchain or a base OS (`python:3.7-buster`, `alpine`, `fedora`, `amazonlinux`, `rockylinux`,
  `pyston`, `manylinux2014`, in uv and sentry-python). None is a service. This is why S4 skips
  toolchain images and `${{ }}`-valued containers.

**Expected false-positive sources:**

- **Partial needs.** Only some tests need the service, and they skip cleanly without it. The hint
  is then less useful but still true. The wording must say "some tests may need".
- **Service declared but unused** by the tests the documented command runs (copied workflow
  boilerplate).
- **Need described in words the term list lacks:** "a running SQL server on 5432", a compose file
  named only by path. Each such miss is a false positive.
- **Service images under unusual names.** `ghcr.io/getsentry/image-mirror-library-postgres` is
  matched by substring; a renamed mirror may not be.
- **Docker started by the test code or a make recipe,** not by CI: testcontainers, and langgraph's
  `libs/langgraph/Makefile` `test` target. These are false negatives, not false positives. Reading
  recipes waits on #438.
- **A `container:` image the toolchain list misses,** for example a custom CI image that bundles a
  database. This can go either way.

**Fixture plan** (per AGENTS.md; one triggering fixture, one that must stay clean):

- `examples/fixture-ci-service-unmentioned/` (triggers):
  - `.github/workflows/ci.yml` on `pull_request`, with a `test` job that declares
    `services: postgres: image: postgres:16` and runs `uv run pytest`;
  - an `AGENTS.md` that documents `uv run pytest` and says nothing about Postgres or Docker.
- `examples/fixture-ci-service-documented/` (clean): the same, plus one line in
  `CONTRIBUTING.md`: "Tests need Postgres: `docker compose up -d db`".
- Unit cases that must stay clean:
  - a job with only `container: python:3.12`;
  - a `services:` job in a `schedule`-only workflow;
  - a `services:` job whose test command the docs never name;
  - an AGENTS.md whose only match is the bare word "container".

**Module.**

- Extends `packages/core/src/ci-alignment.ts`, as a fourth check beside "CI runs a task that
  instructions do not mention". It would reuse:
  - `gatingWorkflows` (#372);
  - the `ciRuns` step and working-directory reader (#399);
  - the instruction-file set `checkMissingCiTasks` already reads (`context.files`).
- It needs two additions to the workflow reader there:
  - the job-level `services:` and `container:` keys;
  - one level of local composite actions.
- The test-key function generalises `identifyTaskInSegment`, which today knows only JS test
  runners.
- It does not duplicate an existing check. No detector looks at `services:` today. Placeholders
  follow #435: S4 compares test keys, never arguments, so a placeholder argument cannot cause a
  finding.

**Target:** unscored hint, one finding per repository at most, info severity. Suggested wording:
"CI runs `tox` with postgres, mysql and redis services, but no instruction file appears to mention
them or Docker. An agent running the tests locally may hit failures or skips it cannot explain."

**Precision plan:** see [Precision plans](#precision-plans) below.

## S3: no documented way to run one test or one package

**Signal.** A gating CI workflow runs a test suite, and no instruction file documents a targeted
run: one test, one file or one package (definition and forms above).

- Repo-level: one finding per repository at most.
- **Silent when no test command is documented at all.** That gap is already reported by
  ci-alignment's missing-task finding for JS test runners and by the framework packs'
  "Missing ... Testing Commands" (for example `frameworks/go.ts`). The S3 finding would add
  nothing there. zed is the one train repo in this case, and neither existing check fires on it
  (Rust). So for zed, S3 is the only finding.

**Limitation until #438.** S3 reads npm scripts (the root `package.json`) and CI steps only. Make,
just, pyproject and cargo targets come from the repository map once #438 lands. Until then:

- **A documented `make`/`just` target with an argument is not read as targeted.**
  `just test-crate biome_cli` (`biomejs/biome@025a9d7182be:CONTRIBUTING.md:203`) is the one train
  case. It makes biome a false positive in the base reader.
- **A CI test step behind a target whose name does not say "test" is missed** (CI side).
  - On train, the name rule (`test`, `tests`, `e2e` words) finds CI tests in all 26 repos even
    without target reading.
  - With root Makefile and justfile reading, the prototype finds 8 more CI test jobs (pydantic-ai's
    `make integration-*` jobs and one temporal job) and changes no CI-side verdict.
- **Measured loss** (`withMakeJust` in the JSON): reading root Makefile and justfile targets
  changes S3 on exactly 1 of 26 repos (biome, fires to silent, a fix). It changes S4 on none. Reading
  every Makefile in the tree adds langgraph to S4 (see above).

**Trigger (train)** (3 right, 2 wrong by my reading; listed for design, not as precision):

| Repo | CI runs | Documented | My reading |
| --- | --- | --- | --- |
| `usestrix/strix@3ff18754375a` | `uv run --frozen pytest -q` (`.github/workflows/ci.yml:47`) | `uv run pytest` only (`AGENTS.md:66`) | right |
| `Graphify-Labs/graphify@b2d70c5cfb1c` | `uv run --frozen pytest tests/ ...` (`.github/workflows/ci.yml:82`) | `uv run pytest tests` (`CONTRIBUTING.md:77`); "Run targeted tests" with no how (`:76`) | right |
| `zed-industries/zed@9d8742092a52` | `cargo nextest run` (`.github/workflows/run_tests.yml`) | no test command at all | right; ci-alignment and the Rust pack are silent |
| `biomejs/biome@025a9d7182be` | `cargo nextest run --workspace` (`.github/workflows/main.yml:140`) | `just test-crate biome_cli` (`CONTRIBUTING.md:203`) | wrong (base reader only; silent with justfile recipes) |
| `anthropics/anthropic-sdk-python@aa42e66e3bee` | `./scripts/test` (`.github/workflows/ci.yml:91`) | "pass pytest arguments through `./scripts/test`" (`CLAUDE.md:42`) | wrong (a way, in prose) |

**Clean counter-examples (train):**

- `juanfont/headscale@86fed2d94b08:AGENTS.md:17` `go test ./hscontrol/state -run 'TestName$'`;
- `pydantic/pydantic-ai@baef6a404b5c:AGENTS.md:149` `uv run pytest path/to/test.py::test_name`;
- `sveltejs/svelte@a096d546d72f:CONTRIBUTING.md:102` `pnpm test <suite-name>` (a placeholder,
  which counts).

**Expected false-positive sources:**

- **A way given in prose only** ("pass pytest arguments through", "any vitest flags work").
  anthropic-sdk-python is the train case.
- **A make/just target with an argument,** until #438.
- **A targeted run documented only in a file the scan does not read:** `docs/development.md`, or a
  skill.
  - The skills sensitivity (`firesSkillsCount`) silences zed (`.agents/skills/gpui-test`) and biome.
  - Skills still do not count, because an agent loads one only when it is invoked.
- **Repos whose CI is not GitHub Actions** (vercel/ai tests on Vercel). These give false
  negatives, not false positives.
- **Single-test projects** where "the suite" is one fast file. The hint is true but of little value.

**Fixture plan:**

- `examples/fixture-ci-tests-no-targeted-run/` (triggers):
  - a workflow on `pull_request` that runs `uv run pytest`;
  - an `AGENTS.md` that says "Run the tests: `uv run pytest`".
- `examples/fixture-ci-tests-targeted-run/` (clean): the same plus `uv run pytest tests/test_x.py::test_y`.
- Unit cases that must stay clean:
  - a placeholder (`pnpm test <file>`);
  - `TEST=path make test`;
  - a nested `packages/a/AGENTS.md` documenting `pnpm test`;
  - "run these from within a package directory" above a `pnpm test` table;
  - a repo whose docs give no test command at all (left to ci-alignment and the framework packs).
- A unit case that must still trigger: "Run targeted tests" with no command.

**Module.** Extends `ci-alignment.ts` with the same additions as S4:

- the test-key generalisation of `identifyTaskInSegment`;
- `gatingWorkflows` and `ciRuns` for the CI half.

The instruction half reads commands through command-validity's `extractCommands` (code spans,
shell fences, prose "run X") and the npm scripts from `repo-map.ts`. Once #438 lands, it reads
make, just, pyproject and cargo targets from the map, without reading files itself. It does not
re-report what command-validity covers: it never says a command is missing or wrong.

**Target:** unscored hint, one finding per repository at most, info severity. Suggested wording:
"CI runs the test suite, but no instruction file appears to show how to run a single test or
package. A documented targeted command (for example `pytest path::test` or `cargo test -p
<crate>`) lets an agent check its change without running the whole suite."

## The other candidates

### Pre-commit and other hooks that need unpinned tools: dropped

- **Prevalence:** 16 of 26 repos install hooks that an agent's `git commit` triggers (pre-commit,
  lefthook or husky).
- **Hooks that need a tool from outside the project's toolchain:** most local hooks run through the
  project's own pinned toolchain (`uv run`, `pnpm`, `npx`, `make`, `./gradlew`, a repo script).
  The prototype counts a hook only when its entry is a binary outside those. That is 5 of 26:
  - headscale (`nix`, `mdformat`);
  - ruff (`rustfmt`);
  - n8n (`actionlint`);
  - cline (`gitleaks`);
  - fastmcp (`gitleaks`).
- **Hooks whose tool no instruction file mentions:** 2. ruff's `rustfmt` ships with every rustup
  toolchain, so that one is wrong. cline's `gitleaks`
  (`cline/cline@271201e0432e:.husky/pre-commit:8`) is right, but the hook itself prints the
  install command when the tool is missing.
- **Reason for dropping:** one right case in 26 gives an expected holdout n of about 1 in fresh3
  plus fresh4. That cannot support any precision estimate. The failure is also self-describing at
  commit time.
- **Revisit if** #360 or #366 shows agents bypassing hooks (`--no-verify`) after such a failure.

### CI checks the instructions never mention: dropped as a new candidate

- **What this would be:** ci-alignment's "CI runs a task no instruction file mentions" already does
  this for test, lint, typecheck, build and format, but recognises only JS tools. The new
  candidate would extend it to ruff, mypy, clippy, rustfmt, golangci-lint, go vet, shellcheck,
  actionlint, knip, typos and the like.
- **Prevalence:** a gating CI check whose tool no instruction file names appears in 11 of 26 repos.
- **Counting a check as covered:** when a documented command's body runs it (a root npm script,
  Makefile target or justfile recipe), or when the docs name pre-commit or prek and the tool is a
  hook, 10 of 26 remain with 16 tool findings.
- **Reading the 16:** about 3 are right:
  - `knip` in n8n (`n8n-io/n8n@80410074f1b9:.github/workflows/ci-pr-quality.yml:294`);
  - `tsc` for continue's `core` (`continuedev/continue@5522c6f44ca0:.github/workflows/pr-checks.yaml:67`);
  - `go vet` for strix's TUI (`usestrix/strix@3ff18754375a:.github/workflows/ci.yml:64`).
- **The rest fail for two reasons:**
  - **Path-scoped checks** that only matter if the agent touches those files:
    - mypy on ruff's py-fuzzer (`astral-sh/ruff@45661135bba3:.github/workflows/ci.yaml:757`);
    - zed's actionlint, buf and shellcheck;
    - airflow's `go vet` on the Go SDK.
  - **Aggregate commands deeper than one level:**
    - gemini-cli's `npm run preflight` reaches actionlint through `node scripts/lint.js`
      (`google-gemini/gemini-cli@47337ee168e8:.github/workflows/ci.yml:99`);
    - biome's `cargo fmt` runs in an autofix workflow, not a check.
- **Reason for dropping:** about 19% right on train is far below the bar. The fix belongs in the
  existing check:
  - widen `identifyTaskInSegment`'s tool list;
  - skip checks in path-filtered jobs;
  - resolve aggregate targets through the repository map (#438).
  This is noted for #367. It needs no new hint.

### Full-suite cost from CI config: dropped

- **What CI config gives:**
  - 99 of the 151 CI test jobs on train set a literal `timeout-minutes` (others use none, or
    `${{ }}` expressions, as uv does);
  - 4 use a dynamic matrix;
  - 56 fan out over more than one matrix cell.
- **Why it is not a cost:** a timeout is a ceiling, often a copied default. Matrix fan-out
  multiplies CI cost, not the agent's local run.
- **Reason for dropping:** nothing in CI config gives a deterministic, local cost estimate. Pairing
  it with S3 ("the suite is slow, so the targeted loop matters more") would add a threshold with
  no evidence behind it. #366's telemetry (turns and tool time per run) is the better source if
  cost is wanted later.

## Precision plans

Both signals are repo-level hints, so precision is counted per repository: one finding per repo at
most. Labels come from someone who has not worked on these detectors, following the bench README's
labelling rules.

- **Holdout sets:**
  - fresh3 (6 repos; scan and report only, per `sets.json`);
  - fresh4 ([#449](https://github.com/SeriousGeese/PromptCI/issues/449), 15 to 20 repos, chosen
    by surface presence; "a CI test job" and "CI `services:`/`container:`" are two of its
    surfaces).
  - Results are reported per set, then pooled.
- **Expected n,** estimated from train prevalence:
  - **S4:** fires on 1 of 26 train repos (4%). A CI test job with a service need is present on
    6 of 26 (23%).
    - At train rates: about 0.2 findings on fresh3 and 0.8 on a 20-repo fresh4.
    - If fresh4's surface rule enriches for `services:` (say a third of its repos), about 1 to 2.
    - Expected n: **0 to 2 findings.**
  - **S3:** fires on 5 of 26 (19%) with the base reader, 4 of 26 (15%) with target reading.
    - About 1 finding on fresh3 and 3 to 4 on fresh4.
    - Expected n: **about 4 to 5.**
- **Reporting:** for each signal, findings right / total, as a point estimate with its Wilson 95%
  lower bound and n. For scale: 4/4 gives a lower bound of 0.51, 5/5 gives 0.57, and 16/16 is
  needed to reach 0.81. Neither signal can reach the ~80% bar for a scored check on these sets,
  which is why both stay unscored hints.
- **The definition's own precision** (the risky half): the labeller also records, for every
  holdout repo where the precondition holds, whether the "mentioned" or "targeted" verdict is
  right. For S4 that is "CI test job with a service need", about 1 on fresh3 and 4 to 7 on fresh4.
  For S3 it is "CI runs tests", nearly every repo. This gives a larger n for the mention and
  targeted-run rules than the findings alone, reported the same way (point estimate, Wilson lower
  bound, n).
- **Run with the S3 base reader on holdout as well as `withMakeJust`.** Whether #438's targets
  matter outside train is itself a result.

## Holdout hygiene

- **No holdout labels or corpus files were read.** No fresh3 or fresh4 clone was opened on purpose.
- **Two exposures, both by shell globs:**
  - `ls benchmarks/precision/corpus/*` listed the corpus **file names** of every set, fresh3's
    included. No contents were read.
  - One `grep` over `/tmp/promptci-bench/*/*/.github/workflows/*.y*ml` printed the `container:`
    lines of the holdout clones' workflows, alongside the train ones. The holdout lines came from
    fresh3's playwright and from fresh4 repos.
- **Nothing was tuned on those lines.** The prototype's toolchain-image list holds only images
  seen on train (uv's and sentry-python's `container:` lines, listed above). `golang` and the
  other generic toolchain names were in the list before the exposure.
- **The labeller for fresh3 and fresh4 should know of these exposures.** Whoever builds the
  detectors has seen that some holdout workflows use `container:` toolchain images.
