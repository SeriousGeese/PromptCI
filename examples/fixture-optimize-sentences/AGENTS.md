# Booking service

An API that takes bookings for venues. This file is loaded in every agent session.

In this file most rules stand inside a paragraph, next to the reason for them. That is the case
`promptci context optimize --keep sentences` is for: the default keeps such a paragraph whole.

## Conventions

Handlers live in `src/handlers`, one file for each route. Never query the database from a
handler. The first version mixed queries into the handlers, and one schema change then touched
forty files, which is why every query now goes through a repository in `src/repos`.

Times are stored in UTC, as the database returns them. Always convert a time to the zone of the
venue in the serializer, at the edge of the service. A booking that crossed a daylight-saving
change was shown an hour off for two weeks before anybody wrote this down, and the fix had to
touch every report that had copied the conversion.

- **Money:** Amounts are whole numbers in the smallest unit of the currency. Do not use floating
  point for an amount. A rounding error of one cent once held up a month-end close for a day.
- **Errors:** The HTTP layer maps each error type to a status code, in one table. Throw a typed
  error from `src/errors` and let that table choose the status.
- **Logging:** Logs are structured, one JSON object for each line, and are read by a search
  service that indexes every field. Never log a card number or an email address.

**Never retry a call to the payment provider. The provider may already have charged the card.**

The queue holds one message for each booking that has to be confirmed by the venue. Messages are
kept for a week, and a message that fails five times goes to a second queue that a person reads.
That second queue was added after a venue's endpoint was down for a day and ten thousand retries
arrived at once when it came back.

Reviews go faster when the checks have run, because the reviewer then reads the change and not the
build log. Before you open a pull request, do these:

- Run the linter and fix what it reports.
- Run the tests of the package you changed.

The service was split out of a larger system three years ago. Its tables still carry the prefix of
that system, and two of them are views over tables that the old system writes. Those views are
read-only here: the old system is the owner of the venues and of their opening hours, and it
publishes a change to them as an event that this service applies to its own copy. The copy can
lag by a few seconds, which is fine for a booking page and not fine for a refund, so the refund
flow reads the old system's API directly and waits for its answer.

Feature flags are rows in a table, read once a minute. A flag is removed in the release after the
one that turned it on for everybody, and the release notes list the flags that went. Flags that
stayed for a year made two code paths that nobody could tell apart any more.

## Other

Ask before you add a dependency.
