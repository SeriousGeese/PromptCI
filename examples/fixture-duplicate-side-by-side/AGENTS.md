# Catalog service

Message catalogs for the storefront: every error and warning a customer can see has a code here.

## Layout

- `src/catalog.ts` holds the `errors` and `warnings` tables, keyed by code.
- `src/render.ts` turns a code and its payload into the text a customer reads.
- `tests/catalog.test.ts` has one case per code.

## Adding codes

### Adding an error code

1. Add the entry to the `errors` table in `src/catalog.ts`.
2. Pick a code in the range reserved for the domain.
3. Add a test case in `tests/catalog.test.ts`.
4. Describe the code on the handbook page for its domain.

## Rendering

- A message is rendered from the stored payload, never from live customer data.
- Every locale has its own snapshot test; update the snapshot in the same change.

## Before review

### Registering an error code

1. Add the entry to the `errors` table in `src/catalog.ts`.
2. Pick a code in the range reserved for the domain.
3. Add a test case in `tests/catalog.test.ts`.
4. Describe the code on the handbook page for its domain, with an example.
