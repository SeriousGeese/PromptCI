# Project

Clean twin for issue #321: tsconfig.json sets `"module": "NodeNext"` and
package.json sets `"type": "module"`. The guidance below agrees with both, so the
TypeScript pack reports nothing.

## Conventions

- Write relative imports with the `.js` extension, for example `import { x } from './util.js'`.
- A `.mts` file doesn't use `require`, and `.mts` files aren't CommonJS.
- Leave off file extensions when importing CSS.
- Omit extensions in imports of JSON files.
- Never add .js to commit messages.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
