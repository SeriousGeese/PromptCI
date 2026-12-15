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
