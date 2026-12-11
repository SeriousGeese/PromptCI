---
name: unclosed-flow
description: Formats changelog entries for the release notes when a maintainer asks for a summary.
metadata:
  {
    "toolkit": { "requires": { "bins": ["changelog-fmt"] } },
---

# Unclosed flow

The metadata mapping above never closes its outer brace, so a YAML parser rejects the block.
