# Courier service

A service that plans courier routes. This file is loaded in every agent session.

The sections below link to other files of the repository with relative paths. When
`promptci context optimize` moves their text into `docs/ai/`, each link has to name the same file
from that folder.

## Commands

Run `pnpm test` before you hand off.

## How we work

Never merge a change without a review.

The full process is in [CONTRIBUTING.md](CONTRIBUTING.md), and the naming rules are in
[the style guide](./docs/style.md "Style guide"). Both were written when the team grew from three
people to nine and the habits that had worked in one room stopped being passed on by themselves.
The endpoints are listed in the [API notes][api], which the planner team keeps up to date, and the
commands every change has to pass are under [Commands](#commands) in this file.

![The three layers of the service](assets/layers.svg)

The picture shows the three layers: the planner, the dispatcher and the tracker. The planner works
out routes for the next day from the orders that are in by six in the evening. The dispatcher
assigns a route to a courier in the morning and moves stops between couriers during the day when
one of them falls behind. The tracker takes position reports from the couriers' phones and tells
the dispatcher when a stop is done or late.

<img src="assets/layers.svg" alt="The same picture, smaller" width="240">

A link with a scheme stays as it is: [the map provider's limits](https://example.com/limits). A
path in a code span is text and not a link, so `docs/style.md` stays as it is too, and so does the
link in this sample:

```markdown
See [the style guide](docs/style.md).
```

#### Review steps

A review has two readers. The first one reads for what the change does and whether the tests show
it. The second one reads for names, messages and the things a later reader will trip over. The
second reading was added after a quarter in which most of the bugs that reached couriers were
misleading messages and not wrong routes. What each reader looks for is listed in
[the style guide](docs/style.md#reviews), and the two readings are described again under
[Review steps](#review-steps) for people who arrive here from a link.

A change that touches the planner also needs a run of the replay tool, which plans a past day
again and compares the routes. The tool takes about ten minutes for a week of orders. Its output
is a table of routes that changed, with the distance of each before and after, and a reviewer reads
that table with the change. A longer total distance is not always wrong, since a route can get
longer when a late order is fitted in, but it has to be explained in the pull request.

[api]: docs/api.md
