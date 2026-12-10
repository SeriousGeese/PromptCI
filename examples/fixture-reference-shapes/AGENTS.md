# AGENTS.md

Fixture for path-reference shapes that are not claims a file exists here
(detector precision audit, Docs/research/detector-precision/). Every reference
in "Not references" must stay silent; every one in "Still broken" must be
reported.

## Not references

- For a minor release, move the changelog to `changelogs/0.MINOR.x.md`.
- Daily notes go in `notes/YYYY-MM-DD.md`.
- If `./my_project/settings.toml` extends another file, its directory is the root.
- Use the [`reverse-notes.py`](https://example.com/tools/reverse-notes.py) script.
- When asked to open a pull request, add a file named
  `AGENT_DISCLOSURE.md` to the change.
- Create `docs/new-page.md`:
- Run the scanner headless. Before calling a run clean, check `summary.json`.
- Artifacts in `scan_runs/<run-name>/`: `findings_report.md`, `summary.json`.
- **Remove `DRAFT_NOTICE.md` before opening the PR** - it marks unreviewed work.
- Settings are read from the `demo.toml`, `democonf.toml`, or `.democonf.toml` file
  closest to the source file.
- After a build, start the server with `node out/server.js`.

## Still broken

- The setup guide is `docs/missing-guide.md`.
- The template lives at `docs/NAME.md`.
- See [`docs/gone.md`](#setup) for setup.
- Build from `builds/1.2.x.md`.
- Read `docs/PATCH-NOTES.md` first.
- Do not remove `docs/keep-me.md`; other guides link to it.
- Older releases read the `legacy.toml` or `.legacy.toml` file instead.
- Start the watcher with `node tools/missing-watch.js`.
- Run `./scripts/missing-setup.sh` once.
- Remove `docs/listed.md` from the index.
- See the `AGENTS.md`, `GUIDE.md`, or `missing-real.md` file.
- Edit `src/ok.ts`, `gone.ts`, or `demo.toml` file.
- Run `node tools/missing-tool.js` and `node tasks/jobs/missing-job.js`.

### Add a new template

Copy the layout in `templates/base.md` first.

- Create a new config
- Mirror it in `config/missing.json`
