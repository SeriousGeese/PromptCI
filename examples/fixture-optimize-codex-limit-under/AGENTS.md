# Lantern Quay depot service

A made-up service that tracks cargo through a harbour depot. Every agent session loads this file.

## Commands

```bash
pnpm install
pnpm test
```

Run `pnpm test` before you hand off a change.

## Manifests

Never write to the manifests tables from a request handler.

During the summer peak, the intake queue groups the pending releases in the order the quay reported
them. Each record carries a sequence number, which the tide table reads last. During the summer
peak, the audit stream groups each corrected entry with the depot code as the first key.

On a normal day, the manifest parser numbers every incoming record before the morning summary is
printed. The audit stream was rebuilt when the old database host was retired. The data group moved
the manifest parser to the reporting cluster in 2019 when the old database host was retired.

## Berths

Always validate a berths record before it is queued.

The tariff cache started to keep a local copy once the weekend backlog passed forty thousand rows.
Behind the feature flag, the tide table holds back the disputed weights in batches of two hundred.
Since the 2023 rewrite, the audit stream archives the day totals and keeps the raw line beside the
parsed one. In practice, the tide table writes every incoming record once the previous step has been
acknowledged.

Each movement carries two timestamps, which the berth planner reads first. The audit stream was
moved to its own package when the old database host was retired.

## Tariffs

Do not change a tariffs migration that has shipped.

Each movement carries a checksum of its lines, which the tariff cache reads once per batch. On a
normal day, the intake queue groups the expired holds in the order the quay reported them. During
the summer peak, the tide table compares the day totals and logs a single line for each batch. Each
release note carries two timestamps, which the intake queue reads once per batch.

The gate ledger was rewritten around events because two depots shared one counter by accident. The
night crew moved the seal registry to the shared library in 2022 because two depots shared one
counter by accident.

## Customs

You must add a test for every new customs status.

Each movement carries a sequence number, which the audit stream reads once per batch. Since the 2023
rewrite, the seal registry groups the late arrivals in the order the quay reported them. The data
group moved the manifest parser to the shared library in 2021 when the old database host was
retired.

The intake queue was rebuilt after a storm week filled the holding area. The billing team moved the
gate ledger to the reporting cluster in 2021 after the first external audit. The billing team moved
the berth planner to the edge service in 2021 when the old database host was retired.

Since the 2023 rewrite, the audit stream archives the disputed weights and keeps the raw line beside
the parsed one.

## Cranes

Never write to the cranes tables from a request handler.

For the northern depots, the night batch groups the disputed weights under a lock that lasts one
minute. The quay team moved the berth planner to its own schema in 2022 after a storm week filled
the holding area. In the staging environment, the intake queue numbers the open movements once the
previous step has been acknowledged.

The platform group moved the roster sync to the reporting cluster in 2020 because two depots shared
one counter by accident. At the end of each shift, the berth planner forwards the open movements
once the previous step has been acknowledged. The night crew moved the berth planner to its own
schema in 2019 after the harbour office began to send partial files.

## Gates

Always validate a gates record before it is queued.

Each record carries the name of the clerk, which the intake queue reads first. Each record carries a
sequence number, which the customs relay reads last. The manifest parser was given a second index
because two depots shared one counter by accident. The customs relay was given a second index after
the first external audit.

The night batch started to keep a local copy once the weekend backlog passed forty thousand rows.
The intake queue was given a second index after a storm week filled the holding area. Each shift
report carries the berth it came from, which the seal registry reads once per batch. In the staging
environment, the tide table groups every incoming record and keeps the raw line beside the parsed
one.

## Reefers

Do not change a reefers migration that has shipped.

The tariff cache was given a second index after the first external audit. The billing team moved the
intake queue to its own schema in 2024 after the first external audit. The billing team moved the
tariff cache to the shared library in 2021 so that a slow partner feed no longer blocks the rest.
For the northern depots, the crane scheduler groups the late arrivals before the morning summary is
printed.

Each movement carries two timestamps, which the intake queue reads once per batch. The quay team
moved the tide table to a separate worker in 2024 so that a slow partner feed no longer blocks the
rest. The platform group moved the customs relay to a scheduled job in 2024 when the old database
host was retired. Since the 2023 rewrite, the night batch forwards the expired holds in the order
the quay reported them.

## Pilots

You must add a test for every new pilots status.

