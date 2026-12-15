# Agent guide

Read `docs/overview.md` before changing anything.

## References that must exist here

- Edit the project's `docs/missing-guide.md` when the API changes.
- Release tooling writes `CHANGELOG.md` and `.release-manifest.json` in each release PR.
- See the [upstream docs](https://github.com/example-org/other-docs); also update `docs/platforms.md`.
- Hook configuration lives in `.tool/hooks.json`.
- Create a branch, then update `docs/release-steps.md`.
- Do not create new modules without a row in `docs/module-index.md`.
- Check that `docs/checklist.md` exists before releasing.
- The bundle is described in `docs/bundling.md`, compiled from several sources.
- The linter scans `src/legacy/rules.ts` on every run.
- Settings come from `config/local.yaml`, falling back to `config/default.yaml`.
- Renamed in v2: `docs/setup.md` → `docs/setup-guide.md`.
- In this repo, the platform table is `guides/platforms.md`.
- `Example-Org/tooling` (this repo): keep `docs/tooling-notes.md` current.
- The importer lives in `pipelines/missing_runner.py`, the old one in `pipelines/runner.py`.
- The older guide at `docs/old-guide.md` no longer applies to this package.
- The section was removed from `docs/handlers.md` in the rewrite.
- The index has no `docs/review-rules.md` entry yet.
- Create the page from `docs/page-template.md`.
- The checker reads two files: `conf/a.json` and `conf/b.json`.
- The helper and its stub (`backend/data/pipelines/absent_runner.py/pyi`) change together.
- Route pages are files like `pages/[id].txt`; the detail page is `pages/[slug]/detail.txt`.
- Read [the runner skill](.claude/skills/report-runner/SKILL.md) first. Its `references/absent-flags.md` lists every flag.
- `other-org/site`: `ingest/ingest.py`

| Script | Replacement |
|---|---|
| `tools/weather.sh` | the `weather` service |
