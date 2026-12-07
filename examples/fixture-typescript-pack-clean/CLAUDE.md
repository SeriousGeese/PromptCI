# Project

Clean twin for issue #281: the instructions agree with tsconfig.json and
package.json, so the TypeScript pack reports nothing.

## Conventions

- Language: TypeScript, strict mode.
- Use ES modules; never use CommonJS `require`.
- React components may use `<StrictMode>`; do not use any global state library.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
