# CLAUDE.md

Fixture: the near-miss twin of fixture-conflict-seed-scoped. The two scoped rules under
.claude/rules disagree about Axios, but their paths never overlap, so no session holds both; and
the scoped prohibition on Prisma covers one purpose that the always-loaded rule here does not
name. The directive-conflict detector must NOT report (#443, shape 3).

## Conventions

- Use Prisma for database access.
