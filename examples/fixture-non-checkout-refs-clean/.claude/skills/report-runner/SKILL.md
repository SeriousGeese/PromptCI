---
name: report-runner
description: Run the nightly report and summarise it for the team.
---

Each run gets its own folder, `<runDir>/`. The judge input is
`<runDir>/judge/summary-blind.txt`, and `judge/blind-map.json` maps the
letters back.

The runner writes each request body to `capture/requests.jsonl`.

Diff the vendored override against `fancylib/security/manager.py`. Locate the
installed source with `pip show fancylib`.

Paths use forward slashes only (`scripts/foo.py`).

## Bundled resources

- **Examples**: `references/finance.md` for financial schemas, `references/policies.md` for company policies
- A `scripts/rotate_report.py` script would be helpful to store in the skill.

Project-level servers go in `./tool.json`; the user-level file is `~/.config/tool/tool.json`.

`report discover` scans the editor configs and `./servers.json`.

Attach recordings in the pull request body:

```md
### Before

![Before](/abs/path/before.mp4)

[notes](references/notes-template.md)
```

## Other skills and mentions

Flag names follow `flag-catalog/naming.md`. Load the `flag-catalog` skill for the rest:
its `references/reserved.md` lists the names a flag may not take.

The entry point is `@docs/overview.md`.

A `![alt](./file.png)` reference already in the body is rewritten to the upload.
