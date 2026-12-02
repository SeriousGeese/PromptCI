# AGENTS.md

Fixture: rules that agree, which the conflict detector must NOT report. Both cases come from a
real scan (2026-12-02) where each fired as a "possible conflicting instruction" at 50% confidence.

## Database

**Always run `npm run db:migrate` before seeding** when the DB is new or after pulling migrations.
Never use bare `npx drizzle-kit migrate` against a real DB, because it skips the seeding guards
that `scripts/migrate.mjs` carries.
