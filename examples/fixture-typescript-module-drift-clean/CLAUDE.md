# Project

Clean twin for issue #300: the guidance agrees with `"module": "NodeNext"` and
`"type": "module"`, so the TypeScript pack reports nothing.

## Conventions

- Language: TypeScript, strict mode.
- Write relative imports with the `.js` extension, for example `import { x } from './util.js'`.
  Never omit file extensions in imports.
- `.mts` files are ES modules; the legacy config loader is a `.cts` file and uses `require`.
- `.mts` files must not use `require`.
- No file extensions needed for CSS imports.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
