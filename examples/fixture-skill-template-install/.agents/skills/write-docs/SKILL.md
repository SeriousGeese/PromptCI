---
name: write-docs
description: Writes a how-to page for a package when the user asks for new docs.
---

# write-docs

Copy [templates/how-to.md](templates/how-to.md) and fill in each `$SLOT`. Before writing, check links with the docs tool:

```bash
npx docs-link-checker@latest .
```
