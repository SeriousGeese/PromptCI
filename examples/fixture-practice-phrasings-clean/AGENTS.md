# Widget agent guide

When you change code, run these in the package directory before you open a pull request:

- `make fmt` - format the code
- `make lint` - run the linter
- `make check` - run the test suite

## Working rules

- Keep your changes minimal. Never fold a rename into an unrelated change.
- When in doubt, ask! A short question beats a wrong turn.
- If a check fails, report the failure instead of calling the work done.
- Read the file fully before editing it.
- Preserve existing behaviour unless the task says otherwise.
- For multi-file work, outline the approach before writing code.

## Review priorities

1. **Correctness** - logic errors and off-by-one bugs
2. **Security** - unchecked casts, and unescaped values
   reaching the shell
