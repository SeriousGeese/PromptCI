# Project

Clean twin for issue #318: tsconfig.json leaves `strict` unset and package.json
installs TypeScript 6, which defaults `strict` to true. The guidance below asks
for strict TypeScript, which matches, so nothing is reported.

## Conventions

- Language: TypeScript, strict mode.
- Keep `strict` on in tsconfig.json.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
