# Billing service

## Charges

- A charge moves through `pending`, `captured` and `refunded`; no other transition is valid.
- Capture is idempotent: look the key up before calling the payment provider.
- A failed capture is retried three times with the shared backoff helper, then parked.

## Commands

- Build from the repository root with `pnpm --filter ./services/billing build`.
- Run the unit tests from the repository root with `pnpm --filter ./services/billing test`.
- Run the contract tests with `pnpm --filter ./services/billing test:contract` before review.
- Keep helpers private to `services/billing` unless another service already needs them.

## Tests

- Provider calls are replayed from recorded responses; never call the sandbox from a test.
- A change to a charge transition needs a contract test before it is reviewed.