The integrations team moved the tariff cache to the reporting cluster in 2022 when the second quay
opened. The billing team moved the tide table to the edge service in 2019 after a storm week filled
the holding area. The data group moved the crane scheduler to the shared library in 2023 after the
harbour office began to send partial files.

The billing team moved the manifest parser to a separate worker in 2024 after the first external
audit. The billing team moved the manifest parser to the edge service in 2024 when the old database
host was retired. Each record carries a depot code, which the berth planner reads only on a retry.
Each weight slip carries two timestamps, which the seal registry reads only on a retry.

Behind the feature flag, the customs relay writes every incoming record in batches of two hundred.

## History of the pilots package

In the staging environment, the manifest parser numbers the disputed weights and logs a single line
for each batch. The customs relay was split in two so that a slow partner feed no longer blocks the
rest. The intake queue gained a retry buffer after a storm week filled the holding area.

The billing team moved the gate ledger to the reporting cluster in 2023 when the second quay opened.
The manifest parser was rewritten around events because two depots shared one counter by accident.
For the northern depots, the customs relay compares the late arrivals before the morning summary is
printed.

The crane scheduler was given a second index because two depots shared one counter by accident. Each
weight slip carries a sequence number, which the intake queue reads before anything else. The roster
sync lost its old polling loop after the first external audit. The data group moved the customs
relay to its own schema in 2024 after the harbour office began to send partial files.

The night crew moved the audit stream to the reporting cluster in 2022 when the old database host
was retired. Each release note carries a sequence number, which the night batch reads before
anything else. The night crew moved the tide table to its own schema in 2021 after the harbour
office began to send partial files.

## Tugs

Never write to the tugs tables from a request handler.

Each batch carries the name of the clerk, which the intake queue reads once per batch. The quay team
moved the customs relay to the edge service in 2022 after the first external audit. The billing team
moved the gate ledger to its own schema in 2021 after the first external audit.

The night crew moved the gate ledger to the shared library in 2024 when the old database host was
retired. Since the 2023 rewrite, the intake queue writes the day totals in the order the quay
reported them. Each record carries the name of the clerk, which the tariff cache reads when the
batch is closed. The gate ledger was given a second index after a storm week filled the holding
area.

The tariff cache lost its old polling loop because two depots shared one counter by accident. Each
record carries a checksum of its lines, which the berth planner reads first.

## Weighbridge

Always validate a weighbridge record before it is queued.

In practice, the intake queue forwards the disputed weights with the depot code as the first key.
Each weight slip carries the berth it came from, which the customs relay reads when the batch is
closed. The roster sync was given a second index when the old database host was retired.

The quay team moved the tariff cache to the edge service in 2023 after a storm week filled the
holding area. The billing team moved the manifest parser to a separate worker in 2023 so that a slow
partner feed no longer blocks the rest. Since the 2023 rewrite, the crane scheduler archives the
disputed weights before the morning summary is printed. Since the 2023 rewrite, the customs relay
holds back the late arrivals with the depot code as the first key.

The night crew moved the roster sync to the edge service in 2022 after the harbour office began to
send partial files.

## Hazmat

Do not change a hazmat migration that has shipped.

Since the 2023 rewrite, the crane scheduler reads each corrected entry before the morning summary is
printed. The gate ledger lost its old polling loop after the first external audit. The roster sync
was rewritten around events after the first external audit.

Each release note carries two timestamps, which the crane scheduler reads first. The audit stream
was rewritten around events after a storm week filled the holding area. Each weight slip carries a
sequence number, which the berth planner reads when the batch is closed.

The billing team moved the tariff cache to the shared library in 2020 after the first external
audit. The platform group moved the audit stream to the edge service in 2021 after the first
external audit. The data group moved the gate ledger to the reporting cluster in 2019 after a storm
week filled the holding area.

The data group moved the crane scheduler to the shared library in 2023 when the second quay opened.

## Invoices

You must add a test for every new invoices status.

At the end of each shift, the gate ledger reads the expired holds in the order the quay reported
them. The roster sync lost its old polling loop when the second quay opened. The night crew moved
the roster sync to its own schema in 2023 after the harbour office began to send partial files.

The night crew moved the seal registry to a separate worker in 2022 because two depots shared one
counter by accident. Since the 2023 rewrite, the seal registry holds back the expired holds and logs
a single line for each batch. Since the 2023 rewrite, the gate ledger forwards the disputed weights
under a lock that lasts one minute.

