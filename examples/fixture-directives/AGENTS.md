# AGENTS.md

Guidance for coding agents working in the Harbor repository. Harbor is a small TypeScript service
that stores build artifacts. The API lives in `src/api/` and the storage layer in `src/storage/`.

## Rules

- Never commit secrets or `.env` files.
- Do not edit the generated client in `src/generated/`.
- Avoid default exports.
- You should not mock the storage layer in integration tests.
- Use `pnpm` for every install.
- Always sign off commits with `git commit -s`.
- Prefer small, focused pull requests.
- Storage adapters should be covered by a contract test.
- Run `pnpm lint` before committing, and fix
  what it reports.
- After editing `schema.sql`, regenerate the types.
- If a migration fails, stop and ask.

The storage layer never checks permissions: the API does that before it calls in. Adapters are
loaded once at start-up, so a change to one needs a restart.

What should an agent do when the cache is cold? See [docs/cache.md](docs/cache.md).

## Commands

```bash
# Type-check and test
pnpm typecheck
pnpm test --coverage
$ ./scripts/smoke.sh --fast
```

- `pnpm build`: build the service
- Run `pnpm format` when you touch Markdown.

| Command | Purpose |
| --- | --- |
| `make migrate` | Apply pending migrations |

The test run prints a summary like this:

```text
PASS  src/api/upload.test.ts
Tests  42 passed
```

## Architecture

Requests enter through the router, which validates the payload and hands it to a handler.

```bash
pnpm why fastify
```

## Before you finish

- Run the smoke test.
- Update the changelog entry.

## Changelog

- Add the upload endpoint.
- Remove the legacy adapter.
