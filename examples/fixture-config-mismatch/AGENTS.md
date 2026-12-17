# Project

Fixture for issue #610: each convention below states a setting that the repository's own config
sets differently, so every config-mismatch check reports once here.

## Conventions

- Use 4-space indentation.
- Use double quotes for strings.
- Always use semicolons.
- Import shared code through the `~/` alias.

## Running locally

- Run `pnpm dev`; the dev server runs on port 4000.
- Set the `DATABSE_URL` environment variable before you start it.

## Verification

- Run `pnpm test` before you finish. CI fails if line coverage drops below 95%.
