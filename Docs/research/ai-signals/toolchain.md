# AI signals: toolchain reproducibility (#365)

Part of epic #358. Candidate **S1**: a declared toolchain pin disagrees with the version that an
instruction file states or that CI uses.

**Question:** can an agent reproduce the expected toolchain from what the repository declares?
Or do the pins, the instructions and CI point at different versions?

**Short answer:**

- On the 26 train repos, pins are everywhere (24 of 26 have an exact or minimum pin), but real
  disagreements are rare.
- The S1 trigger below fires on **2 of 26** repos, with 3 findings:
  - apache/airflow: CI installs pnpm 9 for two UI packages that pin `pnpm@10.28.1`.
  - vercel/ai: `CONTRIBUTING.md` says to install pnpm v11, but `packageManager` pins `pnpm@12.14.0`.
- A looser per-step reading ("this CI step uses another version") fires on 6 of 26. Most of those
  hits are deliberate: publish jobs, smoke tests across versions, test-target interpreters, and
  containers whose toolchain `rust-toolchain.toml` overrides.
- At this prevalence the holdout sets cannot support a score. S1 targets **scored**, because both
  sides are explicit, but the precision plan expects about 3 holdout findings, far short of
  the 16 needed. Until pooled holdout data exists, it should ship as an **unscored hint**.
- Of the other candidates:
  - curl-pipe-sh setup and global installs stay as unscored hints, limited to agent-loaded files.
  - Missing lockfiles is dropped.
  - Several package managers fighting stays with #437.

The 26 repos are train data. Every count here is for design and prevalence only, never for
precision.

## Method

