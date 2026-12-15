# Invoicing service

## Numbering

- Invoice numbers are gapless per legal entity and are assigned in one transaction.
- Never reuse a number, and never delete an issued invoice: issue a credit note instead.
- A draft has no number until it is issued.

## Money and writes

- Money is an integer number of minor units. Never use a float for an amount.
- Every write handler takes an idempotency key and stores it before doing any work.
- Retries use the shared backoff helper with full jitter; do not write a sleep loop.
- Audit-log entries are append-only. Never update or delete a row in the audit-log table.

## Rendering

- PDFs are rendered from the stored snapshot, not from live customer data.
- Tax lines are computed by the tax module and are never edited in a template.
