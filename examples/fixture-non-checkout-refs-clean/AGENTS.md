# Agent guide

Read `docs/overview.md` before changing anything.

## Paths that are not part of this checkout

- For typing questions, compare with upstream-lib's `guides/typing-faq.md`.
- Published packages include a generated `RELEASE_NOTES.md` file.
- `gen/index.ts` and `gen/schema.ts` are gitignored build artifacts.
- The exporter writes the report to `reports/summary.json`.
- Write the [platform docs](https://github.com/example-org/other-docs) and add a row to `platforms/python/index.md`.
- The loader reads `META-INF/MANIFEST.MF` out of each JAR.
- Create `docs/releases/next.md` following the style guide.
- Do not create flat provider files such as `src/stream/openai.ts`.
- The changelog lives at the repository root, not `docs/CHANGELOG.md` (doesn't exist).
- A relative link resolves against the package, so `../cli.md` would point at nothing.

| Directory | Contents |
|---|---|
| `dist/` | The whole extension bundled into one minified `extension.js` |

## Hook locations

- **Global location**: `~/.tool/hooks/TaskStart`
- **Workspace location**: `.tool/hooks/TaskStart`

## Lookups and conventions

- The loader looks for `conf/local.toml` and then checks for a file named `conf/site.toml`.
- If `notes/local-setup.md` exists, read it first.
- `.tool/settings.json` (with `.legacy-tool/settings.json` fallback) may declare plugins.
- Keys in `.legacy-tool/settings.json` apply only after approval.
- Test location mirrors source: `pkg/cli/cli_parser.py` → `tests/cli/test_cli_parser.py`.
- In the other-docs repo, add the platform to `sidebar/python/nav.md`.

## Sister repositories

| Repository | Edit here |
|---|---|
| `Example-Org/marketing-site` | `src/data/tools.ts` |

## `Example-Org/sdk-js`

- Event names are declared in `packages/core/events.ts`.

## Paths the text says are gone

- `pkg/yaml-utils` no longer exists (deleted in the engine rewrite); `docs/overview.md` covers the splitter now.
- The legacy `pkg/autogen` (rule autogen) was deleted in the rewrite.
- `jobs/run_workflow.py` and the schedules it served are gone.
- There is no `pkg/background/dpol`. The loader has no `pkg/loader/compiler` and no `pkg/loader/validate.go`.
- The rewrite deleted `docs/api-v1.md`, `docs/api-v1beta1.md`, and their clients.
- It also deleted both registration sites (`pkg/hooks/legacy_hatch.go`, registered from the server).
- A stale doc still cites a deleted `pkg/mcpcat.ts`.
- Fix drift in place instead of letting it pile up the way the old `pkg/cosign`/`docs/tools.md` references did.
- Use `docs/overview.md` (not `pkg/notary`/`pkg/sigstore`, which no longer exist).
- Hooks were registered from the now-deleted `pkg/controllers/cleanup`.
- Status writers lived in `pkg/yaml-utils/status.go` and `pkg/controllers/cleanup/legacy_hatch.go`.

| Former script | Replacement |
|---|---|
| `weather.sh` | the `weather` service |
| `clipboard_check.sh`, `clipboard_insert.sh` | the `clipboard` service |

## Recipes and what a run makes

1. Create handler in `pkg/cli/new_command.py`
2. Create test `pkg/cli/test_new_command.py`:
3. Add the input definition to `pkg/inputs/[name].py`, with a page in `docs/[feature].md`.

- Plugin mode generates `runnerPlugin.mjs`, and the train run persists `feature_columns.json` next to the model.
- `--output NAME` writes two files: `NAME-findings.json` (the scan report) and `NAME-log.txt` (every log line).
- Promote a module to a package (`foo.py` → `foo/__init__.py` + `foo/AGENTS.md`) when it grows.
- Per-trial reports are named `report_trial_NNN.json`.

## Shorthand the repository confirms

- The parser and its stub (`pkg/cli/cli_parser.py/pyi`) change together.
- Read [the runner skill](.claude/skills/report-runner/SKILL.md) first. Its `references/flags.md` lists every flag.
- Release callers use `example-org/shared-ci/.github/workflows/release.yml`.
