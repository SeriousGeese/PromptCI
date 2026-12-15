# AGENTS.md

This repository builds the octo framework with pnpm.

## Working on the framework

```bash
pnpm install
pnpm build
```

## What users run

The README shows users how to start their own app. Those commands run in the user's new
project, not in this repository, so they use whatever manager the user picks.

```bash
npm create octo my-app
cd my-app
npm install
npm run dev
```

Or in one line: `npx create-octo-app demo && cd demo && npm run dev`.
