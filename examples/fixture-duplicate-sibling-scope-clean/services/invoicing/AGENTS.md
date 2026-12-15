# Invoicing service

## Numbering

- Invoice numbers are gapless per legal entity and are assigned in one transaction.
- Never reuse a number, and never delete an issued invoice: issue a credit note instead.
- A draft has no number until it is issued.

## Commands

- Build from the repository root with `pnpm --filter ./services/invoicing build`.
- Run the unit tests from the repository root with `pnpm --filter ./services/invoicing test`.
- Run the contract tests with `pnpm --filter ./services/invoicing test:contract` before review.
- Keep helpers private to `services/invoicing` unless another service already needs them.

## Rendering

- PDFs are rendered from the stored snapshot, not from live customer data.
- Tax lines are computed by the tax module and are never edited in a template.
