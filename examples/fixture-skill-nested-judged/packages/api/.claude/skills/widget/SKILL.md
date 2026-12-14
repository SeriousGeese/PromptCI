---
name: widget
description: Build the embeddable widget page. Use when the maintainer asks for a new widget or a change to its page.
---

# Widget

1. Build the page:

   ```bash
   ./scripts/build-widget.sh
   ```

2. Read [the prompt notes](references/prompts.md) before you change the assistant text.

## Source files

Read the handlers directly from `packages/api/src/`:

| File               | Contents          |
| ------------------ | ----------------- |
| `src/lib/index.ts` | The shared logic |
| `src/server.ts`    | The page's server |
