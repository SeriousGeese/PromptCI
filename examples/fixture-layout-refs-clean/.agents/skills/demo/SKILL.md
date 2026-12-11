---
name: demo
description: Builds the extension index and explains where its reference pages live for the agent.
---

# Demo

Concepts live in `./references/<concept>/`.

- Tools: `tools/REFERENCE.md`
- Generator: `scripts/gen-index.mjs`

From `apps/ext`:

```bash
node scripts/build-index.mjs
```