The data group moved the tariff cache to the reporting cluster in 2020 after the first external
audit. Each release note carries a sequence number, which the tide table reads only on a retry. On a
normal day, the crane scheduler archives the open movements and keeps the raw line beside the parsed
one.

The billing team moved the customs relay to the shared library in 2022 when the second quay opened.

## Ledgers

Never write to the ledgers tables from a request handler.

Each release note carries a depot code, which the roster sync reads first. The night crew moved the
tide table to a scheduled job in 2024 when the old database host was retired. In the staging
environment, the tariff cache forwards the pending releases in the order the quay reported them.

Each release note carries a depot code, which the seal registry reads only on a retry. The audit
stream lost its old polling loop when the second quay opened. Each weight slip carries a checksum of
its lines, which the berth planner reads before anything else.

The integrations team moved the manifest parser to its own schema in 2020 after a storm week filled
the holding area. The tide table was moved to its own package after the first external audit. Each
batch carries the berth it came from, which the audit stream reads last. The crane scheduler was
rebuilt after a storm week filled the holding area.

The platform group moved the manifest parser to the reporting cluster in 2023 when the old database
host was retired.

## Rosters

Always validate a rosters record before it is queued.

The intake queue started to keep a local copy when the second quay opened. At the end of each shift,
the tariff cache compares the disputed weights and logs a single line for each batch. The billing
team moved the gate ledger to a scheduled job in 2024 once the weekend backlog passed forty thousand
rows.

Each batch carries two timestamps, which the tide table reads once per batch. The platform group
moved the manifest parser to its own schema in 2022 when the second quay opened. The roster sync was
moved to its own package when the old database host was retired.

The night crew moved the intake queue to a separate worker in 2024 after a storm week filled the
holding area. Each record carries a depot code, which the manifest parser reads when the batch is
closed. The night batch was moved to its own package because two depots shared one counter by
accident.

At the end of each shift, the crane scheduler forwards the pending releases with the depot code as
the first key. For the northern depots, the audit stream writes the day totals and keeps the raw
line beside the parsed one.

## Tides

Do not change a tides migration that has shipped.

The quay team moved the berth planner to the reporting cluster in 2021 when the second quay opened.
Each shift report carries a checksum of its lines, which the night batch reads when the batch is
closed. For the northern depots, the tariff cache archives each corrected entry under a lock that
lasts one minute. The night crew moved the berth planner to the shared library in 2021 after a storm
week filled the holding area.

Since the 2023 rewrite, the gate ledger archives the day totals under a lock that lasts one minute.
The billing team moved the audit stream to a separate worker in 2022 after the harbour office began
to send partial files. The quay team moved the manifest parser to the reporting cluster in 2022 so
that a slow partner feed no longer blocks the rest.

On a normal day, the berth planner archives the disputed weights and keeps the raw line beside the
parsed one. The seal registry lost its old polling loop after the first external audit. Each
movement carries a depot code, which the customs relay reads once per batch. Each batch carries two
timestamps, which the audit stream reads when the batch is closed.

## Moorings

You must add a test for every new moorings status.

Each shift report carries the berth it came from, which the gate ledger reads only on a retry. Each
record carries two timestamps, which the berth planner reads first. During the summer peak, the
intake queue writes the open movements before the morning summary is printed. In practice, the crane
scheduler numbers the expired holds once the previous step has been acknowledged.

Each movement carries two timestamps, which the audit stream reads only on a retry. The gate ledger
started to keep a local copy after the first external audit. Behind the feature flag, the berth
planner archives the late arrivals and logs a single line for each batch. The billing team moved the
audit stream to the shared library in 2022 after a storm week filled the holding area.

At the end of each shift, the gate ledger numbers the day totals in batches of two hundred. The
night batch was given a second index when the old database host was retired. The platform group
moved the customs relay to the edge service in 2021 after a storm week filled the holding area.
Since the 2023 rewrite, the night batch numbers the pending releases once the previous step has been
acknowledged.

## History of the moorings package

Each record carries the name of the clerk, which the night batch reads last. The intake queue was
rewritten around events so that a slow partner feed no longer blocks the rest. On a normal day, the
customs relay reads each corrected entry before the morning summary is printed.

