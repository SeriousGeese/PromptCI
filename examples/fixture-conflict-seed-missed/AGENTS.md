# AGENTS.md

Fixture: contradictions the directive-conflict detector does NOT report today (#443). Each line
below has an opposite in CLAUDE.md, which imports this file. They are kept here as documented
known misses, so a change that starts to report one shows up in
packages/core/tests/conflict-seed-fixtures.test.ts.

## Stated practice against a prohibition

- This project uses Ktor for the HTTP layer.
- Our team prefers default exports.
- We squash commits before merging.

## Mirrored statements whose polarity drifted

The nightly export includes soft-deleted rows.

Hotfixes are merged back to main.

Route handlers must import the database client directly.

Snapshots are committed with the test.
