# Printer

## Line breaking

- A group breaks all of its separators or none of them.
- Comments are attached to the nearest node before layout and never moved across a statement.
- The width budget is measured in display columns, not in characters.

## Integration points

- **Depends on**: `@acme/tokens` (token types, error codes), `@acme/errors`, `@acme/utils` (helpers)
- **Depended on by**: `@acme/cli` (the default pipeline), `@acme/playground` (the preview pane)
- **Root guide section**: "Packages > Core > output"
- **Release**: published together with the other core packages in one changeset, never on its own.