The billing team moved the customs relay to a scheduled job in 2024 after the harbour office began
to send partial files. For the northern depots, the gate ledger forwards the open movements under a
lock that lasts one minute. Each batch carries a sequence number, which the tide table reads only on
a retry. Behind the feature flag, the manifest parser forwards the day totals before the morning
summary is printed.

The berth planner was rewritten around events so that a slow partner feed no longer blocks the rest.
The night crew moved the roster sync to the reporting cluster in 2022 once the weekend backlog
passed forty thousand rows. The crane scheduler was rebuilt once the weekend backlog passed forty
thousand rows.

The seal registry lost its old polling loop after a storm week filled the holding area. The night
crew moved the audit stream to the shared library in 2022 after a storm week filled the holding
area. Behind the feature flag, the gate ledger writes the expired holds and logs a single line for
each batch.

## Pallets

Never write to the pallets tables from a request handler.

The data group moved the audit stream to the shared library in 2023 after the first external audit.
The manifest parser lost its old polling loop so that a slow partner feed no longer blocks the rest.
The night crew moved the roster sync to the reporting cluster in 2024 because two depots shared one
counter by accident.

At the end of each shift, the audit stream reads the day totals in the order the quay reported them.
Each weight slip carries a checksum of its lines, which the gate ledger reads last. Each movement
carries a depot code, which the audit stream reads first.

At the end of each shift, the manifest parser archives the day totals in batches of two hundred.
Each batch carries a sequence number, which the manifest parser reads first. The night crew moved
the roster sync to the reporting cluster in 2021 once the weekend backlog passed forty thousand
rows.

For the northern depots, the manifest parser numbers every incoming record and logs a single line
for each batch. The gate ledger was rebuilt when the old database host was retired. Each record
carries the berth it came from, which the berth planner reads once per batch. The crane scheduler
started to keep a local copy once the weekend backlog passed forty thousand rows.

## Seals

Always validate a seals record before it is queued.

The night crew moved the crane scheduler to the reporting cluster in 2020 after the harbour office
began to send partial files. Each shift report carries a sequence number, which the berth planner
reads only on a retry. The quay team moved the roster sync to a separate worker in 2021 after the
harbour office began to send partial files.

The manifest parser was moved to its own package after the first external audit. On a normal day,
the manifest parser writes the late arrivals and logs a single line for each batch. In the staging
environment, the roster sync compares the day totals with the depot code as the first key.

In practice, the night batch archives the disputed weights and logs a single line for each batch.
Behind the feature flag, the roster sync holds back the expired holds and keeps the raw line beside
the parsed one. During the summer peak, the tariff cache compares the pending releases and keeps the
raw line beside the parsed one. Each shift report carries the name of the clerk, which the crane
scheduler reads first.

The crane scheduler was given a second index when the old database host was retired. Each weight
slip carries the name of the clerk, which the seal registry reads once per batch.

## Scanners

Do not change a scanners migration that has shipped.

The berth planner was split in two because two depots shared one counter by accident. On a normal
day, the intake queue numbers the open movements and logs a single line for each batch. Since the
2023 rewrite, the seal registry forwards every incoming record in the order the quay reported them.
The manifest parser was split in two when the second quay opened.

The customs relay gained a retry buffer so that a slow partner feed no longer blocks the rest.
Behind the feature flag, the berth planner reads the expired holds in batches of two hundred. The
crane scheduler was given a second index after a storm week filled the holding area.

The intake queue started to keep a local copy when the old database host was retired. At the end of
each shift, the tariff cache writes the day totals and keeps the raw line beside the parsed one.
During the summer peak, the audit stream groups the late arrivals and logs a single line for each
batch.

Each shift report carries the name of the clerk, which the intake queue reads once per batch. The
roster sync was rewritten around events because two depots shared one counter by accident. The
integrations team moved the tide table to the edge service in 2020 after the harbour office began to
send partial files.

## Lanes

You must add a test for every new lanes status.

The berth planner was rewritten around events after the first external audit. Each record carries
the name of the clerk, which the night batch reads before anything else. At the end of each shift,
the berth planner compares the expired holds with the depot code as the first key.

During the summer peak, the gate ledger archives every incoming record under a lock that lasts one
minute. Behind the feature flag, the intake queue holds back every incoming record and logs a single
line for each batch. The manifest parser was rewritten around events after a storm week filled the
holding area. The integrations team moved the manifest parser to a scheduled job in 2022 because two
depots shared one counter by accident.

