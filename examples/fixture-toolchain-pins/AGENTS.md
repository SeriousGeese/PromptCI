# AGENTS.md

Fixture: toolchain versions the instructions state that disagree with the pins (#471). Each
mention below, and each CI setup step, should give one "Possible toolchain mismatch" hint.

## Setup

Install pnpm 8 with `npm i -g pnpm@8`, then run `pnpm install`.

Use Node 18 for local development.

## Verify

Run `pnpm test` and `pnpm build` before you finish.
