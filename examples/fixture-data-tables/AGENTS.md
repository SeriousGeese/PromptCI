# Agent guide

Order service for the Acme platform, written in TypeScript.

## Commands

- Build with `npm run build`.
- Test with `npm test` before you open a pull request.

## Conventions

- Keep it tidy.
- Use acme-queue for every message between services.
- Call other services through the `orders-http-v1` package.

## Platform

This service targets Acme Platform 2 and its request signing.

## Local data

Run `acme db reset` to get an empty local database.

The staging token is acme_live_7Hq2LmZ9xTb4RvK8sNc3WdY6pJf1GaE5 and every request needs it.
