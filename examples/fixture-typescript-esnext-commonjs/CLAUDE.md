# Project

Fixture for issue #300: package.json has no `"type"`, and tsconfig.json sets
`"module": "ESNext"`, so the compiler emits ES modules. The guidance below
asks for CommonJS, so the TypeScript pack reports a module-system mismatch.

## Conventions

- Language: TypeScript, strict mode.
- Export helpers with `module.exports`.
- Use CommonJS for source files and config files.
- ESM isn't supported here, so use CommonJS.
- Don't use ESM, but use CommonJS.
- Don't use ESM — use CommonJS.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
