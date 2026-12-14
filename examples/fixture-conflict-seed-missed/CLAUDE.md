@AGENTS.md

# Claude notes

## Stated practice against a prohibition

- Never use Ktor.
- Avoid default exports.
- Never squash commits before merging.

## Mirrored statements whose polarity drifted

The nightly export does not include soft-deleted rows.

Hotfixes are not merged back to main.

Route handlers must not import the database client directly.

Snapshots are never committed with the test.
