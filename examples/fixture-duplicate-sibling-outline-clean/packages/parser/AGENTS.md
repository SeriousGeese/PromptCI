# Parser

## Recovery

- A syntax error never stops the parse: the node is marked broken and parsing resumes at the next statement.
- Every broken node keeps the tokens it swallowed, so the formatter can print them back unchanged.
- Recovery points are listed in `src/recovery.ts`; add one there, not inline in a rule.

## Integration points

- **Depends on**: `@acme/tokens` (token types), `@acme/utils` (helpers), `@acme/errors` (error codes)
- **Depended on by**: `@acme/cli` (the default pipeline imports every stage)
- **Root guide section**: "Packages > Core > syntax tree"
