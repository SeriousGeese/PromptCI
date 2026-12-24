# Parcel service

A small HTTP service that tracks parcels. This file is loaded in every agent session.

## Commands

```bash
pnpm install
pnpm typecheck
pnpm test
```

Run `pnpm typecheck` before handing off.
Never commit a change while `pnpm test` fails.

#### How the test run is put together

The test command starts three workers, one for each package, and merges their coverage at the end.
Each worker gets a database of its own, named after the worker number, so two test files can write
the same table at the same time. The databases are created the first time a worker asks for one and
are dropped when the run ends, which is why the first run after a fresh clone is slower.

The typecheck uses project references. A change to the shared package rebuilds its declaration
files first and then checks the two services against them. On a warm cache this takes a few
seconds, and on a cold one about a minute, most of it spent in the shared package.

#### Flags

| Flag | What it does |
| --- | --- |
| `--watch` | Reruns the affected tests when a file changes. |
| `--coverage` | Writes an lcov report to `coverage/`. |
| `--bail` | Stops at the first failing test file. |
| `--runInBand` | Uses one worker. Slower, and the output is in file order. |

A typical session while fixing a failing test looks like this:

```text
 RUN  packages/api/tests/parcel.test.ts
 FAIL  packages/api/tests/parcel.test.ts > marks a parcel delivered
   expected 'in_transit' to be 'delivered'
 Test Files  1 failed (1)
      Tests  1 failed | 11 passed (12)
```

The summary line counts test files and tests apart, so one failing file with eleven passing tests
reads as above. The report in `coverage/` is rebuilt on every run and is not committed.

The linter and the formatter share one configuration file at the root. Both read the same ignore
list, so a generated file that the formatter skips is skipped by the linter too. The editor
settings in the repository point at the same file, which keeps a save in the editor and a run on
the command line from disagreeing about line length or quote style.

Installing takes the lockfile as it is and fails when it does not match `package.json`. That is on
purpose: a lockfile that changes during an install would make two checkouts of one commit differ.

## Architecture

The service has three packages. The API package holds the HTTP handlers and input validation. The
shared package holds the parcel types and the status state machine. The worker package reads the
carrier webhooks from a queue and applies them to parcels.

Do not import from the worker package in the API package.

A parcel moves through five states, from created to delivered or returned. The state machine in
the shared package is the one place that knows which moves are allowed, and both other packages
call it. It was written this way after an early version let the API and the worker each carry a
copy of the rules, and the copies drifted apart within a month.

Carrier webhooks arrive out of order often enough that the worker keeps the last event time for
each parcel and drops an event that is older than the one already applied. Dropped events are
counted and logged with the carrier's name, which is how the team noticed that one carrier sends
every event twice.

Storage is a single Postgres database. Parcels and their events are two tables, and the event
table is append-only. Reports read from a nightly copy, so a slow report cannot hold a lock that
the API is waiting for.

The queue between the webhook endpoint and the worker is the database too: a table of pending
events that the worker claims in batches. This was chosen over a message broker because the team
already ran Postgres and the volume is a few events a second at most. The endpoint only checks the
carrier's signature and writes the row, so a slow worker never makes a carrier's request time out.

Each package builds on its own. The API and the worker are deployed as two processes from one
image, and the shared package is compiled into both. A change to the shared package therefore
redeploys both processes, which is the reason its public surface is kept small.

Configuration is read once, at start, by one module in the shared package. The other modules take
the values they need as arguments. A test can therefore run a handler with its own settings and
needs no environment variables, and a missing setting stops the process before it serves a request.
