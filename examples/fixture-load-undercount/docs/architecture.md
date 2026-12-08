# Architecture notes

The API lives in `src/api/` and talks to the database through `src/db/`.
Keep request handlers thin: validation in `src/api/schemas/`, business rules in
`src/domain/`, persistence in `src/db/`. Never import `src/db/` from a handler.
