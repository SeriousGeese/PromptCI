# Project

Fixture for issue #321: tsconfig.json sets `"module": "NodeNext"` and package.json
sets `"type": "module"`. Each convention below holds a claim that the TypeScript
pack reads in its own clause.

## Conventions

- Omit file extensions in imports; images keep theirs.
- Leave off file extensions when importing modules.
- `.mts` files must not use `require`; `.mts` files are CommonJS.

## Verification

Run `pnpm typecheck` and `pnpm test` before you finish.
