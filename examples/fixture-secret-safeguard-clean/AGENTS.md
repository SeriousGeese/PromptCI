# Example tool

## Setup

Run `npm install`, then `npm test` before every commit.

Snapshot tests read two environment variables: set `SNAPSHOT_UPDATE=1` to rewrite snapshots and
`TEST_LOG_LEVEL=debug` for verbose output. The dev server listens on `DEV_PORT` (default 3000).

## Working here

- Ask before adding a dependency.
- Keep changes small and run the tests after each one.
