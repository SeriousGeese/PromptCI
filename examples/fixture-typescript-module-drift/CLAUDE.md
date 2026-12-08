# Project

Fixture for issue #300: the guidance below contradicts `"module": "NodeNext"` and
`"type": "module"`, so the TypeScript pack reports both module findings.

## Conventions

- Language: TypeScript, strict mode.
- Use extensionless relative imports, for example `import { x } from './util'`.
- Config loaders live in `.mts` files and use `require`.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
