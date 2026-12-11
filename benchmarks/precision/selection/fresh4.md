# fresh4 selection (#449)

fresh4 is a holdout set. Its repositories were chosen by which surfaces they contain, never by
PromptCI's output on them: the rule and the candidate search below were written down before any
candidate was scanned, and every candidate was accepted or rejected before its first scan.

## Rule

A repository qualifies if, at the pinned commit, it has an **AI instruction file** and **at least
two** of the five surfaces below.

- **AI instruction file:** a committed `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
  `.github/copilot-instructions.md`, `.github/instructions/*.instructions.md`, `.cursorrules`,
  `.cursor/rules/*`, `.windsurfrules`, `.clinerules` or `.junie/guidelines.md`, anywhere in the tree.

The surfaces:

1. **Toolchain pin:** a version-pin file (`.nvmrc`, `.node-version`, `.python-version`,
   `.tool-versions`, `mise.toml` / `.mise.toml`, `rust-toolchain` / `rust-toolchain.toml`,
   `.go-version`, `.java-version`, `.sdkmanrc`, `.ruby-version`, `global.json`, `.bun-version`,
   `.terraform-version`), a `packageManager` field in the root `package.json`, or a `toolchain`
   directive in the root `go.mod`.
2. **Agent settings with permission rules:** a committed agent settings file that sets permission
   rules: `.claude/settings.json` (or a committed `.claude/settings.local.json`) with a
   `permissions` key, `.gemini/settings.json` with tool allow or exclude lists, `opencode.json(c)`
   with a `permission` key, `.codex/config.toml` with `approval_policy` or `sandbox_mode`, or
   `.cursor/cli.json` with `permissions`.
3. **CI test job:** a GitHub Actions workflow job whose steps run the test suite (a step running
   `test`, `pytest`, `go test`, `cargo test`/`nextest`, `gradle ... test`/`check`, `mvn ... test`/`verify`,
   `vitest`, `jest`, `tox`/`nox` or the like).
4. **CI `services:` or `container:`:** a GitHub Actions job with a `services:` or `container:` key.
5. **Generated or vendored tree:** a committed directory of generated or vendored source:
   a `vendor/`, `third_party/`, `third-party/`, `generated/`, `gen/` or `__generated__/` directory
   holding source files, or `.gitattributes` marking committed paths `linguist-generated` or
   `linguist-vendored`.

Exclusions, applied before checking surfaces:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3).
- Every repository listed in the before/after benchmark's `data/candidates.json`
  (SeriousGeese/promptci-benchmark): the 10 selected there are the audit set, and the others
  have recorded PromptCI findings there, so picking among them would not be blind to scanner output.
- Archived or forked repositories, repositories with no default-branch commit in the last 30 days,
  and repositories without an OSI licence.
- Very large trees (GitHub `size` over 1.5 GB), which the bench's shallow clone cannot fetch in
  reasonable time.

## Candidate search

Written before the search was run.

1. For each language bucket (TypeScript/JavaScript, Python, Go, Rust, Java/Kotlin, and
   others: C/C++, C#, Ruby, PHP, Swift, Elixir, Zig, Dart), list public repositories with
   `gh search repos --language <lang> --sort stars --order desc` pushed in the last 30 days.
2. Walk each list in star order. For each repository not excluded above, read its default-branch
   tree with `gh api repos/<o>/<r>/git/trees/<branch>?recursive=1`, and read the workflow files,
   the root `package.json` / `go.mod`, and any agent settings files, to decide each surface.
3. Accept a repository the first time it qualifies, until the bucket has its quota: 4 for
   TypeScript/JavaScript, 4 for Python, 3 for Go, 3 for Rust, 2 for Java/Kotlin, 2 for the other
   languages (18 in all). Stop at the first 18 that qualify; record every repository examined
   along the way and why it was taken or passed over.
4. Pin each accepted repository at its latest default-branch commit at the time it was picked,
   and confirm the surfaces on a shallow clone of that commit made by the bench's `ensureClone`.
   A repository whose surfaces do not hold on the clone is rejected and the walk continues.

## How the search ran

Run on 2026-12-11. The repository lists came from `gh search repos --language <lang> --sort stars
--order desc --limit 50 "pushed:>2026-11-11"`; TypeScript and JavaScript were merged by star count,
as were Java and Kotlin, and C++, C, C#, Ruby, PHP, Swift, Elixir, Zig and Dart for the other
bucket. Each repository was checked from its GitHub metadata, its tree at the default-branch head,
and the files named in the rule, in star order, until the bucket's quota was filled. A licence
GitHub reports as `NOASSERTION` or none counted as no OSI licence, so some repositories with
custom licence files (for example pytorch/pytorch) were passed over. Nothing was scanned before
the 18 were fixed and pinned.

## Candidates

Every repository examined, in the order examined.

### TypeScript/JavaScript (quota 4)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| morluto/rea | TypeScript | **picked** | toolchain pin; CI test job; CI services/container |
| freeCodeCamp/freeCodeCamp |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| openclaw/openclaw | TypeScript | rejected | tree too large (22487 MB) |
| nilbuild/developer-roadmap | TypeScript | rejected | no OSI licence detected (NOASSERTION) |
| affaan-m/ECC | JavaScript | **picked** | toolchain pin; agent permissions; CI test job |
| deepseek-ai/deepseek-harness | TypeScript | **picked** | toolchain pin; CI test job; generated/vendored tree |
| react/react | JavaScript | **picked** | toolchain pin; agent permissions; CI test job |

### Python (quota 4)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| public-apis/public-apis | Python | rejected | no AI instruction file |
| EbookFoundation/free-programming-books | Python | rejected | no AI instruction file |
| vinta/awesome-python | Python | rejected | no OSI licence detected (NOASSERTION) |
| practical-tutorials/project-based-learning | Python | rejected | no AI instruction file |
| NousResearch/hermes-agent | Python | rejected | no OSI licence detected (NOASSERTION) |
| TheAlgorithms/Python |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| yt-dlp/yt-dlp | Python | rejected | no AI instruction file |
| anthropics/skills | Python | rejected | no OSI licence detected (None) |
| microsoft/markitdown | Python | rejected | no AI instruction file |
| 521xueweihan/HelloGitHub | Python | rejected | no OSI licence detected (None) |
| Significant-Gravitas/AutoGPT | Python | rejected | no OSI licence detected (NOASSERTION) |
| huggingface/transformers |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| langgenius/dify |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| nextlevelbuilder/ui-ux-pro-max-skill | Python | **picked** | agent permissions; CI test job; generated/vendored tree |
| Graphify-Labs/graphify |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| langflow-ai/langflow | Python | rejected | tree too large (1762 MB) |
| github/spec-kit |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| Comfy-Org/ComfyUI | Python | **picked** | CI test job; generated/vendored tree |
| langchain-ai/langchain | Python | rejected | AI instruction file but only one surface (CI test job) |
| harry0703/MoneyPrinterTurbo | Python | rejected | no AI instruction file |
| Shubhamsaboo/awesome-llm-apps | Python | rejected | AI instruction file but only one surface (generated/vendored tree) |
| ytdl-org/youtube-dl | Python | rejected | no AI instruction file |
| krahets/hello-algo | Python | rejected | no OSI licence detected (NOASSERTION) |
| debpalash/VoiceStudio | Python | **picked** | toolchain pin; CI test job; CI services/container; generated/vendored tree |
| browser-use/browser-use |  | excluded | already in a precision set or the before/after benchmark's candidate list |
| sherlock-project/sherlock | Python | rejected | no AI instruction file |
| Panniantong/Agent-Reach | Python | rejected | no AI instruction file |
| D4Vinci/Scrapling | Python | rejected | no AI instruction file |
| pytorch/pytorch | Python | rejected | no OSI licence detected (NOASSERTION) |
| fastapi/fastapi | Python | rejected | no AI instruction file |
| hacksider/Deep-Live-Cam | Python | rejected | no AI instruction file |
| vllm-project/vllm | Python | **picked** | toolchain pin; CI test job; generated/vendored tree |

### Go (quota 3)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| avelino/awesome-go | Go | **picked** | toolchain pin; CI test job; CI services/container; generated/vendored tree |
| ollama/ollama | Go | **picked** | CI test job; CI services/container; generated/vendored tree |
| golang/go | Go | rejected | AI instruction file but only one surface (generated/vendored tree) |
| kubernetes/kubernetes | Go | **picked** | toolchain pin; generated/vendored tree |

### Rust (quota 3)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| ultraworkers/claw-code | Rust | rejected | AI instruction file but only one surface (CI test job) |
| farion1231/cc-switch | Rust | rejected | no AI instruction file |
| openai/codex | Rust | **picked** | toolchain pin; CI test job; generated/vendored tree |
| rustdesk/rustdesk | Rust | rejected | AI instruction file but only one surface (CI test job) |
| pbakaus/impeccable | Rust | **picked** | toolchain pin; CI test job; generated/vendored tree |
| rust-lang/rust | Rust | **picked** | CI test job; generated/vendored tree |

### Java/Kotlin (quota 2)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| NationalSecurityAgency/ghidra | Java | rejected | no AI instruction file |
| spring-projects/spring-boot | Java | **picked** | toolchain pin; CI test job |
| elastic/elasticsearch | Java | rejected | no OSI licence detected (NOASSERTION) |
| doocs/advanced-java | Java | rejected | no AI instruction file |
| 2dust/v2rayNG | Kotlin | rejected | AI instruction file but only one surface (CI test job) |
| TheAlgorithms/Java | Java | rejected | no AI instruction file |
| termux/termux-app | Java | rejected | no OSI licence detected (NOASSERTION) |
| topjohnwu/Magisk | Kotlin | rejected | AI instruction file but only one surface (CI test job) |
| spring-projects/spring-framework | Java | **picked** | toolchain pin; CI test job; generated/vendored tree |

### Other languages (quota 2)

| Repository | Language | Decision | Reason |
|---|---|---|---|
| torvalds/linux | C | rejected | no OSI licence detected (NOASSERTION) |
| tensorflow/tensorflow | C++ | **picked** | CI test job; CI services/container; generated/vendored tree |
| flutter/flutter | Dart | **picked** | CI test job; generated/vendored tree |

## Picked repositories, confirmed on the pinned clone

Each surface below was confirmed on the shallow clone `ensureClone` made of the pinned commit.

| Corpus name | Repository | Language | Instruction files | Surfaces confirmed |
|---|---|---|---|---|
| rea | morluto/rea | TypeScript | `AGENTS.md` (2) | pin (`.nvmrc`, `packageManager`); CI test (`npm run test:*` in workflows); CI `container:` (`real-recorded-crash.yml`) |
| ecc | affaan-m/ECC | JavaScript | many (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`, ...) | pin (`.tool-versions`, `packageManager`); permissions (`.opencode/opencode.json`); CI test (`node tests/...` steps) |
| deepseek-harness | deepseek-ai/deepseek-harness | TypeScript | `AGENTS.md` (many) | pin (`packageManager`); CI test (`pytest`, `pnpm run test:e2e`); generated (`.gitattributes` `linguist-generated` schema files) |
| react | react/react | JavaScript | `CLAUDE.md` (2) | pin (`.nvmrc`, `packageManager`); permissions (`.claude/settings.json`, `compiler/.claude/settings.json`); CI test (`yarn test`) |
| ui-ux-pro-max-skill | nextlevelbuilder/ui-ux-pro-max-skill | Python | `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md` | permissions (`stack/.claude/settings.json`); CI test (`pytest` in `tests.yml`); vendored (`projects/healthcare-dashboard/vendor/`) |
| comfyui | Comfy-Org/ComfyUI | Python | `AGENTS.md` | CI test (`pytest` in `test-unit.yml`, `test-execution.yml`); generated (`comfy_api_nodes/apis/__init__.py` marked `linguist-generated`; a single generated module, the weakest generated surface in the set) |
| voicestudio | debpalash/VoiceStudio | Python | `AGENTS.md`, `CLAUDE.md` | pin (`.nvmrc`, `.python-version`, `packageManager`); CI test; CI `container:` (`aur-package.yml`); vendored (`.gitattributes` `linguist-vendored` Lame sources) |
| vllm | vllm-project/vllm | Python | `AGENTS.md`, `CLAUDE.md` (many) | pin (`rust-toolchain.toml`); vendored (`vllm/third_party/`). Its test suite runs outside GitHub Actions, so CI test is not counted. |
| awesome-go | avelino/awesome-go | Go | `AGENTS.md`, `.cursorrules`, `.github/copilot-instructions.md` | pin (`go.mod` `toolchain`); CI test (`go test` in `tests.yaml`); CI `container:` (`pr-quality-check.yaml`); generated (`.gitattributes`) |
| ollama | ollama/ollama | Go | `AGENTS.md`, `CLAUDE.md` | CI test (`go test` in `test.yaml`); CI `container:` (`test.yaml`); vendored (`llama/**` marked `linguist-vendored`) |
| kubernetes | kubernetes/kubernetes | Go | `AGENTS.md`, plus one inside `vendor/` | pin (`.go-version`); vendored and generated (`vendor/`, `zz_generated.*.go` marked `linguist-generated`). Its tests run in Prow, so CI test is not counted. |
| codex | openai/codex | Rust | `AGENTS.md` (several) | pin (`.nvmrc`, `codex-rs/rust-toolchain.toml`, `packageManager`); CI test (`cargo test`, `pnpm ... test`); generated (`.gitattributes` schema trees) |
| impeccable | pbakaus/impeccable | Rust | `AGENTS.md`, `CLAUDE.md` | pin (`.bun-version`, `rust-toolchain.toml`); CI test (`bun run test:*` in `ci.yml`); generated (`.gitattributes` marks `.claude/**`, `.agents/**`, ... generated) |
| rust | rust-lang/rust | Rust | `AGENTS.md` (several) | CI test (`ci.yml`: the "Test citool" step and the matrix jobs that run the test suite); vendored and generated (`library/portable-simd/.../vendor/`, rust-analyzer `generated/`) |
| spring-boot | spring-projects/spring-boot | Java | `AGENTS.md` | pin (`.sdkmanrc`); CI test (`./gradlew ...:test` in `verify.yml`) |
| spring-framework | spring-projects/spring-framework | Java | `AGENTS.md` | pin (`.sdkmanrc`); CI test (`./gradlew ...:test` in `verify.yml`). The search's `vendor/` hit is the `orm.jpa.vendor` Java package, not vendored code, so it is not counted. |
| tensorflow | tensorflow/tensorflow | C++ | `AGENTS.md`, `GEMINI.md` under `third_party/xla/` | CI test (`cpu_arm64_test.sh` in `arm-ci.yml`); CI `container:` (`build-reusable.yml`); vendored (`third_party/`) |
| flutter | flutter/flutter | Dart | `GEMINI.md` (several, under `engine/`) | CI test (`flutter test` in `coverage.yml`); vendored (`engine/src/flutter/third_party/`) |

By language: TypeScript/JavaScript 4, Python 4, Go 3, Rust 3, Java 2, C++ 1, Dart 1. By surface:
toolchain pin 12, agent permissions 3, CI test job 16, CI `services:`/`container:` 5,
generated or vendored tree 13.

The commit each one is pinned at is in `corpus/fresh4/<name>.json`: the default-branch head when
it was picked.

## Labelling

Every finding @promptci/core 0.5.1 reports at the pinned commits (565 in all) was labelled from
`pnpm bench:label brief`, by labellers who had not worked on any detector and had not read the
AI-signals research, its issues or its pull requests. They read only the briefs and the pinned
checkouts. Per README "Train and holdout", the committed labels keep only `id`, `bucket` and
`severityFit`; the labellers' reasons and evidence stay outside this repository.
