# Payments service

## Rules

- Always validate webhook signatures before parsing the body.
- Use the Money type for amounts.
- Prefer table-driven tests.
- Avoid Redis.
- Always use tabs for indentation.
- We use `make` to run the build.
- Avoid `make release` on a laptop; CI cuts releases.

## How settlement works

The settlement worker never validates webhook signatures itself; the gateway does that first.

## How the importer works

The legacy importer uses Redis.

## Review questions

- Should new handlers avoid table-driven tests when a case needs setup?

## Formatting examples

Bad: "Never use tabs for indentation."

## Types at a glance

| Avoid | Use instead |
| --- | --- |
| the Money type for amounts | plain numbers |
