# AGENTS.md

Fixture: rules here are always loaded; each has an opposite in a rule file that loads only for
some paths, for a different agent each time (.claude/rules with `paths`, .cursor/rules with
`globs`, .github/instructions with `applyTo`). The agent holds both sides while it works on those
paths, so the directive-conflict detector must report each of the three pairs and say one side is
loaded only for part of the work (#443, shape 3: a scoped rule against an always-loaded file).

## Conventions

- Always use Prisma for database access.
- Always run migrations through the deploy pipeline.
- Use Tailwind for styling.
