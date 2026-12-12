# AGENTS.md

This file holds the rules for the billing service only. The rules for the whole repository
are in the root AGENTS.md: read that file first, then this one, and follow this one where
the two differ. Ask in the pull request when a rule here looks out of date.

## Amounts

- Money is an integer number of minor units. Never use a float for an amount.
- Round only when rendering an amount for a person, never when storing it.
- Currency codes are ISO 4217, upper case, and stored beside every amount.

## Charges

- A charge moves through `pending`, `captured` and `refunded`; no other transition is valid.
- Capture is idempotent: look the key up before calling the payment provider.
- A failed capture is retried three times with the shared backoff helper, then parked.

## Tests

- Provider calls are replayed from `fixtures/provider/`; never call the sandbox from a test.
- Run `pnpm test` in this directory before you push.
