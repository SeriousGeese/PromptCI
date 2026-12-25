# AGENTS.md

Guidance for coding agents working on the Tidewater API, a small TypeScript service that books
ferry crossings. Handlers live in `src/api/` and the data layer in `src/repo/`.

## Rules

- Never commit secrets or `.env` files.
- You must run `pnpm test` before you push.
- Use `pnpm` for every install.

## Commands

The commands are in [docs/commands.md](docs/commands.md).

## Layout

The booking flow starts in `src/api/bookings.ts`. Fares are computed in `src/fares/`, which has no
I/O of its own. The layering rules are in [docs/layering.md](docs/layering.md).
