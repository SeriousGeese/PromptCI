# Parcel service

A small HTTP service that tracks parcels. This file is loaded in every agent session.

## Rules for changes

These rules hold for every change, whoever makes it. They are short on purpose.

- Run `pnpm lint` before you commit.
- Run `pnpm typecheck` before you commit.
- Run `pnpm test` before you hand off a change.
- Never commit a change while a test fails.
- Never skip a failing test to make the run pass.
- Never delete a test without saying so in the pull request.
- Do not edit the files under `generated/` by hand.
- Do not import from the worker package in the API package.
- Do not add a dependency without asking first.
- Always add a test for a bug fix.
- Always update `CHANGELOG.md` when the public API changes.
- Never log a parcel's delivery address.
- Never commit secrets or `.env` files.
- Do not change a database migration that has been merged.
- Always write a new migration to change the schema.
- Never call a carrier's live API from a test.
- Always use the recorded carrier responses under `fixtures/` in tests.
- Do not catch an error without logging it or rethrowing it.
- Always validate request bodies with the schema next to the handler.
- Never return a database row from a handler without mapping it first.
- Do not use `any` in the shared package.
- Always name a status with the constants in the shared package.
- Never compare a status with a string literal.
- Do not retry a webhook more than three times.
- Always record a dropped webhook with the carrier's name.
- Never write to the reporting copy of the database.
- Do not run a report against the main database.
- Always ask before you change the state machine.
- Never force-push to `main`.
- Always open a draft pull request first.
- Do not merge your own pull request.
- Always link the ticket in the pull request description.
- Never rename a public route without a redirect.
- Always keep a handler under one screen of code.
- Never read an environment variable outside the config module.
- Always give a new config value a default that is safe in tests.
- Do not start a background job from a request handler.

The list grew out of review comments that kept coming back. A rule is added when the same comment
has been made three times.
