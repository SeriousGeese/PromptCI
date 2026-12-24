# Parcel service

A small HTTP service that tracks parcels. This file is loaded in every agent session.

Run `pnpm test` before handing off.

## Project history

The service began as a script that polled one carrier's tracking page every ten minutes and wrote
the result to a spreadsheet. It was moved to a database in its first year, when the spreadsheet
passed fifty thousand rows and the nightly export began to time out.

The second carrier was added a year later. Its events came as webhooks, not as a page to poll, so
the polling loop and the webhook handler lived side by side for a while. The polling loop was
retired once the first carrier offered webhooks too, and the queue in front of the worker dates
from that change.

The status names come from the first carrier's page. They were kept when the other carriers were
added, and each carrier's own names are mapped onto them in one table. Two of the five states were
split out later: a parcel that was sent back used to be recorded as delivered, with a note.

The reporting copy of the database was added after a quarterly report held a lock for forty
minutes on a Monday morning. Since then reports read from a copy that is refreshed every night, and
the numbers in a report are one day old.

The API was a single file for its first two years. It was split into handlers by resource when the
returns flow was added, and the validation moved next to each handler at the same time. The layout
of the packages has been the same since then.

The queue in front of the worker has been a database table from the start. A message broker was
tried for a month in the third year and taken out again, because it was one more thing to run for a
few events a second. The table that holds pending events still has the column the broker needed.

The carrier with the most parcels changed its webhook format once without notice. The worker kept
running and dropped every event for a day, which is where the count of dropped events on the
dashboard comes from. That count has been watched every morning since.

The team that owns the service has changed twice. The notes above were written down by the second
team from the first team's tickets, and some dates in them are approximate.
