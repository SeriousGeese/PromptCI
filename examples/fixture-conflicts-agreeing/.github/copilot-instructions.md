# Copilot instructions

## Content authoring

- **Editing content in the browser? Use `npm run dev:authoring`, never `npm run dev`**, and sign in
  as the authoring user. A plain restart re-seeds the content pack.

## Migrations

- **Never use bare `npx drizzle-kit migrate` against a real DB.** `npm run db:migrate` is the one
  sanctioned migrator.
