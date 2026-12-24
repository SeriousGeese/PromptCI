# Planner app

The planner package of the courier service.

## Layout

Do not import from another package's `src` folder.

The planner is one package of three. Its own notes are in [notes.md](./notes.md), the types it
shares with the dispatcher are described in [the shared layout](../shared/layout.md), and the
process for a change is in [the contributing guide](../../CONTRIBUTING.md) at the root of the
repository.

![How the packages depend on each other](../shared/diagram.svg)

The planner depends on the shared package and on nothing else in the repository. It reads orders
from a queue, groups them by depot, and plans each depot on its own. A depot with more than a few
hundred stops is planned in two passes: a first pass that splits the stops into areas, and a second
pass that orders the stops of each area. The split was added when one depot grew past a thousand
stops and a single pass no longer finished before the couriers started.

Each pass is a pure function from stops to routes. The code that reads the queue and writes the
routes is kept in two small modules at the edges, so the passes can be run on a saved day of orders
without a queue or a database. The replay tool does that, and so do most of the tests.

Planning uses distances from a table that is rebuilt every night from the map provider. A missing
pair of stops falls back to the straight-line distance times a factor for the city, which is close
enough for ordering stops and too rough for promising a time. Times shown to customers therefore
come from the tracker and never from the planner.

The planner writes one row for each route and one for each stop on it. It never updates a row: a
new plan for a day is a new set of rows with a higher version, and the dispatcher reads the highest
version it has seen. Old versions are deleted after a week by a job that belongs to the tracker,
because the tracker is the one that needs them for late reports.

A plan is checked before it is written. The check counts the stops, compares the count with the
orders that came in, and refuses a plan that lost one. It was added after a refactoring dropped the
last stop of every route for a day, and nobody saw it until the couriers came back early.
