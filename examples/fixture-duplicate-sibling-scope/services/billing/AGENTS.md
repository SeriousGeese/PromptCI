# Billing service

## Charges

- A charge moves through `pending`, `captured` and `refunded`; no other transition is valid.
- Capture is idempotent: look the key up before calling the payment provider.
- A failed capture is retried three times with the shared backoff helper, then parked.

## Money and writes

- Money is an integer number of minor units. Never use a float for an amount.
- Every write handler takes an idempotency key and stores it before doing any work.
- Retries use the shared backoff helper with jitter; do not write a sleep loop.
- Audit-log entries are append-only. Never update or delete a row in the audit table.

## Tests

- Provider calls are replayed from recorded responses; never call the sandbox from a test.
- A change to a charge transition needs a contract test before it is reviewed.
