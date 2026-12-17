# Project

Clean twin of `fixture-config-mismatch` for issue #610: the configs are the same, and every
sentence below either agrees with them or is a case the config-mismatch checks must leave alone.

## Formatting

- Use 2-space indentation.
- Prettier handles formatting; do not adjust quotes by hand.
- Use double quotes in JSON files.
- Omit semicolons.

## Imports

- Root code imports through the `@/` alias.
- The web app imports its own modules through the `~/` alias.
- Shared UI is imported through the `@shared/` alias.
- Internal helpers are imported through the `#lib/` alias.

## Running locally

- Run `pnpm dev`; the dev server runs on port 3000.
- Postgres runs on port 5432.
- Set the `DATABASE_URL` environment variable before you start it.

## Verification

- Run `pnpm test` before you finish. CI fails if line coverage drops below 80%.
- Aim for 95% coverage on new code.
