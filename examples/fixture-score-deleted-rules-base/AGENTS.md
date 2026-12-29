# AGENTS.md

Guidance for coding agents working on Harbourline, a TypeScript service that schedules pilot
boats. Request handlers live in `src/http/` and the scheduling rules in `src/schedule/`.

## Rules

- Never commit secrets or `.env` files.
- Use `pnpm` for every install.

## Before you open a pull request

- Never push to `main`: open a pull request and wait for the checks.
- You must run `pnpm test` and fix every failure it reports.
- Keep handlers free of database calls: go through `src/store/`.

## Commands

```bash
pnpm typecheck
pnpm build
```

## Review checklist

- Never push to `main`: open a pull request and wait for the checks.
- You must run `pnpm test` and fix every failure it reports.
- Keep handlers free of database calls: go through `src/store/`.

## Layout

A booking starts in `src/http/bookings.ts`. Tide tables are read in `src/tides/`, which has no
I/O of its own.