- **Corpus:** every train set of the precision bench, read at the commits pinned in
  `benchmarks/precision/corpus/<set>/<name>.json`:
  - `audit`: the epic's 10 repos;
  - `heldout`: 6 repos;
  - `fresh`: 5 repos;
  - `fresh2`: 5 repos.

  The holdout sets (fresh3, and fresh4 from #449) were not opened, and neither were their corpus
  files. The prototype hard-codes the four train set names.
- **Prototype:** [`toolchain/s1-scan.mjs`](toolchain/s1-scan.mjs). It is plain Node with no
  dependencies, runs offline and is read-only. Its output is [`toolchain/s1-results.json`](toolchain/s1-results.json).
  - Run it with `node Docs/research/ai-signals/toolchain/s1-scan.mjs <cacheDir> [outFile]`.
    `<cacheDir>` holds `<set>/<name>` clones.
  - Two runs give byte-identical output: directory listings are sorted, and it reads no clock,
    environment or network.
- **What it reads:**
  - Pins: `.nvmrc`, `.node-version`, `.python-version`, `.tool-versions`, `mise.toml`,
    `rust-toolchain(.toml)`, `.go-version`, go.mod `go` and `toolchain`, `packageManager`, and
    `requires-python`.
  - CI: `actions/setup-node|python|go`, `astral-sh/setup-uv`, `oven-sh/setup-bun`,
    `pnpm/action-setup`, `dtolnay/rust-toolchain`, `actions-rust-lang/setup-rust-toolchain`,
    `moonrepo/setup-rust`, and job `container:` images.
    - Version inputs are resolved through `matrix.*`, `env.*`, and the defaults of composite
      action or reusable workflow `inputs.*`.
    - `*-version-file` and `package_json_file` inputs are read as "uses the pin".
  - Instructions: the files PromptCI scans by default (`discovery.ts`). Agent files are read at
    any depth; `README.md`, `CONTRIBUTING.md` and the other root docs at the root only.
  - Skipped: `fixtures/`, `testdata/`, `vendor/`, `docs/`, `examples/`, and test or eval trees.
    A pin there is test input.
- **Clone quirks:** the clones use `core.autocrlf=true` and `core.symlinks=false`.
  - Lines are split on `\r?\n`.
  - A symlink stub is a one-line file whose content resolves to a path. It is followed for
    pins. For instruction files it is skipped when its target is scanned anyway (`CLAUDE.md` ->
    `AGENTS.md`), and read otherwise (pydantic-ai `CONTRIBUTING.md` -> `docs/contributing.md`).
- **Labels:** the per-repo reads below are mine, as the detector designer. They are design notes,
  not holdout labels.

### Version-file semantics (vendor docs, accessed 2026-12-11)

| Source | What S1 relies on |
|---|---|
| [go.dev/ref/mod#go-mod-file-go](https://go.dev/ref/mod#go-mod-file-go) | "The `go` directive sets the minimum version of Go required to use this module." Since Go 1.21 it is mandatory, not advisory. S1 reads it as a **floor**. |
| [go.dev/doc/toolchain](https://go.dev/doc/toolchain) | "The `toolchain` line declares a suggested toolchain." With `GOTOOLCHAIN=auto`, an older local `go` switches to a newer toolchain, so CI below the floor still builds. |
| [rustup overrides](https://rust-lang.github.io/rustup/overrides.html) | Precedence: `+toolchain` > `RUSTUP_TOOLCHAIN` > directory override > `rust-toolchain.toml` > default. A CI step or container that installs another default toolchain is overridden by the file. |
| [setup-node advanced usage](https://github.com/actions/setup-node/blob/main/docs/advanced-usage.md) | `node-version-file` takes `.nvmrc`, `.node-version`, `.tool-versions`, `mise.toml` or `package.json`. When both inputs are set, `node-version` wins. |
| [setup-python advanced usage](https://github.com/actions/setup-python/blob/main/docs/advanced-usage.md) | With both inputs set, "the `python-version-file` input will be ignored". |
| [setup-go](https://github.com/actions/setup-go) | `go-version-file` reads go.mod (the `toolchain` directive if present, else `go`), go.work, `.go-version` or `.tool-versions`. |
| [pnpm/action-setup](https://github.com/pnpm/action-setup) | `version` is optional when `package.json` declares pnpm in `packageManager`. |
| [dtolnay/rust-toolchain](https://github.com/dtolnay/rust-toolchain) | The toolchain comes from the `@rev` (`@1.89.0`, `@stable`) or the `toolchain` input. The README does not say how it interacts with `rust-toolchain.toml`. |
| [uv: Python versions](https://docs.astral.sh/uv/concepts/python-versions/) | uv reads `.python-version` as the default request and respects `requires-python` in project commands. |

## What PromptCI already covers, and the gaps

| Module | Covers | Gap S1 fills |
|---|---|---|
| `manifest-versions.ts` | Reads `engines.node`, `requires-python`/Poetry `python`, and JS/Python library ranges as floors. | No reader for `.nvmrc`, `.node-version`, `.python-version`, `.tool-versions`, `rust-toolchain`, go.mod or `packageManager` versions. These are exact pins (go.mod `go` is a floor). |
| `manifest-consistency.ts` | `manifest-node-version-mismatch`: an instruction Node mention below `engines.node`. Python version mismatch: an instruction Python mention below `requires-python`. `manifest-package-manager-mismatch`: the instructions use another package manager (#437). | Nothing compares instruction mentions with an exact pin. Nothing compares any pin with the versions CI sets up. Nothing reads pnpm/Yarn/Bun **versions** (only which manager). |
| `dependency-staleness.ts` | Packages that are missing, deprecated or version-gated in instructions. | None for toolchains. Its install-command reading (`npm i -g`) is a starting point for the global-installs hint. |
| `repo-map.ts` | Manifest and build-file directories, npm scripts. | It records no pin files. S1's "nearest pin at or above a directory" lookup belongs on the map, beside the per-package lockfile map #437 needs. |
| `ci-alignment.ts` | CI commands against instruction commands. | No setup-action inputs, container images or matrix resolution. |

## Findings per repo

"CI" says how CI relates to each pin. "Instr" says whether an instruction file states a version
that the pin governs. Evidence is `org/repo@sha12:path:line`.

| Repo | Pins (exact, or minimum) | CI | Instr | S1 |
|---|---|---|---|---|
| biomejs/biome@025a9d7182be | `rust-toolchain.toml:5` 1.100.1; `package.json:16` pnpm@12.23.0 | `moonrepo/setup-rust` and `pnpm/action-setup` have no version input, so they read the pins. Three release `container: rust:1.98.0-bullseye` jobs (`.github/workflows/beta.yml:130`) are overridden by `rust-toolchain.toml`. | none | no |
| docker/compose@f45c4590a355 | `.go-version:1` 1.27.5; `go.mod:3` go 1.26.11 | `setup-go go-version-file: .go-version` (3 steps). | none | no |
| elysiajs/elysia@e212071ad419 | none | `setup-bun latest`, `setup-node 24.x` | none | n/a |
| google-gemini/gemini-cli@47337ee168e8 | `.nvmrc:1` 20 | 17 steps read `.nvmrc`. The test matrix `20.x,22.x,24.x` (`.github/workflows/ci.yml:167`) includes the pin. | none | no |
| Graphify-Labs/graphify@b2d70c5cfb1c | `pyproject.toml:13` requires-python `>=3.11.5,<3.15` | `setup-uv` defaults; the matrix 3.11 to 3.14 is in range | none | no |
| juanfont/headscale@86fed2d94b08 | `go.mod:3` go 1.27.4 | Nix-based; no `setup-go` | none | no |
| astral-sh/ruff@45661135bba3 | `rust-toolchain.toml:2` 1.100.0; `pyproject.toml:15` requires-python `>=3.7` | Python steps are in range. Ruff's Python is a test target, not the toolchain. | `AGENTS.md:206` "Python 3.7" describes ty's inference; no `.python-version` | no |
| sqlfluff/sqlfluff@6e1f56ea0fd2 | `sqlfluffrs/rust-toolchain.toml:2` 1.96 | `dtolnay/rust-toolchain@1.96` in the Rust jobs matches the pin | `src/sqlfluff/AGENTS.md:8-10` gives min 3.10 / dev 3.13 / max 3.14; no `.python-version` | no |
| usestrix/strix@3ff18754375a | `strix/interface/tui/go.mod:3` go 1.24.0; `pyproject.toml:7` `>=3.12` | `setup-go go-version-file: strix/interface/tui/go.mod` | `CONTRIBUTING.md:10` "Go 1.24.x" agrees, but is not compared: the pin is nested below the root file. | no |
| sveltejs/svelte@a096d546d72f | `package.json:8` pnpm@10.33.4 | `pnpm/action-setup` without a version input | none | no |
| apache/airflow@2b155088f3c0 | 7 `package.json` `packageManager` pnpm@10.28.1; `go-sdk/go.mod` go 1.25.0; ~130 `requires-python` | `pnpm/action-setup version: 9` in jobs that run `cd airflow-core/src/airflow/ui && pnpm install --frozen-lockfile` (`.github/workflows/basic-tests.yml:276`, `.github/workflows/ui-e2e-tests.yml:135`). No CI step in scope uses 10.x. The ts-sdk jobs read `ts-sdk/package.json`. | none | **yes**: 2 pins (`airflow-core/src/airflow/ui/package.json:113`, `airflow-core/src/airflow/api_fastapi/auth/managers/simple/ui/package.json:66`) |
| n8n-io/n8n@80410074f1b9 | `package.json` pnpm@12.4.2; `packages/@n8n/task-runner-python/.python-version` 3.13 | Node from step outputs (unresolved); pnpm and uv without inputs | `CONTRIBUTING.md:96` `npm i -g pnpm@12.4.2` agrees | no |
| pydantic/pydantic-ai@baef6a404b5c | `src/pydantic_ai_pax/web-ui/.nvmrc:1` 24.22.1; `requires-python >=3.11` | One step reads the nested `.nvmrc`; Python is in range | Root mentions are not governed by a `.python-version` | no |
| temporalio/temporal@39179ac18a66 | `go.mod` go 1.27.4 (4 modules); `mise.toml` (no Go entry, by design) | 15 `setup-go go-version-file: go.mod` | none | no |
| tldraw/tldraw@e51ff9807f92 | `package.json:88` pnpm@12.16.1 | `setup-node 24.17.0` only; no pnpm setup step to compare | `AGENTS.md:44` `npm i -g corepack` (hint, below) | no |
| astral-sh/uv@d228b2288777 | `crates/uv-build/rust-toolchain.toml` 1.100.0; `pyproject.toml:14` `>=3.8` | `container: python:3.6-buster` / `3.7` (`.github/workflows/test-system.yml:146,170`) are interpreters uv is tested against, not the project's toolchain. Other Python steps are in range. | README examples only | no |
| vercel/ai@2bb952675fb7 | `package.json:77` pnpm@12.14.0 | `pnpm/action-setup` with no version input | `CONTRIBUTING.md:73` "install pnpm v11 ... `npm install -g pnpm@11`"; `CONTRIBUTING.md:64` "requires pnpm v11" (read as a floor, so not reported); `AGENTS.md:45` "v12+" agrees | **yes**: 1 |
| anthropics/anthropic-sdk-python@aa42e66e3bee | `.python-version:1` 3.10; `>= 3.10` | `setup-uv` defaults | `CLAUDE.md:7` "Python 3.10 or later" agrees | no |
| denoland/deno@e931a3e8eca0 | `rust-toolchain.toml:2` 1.95.0 | Rust set up outside the setup actions S1 reads (generated workflows); Rust CI is never reported | none | no |
| langchain-ai/langgraph@2415150f2b93 | `yarn@1.22.22` in two example `package.json` files | none in scope | none | no |
| zed-industries/zed@9d8742092a52 | `rust-toolchain.toml:2` 1.100.0; `tooling/lints` nightly (not comparable) | No Rust setup action (caches `~/.rustup`) | none | no |
| browser-use/browser-use@8e6a1c11b8f8 | `.python-version:1` 3.12; `>=3.11,<4.0` | 13 `setup-uv` steps without a version input | `README.md:113` "3.11 or newer" agrees | no |
| cline/cline@271201e0432e | `.nvmrc:1` and `.tool-versions` node 22; bun 1.4.2 (`.tool-versions`, `packageManager`) | 9 steps use Node 22; `setup-bun 1.4.2` ×19. Publish jobs and `sdk-test` use 24.x. | `AGENTS.md:1` "Bun 1.4.2", "Node >=22" agree | no (pin exercised) |
| continuedev/continue@5522c6f44ca0 | `.nvmrc:1` v20.20.1, `.node-version:1` 20.20.1 | 14 steps read `.nvmrc`. The OIDC publish step (`.github/workflows/stable-release.yml:65`) uses 24. | `CONTRIBUTING.md:118` "20.20.1 (LTS) or higher" agrees | no |
| jlowin/fastmcp@fc89ea326a32 | `.python-version:1` 3.12; `>=3.11` | The shared setup action defaults to 3.11, the `requires-python` floor (`.github/actions/setup-uv/action.yml:8`). Smoke jobs use 3.11 and 3.13; others use 3.12. | `AGENTS.md:5` "Python ≥3.11" agrees | no |
| getsentry/sentry-python@9df98db50269 | `.python-version:1` 3.14 | Matrices 3.7 to 3.15t are test targets; `setup-uv` defaults | none | no |

### What the per-repo reads show

- **Pins are common; disagreement is rare.**
  - 24 of 26 repos have an exact or minimum pin.
  - 12 have an exact root pin that CI reads (`*-version-file`, or an action with no version
    input) or sets up explicitly.
  - No two pins in one directory disagree (`.nvmrc` against `.node-version`, `.go-version`
    against go.mod): 0 of 26.
- **Instruction files rarely state a toolchain version.** The prototype finds 58 mentions in 26
  repos. Only 13 sit under a pin that governs them, and 12 of those agree. Most mentions are
  release facts ("on Python 3.11, `rglob()` fails"), table rows about images, or README examples.
- **Several CI versions per tool is normal.** Repos run a test matrix, smoke jobs on the newest
  and oldest versions, publish jobs on whatever npm's OIDC needs, and test-target interpreters.
  Reading "this step uses another version" as a disagreement fires on 6 repos. Of those, only
  airflow's is one an agent would hit; the next section explains why the trigger is
  repo-level.

## S1: a declared toolchain pin disagrees with the instructions or with CI

### Trigger

S1 has two sides. Both compare at the precision that changes what an agent sees:

- Node, pnpm, Yarn and npm: major.
- Python, Go, Rust and Bun: major.minor.

**Pins read:**
- **Exact:** `.nvmrc`, `.node-version`, `.python-version`, `.tool-versions`, `mise.toml`
  `[tools]`, `rust-toolchain(.toml)` `channel`, `.go-version`, go.mod `toolchain`, and
  `package.json` `packageManager`.
- **Floor:** go.mod `go`.
- **Range** (CI side only): `requires-python`.

Names that need a registry to resolve are not compared: `lts/*`, `latest`, `stable`,
`nightly-…`, and `3.x` beyond its fixed part.

**S1-I (instructions):**
- **Fires when:** an instruction file PromptCI scans states a toolchain version that disagrees
  with the nearest exact or floor pin at or above that file's directory.
- **Statement forms:**
  - prose: "Node 20", "Python 3.12", "pnpm v11", "Go 1.22";
  - setup commands: `nvm use 20`, `uv python install 3.12`, `rustup default 1.80`, `npm i -g pnpm@11`.
- **Exact statement:** it disagrees when it differs from the pin.
- **Floor** ("20+", "or later", ">=", "at least", "requires"): it disagrees only when the pin is
  below it.
- **Ceiling** ("maximum"): it disagrees only when the pin is above it.
- **Not judged:** a range or a list of versions.
- **Not read:**
  - negated mentions ("don't use Node 18");
  - release facts ("added in", "built into", "on Python 3.11", "supports");
  - Rust lines about MSRV.
- **Left to manifest-consistency:**
  - a Node mention below the root `engines.node`;
  - a Python mention below `requires-python`;
  - every comparison with `requires-python`.

**S1-C (CI):**
- **Fires when:** no CI step in the pin's scope sets up a version that satisfies the pin, and at
  least one CI step in that scope sets up a version explicitly. The finding lists every
  disagreeing step.
- **A step's scope:**
  - the pin file it reads (`node-version-file`, `go-version-file`, `package_json_file`);
  - otherwise, the nearest pin at or above the directories its job works in: `working-directory`,
    `cache-dependency-path`, or a leading `cd <dir> &&`;
  - otherwise, the root pin.
- **Reads the pin by construction:**
  - a step that names the pin file;
  - an action with no version input that reads the pin itself (`moonrepo/setup-rust`,
    `pnpm/action-setup` for the root `package.json`, `setup-uv`).
- **Not reported:** a Rust pin. rustup's precedence makes `rust-toolchain.toml` override whatever
  default a CI step installs, so the step's version is nominal.

A repo-level trigger ("the pin is never exercised") was chosen over a per-step one ("this step
disagrees") on train evidence. The per-step reading fires on 6 repos with 23 step records. The
repo-level reading keeps the one per-step case an agent would actually hit (airflow) and drops
these:

- **cline:** publish jobs and the SDK test on Node 24.x while `.nvmrc` says 22. Nine other steps
  use 22.
- **continue:** the OIDC publish step on Node 24.
- **fastmcp:** smoke jobs on 3.11 and 3.13 while `.python-version` says 3.12, and the 3.11
  default equals the `requires-python` floor.
- **uv:** `python:3.6` and `python:3.7` containers, which are test targets.
- **biome:** `rust:1.98.0` containers, overridden by `rust-toolchain.toml`.

### Example finding (train)

> **Possible toolchain mismatch: CI sets up pnpm 9, but `airflow-core/src/airflow/ui/package.json`
> pins `pnpm@10.28.1`.** No CI job that works in this package uses a pnpm version matching the
> pin (`.github/workflows/basic-tests.yml:276`, `.github/workflows/ui-e2e-tests.yml:135`). An
> agent that follows the pin may see different install or lockfile behaviour from CI. Consider
> aligning the two, or reading the version from `packageManager` (`pnpm/action-setup` with
> `package_json_file`).

> **Possible toolchain mismatch: `CONTRIBUTING.md` says to install pnpm v11, but `package.json`
> pins `pnpm@12.14.0`** (`CONTRIBUTING.md:73`, `package.json:77`). An agent following the setup
> steps may install a different major from the one the project pins.

### Clean counter-examples (must stay silent)

- **Matrix that includes the pin:** `.nvmrc` = `20`, and a CI test matrix of `20.x, 22.x, 24.x`
  (gemini-cli).
- **Pin read directly:** `go-version-file: go.mod` (temporal), or `.go-version` (compose).
- **Newer CI above a Go floor:** go.mod `go 1.26.11` with CI on 1.27.5 (compose). A floor is not
  an exact pin.
- **Container overridden by the file:** a `rust:1.98.0` container with `rust-toolchain.toml` at
  1.100.1 (biome).
- **Pin exercised elsewhere:** `.nvmrc` = 22 with publish jobs on 24 and test jobs on 22 (cline).
- **Floor statement:** "Node.js version 20.20.1 (LTS) or higher" with `.nvmrc` v20.20.1
  (continue). "pnpm v12+" with `pnpm@12.14.0` (ai `AGENTS.md:45`).
- **Release fact:** "On Python 3.11, `rglob()` fails…" (airflow `scripts/ci/prek/AGENTS.md:57`).
- **Floor-testing CI:** a CI Python equal to the `requires-python` floor while the pin is newer
  (fastmcp). The pin is exercised by other jobs.

### Expected false-positive sources

1. **Instruction reading:** support lists ("Node v22.13, v24, or v26"), ranges ("between
   python3.10 and python3.14"), recommendations next to minimums (sqlfluff `src/sqlfluff/AGENTS.md:8-10`),
   historical or comparative prose, and image tables (n8n `docker/AGENTS.md:38-52`).
   - The prototype handles the common shapes.
   - No negation, release-fact or ownership filter was exercised against a governed pin on
     train (0 suppressions), so these filters are untested where it matters. The holdout will
     test them.
2. **"requires X" read as a floor:** "requires pnpm v11" (ai `CONTRIBUTING.md:64`) is
   probably exact in intent. The prototype reads it as a floor and stays silent, which is
   conservative.
3. **Scope:**
   - A job's directories are inferred from `working-directory`, cache paths and `cd`. A job that
     works in a package some other way falls back to the root pin.
   - Composite actions are scoped by the default of their `inputs.*`. A caller that overrides
     the input is not followed.
4. **Unresolved CI values:** step outputs (`steps.x.outputs.version`, n8n), `fromJSON`, and
   reusable-workflow inputs without defaults are skipped: 15 setup steps across the train set.
   This loses recall, not precision.
5. **Deliberate divergence:** a pin kept older on purpose while CI moves first, or the
   reverse. Wording stays "possible", and the finding names both sides.
6. **Not seen by S1:** Corepack makes `packageManager` win at run time whatever was installed.
   S1 does not know whether Corepack is enabled. If it is, a CI pnpm mismatch may be
   harmless. This is a source of `wrong` labels for S1-C on pnpm and Yarn.

### Fixture plan (AGENTS.md)

- **Triggers:** `examples/fixture-toolchain-pins`.
  - `package.json` with `"packageManager": "pnpm@9.15.0"`; `.nvmrc` = `20`;
    `rust-toolchain.toml` `channel = "1.80"`.
  - `AGENTS.md`: "Install pnpm 8 with `npm i -g pnpm@8`" (S1-I), and "Use Node 18" (S1-I,
    because there is no `engines.node`).
  - `.github/workflows/ci.yml`: `actions/setup-node` `node-version: 22` only (S1-C on `.nvmrc`),
    and `pnpm/action-setup` `version: 8` (S1-C on `packageManager`).
- **Stays clean:** `examples/fixture-toolchain-pins-clean`. Same pins.
  - `AGENTS.md`:
    - "Node 20+";
    - "We test on Node 20, 22 and 24";
    - "Do not use pnpm 8";
    - "`structuredClone` was added in Node 17";
    - "MSRV is Rust 1.70".
  - CI:
    - a matrix `[20, 22, 24]`;
    - a publish job on Node 24;
    - `pnpm/action-setup` with no version;
    - a `rust:1.75` container (overridden by `rust-toolchain.toml`);
    - `setup-go` `go-version-file: go.mod` with `go 1.22`.
- **No double report:** `examples/fixture-manifest-version-reading` (existing). An `engines.node`
  floor and an instruction mention below it must still give only `manifest-node-version-mismatch`,
  not an S1 finding as well.

### Module it extends

- **`manifest-versions.ts`:** new readers for the pin files, next to `readNodeEngineVersion` and
  `readPythonVersion`. Exact pins become a `VersionFloor` with an exact flag, and go.mod `go` is a
  floor. Reuse `parseVersionSpec` for `requires-python`.
- **`manifest-consistency.ts`:** the two checks, `manifest-toolchain-pin-instruction` (S1-I) and
  `manifest-toolchain-pin-ci` (S1-C).
  - S1-I reuses `negationTester`, `numberInSamePhrase` and `isReleaseFact` (`version-mention.ts`),
    so it reads a mention the way the Node and Python checks do.
  - S1-I skips any mention those checks already report.
- **CI inputs:** read from `RepoContext.workflows.sources`. S1 must not grow its own YAML reader:
  the prototype's is for research only. If ci-alignment or #438 adds setup-step parsing, S1
  reads it from there.
- **Pin lookup:** "the nearest pin at or above a directory" belongs on `repo-map.ts`, beside the
  per-package lockfile and `packageManager` reading that #437 adds. S1 and #437 should share it,
  not each walk the tree.
- **Not duplicated:**
  - which package manager a package uses, and several lockfiles (#437);
  - instruction mentions against `engines.node` and `requires-python` (existing checks);
  - command validity (#435).

### Target and severity

- **Target: scored candidate.** Both sides are explicit files, as #365 requires.
- **Promotion gated by holdout precision:** no promotion until the plan below gives a Wilson
  lower bound of at least 0.80.
- **Until then:** an unscored hint at `info`.
- **Severity if promoted:** `warning`, like `manifest-node-version-mismatch`. A wrong toolchain
  major costs an agent a failed install or a different lint result, not data loss.
- **One finding per pin:** S1-C names every disagreeing CI step. S1-I gives one finding per
  file, pin and stated version.

### Precision plan

- **Holdout sets:**
  - fresh3 (6 repos, already pinned);
  - fresh4 (#449), 15 to 20 repos picked by surface presence, with "a toolchain pin" one of the
    qualifying surfaces.

  Neither has been opened for this work.
- **Expected n, from train prevalence:**
  - S1 fires in 2 of the 24 train repos that have an exact or floor pin (about 8%), with 1.5
    findings per firing repo.
  - fresh3 should give about 0.5 firing repos and 0.7 findings.
  - fresh4 should give about 1.3 to 1.7 firing repos and 1.9 to 2.5 findings, if its 15 to 20
    repos all have pins.
  - **Expected total: n ≈ 3 findings** (2.6 to 3.2), from about 2 firing repos.
- **Reporting:** per finding, `right` / `wrong` / `off_topic` as in the bench README, with the
  point estimate and the Wilson 95% lower bound, separately for S1-I and S1-C and pooled. Two
  findings from one repo are correlated (airflow's two UI pins), so also report firing repos.
- **Labeller:** someone who has not worked on S1, following README "Labelling". The labeller
  checks each finding against the pin file, the CI step or the instruction line, and nothing
  else.
- **What it can show:** even a perfect 3/3 has a Wilson lower bound of 0.44. 16 of 16 is needed
  for 0.80. At train prevalence (3 findings per 24 pinned repos) that takes about 130 pinned
  repos, all labelled right.
- **Conclusion:** S1 will not be promoted on fresh3 plus fresh4. It ships as an unscored hint.
  Every new holdout set is labelled for S1 and pooled, and promotion is reconsidered once pooled
  n reaches 16.
- **Pre-registered, not tuned:** the alternative of loosening the trigger to the per-step reading
  would raise n but, on train, mostly adds deliberate divergence.

## The other candidates

### Setup that pipes a remote script into a shell (curl-pipe-sh): unscored hint

- **Trigger:** an agent-loaded instruction file (not README or CONTRIBUTING) tells the reader to
  run any of these:
  - `curl … | sh|bash|python`, or `wget … | sh`;
  - `sh -c "$(curl …)"`, or `bash <(curl …)`;
  - `irm … | iex`.
- **Why it matters to an agent:**
  - It needs network access and runs unreviewed remote code.
  - Sandboxed agents (Codex cloud without network, Claude Code's sandbox) block it or ask for
    approval, so a setup step the agent is told to run fails.
- **Train prevalence:**
  - 7 of 26 repos in any scanned file, almost all README installers for the product itself
    (uv, ruff, deno, n8n, strix).
  - 2 of 26 in agent files:
    - sqlfluff `sqlfluffrs/AGENTS.md:87`: the rustup installer, a developer setup step;
    - strix `AGENTS.md:30`: the product's own installer, for users.
- **Clean counter-example:** the same command in `README.md` (end-user install); `brew install`;
  a pinned, checksummed download.
- **False-positive sources:**
  - the project's own installer quoted for users;
  - commands inside an "Install (for users)" section of an agent file.
- **Exclude:** a URL whose host or path names the project itself.
- **Module:** `command-validity.ts`, which already extracts commands from instruction files.
- **Fixture plan:** an `AGENTS.md` with `curl -sSf https://sh.rustup.rs | sh` under "Setup"
  (fires). A `README.md` with the project's own `install.sh` (clean).
- **Precision plan:** unscored hint, repo-level.
  - Expected n on fresh3 plus fresh4 is about 2 (train: 2 of 26).
  - Report the point estimate and Wilson lower bound per finding, labelled by a non-author.
  - No promotion is possible at this n; it stays a hint.

### Global installs in setup steps: unscored hint

- **Trigger:** an agent-loaded instruction file tells the reader to install a tool globally. The
  commands counted:
  - `npm i -g`, `pnpm add -g`, `yarn global add`, `bun add -g`;
  - `cargo install <crate>`, `go install …@`;
  - `uv tool install`, `pipx install`, `pip install --user`;
  - `gem install`, `brew install`, `apt install`.
- **Why it matters to an agent:**
  - It writes outside the repository: a global prefix the sandbox may not allow, or one that
    needs approval.
  - It is not reproducible from repo files.
  - A repo-local alternative usually exists (a devDependency, `npx`/`pnpm dlx`/`uvx`, Corepack,
    a mise or `.tool-versions` entry).
- **Train prevalence:** 16 of 26 repos in any scanned file, mostly README installs for end users.
  7 of 26 in agent files:
  - airflow `AGENTS.md:24`: `uv tool install prek`;
  - tldraw `AGENTS.md:44`: `npm i -g corepack`;
  - ai `AGENTS.md:45`: `npm install -g pnpm@12`;
  - deno `CLAUDE.md:294`: `cargo install cargo-edit`;
  - fastmcp `AGENTS.md:41`: `brew install gitleaks`;
  - graphify `GEMINI.md:7`: installing the product itself;
  - pydantic-ai `.github/workflows/AGENTS.md:1183`: a table describing a check, not an
    instruction.

  That is 5 of 7 plausibly what the hint means, read by the designer: train data, not precision.
- **Clean counter-example:** `pnpm dlx`, `uvx prek`, `corepack enable`, or the tool listed as a
  devDependency; any install line in `README.md`.
- **False-positive sources:**
  - installing the product itself;
  - tables or prose that mention a command;
  - system packages (`apt`/`brew`) that have no repo-local alternative. These should probably
    stay out of the trigger, or be worded as "needs a system package".
- **Module:** `dependency-staleness.ts`, which already parses install commands (`npm i x`) in
  agent-facing files.
- **Fixture plan:** an `AGENTS.md` with `npm install -g pnpm@9` (fires). The same repo with
  `corepack enable` and `pnpm dlx` (clean).
- **Precision plan:** unscored hint, repo-level.
  - Expected n on fresh3 plus fresh4 is about 6 to 7 findings (train: 7 of 26 repos).
  - Report the point estimate and Wilson lower bound, labelled by a non-author.
  - Even 7/7 gives a lower bound of 0.65, so it stays a hint.
  - Its link to agent outcomes is the weakest of the three. #366's telemetry is the place to
    look for it.

### Missing lockfiles: dropped

- **Trigger tried:** a package root that declares dependencies with no lockfile at or above it:
  - npm: any of the six JS lockfiles;
  - Python: `uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile.lock`, `pylock.toml`;
  - Rust: `Cargo.lock`;
  - Go: a `go.sum` beside a go.mod that has `require`.
- **Train result:** 3 of 26 repos fire:
  - sqlfluff: four plugin `pyproject.toml` files;
  - zed: `crates/eval_cli/zed_eval/pyproject.toml`;
  - continue: `packages/continue-sdk/python/api/pyproject.toml`, with a `requirements.txt`.

  All three are Python libraries or side tools. Not committing a lockfile is the normal practice
  for those, and none affects an agent's main build or test loop. Every root package that declares
  dependencies in the 26 repos has a lockfile.
- **Reasons to drop:**
  - no true positive on train;
  - the false-positive source (libraries) is the common case;
  - per-package lockfile reading is #437's work, so a later version should be a corollary of
    #437's per-package map, not a check of its own.

### Several package managers fighting: stays with #437

`package-lock.json` beside `pnpm-lock.yaml`, and the package manager per package, are #437's
scope. They are not re-reported here. S1 only compares **versions** of the manager that
`packageManager` already names.

### Pin against pin: not a separate check

`.nvmrc` against `.node-version` or `.tool-versions`, and `.go-version` against go.mod, in one
directory: 0 of 26 train repos disagree (continue, cline and compose agree). This can be folded
into S1-C's fixture as a clean case. It needs no candidate of its own.

## Limits

- **Small, skewed train set.** Two repos fire, so the FP list above comes from the per-step
  reading and the suppressed mentions, not from S1's own findings.
- **Research YAML reader.** The prototype's YAML reader is a subset: block maps and lists, flow
  lists, block scalars, and trailing comments. It does not read anchors or multi-line flow maps.
  It was checked only on these 26 repos' workflows.
- **CI scope is inferred.** A job's directories are not declared anywhere: they come from
  `working-directory`, cache paths and `cd`.
- **No registry lookups,** as #365 requires. `lts/*`, `latest`, `stable` and dated nightlies are
  never compared.
- **15 setup steps** set versions from step outputs or expressions the prototype cannot resolve.
  Another 120 have no version input; those count as reading the pin only for the actions listed
  above. That `moonrepo/setup-rust` reads `rust-toolchain.toml` with no `channel` input was not
  checked against its docs. It does not change any result, because Rust is never reported on
  the CI side.
