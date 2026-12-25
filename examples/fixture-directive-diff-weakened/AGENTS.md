# AGENTS.md

Guidance for coding agents working on the Tidewater API, a small TypeScript service that books
ferry crossings. Handlers live in `src/api/` and the data layer in `src/repo/`.

## Rules

- Avoid committing secrets or `.env` files.
- You should run `pnpm test` before you push.
- Use `pnpm` for every install.
- Keep handlers free of database calls: go through `src/repo/`.

## Commands

```bash
pnpm typecheck
pnpm build
```

## Layout

The booking flow starts in `src/api/bookings.ts`. Fares are computed in `src/fares/`, which has no
I/O of its own.
