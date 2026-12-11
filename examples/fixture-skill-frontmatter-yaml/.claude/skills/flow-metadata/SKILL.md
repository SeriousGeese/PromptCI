---
name: flow-metadata
description: Formats changelog entries for the release notes when a maintainer asks for a summary.
metadata:
  {
    "toolkit":
      {
        "requires": { "bins": ["changelog-fmt"] },
        "setup":
          [
            {
              "id": "pip",
              "package": "changelog-fmt",
              "label": "Install the formatter (pip)",
            },
          ],
      },
  }
allowed-tools: [Read,
  Grep,
  Glob,
]
---

# Flow metadata

Read the latest entries in the changelog and group them by type before writing the summary.
