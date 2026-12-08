# Project

Clean twin for issue #300: package.json has no `"type"`, tsconfig.json sets
`"module": "ESNext"`, and the guidance asks for ES modules, so the TypeScript
pack reports nothing.

## Conventions

- Language: TypeScript, strict mode.
- Use ES modules (`import` / `export`); never use `module.exports`.
- Config files like `jest.config.js` use CommonJS.
- Source files use ES modules; config files use CommonJS.
- Config files use CommonJS, but source files use ES modules.
- Our runtime doesn't use CommonJS, so use ES modules.
- We won't, for now, use CommonJS.
- We don't — for now — use CommonJS.
- Never, ever, use CommonJS.
- We can't use ESM, or CommonJS.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
