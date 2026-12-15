# Policy engine

## Commands

- Build with `make build`.
- Run the unit tests with `make test`.

## API types

API types for the `policy.example.io` and `reports.example.io` groups live in `api/`, one package
per version. The `webhooks.example.io` types are not there: they live in the external
`example.io/webhook-api` module. See `api/AGENTS.md` for the versioning rules.

## Reviews

- One approval from a code owner is needed before merging.
- A change to generated code is reviewed together with the change to its source.
