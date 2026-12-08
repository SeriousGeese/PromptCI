# Project

Clean twin for issue #300: package.json has no `"type"`, tsconfig.json sets
`"module": "ESNext"`, and the guidance asks for ES modules, so the TypeScript
pack reports nothing.

## Conventions

- Language: TypeScript, strict mode.
- Use ES modules (`import` / `export`); never use `module.exports`.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
