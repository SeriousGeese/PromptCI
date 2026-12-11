# Gadget agent guide

Tests live in `tests/` and run with `make check`.
Before committing, write a commit message that says why.

## Working rules

- When in doubt, use the default timeout.
- Do not worry about unrelated test failures on the nightly job.
- Keep a small helper next to the code it serves.
- Read the security notes on the wiki.
- **Security**: TBD
- If a check fails, report the failure instead of calling the work done.
- Read the file fully before editing it.
- Preserve existing behaviour unless the task says otherwise.
- For multi-file work, outline the approach before writing code.
