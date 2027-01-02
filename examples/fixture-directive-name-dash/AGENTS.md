# Agent guide

This service plans the delivery rounds of a small dairy and prints the route sheets for its vans.

## Layout

- `src/rounds/` — build scripts for the weekly rounds
- `src/sheets/` — output writers for the route sheets
- `logs/` - log files of the vans
- `scripts/` -- release scripts
- `fixtures/` – test rounds and sheets
- `tags.ts` — tag registry of the depots

- `src/generated/` — never edit these files by hand.
- `pnpm check` — always run it on a changed round.
- `pnpm lint` — run it before pushing.
- `src/prices/` — price tables; keep one table for each season.
- `fixtures/seed/` — test rounds, never load them at a depot.
- `fixtures/prices/` — test prices (do not print them on a sheet).
- `pnpm` — build tool, use it instead of npm.
- `make sheets` — print the route sheets of the day.
- `src/depots/` — keep one file for each depot.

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
