# AGENTS.md

This monorepo uses pnpm. The desktop app in `apps/desktop` is its own yarn workspace,
outside the pnpm workspace.

## Setup

```bash
npm i -g corepack && pnpm install
pnpm build
```

## Desktop app

```bash
cd apps/desktop
yarn install
yarn run build
```

Or in one line: `cd apps/desktop && yarn add electron-store`.

To add a dependency to the desktop app, run `yarn add left-pad` in `apps/desktop`.
