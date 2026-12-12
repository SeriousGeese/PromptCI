# Agent guide

The clean twin of fixture-proto-names (#507): the same commands with names this package
declares, so nothing here is an unknown command, package or script.

## Setup

Run `npm install zod` before the tests.

```sh
pnpm prettier --check .
pnpm tsc --noEmit
pnpm run format
```

## Checks

- Run `pnpm build` and `pnpm test` before you open a pull request.
- Run `pnpm run format` to format the code.
