# Payments service

The service settles card payments for the storefront. Settlement is always idempotent. Refund
jobs are always queued. Exports are always signed. Webhooks are always verified. Logs are
always redacted.
Backups are always encrypted. Keys should rotate on their own.

## Rules

- Never log card numbers.
- AI agents MUST NOT tag individual contributors in pull requests.
- New modules must not import the legacy `billing` package.
- Until a migration is reviewed, do not run it against staging.
- Do not call the payment provider from request handlers.
- Run `pnpm test` before every push.
- Keep handlers free of business logic.
- Use the `Money` type for amounts.
