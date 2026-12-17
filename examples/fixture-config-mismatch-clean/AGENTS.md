# Project

Clean twin of `fixture-config-mismatch` for issue #610: the configs are the same, and every
sentence below either agrees with them or is a case the config-mismatch checks must leave alone.

## Formatting

- Use 2-space indentation.
- Prettier handles formatting; do not adjust quotes by hand.
- Use double quotes in JSON files.
- Use backticks, not double quotes, for strings with interpolation.
- Use 4-space indentation in `*.py` files.
- Omit semicolons.

## Imports

- Root code imports through the `@/` alias.
- The web app imports its own modules through the `~/` alias.
- Shared UI is imported through the `@shared/` alias.
- Internal helpers are imported through the `#lib/` alias.

## Running locally

- The dev server runs on port 3000.
- Postgres runs on port 5432.
- Requests to `/api` are proxied by the dev server to port 4000.

## Verification

- Run `pnpm test` before you finish. CI fails if line coverage drops below 80%.
- Aim for 95% coverage on new code.
- Type coverage must be at least 95%.
