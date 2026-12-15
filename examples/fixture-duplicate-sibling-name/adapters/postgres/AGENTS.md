# Postgres adapter

## Pooling

- The pool is sized from `PGPOOL_MAX`; never open a connection outside it.
- A connection that fails its health query is closed, not returned.
- Long transactions are logged after five seconds with the statement that opened them.

## Layout

- Keep this list in step with the SQLite adapter: the two packages have the same files.
- `src/driver.ts` opens connections for Postgres and owns the pool.
- `src/dialect.ts` turns a query plan into SQL; it is the only file that writes SQL text.
- `src/errors.ts` maps driver errors to the shared error codes.
- `src/migrate.ts` applies migrations in order and records each one.
- `tests/driver.test.ts` runs against a throwaway database, never a shared one.

## Types

- `timestamptz` maps to an instant; a bare `timestamp` is rejected at plan time.
- `jsonb` columns are read as parsed values, `json` columns as text.
- Arrays are supported one level deep only.
