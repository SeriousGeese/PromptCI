# Agent guide

This service plans the delivery rounds of a small dairy and prints the route sheets for its vans.

## Layout

- `src/generated/` — never edit these files by hand.
- `pnpm check` — always run it on a changed round.
- `pnpm lint` — run it before pushing.
- `src/prices/` — price tables; keep one table for each season.
- `src/rounds/` — rounds must not span two depots.
- The `dist/` folder is generated — rebuild it with `pnpm build`.
- Route sheets are printed at the depot — send them to the depot's printer only.
- `pnpm` — use this instead of npm.
- `src/depots/` — keep this in sync with `src/rounds/`.
- `routes.ts` — update this when you add a depot.
- `--dry-run` — use it on every planning run.
- `src/prices/seasons.json` — treat as read-only.
- `fixtures/seed/` — test rounds, never load them at a depot.
- `make seed` — load the test rounds and never run it at a depot.
- `schema.sql` — when you change a table, regenerate it with `pnpm schema`.

The planner was the first part of the service, written when the dairy had one van and a single
round through the village. Orders came in on paper slips then, and the driver sorted them by street
on the bonnet of the van each morning. The second van came with the contract for the two schools,
and with it the first route sheet: a page for each van, with the stops in the order the driver
reaches them and the crates to leave at each one.

The depots came later. The dairy rented a cold room in the next town when the rounds grew past what
one yard could load before six, and a second one by the harbour two winters after that. Each depot
keeps its own stock of crates and its own list of stops, so a round belongs to one depot and starts
and ends there. The planner reads the stops of a depot, groups them by street and by the hour a
customer asked for, and writes one round for each van that the depot has on that day.

The route sheets are printed at the depot the evening before. A sheet names the van, the driver and
the hour the van leaves, then the stops. The drivers asked for the crates to be listed by the shelf
of the van they stand on, since the shelf is what a driver looks at with a crate in each hand, so
the sheet has listed them that way since the third van. The prices are not on the sheet: the
invoices go out by post at the end of the month, from the price table of the season.

Most changes to the service are small: a depot gets a new van, a school changes its hours, a street
is closed for a week and its stops move to the round next to it. The planner takes each of these
from the depot's own file, and the sheets of the next day show it.
