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
