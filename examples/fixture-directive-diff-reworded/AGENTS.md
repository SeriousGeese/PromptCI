# AGENTS.md

Guidance for coding agents working on the Tidewater API, a small TypeScript service that books
ferry crossings. Handlers live in `src/api/` and the data layer in `src/repo/`.

## Rules

- Do not commit any secrets or `.env` files.
- Before you push, you must run `pnpm test`.
- Always install with `pnpm`.
- Keep database calls out of handlers: go through `src/repo/`.

## Commands

```bash
pnpm typecheck
pnpm build
```

## Layout

The booking flow starts in `src/api/bookings.ts`. Fares are computed in `src/fares/`, which has no
I/O of its own.
