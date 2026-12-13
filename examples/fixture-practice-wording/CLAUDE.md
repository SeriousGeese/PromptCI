# Sprocket notes for Claude Code

Near misses: each line shares words with a working rule but is not one.

- Keep the scope list minimal when you request an OAuth token.
- Variables in block scope are small and short-lived.
- Verify your signing key before committing.
- No need to verify the tests before committing a docs-only change.
- Tests live in `tests/`; the build output goes to `dist/`.
