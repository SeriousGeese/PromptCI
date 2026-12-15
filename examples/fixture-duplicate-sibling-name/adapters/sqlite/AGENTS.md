# SQLite adapter

## Locking

- One writer at a time: writes go through the single write queue.
- WAL mode is switched on when the file is created and never changed afterwards.
- A busy database is retried for two seconds, then the caller gets a typed error.

## Layout

- Keep this list in step with the Postgres adapter: the two packages have the same files.
- `src/driver.ts` opens connections for SQLite and owns the pool.
- `src/dialect.ts` turns a query plan into SQL; it is the only file that writes SQL text.
- `src/errors.ts` maps driver errors to the shared error codes.
- `src/migrate.ts` applies migrations in order and records each one.
- `tests/driver.test.ts` runs against a throwaway database, never a shared one.

## Types

- Dates are stored as ISO 8601 text in UTC and compared as text.
- There is no boolean column type: use an integer 0 or 1.
- A `WITHOUT ROWID` table needs an explicit primary key in the plan.
