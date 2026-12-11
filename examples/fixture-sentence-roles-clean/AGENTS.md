# Payments service

The service settles card payments for the storefront. It never stores card numbers, and the
settlement worker cannot reach the public network. A refund does not reopen a settled order.
Workspace switching can never widen a token's scope. The webhook handler won't retry a failed
delivery, and the ledger never deletes a row.

## How the pieces fit

| Never does | Always does |
| --- | --- |
| Store card data | Write an audit row |
| Call the provider inline | Queue a settlement job |

## Tooling

- Use `bun install` (never `npm install`).
- Use `bun test` (not `npm test`) for the suite.
- Run `bun run lint` before a push.
- Keep handlers free of business logic.
- Prefer the `Money` type over raw numbers.
- Write a test for every bug fix.
- Document new environment variables in `.env.example`.
- If the instructions don't make sense, ask before changing code.
- When a test can't reach the sandbox, mark it skipped and say why.
- Do not log card numbers.
