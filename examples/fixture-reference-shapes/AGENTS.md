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

## Still broken

- The setup guide is `docs/missing-guide.md`.
- The template lives at `docs/NAME.md`.
- See [`docs/gone.md`](#setup) for setup.
- Build from `builds/1.2.x.md`.
- Read `docs/PATCH-NOTES.md` first.

### Add a new template

Copy the layout in `templates/base.md` first.

- Create a new config
- Mirror it in `config/missing.json`
