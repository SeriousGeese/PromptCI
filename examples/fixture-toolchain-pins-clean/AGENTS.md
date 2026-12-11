# AGENTS.md

Fixture: toolchain versions that agree with the pins, or that the toolchain-pin hint must not
read as the version to use (#471). Nothing here should give a "Possible toolchain mismatch".

## Setup

- Node 20+ is required; `nvm use` reads `.nvmrc`.
- We test on Node 20, 22 and 24.
- Do not use pnpm 8: the lockfile needs pnpm 9.
- `structuredClone` was added in Node 17.
- MSRV is Rust 1.70; the toolchain file pins the version we develop on.
- On Python 3.11, `Path.walk()` is missing, so the scripts avoid it.

## Legacy

The legacy importer still needs Node 16. Its scripts target Python 3.9. The Node.js and Python
version checks report those two, so the toolchain-pin hint does not report them again.

## Verify

Run `pnpm test` and `pnpm build` before you finish.
