---
name: digest
description: Summarises a downloaded CI report bundle into a short digest for reviewers
---

# Digest

Download the bundle as described in [references/fetch.md](references/fetch.md),
then read `report-bundle/summary.json` from it (must stay silent).

Still broken (must be reported):

- Compare it with `report-bundle/baseline.json`.
- Prepare the bundle with `scripts/prepare.py`, which the skill ships as
  `$CLAUDE_SKILL_DIR/scripts/prepare.py`.
- Read `src/gone.ts` for the parser.
