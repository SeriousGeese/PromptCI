---
name: widget
description: Build the embeddable widget page. Use when the maintainer asks for a new widget or a change to its page.
---

# Widget

1. Clone the SDK for its examples: `git clone --depth 1 https://github.com/example-org/widget-sdk.git /tmp/widget-sdk`.
2. Read [the prompt notes](references/prompts.md) before you change the assistant text.

## SDK source files

Read the documentation directly from `/tmp/widget-sdk/src/`:

| File            | Contents                 |
| --------------- | ------------------------ |
| `src/app.ts`    | The `App` class          |
| `src/styles.ts` | Theme and font functions |

## Page

The page loads the widget as a module:

```html
<body>
	<div id="root"></div>
	<script type="module" src="./src/main.ts"></script>
</body>
```