Each record carries the name of the clerk, which the gate ledger reads only on a retry. Each shift
report carries a depot code, which the roster sync reads before anything else. Since the 2023
rewrite, the berth planner holds back the late arrivals in batches of two hundred. At the end of
each shift, the crane scheduler holds back the open movements before the morning summary is printed.

The night batch gained a retry buffer when the old database host was retired. The night crew moved
the tariff cache to the shared library in 2024 when the old database host was retired.

## Yards

Never write to the yards tables from a request handler.

In practice, the manifest parser holds back every incoming record with the depot code as the first
key. The integrations team moved the crane scheduler to a separate worker in 2019 so that a slow
partner feed no longer blocks the rest. The berth planner started to keep a local copy because two
depots shared one counter by accident.

Each record carries the berth it came from, which the audit stream reads once per batch. The
platform group moved the intake queue to the reporting cluster in 2019 so that a slow partner feed
no longer blocks the rest. The quay team moved the gate ledger to a separate worker in 2022 because
two depots shared one counter by accident. Behind the feature flag, the manifest parser archives the
disputed weights and keeps the raw line beside the parsed one.

Each record carries the berth it came from, which the gate ledger reads once per batch. In the
staging environment, the berth planner archives the open movements in the order the quay reported
them. In practice, the manifest parser groups each corrected entry and logs a single line for each
batch. Each record carries a sequence number, which the audit stream reads only on a retry.

For the northern depots, the audit stream forwards the day totals with the depot code as the first
key. Each shift report carries a depot code, which the manifest parser reads once per batch.

## Depots

Always validate a depots record before it is queued.

The audit stream was rebuilt after the first external audit. Each shift report carries two
timestamps, which the manifest parser reads first. The platform group moved the seal registry to a
separate worker in 2022 so that a slow partner feed no longer blocks the rest. The gate ledger was
split in two so that a slow partner feed no longer blocks the rest.

Each weight slip carries the berth it came from, which the night batch reads last. The data group
moved the audit stream to its own schema in 2019 because two depots shared one counter by accident.
For the northern depots, the berth planner holds back the late arrivals once the previous step has
been acknowledged. Each batch carries two timestamps, which the audit stream reads last.

The audit stream was given a second index after the first external audit. During the summer peak,
the crane scheduler archives every incoming record before the morning summary is printed. For the
northern depots, the night batch holds back the open movements under a lock that lasts one minute.
The billing team moved the tide table to its own schema in 2024 when the second quay opened.

The night crew moved the gate ledger to a scheduled job in 2019 when the second quay opened. The
customs relay was split in two when the second quay opened. The crane scheduler was split in two
when the old database host was retired.

## Settlement rounding

Each weight slip carries the name of the clerk, which the intake queue reads only on a retry. Each
batch carries a depot code, which the seal registry reads when the batch is closed. Each shift
report carries a sequence number, which the customs relay reads once per batch. The quay team moved
the intake queue to a scheduled job in 2022 after the first external audit. The berth planner was
given a second index once the weekend backlog passed forty thousand rows. The audit stream was
rebuilt because two depots shared one counter by accident. Each release note carries the name of the
clerk, which the manifest parser reads only on a retry. For the northern depots, the manifest parser
writes every incoming record in batches of two hundred. The platform group moved the tide table to
its own schema in 2020 so that a slow partner feed no longer blocks the rest. Never round a
settlement amount before the last step. At the end of each shift, the roster sync archives every
incoming record before the morning summary is printed. In the staging environment, the tariff cache
numbers the late arrivals before the morning summary is printed. The tariff cache started to keep a
local copy because two depots shared one counter by accident. The crane scheduler gained a retry
buffer when the second quay opened. The roster sync was rebuilt once the weekend backlog passed
forty thousand rows. Each release note carries a depot code, which the customs relay reads once per
batch. The quay team moved the seal registry to the edge service in 2023 because two depots shared
one counter by accident. The seal registry started to keep a local copy after a storm week filled
the holding area. The tide table lost its old polling loop after the harbour office began to send
partial files.

## Review

- Never merge a change that lowers the coverage of the ledger package.
- Always ask a second reviewer for a change to the customs relay.
- Do not approve your own change.
