---
name: report-runner
description: Run the nightly report and summarise it for the team.
---

Run `scripts/run_report.py` to build the report.

Helpers follow the `scripts/foo.py` pattern.

**Examples**: `scripts/other.py` for the summary, `scripts/second.py` for the diff.

A `scripts/summary.py` script is required for the last step.

Settings are read from `./report-settings.json`.

The indexer scans the workspace and `data/tools.json`.

Start from [the template](references/template.md).
