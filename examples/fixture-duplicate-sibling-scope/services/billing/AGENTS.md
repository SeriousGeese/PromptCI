# Billing service

## Keep in step with `services/invoicing`

The billing and invoicing services were split from one codebase and still share their
retry, idempotency and audit-log code. When you change behaviour here, check whether
the same change is needed in `services/invoicing`, and say so in the pull request.

- Money is an integer number of minor units. Never use a float for an amount.
- Every write handler takes an idempotency key and stores it before doing any work.
- Retries use the shared backoff helper with jitter; do not write a sleep loop.
- Audit-log entries are append-only. Never update or delete a row in the audit table.
- A migration must run forwards and backwards on a copy of production data before review.
- Run `pnpm test` in this directory before you push, then the contract tests at the root.

Reasons to differ: a field only one service stores, or a provider only one service calls.
