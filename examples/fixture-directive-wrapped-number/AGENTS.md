# AGENTS.md

Guidance for coding agents working on the Tidewater API, a small TypeScript service that books
ferry crossings.

## Rules

- Always build with `scripts/build.sh`. Never run the Makefile that was retired in
  2019. It was slow back then.
- Never change a fare table unless its season ended before
  2024. Always ask the pricing team first.

## Release steps

1. Always run the linter first.
2. Never skip the booking tests that were written in
   2019. They still catch real bugs.
3. Always push the tag last.

When the build is already green, start at step 4:

4. Always run the smoke test.
5. Never publish from a laptop.

## Commands

The old test runner was removed in
2019. `pnpm test:legacy` went with it.

1. `pnpm build`
2. `pnpm test`
