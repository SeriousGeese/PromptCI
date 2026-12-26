# AI signals: inventory of the surfaces S1 to S5 read

Part of [#358](https://github.com/SeriousGeese/PromptCI/issues/358); closes the re-scoped
[#359](https://github.com/SeriousGeese/PromptCI/issues/359). It counts how often the repository
surfaces that candidates S1 to S5 read actually occur, so each candidate's trigger can be sized
before it is designed. It does not propose detectors, thresholds or precision numbers.

| # | Candidate | Surfaces it reads |
|---|---|---|
| S1 | Toolchain pin disagrees with instructions or CI | toolchain pins; CI setup versions |
| S2 | Committed deny/ask rule blocks a required command | committed agent settings |
| S3 | CI runs tests, no instruction says how to run one test | CI workflows (test steps) |
| S4 | CI test job needs services/container/Docker, instructions are silent | CI workflows (`services:`, `container:`, compose) |
| S5 | Large generated/vendored tree not excluded by the agent's ignore mechanism | ignore files; generated/vendored markers; directory sizes |

## How this was produced

- Script: [`inventory/inventory.mjs`](inventory/inventory.mjs). It is plain Node with no
  dependencies and reads the precision benchmark's pinned clones. Output:
  [`inventory/inventory.json`](inventory/inventory.json). Regenerate with:

  ```sh
  node Docs/research/ai-signals/inventory/inventory.mjs --cache ~/.cache/promptci-bench --tables
  ```

  The script is offline by default: a missing or dirty clone is an error. Pass `--clone` to let
  the benchmark's `ensureClone()` fetch missing pins. That is how the fresh3 clones were made.
  `--tables` prints the tables below to stdout. Rerunning on the same cache gives byte-identical
  JSON and tables: lists are sorted, and there are no timestamps.
- Repositories: every set in `benchmarks/precision/sets.json`. A set added later, such as fresh4
  (#449), is picked up on the next run with no code change. From each corpus file the script
  keeps only `name`, `url` and `commit`. Labels are never read into the output.
- **Train vs holdout.** The 26 train repos (audit, heldout, fresh, fresh2) get a `detail` block
  per surface, with values and `path:line` citations. The 24 holdout repos (fresh3 and fresh4) get
  presence, counts and sizes only. Holdout output has no values, no excerpts and no line
  numbers; its only paths are top-level and `vendor/`-style directory names. Train data is for
  finding and designing signals. The holdout counts below are prevalence only. They must not be
  used to tune triggers.
- **Citations.** Each train row names `org/repo@sha` (12-character prefix; the full sha is in the
  JSON). Each cell cites paths inside that checkout, so a cell's `path:line` reads as
  `org/repo@sha:path:line`. A cell reading "none found" means the script found no file for that
  surface.
- **Sizes** are the bytes of the tracked files (`git ls-files`) as checked out. Untracked output
  left in the shared cache, such as a scan's `.promptci/`, is ignored. The benchmark
  clones use `core.autocrlf=true` (text files have CRLF line endings, so they are a few percent
  larger than on GitHub) and `core.symlinks=false` (a symlink is a small file holding its target
  path). MiB/KiB are binary units.

### What counts as each surface

- **Toolchain pins:** `.nvmrc`, `.node-version`, `.python-version`, `.go-version`, `rust-toolchain`
  and `rust-toolchain.toml` (`channel`), `.tool-versions`, `mise.toml` (presence only), go.mod
  `go` and `toolchain` directives, pyproject `requires-python` and Poetry `python`, Cargo
  `rust-version`, and package.json `packageManager` and `engines.node`. All of these are counted
  at any depth. The JSON tells root files from nested ones.
- **CI:** `.github/workflows/*.yml|yaml`, read line by line (no YAML library). For each job the
  script records test steps, `services:` (names and images), `container:` (image), docker
  compose use, reusable-workflow calls, and toolchain versions in setup actions
  (`node-version`, `python-version`, `go-version`, `*-version-file`, `toolchain`,
  `dtolnay/rust-toolchain@…`). A test step is a `run:` line that runs a test tool (pytest, tox,
  nox, cargo test/nextest, go test, vitest, jest, …), a task whose name contains `test`
  (`pnpm test:unit`, `make test`, `turbo run test`), or a `scripts/*test*` or `*tox*` script. A
  bake `targets: test` line also counts. Compose use means `docker compose`, `docker-compose`
  with a subcommand, a `uses:` naming compose, or a reference to a compose file. The script also
  checks whether GitLab, CircleCI, Azure, Travis, Jenkins, Buildkite, Woodpecker, Drone or Cloud
  Build configs exist.
- **Agent settings** (repo root only; nested copies are counted separately as
  `nestedAgentDirFiles`): every file under `.claude/`, `.codex/`, `.gemini/`, `.cursor/`,
  `.windsurf/`, plus `.github/copilot-*`, `.github/workflows/copilot-setup-steps.yml`,
  `.github/{instructions,prompts,agents,chatmodes}/`, `.mcp.json` and `.vscode/mcp.json`. The
  script parses these for rules:
  - `.claude/settings*.json`: `permissions.allow`/`deny`/`ask`, `defaultMode`, hooks, enabled
    MCP servers.
  - `.gemini/settings.json`: `tools.allowed`/`exclude`/`core` and the v1 `allowedTools`,
    `excludeTools` and `coreTools`.
  - `.codex/config.toml`: `approval_policy`, `sandbox_mode`, `[mcp_servers.*]`.
  - `.codex/rules/*.rules`: `prefix_rule` decisions.
  - `.cursor/cli.json`: `permissions`.
  - MCP files: server names.
- **Ignore files:** `.gitignore` (root and nested), `.aiignore`, `.aiexclude`, `.geminiignore`,
  `.cursorignore`, `.cursorindexingignore`, `.codeiumignore`, `.claudeignore`, `.copilotignore`,
  at any depth. The script records pattern and negation counts.
- **Generated/vendored markers:**
  - `.gitattributes` `linguist-generated` and `linguist-vendored` rules, at any depth. They are
    evaluated the way git evaluates them: last match wins, deeper files after shallower ones,
    and a directory pattern does not cover its contents. The script reports the files and bytes
    each rule marks, and flags rules that match no file.
  - Generated-file headers in the first ten lines of source and text files: Go's
    `Code generated … DO NOT EDIT`, `@generated`, "do not edit/modify" near "generat…", and
    "auto-generated" / "this file is generated". The last kind is the noisiest.
  - Directories named `vendor`, `vendored`, `_vendor`, `third_party`, `third-party` or
    `thirdparty` (outermost only).
  - Snapshot files (`*.snap`, `__snapshots__/`).
  - Lockfiles.
  - Files over 1 MiB.
- **Directory sizes:** files and bytes for the whole checkout, for root-level files, and for each
  top-level directory (all in the JSON; the table shows the three largest). Submodules are listed
  apart (`dirSizes.submodules`): the shallow clones don't check them out, so their contents are
  not counted. Four train repos and one holdout repo have submodules; deno has five.

## Which surfaces PromptCI already parses

As of this branch (`packages/core/src`, read 2026-12-11).

| Surface | Parsed today | Not parsed |
|---|---|---|
| Toolchain pins | package.json `engines.node` (`manifest-consistency.ts`) and `packageManager` (`command-validity.ts`, `package-manager-hits.ts`); pyproject `requires-python` and Poetry `python` (`manifest-versions.ts`); root Cargo.toml `rust-version` (`frameworks/rust.ts`); go.mod presence (`frameworks/go.ts`) | `.nvmrc`, `.node-version`, `.python-version`, `.go-version`, `rust-toolchain*`, go.mod `go`/`toolchain` directives, `.tool-versions`, mise |
| CI workflows | `run:` steps, `working-directory`, local reusable-workflow callers (`ci-alignment.ts`); action SHA pinning (`action-pinning.ts`) | `services:`, `container:`, docker compose use, setup-action versions |
| Agent settings | `.claude/settings.json` `defaultMode` and allow-all `Bash`; `.codex/config.toml` `approval_policy` + `sandbox_mode` (`agent-permissions.ts`); `.claude/settings*.json` hooks (`hooks-settings-detector.ts`); MCP servers in `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.gemini/settings.json`, `.codex/config.toml` (`mcp-config-detector.ts`, `mcp-unpinned.ts`); Copilot, Cursor and Windsurf rule files | deny/ask rule lists, Gemini tool allow/exclude lists, `.cursor/cli.json` permissions, Codex `.rules`, `enabledPlugins`/`extraKnownMarketplaces` |
| Ignore files | `.gitignore`, nested, for expected-absent paths (`gitignore.ts`) and for unignored build directories (`security-pack.ts`); `.cursorignore` for those directories (`security-pack.ts`) | `.aiignore`, `.aiexclude`, `.geminiignore`, `.cursorindexingignore`, `.codeiumignore`, `.claudeignore` |
| Generated/vendored markers | None. `.gitattributes` is only neutralised for PromptCI's own git calls (`git-history.ts`). "Do not edit" headers are read in instruction files only (`do-not-edit-header.ts`). `repo-map.ts` skips dependency and cache directories (`node_modules`, `.venv`, …) | `linguist-generated`/`linguist-vendored`, generated headers in source files, `vendor/` trees, snapshots |
| Directory sizes | None. `context-bloat.ts` and the token estimates measure instruction files, not the tree | all |

## Prevalence and matrices

### Train repos: repo by surface

| Repo | Toolchain pins | CI workflows | Agent settings | Ignore files | Generated / vendored | Size |
|---|---|---|---|---|---|---|
| audit/biome `biomejs/biome@025a9d7182be` | rust-toolchain `1.100.1` `rust-toolchain.toml:5`; packageManager `pnpm@12.23.0` `package.json:16` (+1 files); engines-node `>=22.13` `package.json:19` (+15 files) | 28 workflows, 81 jobs, 6 test jobs (e.g. `.github/workflows/css_baseline_data.yml:73`); container: `rust:1.98.0-bullseye@sha256:4730e387a220a08a365c77da3096544dde214f9d796c16284d4be45438cad4a9` `.github/workflows/beta.yml:130`, `rust:1.98.0-bullseye@sha256:4730e387a220a08a365c77da3096544dde214f9d796c16284d4be45438cad4a9` `.github/workflows/preview.yml:131` +1 | none found | `.gitignore` 32 patterns, 7 `!`; +17 nested .gitignore | linguist-generated `**/generated/*` `.gitattributes:3`: 67 files, 10.9 MiB; linguist-generated `/packages/@biomejs/biome/configuration_schema.json` `.gitattributes:134`: 1 files, 1.0 MiB; linguist-generated `/crates/biome_module_graph/benches/next_font_google.d.ts` `.gitattributes:129`: 1 files, 705 KiB; +107 marked trees; 12 linguist rule(s) match no file; headers: 60 files, 2.1 MiB (top `crates/biome_module_graph/benches`); vendored `crates/biome_module_graph/benches/fixtures/effect_arktype/vendor/`: 5 files, 731 KiB; vendored `crates/biome_module_graph/benches/fixtures/drizzle_typebox/vendor/`: 5 files, 305 KiB; 13026 snapshot files, 110.5 MiB; largest `crates/biome_js_parser/tests/js_test_suite/ok/many_empty_strings.js.snap` 24.6 MiB | 38970 files, 179.8 MiB; largest `crates/` 173.4 MiB, `packages/` 4.0 MiB, `xtask/` 1.4 MiB |
| audit/compose `docker/compose@f45c4590a355` | go-version `1.27.5` `.go-version:1`; go-mod-go `1.26.11` `go.mod:3` (+1 files) | 11 workflows, 26 jobs, 1 test jobs (e.g. `.github/workflows/ci.yml:169`) | none found | `.gitignore` 6 patterns | headers: 6 files, 240 KiB (top `pkg/mocks`) | 1085 files, 4.4 MiB; largest `pkg/` 1.9 MiB, `internal/` 1.5 MiB, `cmd/` 509 KiB |
| audit/elysia `elysiajs/elysia@e212071ad419` | none found | 2 workflows, 2 jobs, 2 test jobs (e.g. `.github/workflows/ci.yml:28`) | none found | `.gitignore` 21 patterns; +2 nested .gitignore | largest `test/kyuukurarin.mp4` 38.5 MiB | 296 files, 42.6 MiB; largest `test/` 41.5 MiB, `src/` 720 KiB, `example/` 134 KiB |
| audit/gemini-cli `google-gemini/gemini-cli@47337ee168e8` | nvmrc `20` `.nvmrc:1`; engines-node `>=20.0.0` `package.json:5` (+6 files) | 47 workflows, 80 jobs, 15 test jobs (e.g. `.github/workflows/chained_e2e.yml:176`); container: `ghcr.io/google-gemini/gemini-cli-swe-agent-eval@sha256:cd5edc4afd2245c1f575e791c0859b3c084a86bb3bd9a6762296da5162b35a8f` `.github/workflows/eval.yml:21` | `.gemini/settings.json`; gemini 46 files (`.gemini/commands/code-guide.toml`) | `.geminiignore` 2 patterns; `.gitignore` 38 patterns, 5 `!`; +7 nested .gitignore | vendored `packages/core/vendor/`: 5 files, 20.2 MiB; vendored `third_party/`: 4 files, 6 KiB; 221 snapshot files, 2.0 MiB; largest `memory-tests/large-chat-session.json` 53.8 MiB | 3079 files, 105.9 MiB; largest `memory-tests/` 53.8 MiB, `packages/` 44.4 MiB, `docs/` 4.3 MiB |
| audit/graphify `Graphify-Labs/graphify@b2d70c5cfb1c` | requires-python `>=3.11.5,<3.15` `pyproject.toml:13` | 5 workflows, 9 jobs, 2 test jobs (e.g. `.github/workflows/ci.yml:81`) | none found | `.gitignore` 40 patterns, 7 `!` | linguist-vendored `worked/**/*.html` `.gitattributes:4`: 1 files, 1.8 MiB; 1 linguist rule(s) match no file; headers: 2 files, 85 KiB (top `graphify`); largest `docs/discord-banner.png` 6.3 MiB | 1420 files, 32.9 MiB; largest `docs/` 9.8 MiB, `tests/` 7.9 MiB, `graphify/` 7.1 MiB |
| audit/headscale `juanfont/headscale@86fed2d94b08` | go-mod-go `1.27.4` `go.mod:3` | 27 workflows, 52 jobs, 7 test jobs (e.g. `.github/workflows/build.yml:97`) | `.mcp.json` (MCP 5); mcp 1 file (`.mcp.json`) | `.gitignore` 41 patterns, 3 `!`; +1 nested .gitignore | linguist-generated `hscontrol/policy/v2/testdata/*_results/**` `.gitattributes:2`: 1126 files, 414.0 MiB; linguist-generated `hscontrol/servertest/testdata/steps/**` `.gitattributes:3`: 33 files, 22.5 MiB; linguist-generated `hscontrol/config/testdata/compat/*.golden.json` `.gitattributes:5`: 55 files, 167 KiB; +11 marked trees; headers: 7 files, 1.3 MiB (top `gen/client/headscale/v0`); largest `hscontrol/servertest/testdata/steps/owner-routes.hujson` 3.1 MiB | 2304 files, 450.6 MiB; largest `hscontrol/` 444.3 MiB, `integration/` 1.3 MiB, `gen/` 1.2 MiB |
| audit/ruff `astral-sh/ruff@45661135bba3` | requires-python `>=3.7` `pyproject.toml:15` (+32 files); rust-toolchain `1.100.0` `rust-toolchain.toml:2`; cargo-rust-version `1.98` `Cargo.toml:8` | 30 workflows, 118 jobs, 5 test jobs (e.g. `.github/workflows/ci.yaml:467`) | `.claude/settings.json` (hooks 1); claude 3 files (`.claude/hooks/session-start-web.sh`) | `.gitignore` 106 patterns, 4 `!`; +8 nested .gitignore | linguist-generated `crates/ruff_python_ast/src/generated.rs` `.gitattributes:27`: 1 files, 339 KiB; linguist-generated `rules.md` `crates/ty/docs/.gitattributes:1`: 1 files, 286 KiB; linguist-generated `ty.schema.json` `.gitattributes:26`: 1 files, 272 KiB; +5 marked trees; 1 linguist rule(s) match no file; headers: 42 files, 441 KiB (top `crates/ty/docs`); vendored `crates/ty_vendored/vendor/`: 758 files, 5.3 MiB; vendored `crates/ruff_db/src/vendored/`: 1 files, 6 KiB; 2386 snapshot files, 12.7 MiB; largest `scripts/ty_benchmark/snapshots/homeassistant_Pyright.txt` 5.3 MiB | 9509 files, 93.1 MiB; largest `crates/` 65.2 MiB, `scripts/` 23.6 MiB, `playground/` 1.1 MiB |
| audit/sqlfluff `sqlfluff/sqlfluff@6e1f56ea0fd2` | requires-python `>=3.10` `pyproject.toml:11` (+4 files); rust-toolchain `1.96` `sqlfluffrs/rust-toolchain.toml:2`; cargo-rust-version `1.96` `sqlfluffrs/Cargo.toml:32`; engines-node `>=24` `docsv/package.json:20` | 17 workflows, 43 jobs, 10 test jobs (e.g. `.github/workflows/ci-test-dbt.yml:80`); services: postgres `.github/workflows/ci-test-dbt.yml:44` | claude 1 file (`.claude/skills/grammar-review`); copilot 1 file (`.github/agents/triage.agent.md`) | `.gitignore` 52 patterns; +7 nested .gitignore | 1 linguist rule(s) match no file; headers: 2689 files, 14.6 MiB (top `test/fixtures/dialects/snowflake`) | 6887 files, 28.0 MiB; largest `test/` 18.6 MiB, `src/` 5.2 MiB, `sqlfluffrs/` 1.4 MiB |
| audit/strix `usestrix/strix@3ff18754375a` | requires-python `>=3.12` `pyproject.toml:7`; go-mod-go `1.24.0` `strix/interface/tui/go.mod:3` | 4 workflows, 10 jobs, 2 test jobs (e.g. `.github/workflows/ci.yml:47`) | none found | `.gitignore` 76 patterns | largest `.github/screenshot.png` 1.6 MiB | 571 files, 10.1 MiB; largest `strix/` 4.5 MiB, `docs/` 1.8 MiB, `.github/` 1.7 MiB |
| audit/svelte `sveltejs/svelte@a096d546d72f` | packageManager `pnpm@10.33.4+sha512.1c67b3b359b2d408119ba1ed289f34b8fc3c6873412bec6fd264fbdc824…` `package.json:8`; engines-node `>=18` `packages/svelte/package.json:9` | 4 workflows, 8 jobs, 2 test jobs (e.g. `.github/workflows/ci.yml:43`) | none found | `.gitignore` 15 patterns; +4 nested .gitignore | headers: 21 files, 244 KiB (top `packages/svelte/src/compiler`) | 10426 files, 8.4 MiB; largest `packages/` 7.4 MiB, `documentation/` 455 KiB, `assets/` 200 KiB |
| heldout/airflow `apache/airflow@2b155088f3c0` | requires-python `>=3.11,!=3.15.*` `pyproject.toml:35` (+129 files); go-mod-go `1.25.0` `go-sdk/go.mod:3` (+1 files); packageManager `pnpm@10.28.1` `ts-sdk/package.json:4` (+7 files); engines-node `>=22` `ts-sdk/package.json:70` (+5 files) | 68 workflows, 254 jobs, 11 test jobs (e.g. `.github/workflows/basic-tests.yml:139`) | claude 10 files (`.claude/skills/aip-user-stories`); copilot 1 file (`.github/instructions/code-review.instructions.md`) | `.gitignore` 188 patterns, 16 `!`; +175 nested .gitignore | headers: 33 files, 1.2 MiB (top `airflow-core/src/airflow/ui/openapi-gen/requests`); vendored `providers/google/src/airflow/providers/google/_vendor/`: 2 files, 4 KiB; vendored `airflow-core/src/airflow/_vendor/`: 3 files, 2 KiB; largest `uv.lock` 3.2 MiB | 15957 files, 212.1 MiB; largest `airflow-core/` 87.7 MiB, `providers/` 69.8 MiB, `dev/` 13.9 MiB |
| heldout/n8n `n8n-io/n8n@80410074f1b9` | python-version `3.13` `packages/@n8n/task-runner-python/.python-version:1`; requires-python `>=3.13` `packages/@n8n/task-runner-python/pyproject.toml:6` (+1 files); packageManager `pnpm@12.4.2` `package.json:9` (+1 files); engines-node `>=26.0.0` `package.json:6` (+4 files) | 120 workflows, 289 jobs, 22 test jobs (e.g. `.github/workflows/ci-pull-requests.yml:145`); compose: `.github/workflows/test-release-smoke.yml:354`, `.github/workflows/test-release-smoke.yml:668` +1 | `.claude/settings.json` (allow 12, hooks 1); claude 42 files (`.claude/README.md`) | `.gitignore` 99 patterns, 5 `!`; +37 nested .gitignore | linguist-generated `docs/generated/**/*` `.gitattributes:3`: 420 files, 1.9 MiB; linguist-generated `packages/nodes-base/nodes/N8n/v2/generated/**` `.gitattributes:4`: 33 files, 55 KiB; headers: 72 files, 905 KiB (top `packages/frontend/@n8n/design-system/src/components/N8nIconPicker`); vendored `packages/nodes-base/nodes/QuickBooks/__schema__/v1.0.0/vendor/`: 1 files, 3 KiB; 207 snapshot files, 2.6 MiB; largest `packages/@n8n/workflow-sdk/test-fixtures/real-workflows/public_published_templates.zip` 10.9 MiB | 38527 files, 266.2 MiB; largest `packages/` 251.6 MiB, `.github/` 4.1 MiB, `docs/` 2.0 MiB |
| heldout/pydantic-ai `pydantic/pydantic-ai@baef6a404b5c` | nvmrc `24.22.1` `src/pydantic_ai_pax/web-ui/.nvmrc:1`; requires-python `>=3.11` `pyproject.toml:48` (+8 files); engines-node `>=20` `tests/ui_roundtrip/package.json:8` | 46 workflows, 223 jobs, 21 test jobs (e.g. `.github/workflows/benchmark.yml:32`); services: mongodb `.github/workflows/ci.yml:2390`, postgres `.github/workflows/ci.yml:2429`, redis `.github/workflows/ci.yml:2467` +5 | `.claude/settings.json` (allow 21); claude 26 files (`.claude/settings.json`); gemini 1 file (`.gemini/config.yaml`) | `.gitignore` 123 patterns, 71 `!`; +1 nested .gitignore | linguist-generated `.github/workflows/*.lock.yml` `.gitattributes:1`: 9 files, 1.9 MiB; linguist-generated `src/pydantic_ai_pax/pydantic_ai_pax/builtin_plugins/web/static/**` `.gitattributes:3`: 3 files, 589 KiB; linguist-generated `scripts/durable_exec_contract.json` `.gitattributes:6`: 1 files, 366 KiB; +3 marked trees; headers: 5 files, 347 KiB (top `src/pydantic_ai_harness/gh-aw`); largest `tests/models/cassettes/test_openai_responses/test_openai_responses_image_generation_stream.yaml` 14.3 MiB | 7597 files, 409.9 MiB; largest `tests/` 362.9 MiB, `src/` 15.4 MiB, `pydantic_ai_slim/` 12.7 MiB |
| heldout/temporal `temporalio/temporal@39179ac18a66` | go-mod-go `1.27.4` `go.mod:3` (+3 files); mise `(present)` `mise.toml:1` | 24 workflows, 58 jobs, 9 test jobs (e.g. `.github/workflows/linters.yml:141`); compose: `.github/workflows/features-integration.yml:56`, `.github/workflows/run-single-test.yml:141` +2 | claude 1 file (`.claude/skills/review/SKILL.md`); cursor 1 file (`.cursor/rules/review.mdc`); copilot 1 file (`.github/copilot-instructions.md`) | `.gitignore` 33 patterns, 1 `!`; +2 nested .gitignore | headers: 362 files, 7.5 MiB (top `api/historyservice/v1`) | 4464 files, 47.2 MiB; largest `service/` 17.9 MiB, `common/` 9.9 MiB, `tests/` 6.8 MiB |
| heldout/tldraw `tldraw/tldraw@e51ff9807f92` | packageManager `pnpm@12.16.1` `package.json:88`; engines-node `>=22.12.0` `package.json:86` (+25 files) | 34 workflows, 50 jobs, 1 test jobs (e.g. `.github/workflows/checks.yml:120`) | `.claude/settings.json` (allow 7, hooks 2); claude 3 files (`.claude/launch.json`); cursor 1 file (`.cursor/skills`) | `.gitignore` 96 patterns, 1 `!`; +33 nested .gitignore | headers: 31 files, 719 KiB (top `packages/tldraw`); 10 snapshot files, 74 KiB; largest `internal/i18n/translation-state.json` 9.5 MiB | 5875 files, 83.0 MiB; largest `apps/` 51.4 MiB, `packages/` 12.4 MiB, `internal/` 11.8 MiB |
| heldout/uv `astral-sh/uv@d228b2288777` | python-version `3.12.3` `scripts/benchmark/.python-version:1` (+2 files); requires-python `>=3.8` `pyproject.toml:14` (+91 files); poetry-python `^3.10` `test/packages/poetry_editable/pyproject.toml:8`; rust-toolchain `1.100.0` `rust-toolchain.toml:2` (+2 files); cargo-rust-version `1.98.0` `Cargo.toml:12` | 48 workflows, 240 jobs, 18 test jobs (e.g. `.github/workflows/plan.yml:155`); container: `alpine:latest@sha256:28bd5fe8b56d1bd048e5babf5b10710ebe0bae67db86916198a6eec434943f8b` `.github/workflows/test-smoke.yml:80`, `${{ matrix.image }}` `.github/workflows/test-system.yml:20` +9 | codex 2 files (`.codex/skills/load-github-action-thread/SKILL.md`) | `.gitignore` 35 patterns, 4 `!`; +20 nested .gitignore | linguist-generated `uv.schema.json` `.gitattributes:4`: 1 files, 149 KiB; headers: 81 files, 493 KiB (top `crates/uv/tests/lock_scenarios`); vendored `crates/uv-extract/src/vendor/`: 3 files, 23 KiB; 85 snapshot files, 11.1 MiB; largest `crates/uv-python-managed/download-metadata.json` 3.8 MiB | 1910 files, 41.1 MiB; largest `crates/` 36.5 MiB, `docs/` 780 KiB, `test/` 693 KiB |
| fresh/ai `vercel/ai@2bb952675fb7` | packageManager `pnpm@12.14.0` `package.json:77`; engines-node `^22.13.0 \|\| ^24.0.0 \|\| ^26.0.0` `package.json:63` (+91 files) | 12 workflows, 13 jobs, 1 test jobs (e.g. `.github/workflows/ci.yml:51`) | `.claude/settings.json` (hooks 1); claude 2 files (`.claude/settings.json`); codex 2 files (`.codex/environments/environment.toml`); cursor 1 file (`.cursor/hooks.json`) | `.gitignore` 29 patterns; +29 nested .gitignore | headers: 2 files, 1 KiB (top `.changeset`); 44 snapshot files, 2.7 MiB; largest `packages/google/src/interactions/__fixtures__/image-output.json` 5.9 MiB | 10566 files, 97.1 MiB; largest `packages/` 68.8 MiB, `examples/` 12.6 MiB, `content/` 6.0 MiB |
| fresh/anthropic-sdk-python `anthropics/anthropic-sdk-python@aa42e66e3bee` | python-version `3.10` `.python-version:1`; requires-python `>= 3.10` `pyproject.toml:22` | 4 workflows, 9 jobs, 1 test jobs (e.g. `.github/workflows/ci.yml:91`) | none found | `.gitignore` 10 patterns; +1 nested .gitignore | vendored `src/anthropic/_vendor/`: 6 files, 14 KiB | 4005 files, 17.0 MiB; largest `src/` 9.2 MiB, `tests/` 5.9 MiB, `scripts/` 534 KiB |
| fresh/deno `denoland/deno@e931a3e8eca0` | rust-toolchain `1.95.0` `rust-toolchain.toml:2`; engines-node `>=11.0.0` `tests/bench/testdata/npm/hono/package.json:166` (+2 files) | 11 workflows, 51 jobs, 17 test jobs (e.g. `.github/workflows/ci.generated.yml:616`) | claude 6 files (`.claude/skills/fmt/SKILL.md`); copilot 1 file (`.github/copilot-instructions.md`) | `.gitignore` 33 patterns; +8 nested .gitignore | linguist-vendored `/cli/tsc/00_typescript.js` `.gitattributes:13`: 1 files, 8.7 MiB; 1 linguist rule(s) match no file; headers: 5 files, 214 KiB (top `cli/tsc/dts/node`); vendored `tests/specs/vendor/`: 3 files, 1 KiB; vendored `tests/specs/workspaces/vendor/`: 5 files, 1 KiB; 8 snapshot files, 187 KiB; largest `tests/registry/npm/@types/node/registry.json` 10.0 MiB | 14970 files, 88.9 MiB; largest `tests/` 43.6 MiB, `cli/` 23.2 MiB, `ext/` 10.3 MiB |
| fresh/langgraph `langchain-ai/langgraph@2415150f2b93` | requires-python `>=3.11` `libs/checkpoint-conformance/pyproject.toml:10` (+19 files); packageManager `yarn@1.22.22` `libs/cli/js-examples/package.json:5` (+1 files) | 17 workflows, 33 jobs, 6 test jobs (e.g. `.github/workflows/_integration_test.yml:67`); compose: `.github/workflows/_sdk_integration_test.yml:46` | root: none; nested only: `libs/prebuilt/.claude` | `.gitignore` 77 patterns; +5 nested .gitignore | headers: 1 files, 57 KiB (top `.github`); 4 snapshot files, 91 KiB | 714 files, 14.2 MiB; largest `libs/` 12.0 MiB, `examples/` 1.9 MiB, `.github/` 191 KiB |
| fresh/zed `zed-industries/zed@9d8742092a52` | python-version `3.13` `script/update_top_ranking_issues/.python-version:1`; requires-python `>=3.13` `script/update_top_ranking_issues/pyproject.toml:5` (+1 files); rust-toolchain `1.100.0` `rust-toolchain.toml:2` (+1 files) | 47 workflows, 143 jobs, 12 test jobs (e.g. `.github/workflows/deploy_collab.yml:78`); services: postgres `.github/workflows/deploy_collab.yml:80`, postgres `.github/workflows/release.yml:116`, postgres `.github/workflows/release_nightly.yml:91` +1 | none found | `.gitignore` 51 patterns; +7 nested .gitignore | headers: 2 files, 40 KiB (top `crates/collab/migrations`); vendored `crates/livekit_api/vendored/`: 10 files, 39 KiB; largest `crates/project_panel/benches/linux_repo_snapshot.txt` 3.9 MiB | 4017 files, 80.4 MiB; largest `crates/` 73.1 MiB, `assets/` 3.3 MiB, `docs/` 1.5 MiB |
| fresh2/browser-use `browser-use/browser-use@8e6a1c11b8f8` | python-version `3.12` `.python-version:1`; requires-python `>=3.11,<4.0` `pyproject.toml:8` | 8 workflows, 17 jobs, 3 test jobs (e.g. `.github/workflows/publish.yml:125`) | none found | `.gitignore` 61 patterns, 3 `!` | none found | 148 files, 3.0 MiB; largest `tests/` 914 KiB, `browser_use/` 816 KiB, `static/` 657 KiB |
| fresh2/cline `cline/cline@271201e0432e` | nvmrc `22` `.nvmrc:1`; packageManager `bun@1.4.2` `package.json:92`; engines-node `>=22` `package.json:54` (+11 files); tool-versions `bun 1.4.2` `.tool-versions:2` | 17 workflows, 43 jobs, 15 test jobs (e.g. `.github/workflows/cli-publish.yml:151`) | `.claude/settings.json` (hooks 1); claude 11 files (`.claude/commands/hotfix-release.md`); codex 1 file (`.codex/environments/environment.toml`); copilot 1 file (`.github/copilot-instructions.md`) | `.gitignore` 67 patterns, 1 `!`; +8 nested .gitignore | headers: 19 files, 5.5 MiB (top `sdk/packages/llms/src/catalog`); largest `assets/docs/demo.gif` 18.2 MiB | 4558 files, 91.4 MiB; largest `apps/` 27.5 MiB, `docs/` 26.1 MiB, `assets/` 18.3 MiB |
| fresh2/continue `continuedev/continue@5522c6f44ca0` | nvmrc `v20.20.1` `.nvmrc:1`; node-version `20.20.1` `.node-version:1`; poetry-python `^3.8` `packages/continue-sdk/python/api/pyproject.toml:13`; engines-node `>=20.20.1` `core/package.json:130` (+3 files) | 31 workflows, 63 jobs, 9 test jobs (e.g. `.github/workflows/cli-pr-checks.yml:106`) | claude 1 file (`.claude/skills/docs-style/SKILL.md`) | `.gitignore` 114 patterns, 1 `!`; +13 nested .gitignore | headers: 2 files, 17 KiB (top `core/util`); vendored `core/vendor/`: 57 files, 1.5 MiB; largest `docs/images/plan-mode-compressed.gif` 25.1 MiB | 3058 files, 271.0 MiB; largest `docs/` 214.5 MiB, `extensions/` 36.8 MiB, `core/` 6.7 MiB |
| fresh2/fastmcp `jlowin/fastmcp@fc89ea326a32` | python-version `3.12` `.python-version:1`; requires-python `>=3.11` `pyproject.toml:6` (+9 files); engines-node `>=22.22` `ts/package.json:49` | 39 workflows, 69 jobs, 12 test jobs (e.g. `.github/workflows/agentic-checks.yml:37`) | claude 1 file (`.claude/skills`) | `.gitignore` 59 patterns; +1 nested .gitignore | headers: 4 files, 29 KiB (top `examples/apps/inventory`); largest `docs/apps/images/generative-ui.mp4` 2.2 MiB | 2713 files, 64.6 MiB; largest `docs/` 46.0 MiB, `tests/` 7.4 MiB, `fastmcp_slim/` 3.5 MiB |
| fresh2/sentry-python `getsentry/sentry-python@9df98db50269` | python-version `3.14` `.python-version:1` | 24 workflows, 44 jobs, 17 test jobs (e.g. `.github/workflows/test-integrations-agents.yml:41`); services: docker `.github/workflows/test-integrations-cloud.yml:23`, postgres `.github/workflows/test-integrations-dbs.yml:23`, mysql `.github/workflows/test-integrations-dbs.yml:36` +2; container: `${{ (matrix.python-version == '3.7') && format('python:{0}', matrix.python-version) \|\| null }}` `.github/workflows/test-integrations-agents.yml:25`, `${{ (matrix.python-version == '3.7') && format('python:{0}', matrix.python-version) \|\| null }}` `.github/workflows/test-integrations-ai-workflow.yml:25` +14 | none found | `.gitignore` 39 patterns; +19 nested .gitignore | linguist-generated `*.jsonl` `.gitattributes:1`: 2 files, 5.9 MiB; linguist-generated `tox.ini` `.gitattributes:3`: 1 files, 926 KiB; linguist-generated `uv.lock` `.gitattributes:2`: 1 files, 738 KiB; headers: 18 files, 56 KiB (top `.github/workflows`); largest `scripts/populate_tox/package_dependencies.jsonl` 5.5 MiB | 627 files, 13.2 MiB; largest `scripts/` 6.0 MiB, `tests/` 3.4 MiB, `sentry_sdk/` 1.7 MiB |

### Holdout repos: presence and sizes only

| Repo | Pin files | Workflows / jobs / test jobs / jobs with services, container, compose | Agent settings files (deny+ask rules) | Agent ignore files | Generated: marked files, header files, vendor dirs, snapshots | Files, size |
|---|---|---|---|---|---|---|
| fresh3/excalidraw `02fbf77ded17` | packageManager 2, engines-node 4 | 12 / 14 / 3 / 0, 0, 0 | 1 (0) | none | 0, 2, 0, 18 | 1455, 56.6 MiB |
| fresh3/mastra `cf5c44e14e7f` | nvmrc 8, node-version 1, packageManager 30, engines-node 224 | 37 / 98 / 36 / 2, 0, 1 | 162 (0) | none | 0, 1921, 2, 64 | 28368, 326.4 MiB |
| fresh3/openai-agents-python `fde9e0b2adc6` | requires-python 2 | 10 / 30 / 10 / 0, 0, 0 | 0 (0) | none | 0, 0, 0, 0 | 1729, 27.1 MiB |
| fresh3/playwright `010c0b193132` | engines-node 12 | 28 / 58 / 5 / 0, 1, 0 | 23 (0) | none | 0, 4, 5, 0 | 3178, 67.3 MiB |
| fresh3/posthog `91bf421c3992` | nvmrc 1, node-version 2, requires-python 8, rust-toolchain 1, cargo-rust-version 2, go-mod-go 6, packageManager 5, engines-node 14 | 162 / 449 / 61 / 1, 4, 20 | 42 (0) | .cursorignore | 2423, 2119, 4, 1851 | 79232, 917.9 MiB |
| fresh3/prefect `ecfab591d70a` | nvmrc 4, requires-python 21, engines-node 1 | 48 / 92 / 24 / 8, 0, 0 | 9 (0) | none | 0, 26, 1, 1 | 5568, 86.9 MiB |
| fresh4/awesome-go `b6f2ae9dec32` | go-mod-go 1, go-mod-toolchain 1 | 7 / 11 / 2 / 0, 7, 0 | 1 (0) | none | 7, 0, 0, 0 | 114, 2.6 MiB |
| fresh4/codex `76aa023196a9` | nvmrc 1, requires-python 5, rust-toolchain 2, packageManager 4, engines-node 4 | 28 / 107 / 11 / 0, 0, 0 | 0 (0) | none | 1204, 848, 3, 1939 | 11156, 116.6 MiB |
| fresh4/comfyui `35415aed11de` | requires-python 1 | 29 / 36 / 2 / 0, 0, 0 | 0 (0) | none | 1, 1, 0, 0 | 1392, 50.5 MiB |
| fresh4/deepseek-harness `741a7ae1a55f` | requires-python 2, packageManager 2, engines-node 7 | 41 / 115 / 11 / 0, 0, 0 | 1 (0) | none | 71, 31, 1, 17 | 26051, 186.9 MiB |
| fresh4/ecc `4adeee6732a1` | requires-python 3, rust-toolchain 1, packageManager 1, engines-node 2, tool-versions 1 | 15 / 32 / 5 / 0, 0, 0 | 102 (0) | none | 0, 1, 0, 0 | 4951, 62.6 MiB |
| fresh4/flutter `95acbc6ae427` | none | 26 / 29 / 0 / 0, 0, 0 | 3 (0) | none | 0, 14, 7, 0 | 16324, 160.9 MiB |
| fresh4/impeccable `bc91dceb9443` | rust-toolchain 1, engines-node 1 | 6 / 31 / 13 / 0, 0, 0 | 205 (0) | none | 3063, 9, 2, 0 | 5258, 96.7 MiB |
| fresh4/kubernetes `b63bb470f728` | go-version 3, go-mod-go 41 | 0 / 0 / 0 / 0, 0, 0 | 0 (0) | none | 1496, 351, 7, 0 | 32119, 276.1 MiB |
| fresh4/ollama `7b7327838a2f` | go-mod-go 1 | 9 / 31 / 5 / 0, 1, 0 | 0 (0) | none | 4, 20, 0, 0 | 1935, 51.5 MiB |
| fresh4/rea `b00c9fc8913a` | nvmrc 1, packageManager 1, engines-node 1 | 38 / 92 / 15 / 0, 1, 0 | 0 (0) | none | 0, 2, 1, 0 | 10586, 139.0 MiB |
| fresh4/react `d1a08db8453d` | nvmrc 3, cargo-rust-version 1, packageManager 2, engines-node 16 | 26 / 74 / 11 / 0, 0, 0 | 9 (6) | none | 0, 1, 0, 19 | 7312, 40.1 MiB |
| fresh4/rust `cabd4e80002c` | rust-toolchain 6, cargo-rust-version 16 | 3 / 6 / 1 / 0, 0, 0 | 0 (0) | none | 0, 82, 4, 84 | 65307, 223.8 MiB |
| fresh4/spring-boot `1e2393bdd5d1` | none | 15 / 25 / 0 / 0, 0, 0 | 0 (0) | none | 0, 6, 0, 0 | 12011, 35.2 MiB |
| fresh4/spring-framework `c4ba29fd168e` | none | 14 / 19 / 0 / 0, 0, 0 | 0 (0) | none | 0, 6, 1, 0 | 11474, 55.2 MiB |
| fresh4/tensorflow `3c0eaed4a3ec` | none | 18 / 22 / 0 / 0, 1, 0 | 1 (0) | none | 0, 391, 1, 0 | 39125, 725.5 MiB |
| fresh4/ui-ux-pro-max-skill `95b29e8302d4` | engines-node 1 | 6 / 7 / 3 / 0, 0, 0 | 286 (0) | none | 0, 0, 1, 0 | 792, 22.8 MiB |
| fresh4/vllm `46d586a3fd4a` | requires-python 3, rust-toolchain 1 | 23 / 29 / 1 / 0, 0, 0 | 12 (0) | none | 11, 12, 5, 0 | 10491, 169.5 MiB |
| fresh4/voicestudio `ecd41591cbe2` | nvmrc 1, python-version 1, requires-python 3, packageManager 1 | 36 / 82 / 5 / 0, 1, 0 | 2 (0) | none | 50, 2, 1, 0 | 5191, 97.5 MiB |

### Prevalence: surface by set (k of n repos)

| Surface | Signal | audit (train) | heldout (train) | fresh (train) | fresh2 (train) | fresh3 (holdout) | fresh4 (holdout) |
|---|---|---|---|---|---|---|---|
| toolchain | Any pin file (.nvmrc, .node-version, .python-version, .go-version, rust-toolchain*, .tool-versions, mise) | 5/10 | 4/6 | 3/5 | 5/5 | 3/6 | 9/18 |
| toolchain | .nvmrc or .node-version | 1/10 | 1/6 | 0/5 | 2/5 | 3/6 | 4/18 |
| toolchain | .python-version | 0/10 | 2/6 | 2/5 | 3/5 | 0/6 | 1/18 |
| toolchain | pyproject requires-python | 4/10 | 4/6 | 3/5 | 2/5 | 3/6 | 6/18 |
| toolchain | rust-toolchain / rust-toolchain.toml | 3/10 | 1/6 | 2/5 | 0/5 | 1/6 | 5/18 |
| toolchain | .go-version | 1/10 | 0/6 | 0/5 | 0/5 | 0/6 | 1/18 |
| toolchain | go.mod `go` directive | 3/10 | 2/6 | 0/5 | 0/5 | 1/6 | 3/18 |
| toolchain | go.mod `toolchain` directive | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 1/18 |
| toolchain | package.json `packageManager` | 2/10 | 3/6 | 2/5 | 1/5 | 3/6 | 6/18 |
| toolchain | package.json `engines.node` | 4/10 | 4/6 | 2/5 | 3/5 | 5/6 | 7/18 |
| toolchain | .tool-versions | 0/10 | 0/6 | 0/5 | 1/5 | 0/6 | 1/18 |
| ci | GitHub Actions workflow | 10/10 | 6/6 | 5/5 | 5/5 | 6/6 | 17/18 |
| ci | CI job with a test step | 10/10 | 6/6 | 5/5 | 5/5 | 6/6 | 13/18 |
| ci | CI job with `services:` | 1/10 | 1/6 | 1/5 | 1/5 | 3/6 | 0/18 |
| ci | CI job with `container:` | 2/10 | 1/6 | 0/5 | 1/5 | 2/6 | 5/18 |
| ci | CI job using docker compose | 0/10 | 2/6 | 1/5 | 0/5 | 2/6 | 0/18 |
| ci | Test job needing services, container or compose (S4 input) | 1/10 | 3/6 | 2/5 | 1/5 | 3/6 | 1/18 |
| ci | CI pins a toolchain version (setup-* / rust-toolchain action) | 10/10 | 5/6 | 4/5 | 5/5 | 6/6 | 15/18 |
| ci | Non-GitHub CI config | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 1/18 |
| agentSettings | Any committed agent settings or config dir | 4/10 | 6/6 | 2/5 | 3/5 | 5/6 | 10/18 |
| agentSettings | .claude/settings.json | 1/10 | 3/6 | 1/5 | 1/5 | 3/6 | 2/18 |
| agentSettings | .claude/settings.local.json (committed) | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| agentSettings | Any deny or ask rule (S2 input) | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 1/18 |
| agentSettings | Any allow rule | 0/10 | 3/6 | 0/5 | 0/5 | 0/6 | 1/18 |
| agentSettings | Hooks in committed settings | 1/10 | 2/6 | 1/5 | 1/5 | 2/6 | 2/18 |
| agentSettings | .codex/ | 0/10 | 1/6 | 1/5 | 1/5 | 1/6 | 2/18 |
| agentSettings | .gemini/ | 1/10 | 1/6 | 0/5 | 0/5 | 0/6 | 4/18 |
| agentSettings | .cursor/ | 0/10 | 2/6 | 1/5 | 0/5 | 2/6 | 2/18 |
| agentSettings | .windsurf/ | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| agentSettings | .github/copilot-* and Copilot dirs | 1/10 | 2/6 | 1/5 | 1/5 | 3/6 | 4/18 |
| agentSettings | .mcp.json | 1/10 | 0/6 | 0/5 | 0/5 | 1/6 | 1/18 |
| ignoreFiles | Root .gitignore | 10/10 | 6/6 | 5/5 | 5/5 | 6/6 | 18/18 |
| ignoreFiles | Nested .gitignore | 7/10 | 6/6 | 5/5 | 4/5 | 5/6 | 14/18 |
| ignoreFiles | Any agent ignore file (.aiignore, .aiexclude, .geminiignore, .cursorignore, .cursorindexingignore, .codeiumignore, .claudeignore, .copilotignore) | 1/10 | 0/6 | 0/5 | 0/5 | 1/6 | 0/18 |
| ignoreFiles | .aiignore | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .aiexclude | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .geminiignore | 1/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .cursorignore | 0/10 | 0/6 | 0/5 | 0/5 | 1/6 | 0/18 |
| ignoreFiles | .cursorindexingignore | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .codeiumignore | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .claudeignore | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| ignoreFiles | .copilotignore | 0/10 | 0/6 | 0/5 | 0/5 | 0/6 | 0/18 |
| generated | .gitattributes `linguist-generated` | 4/10 | 3/6 | 0/5 | 1/5 | 1/6 | 9/18 |
| generated | .gitattributes `linguist-vendored` | 3/10 | 0/6 | 1/5 | 0/5 | 0/6 | 5/18 |
| generated | Generated-file header in some file | 7/10 | 6/6 | 4/5 | 4/5 | 5/6 | 16/18 |
| generated | Vendored directory by name (vendor/, third_party/, …) | 3/10 | 3/6 | 3/5 | 1/5 | 4/6 | 12/18 |
| generated | Snapshot files (*.snap, __snapshots__/) | 3/10 | 3/6 | 3/5 | 0/5 | 4/6 | 4/18 |
| generated | A file over 1 MiB | 7/10 | 5/6 | 3/5 | 4/5 | 6/6 | 15/18 |

## Surprises

1. **S2 has no trigger in the corpus.** None of the 50 repos commits a deny or ask rule, in any
   format: Claude Code, Gemini, Cursor CLI or Codex. None commits `.claude/settings.local.json`
   either. The only permission rules anywhere are allow lists, in three repos of the heldout set (a train set):
   - `n8n-io/n8n@80410074f1b9:.claude/settings.json`: 12 rules
   - `pydantic/pydantic-ai@baef6a404b5c:.claude/settings.json`: 21 rules
   - `tldraw/tldraw@e51ff9807f92:.claude/settings.json`: 7 rules

   As specified, S2 can't be designed from train data or measured on fresh3. It needs synthetic
   fixtures, or a wider search for real deny rules before it is filed.
2. **Agent-specific ignore files are almost absent.** Only
   `google-gemini/gemini-cli@47337ee168e8:.geminiignore` (2 patterns) exists in train, plus one
   `.cursorignore` in fresh3. There are no `.aiignore`, `.aiexclude`, `.codeiumignore` or
   `.claudeignore` files. In practice, S5's "documented ignore mechanism" means `.gitignore`.
   That leaves S5 open: a committed generated tree is by definition not gitignored, so the
   question becomes whether each harness's search honours `.gitignore` patterns for tracked files.
   #360 must settle that before S5 can trigger meaningfully.
3. **Generated markers cover very different shares of a repo.** In
   `juanfont/headscale@86fed2d94b08:.gitattributes:2`, `linguist-generated` marks
   `hscontrol/policy/v2/testdata/*_results/**`: 1,126 files and 414 MiB, 97% of the checkout's
   bytes. Biome marks 12% of its bytes, while its 13,026 `.snap` files (110.5 MiB, 61% of the
   checkout) are not marked at all. Ruff's snapshots (2,386 files, 14%) and uv's (85 files, 27%)
   are not marked either. Snapshots are the largest generated surface in Rust repos, and
   linguist markers miss them.
4. **Stale linguist rules are common where linguist is used.** 12 of biome's `.gitattributes`
   rules match no file (for example `biomejs/biome@025a9d7182be:.gitattributes:10`). So do one
   rule each in ruff (`.gitattributes:22`), sqlfluff (`:20`), graphify (`:5`) and deno (`:14`).
   This could be a cheap check of its own, outside S1 to S5.
5. **Some CI workflows are generated.**
   - `denoland/deno@e931a3e8eca0:.github/workflows/ci.generated.yml` holds 16 test jobs.
   - 17 of sentry-python's workflows carry a do-not-edit header.

   Instructions that point at CI as the source of truth may be pointing at generated output.
6. **Test steps hide behind wrappers.**
   - Compose runs its tests through a bake action input (`docker/compose@f45c4590a355:.github/workflows/ci.yml:169`, `targets: test`), not a `run:` step.
   - anthropic-sdk-python runs `./scripts/test`.
   - sentry-python runs `./scripts/runtox.sh`.

   A first pass that only matched test tools missed all three. S3 and S4 need the
   wrapper-script and action-input forms, or they will undercount.
7. **S1 has a built-in false-positive source.** `astral-sh/ruff@45661135bba3:rust-toolchain.toml:2`
   pins `1.100.0`, while `Cargo.toml:8` sets `rust-version = "1.98"`. uv has the same pair. One is
   the development toolchain and the other is the MSRV. They are not a conflict, so S1 must not
   compare them. Elsewhere:
   - continue pins Node twice, `.nvmrc` (`v20.20.1`) and `.node-version` (`20.20.1`); they agree
     except for the `v`.
   - pydantic-ai's only `.nvmrc` and n8n's only `.python-version` are nested
     (`src/pydantic_ai_pax/web-ui/.nvmrc`, `packages/@n8n/task-runner-python/.python-version`).
   - The go.mod `toolchain` directive appears nowhere.
   - CI setup actions pin a version in 30 of 32 repos, so the CI side of S1 almost always has
     data.
8. **Agent config directories are mostly skills, not settings.** Of the 15 train repos with any root
   agent config, only 7 commit a settings file, and headscale commits only `.mcp.json`. The rest hold skills, commands,
   Codex cloud `environments/*.toml` (`vercel/ai`, `cline`) or Gemini Code Assist `config.yaml`.
   Several are symlink stubs pointing at a shared directory:
   - `jlowin/fastmcp@fc89ea326a32:.claude/skills` → `../.agents/skills`
   - `tldraw/tldraw@e51ff9807f92:.cursor/skills` → `../skills`

   Three Claude settings files use `enabledPlugins` or `extraKnownMarketplaces`, which PromptCI
   doesn't read.
9. **The biggest files are not generated.** Media and fixtures dominate:
   - `elysiajs/elysia@e212071ad419:test/kyuukurarin.mp4` is 38.5 MiB.
   - `google-gemini/gemini-cli@47337ee168e8:memory-tests/large-chat-session.json` is 53.8 MiB.
   - continue's `docs/` is 214.5 MiB.

   None of these carries a marker. A size-only rule would catch them, and a marker-only S5
   would not.

## Limits

- The workflow reader is line-based. YAML anchors, flow-style mappings and matrix-expanded
  `container:` values (`${{ matrix.image }}`) are recorded as written, not resolved. Jobs are
  counted per workflow file, not per matrix entry.
- Test-step and compose matching are pattern heuristics, tuned on train only. The script
  doesn't follow composite actions, `make`/`just` targets, or the scripts that steps call.
- Header detection reads the first ten lines (at most 2 KiB) of files with common source and
  text extensions. The "auto-generated" kind includes some prose mentions.
- The matrix shows the first or largest few items per cell. `inventory.json` has the full lists.
  A few lists are capped there too, after sorting: header directories (15), lockfiles (10),
  largest files (10) and compose file paths (20).
