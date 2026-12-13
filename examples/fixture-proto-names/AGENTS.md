# Agent guide

This fixture names commands, packages and tools after `Object.prototype` properties (#507).
None of them is installed or defined here, so each reads as any other unknown name does.

## Setup

Run `npm install constructor` before the tests, then `npm install toString hasOwnProperty`.

```sh
npm install __proto__
pnpm constructor
pnpm toString --check
pnpm hasOwnProperty
pnpm __proto__
pnpm run constructor
npx constructor build
```

## Checks

- Run `pnpm build` and `pnpm test` before you open a pull request.
- Run `pnpm run toString` to format the code.
