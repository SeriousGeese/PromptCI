# Parcel tracker

Guidance for coding agents. `AGENTS.md` is a symlink to this file, so every agent reads the same text.

## Commands

- Install: `npm ci`
- Build: `npm run build`
- Test: `npm test`
- Lint: `npm run lint`

## Rules

- Always run `npm test` before you say a change is done.
- Never commit a file under `dist/`.
- Ask before you add a dependency.

## Release process

Never publish from a branch other than `main`.

A release starts when the maintainer on rota opens the release issue. The issue lists the merged
pull requests since the last tag, grouped by the service they touch, and names one reviewer for
each group. The reviewers read the list, not the code: the code was reviewed when it merged.

The changelog is written by hand from that list. Each entry is one sentence in the past tense
that says what a user of the tracker can now do, or what no longer goes wrong. Entries that only
matter to people who work on the tracker go under a separate heading at the end.

Always tag the release commit with `git tag -s`, so the tag carries a signature.

The build that the tag starts takes about twenty minutes. It compiles the three services, runs
the whole test suite against a fresh database, and builds one container image for each service.
The images are pushed to the staging registry first. Nothing reaches the production registry
until the smoke tests against staging have passed.

The smoke tests create a parcel, move it through every state a parcel can be in, and delete it.
They take about four minutes. When one fails, the release stops and the maintainer on rota
decides whether to fix forward or to withdraw the tag. Withdrawing a tag is rare: in the last two
years it happened twice, both times because a migration was slower on real data than on the
test database.

After the images are promoted, the maintainer closes the release issue with a link to the
changelog entry and to the dashboards for the first hour of traffic. The dashboards to watch are
the error rate of the label service and the queue depth of the notifier, because those two have
been the first to show a bad release.

A hotfix follows the same steps from a branch cut at the last tag. It carries only the fix and
its test, and it is merged back into `main` on the same day so that the next release holds it.

The release notes that go to the depots are a shorter text than the changelog. They are written
for the shift leads, who want to know what looks different on the scanner and on the wall screen.
The support team translates them into the four languages the depots use, which takes a working
day, so the notes are sent to them as soon as the release issue is opened.

Database migrations run before the new images start. A migration that needs more than a minute
on the staging copy is split into steps that each fit in a minute, and the steps are released one
by one. The staging copy is refreshed from production every Sunday night, with the delivery
addresses replaced by made-up ones.

## Layout

- `services/api`: the HTTP service. It has its own instruction file.
- `services/notifier`: sends the status mails.
- `web`: the tracking page.
