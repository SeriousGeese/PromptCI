# API types

API types for the `policy.example.io` (`v1`, `v1beta1`) and `reports.example.io` groups, one package
per version. The `webhooks.example.io` types are not here: they live in the external
`example.io/webhook-api` module.

## Versioning

- A served version is never removed without one release of deprecation.
- New fields are optional and have a default.
- Run `make codegen` after changing a type, and commit the generated files.
