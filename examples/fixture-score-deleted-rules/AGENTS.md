# AGENTS.md

Guidance for coding agents working on Harbourline, a TypeScript service that schedules pilot
boats. Request handlers live in `src/http/` and the scheduling rules in `src/schedule/`.

## Rules

- Never commit secrets or `.env` files.
- Use `pnpm` for every install.

## Commands

```bash
pnpm typecheck
pnpm build
```

## Layout

A booking starts in `src/http/bookings.ts`. Tide tables are read in `src/tides/`, which has no
I/O of its own.
