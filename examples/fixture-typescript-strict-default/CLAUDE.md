# Project

Fixture for issue #318: tsconfig.json leaves `strict` unset and package.json
installs TypeScript 6, which defaults `strict` to true. The convention below
contradicts that, so the TypeScript pack reports a possible strictness mismatch.

## Conventions

- TypeScript strict mode is off in this repo.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
