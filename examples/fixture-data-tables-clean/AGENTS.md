# Agent guide

Order service for the Acme platform, written in TypeScript.

## Commands

- Build with `npm run build`.
- Test with `npm test` before you open a pull request.

## Conventions

- Name a handler after the event it handles, in `src/handlers/`.
- Use acme-queue for every message between services.
- Call other services through the `orders-http` package.

## Platform

This service targets Acme Platform 3 and its request signing.

## Local data

Ask before running `acme db reset`: it empties the local database.

Read the staging token from the `ACME_TOKEN` environment variable.
