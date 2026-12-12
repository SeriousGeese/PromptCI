# AGENTS.md

This file holds the rules for the invoicing service only. The rules for the whole repository
are in the root AGENTS.md: read that file first, then this one, and follow this one where
the two differ. Ask in the pull request when a rule here looks out of date.

## Numbering

- Invoice numbers are gapless per legal entity and are assigned in one transaction.
- Never reuse a number, and never delete an issued invoice: issue a credit note instead.
- A draft has no number until it is issued.

## Rendering

- PDFs are rendered from the stored snapshot, not from live customer data.
- Templates live in `templates/`; each locale has its own file and its own snapshot test.
- Tax lines are computed by the tax module and are never edited in a template.

## Tests

- Rendering tests compare against the PDFs in `fixtures/rendered/`; regenerate them with
  `pnpm render:fixtures` and review the diff by eye.
- Run `pnpm test` in this directory before you push.
