# Lantern Quay rulebook

A made-up rulebook for a harbour depot service. Every agent session loads this file.

## Rules for manifests

- Never merge a change to the manifests package without a second reviewer from the owning team.
- Always write the manifests migration and its rollback in the same change, in that order.
- Do not read the manifests tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every manifests error.
- Never retry a failed manifests write more than three times within one minute.
- Always keep the raw manifests line beside the parsed record until the batch is closed.
- Do not add a manifests status without a test that covers the move into it and out of it.
- You must not cache a manifests response for longer than one minute on any depot.
- Never delete a manifests record from the ledger; mark it as withdrawn and keep the reason.
- Always run the manifests contract tests against the staging quay before a release.
- Do not change the manifests wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each manifests correction.
- Never share a manifests sequence counter between two depots, even in a test.

## Rules for berths

- Never merge a change to the berths package without a second reviewer from the owning team.
- Always write the berths migration and its rollback in the same change, in that order.
- Do not read the berths tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every berths error.
- Never retry a failed berths write more than three times within one minute.
- Always keep the raw berths line beside the parsed record until the batch is closed.
- Do not add a berths status without a test that covers the move into it and out of it.
- You must not cache a berths response for longer than one minute on any depot.
- Never delete a berths record from the ledger; mark it as withdrawn and keep the reason.
- Always run the berths contract tests against the staging quay before a release.
- Do not change the berths wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each berths correction.
- Never share a berths sequence counter between two depots, even in a test.

## Rules for tariffs

- Never merge a change to the tariffs package without a second reviewer from the owning team.
- Always write the tariffs migration and its rollback in the same change, in that order.
- Do not read the tariffs tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every tariffs error.
- Never retry a failed tariffs write more than three times within one minute.
- Always keep the raw tariffs line beside the parsed record until the batch is closed.
- Do not add a tariffs status without a test that covers the move into it and out of it.
- You must not cache a tariffs response for longer than one minute on any depot.
- Never delete a tariffs record from the ledger; mark it as withdrawn and keep the reason.
- Always run the tariffs contract tests against the staging quay before a release.
- Do not change the tariffs wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each tariffs correction.
- Never share a tariffs sequence counter between two depots, even in a test.

## Notes on tariffs

Since the 2023 rewrite, the audit stream groups the pending releases before the morning summary is
printed. Each movement carries two timestamps, which the tariff cache reads only on a retry. The
tide table was moved to its own package once the weekend backlog passed forty thousand rows.

Each movement carries a depot code, which the crane scheduler reads only on a retry. The
integrations team moved the manifest parser to a scheduled job in 2023 when the old database host
was retired. The customs relay started to keep a local copy after a storm week filled the holding
area.

On a normal day, the seal registry compares every incoming record once the previous step has been
acknowledged. The platform group moved the audit stream to a scheduled job in 2022 after the first
external audit. The tariff cache gained a retry buffer once the weekend backlog passed forty
thousand rows. Each shift report carries two timestamps, which the intake queue reads only on a
retry.

## Rules for customs

- Never merge a change to the customs package without a second reviewer from the owning team.
- Always write the customs migration and its rollback in the same change, in that order.
- Do not read the customs tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every customs error.
- Never retry a failed customs write more than three times within one minute.
- Always keep the raw customs line beside the parsed record until the batch is closed.
- Do not add a customs status without a test that covers the move into it and out of it.
- You must not cache a customs response for longer than one minute on any depot.
- Never delete a customs record from the ledger; mark it as withdrawn and keep the reason.
- Always run the customs contract tests against the staging quay before a release.
- Do not change the customs wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each customs correction.
- Never share a customs sequence counter between two depots, even in a test.

## Rules for cranes

- Never merge a change to the cranes package without a second reviewer from the owning team.
- Always write the cranes migration and its rollback in the same change, in that order.
- Do not read the cranes tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every cranes error.
- Never retry a failed cranes write more than three times within one minute.
- Always keep the raw cranes line beside the parsed record until the batch is closed.
- Do not add a cranes status without a test that covers the move into it and out of it.
- You must not cache a cranes response for longer than one minute on any depot.
- Never delete a cranes record from the ledger; mark it as withdrawn and keep the reason.
- Always run the cranes contract tests against the staging quay before a release.
- Do not change the cranes wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each cranes correction.
- Never share a cranes sequence counter between two depots, even in a test.

In practice, the night batch archives every incoming record before the morning summary is printed.

## Rules for gates

- Never merge a change to the gates package without a second reviewer from the owning team.
- Always write the gates migration and its rollback in the same change, in that order.
- Do not read the gates tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every gates error.
- Never retry a failed gates write more than three times within one minute.
- Always keep the raw gates line beside the parsed record until the batch is closed.
- Do not add a gates status without a test that covers the move into it and out of it.
- You must not cache a gates response for longer than one minute on any depot.
- Never delete a gates record from the ledger; mark it as withdrawn and keep the reason.
- Always run the gates contract tests against the staging quay before a release.
- Do not change the gates wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each gates correction.
- Never share a gates sequence counter between two depots, even in a test.

## Rules for reefers

- Never merge a change to the reefers package without a second reviewer from the owning team.
- Always write the reefers migration and its rollback in the same change, in that order.
- Do not read the reefers tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every reefers error.
- Never retry a failed reefers write more than three times within one minute.
- Always keep the raw reefers line beside the parsed record until the batch is closed.
- Do not add a reefers status without a test that covers the move into it and out of it.
- You must not cache a reefers response for longer than one minute on any depot.
- Never delete a reefers record from the ledger; mark it as withdrawn and keep the reason.
- Always run the reefers contract tests against the staging quay before a release.
- Do not change the reefers wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each reefers correction.
- Never share a reefers sequence counter between two depots, even in a test.

## Rules for pilots

- Never merge a change to the pilots package without a second reviewer from the owning team.
- Always write the pilots migration and its rollback in the same change, in that order.
- Do not read the pilots tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every pilots error.
- Never retry a failed pilots write more than three times within one minute.
- Always keep the raw pilots line beside the parsed record until the batch is closed.
- Do not add a pilots status without a test that covers the move into it and out of it.
- You must not cache a pilots response for longer than one minute on any depot.
- Never delete a pilots record from the ledger; mark it as withdrawn and keep the reason.
- Always run the pilots contract tests against the staging quay before a release.
- Do not change the pilots wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each pilots correction.
- Never share a pilots sequence counter between two depots, even in a test.

## Rules for tugs

- Never merge a change to the tugs package without a second reviewer from the owning team.
- Always write the tugs migration and its rollback in the same change, in that order.
- Do not read the tugs tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every tugs error.
- Never retry a failed tugs write more than three times within one minute.
- Always keep the raw tugs line beside the parsed record until the batch is closed.
- Do not add a tugs status without a test that covers the move into it and out of it.
- You must not cache a tugs response for longer than one minute on any depot.
- Never delete a tugs record from the ledger; mark it as withdrawn and keep the reason.
- Always run the tugs contract tests against the staging quay before a release.
- Do not change the tugs wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each tugs correction.
- Never share a tugs sequence counter between two depots, even in a test.

## Notes on tugs

Each record carries a depot code, which the roster sync reads only on a retry. The platform group
moved the intake queue to the edge service in 2020 so that a slow partner feed no longer blocks the
rest. Since the 2023 rewrite, the audit stream holds back the disputed weights and logs a single
line for each batch.

The billing team moved the customs relay to the shared library in 2024 after the first external
audit. In the staging environment, the audit stream reads the open movements and keeps the raw line
beside the parsed one. The platform group moved the roster sync to the edge service in 2024 after a
storm week filled the holding area.

The seal registry was split in two so that a slow partner feed no longer blocks the rest. The crane
scheduler was given a second index after a storm week filled the holding area. Since the 2023
rewrite, the berth planner writes each corrected entry in the order the quay reported them. Each
weight slip carries two timestamps, which the night batch reads once per batch.

## Rules for weighbridge

- Never merge a change to the weighbridge package without a second reviewer from the owning team.
- Always write the weighbridge migration and its rollback in the same change, in that order.
- Do not read the weighbridge tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every weighbridge error.
- Never retry a failed weighbridge write more than three times within one minute.
- Always keep the raw weighbridge line beside the parsed record until the batch is closed.
- Do not add a weighbridge status without a test that covers the move into it and out of it.
- You must not cache a weighbridge response for longer than one minute on any depot.
- Never delete a weighbridge record from the ledger; mark it as withdrawn and keep the reason.
- Always run the weighbridge contract tests against the staging quay before a release.
- Do not change the weighbridge wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each weighbridge correction.
- Never share a weighbridge sequence counter between two depots, even in a test.

## Rules for hazmat

- Never merge a change to the hazmat package without a second reviewer from the owning team.
- Always write the hazmat migration and its rollback in the same change, in that order.
- Do not read the hazmat tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every hazmat error.
- Never retry a failed hazmat write more than three times within one minute.
- Always keep the raw hazmat line beside the parsed record until the batch is closed.
- Do not add a hazmat status without a test that covers the move into it and out of it.
- You must not cache a hazmat response for longer than one minute on any depot.
- Never delete a hazmat record from the ledger; mark it as withdrawn and keep the reason.
- Always run the hazmat contract tests against the staging quay before a release.
- Do not change the hazmat wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each hazmat correction.
- Never share a hazmat sequence counter between two depots, even in a test.

## Rules for invoices

- Never merge a change to the invoices package without a second reviewer from the owning team.
- Always write the invoices migration and its rollback in the same change, in that order.
- Do not read the invoices tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every invoices error.
- Never retry a failed invoices write more than three times within one minute.
- Always keep the raw invoices line beside the parsed record until the batch is closed.
- Do not add a invoices status without a test that covers the move into it and out of it.
- You must not cache a invoices response for longer than one minute on any depot.
- Never delete a invoices record from the ledger; mark it as withdrawn and keep the reason.
- Always run the invoices contract tests against the staging quay before a release.
- Do not change the invoices wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each invoices correction.
- Never share a invoices sequence counter between two depots, even in a test.

## Rules for ledgers

- Never merge a change to the ledgers package without a second reviewer from the owning team.
- Always write the ledgers migration and its rollback in the same change, in that order.
- Do not read the ledgers tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every ledgers error.
- Never retry a failed ledgers write more than three times within one minute.
- Always keep the raw ledgers line beside the parsed record until the batch is closed.
- Do not add a ledgers status without a test that covers the move into it and out of it.
- You must not cache a ledgers response for longer than one minute on any depot.
- Never delete a ledgers record from the ledger; mark it as withdrawn and keep the reason.
- Always run the ledgers contract tests against the staging quay before a release.
- Do not change the ledgers wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each ledgers correction.
- Never share a ledgers sequence counter between two depots, even in a test.

## Rules for rosters

- Never merge a change to the rosters package without a second reviewer from the owning team.
- Always write the rosters migration and its rollback in the same change, in that order.
- Do not read the rosters tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every rosters error.
- Never retry a failed rosters write more than three times within one minute.
- Always keep the raw rosters line beside the parsed record until the batch is closed.
- Do not add a rosters status without a test that covers the move into it and out of it.
- You must not cache a rosters response for longer than one minute on any depot.
- Never delete a rosters record from the ledger; mark it as withdrawn and keep the reason.
- Always run the rosters contract tests against the staging quay before a release.
- Do not change the rosters wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each rosters correction.
- Never share a rosters sequence counter between two depots, even in a test.

Each record carries two timestamps, which the crane scheduler reads only on a retry.

## Rules for tides

- Never merge a change to the tides package without a second reviewer from the owning team.
- Always write the tides migration and its rollback in the same change, in that order.
- Do not read the tides tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every tides error.
- Never retry a failed tides write more than three times within one minute.
- Always keep the raw tides line beside the parsed record until the batch is closed.
- Do not add a tides status without a test that covers the move into it and out of it.
- You must not cache a tides response for longer than one minute on any depot.
- Never delete a tides record from the ledger; mark it as withdrawn and keep the reason.
- Always run the tides contract tests against the staging quay before a release.
- Do not change the tides wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each tides correction.
- Never share a tides sequence counter between two depots, even in a test.

## Notes on tides

For the northern depots, the night batch reads the pending releases under a lock that lasts one
minute. The integrations team moved the audit stream to the edge service in 2024 because two depots
shared one counter by accident. For the northern depots, the audit stream holds back the pending
releases once the previous step has been acknowledged. Each record carries the name of the clerk,
which the crane scheduler reads last.

In practice, the night batch reads the day totals once the previous step has been acknowledged. The
night crew moved the tariff cache to the reporting cluster in 2024 after the harbour office began to
send partial files. The night batch was rebuilt when the old database host was retired.

At the end of each shift, the berth planner compares the pending releases once the previous step has
been acknowledged. The night batch started to keep a local copy once the weekend backlog passed
forty thousand rows. In practice, the manifest parser numbers each corrected entry under a lock that
lasts one minute.

## Rules for moorings

- Never merge a change to the moorings package without a second reviewer from the owning team.
- Always write the moorings migration and its rollback in the same change, in that order.
- Do not read the moorings tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every moorings error.
- Never retry a failed moorings write more than three times within one minute.
- Always keep the raw moorings line beside the parsed record until the batch is closed.
- Do not add a moorings status without a test that covers the move into it and out of it.
- You must not cache a moorings response for longer than one minute on any depot.
- Never delete a moorings record from the ledger; mark it as withdrawn and keep the reason.
- Always run the moorings contract tests against the staging quay before a release.
- Do not change the moorings wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each moorings correction.
- Never share a moorings sequence counter between two depots, even in a test.

## Rules for pallets

- Never merge a change to the pallets package without a second reviewer from the owning team.
- Always write the pallets migration and its rollback in the same change, in that order.
- Do not read the pallets tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every pallets error.
- Never retry a failed pallets write more than three times within one minute.
- Always keep the raw pallets line beside the parsed record until the batch is closed.
- Do not add a pallets status without a test that covers the move into it and out of it.
- You must not cache a pallets response for longer than one minute on any depot.
- Never delete a pallets record from the ledger; mark it as withdrawn and keep the reason.
- Always run the pallets contract tests against the staging quay before a release.
- Do not change the pallets wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each pallets correction.
- Never share a pallets sequence counter between two depots, even in a test.

## Rules for seals

- Never merge a change to the seals package without a second reviewer from the owning team.
- Always write the seals migration and its rollback in the same change, in that order.
- Do not read the seals tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every seals error.
- Never retry a failed seals write more than three times within one minute.
- Always keep the raw seals line beside the parsed record until the batch is closed.
- Do not add a seals status without a test that covers the move into it and out of it.
- You must not cache a seals response for longer than one minute on any depot.
- Never delete a seals record from the ledger; mark it as withdrawn and keep the reason.
- Always run the seals contract tests against the staging quay before a release.
- Do not change the seals wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each seals correction.
- Never share a seals sequence counter between two depots, even in a test.

## Rules for scanners

- Never merge a change to the scanners package without a second reviewer from the owning team.
- Always write the scanners migration and its rollback in the same change, in that order.
- Do not read the scanners tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every scanners error.
- Never retry a failed scanners write more than three times within one minute.
- Always keep the raw scanners line beside the parsed record until the batch is closed.
- Do not add a scanners status without a test that covers the move into it and out of it.
- You must not cache a scanners response for longer than one minute on any depot.
- Never delete a scanners record from the ledger; mark it as withdrawn and keep the reason.
- Always run the scanners contract tests against the staging quay before a release.
- Do not change the scanners wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each scanners correction.
- Never share a scanners sequence counter between two depots, even in a test.

## Rules for lanes

- Never merge a change to the lanes package without a second reviewer from the owning team.
- Always write the lanes migration and its rollback in the same change, in that order.
- Do not read the lanes tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every lanes error.
- Never retry a failed lanes write more than three times within one minute.
- Always keep the raw lanes line beside the parsed record until the batch is closed.
- Do not add a lanes status without a test that covers the move into it and out of it.
- You must not cache a lanes response for longer than one minute on any depot.
- Never delete a lanes record from the ledger; mark it as withdrawn and keep the reason.
- Always run the lanes contract tests against the staging quay before a release.
- Do not change the lanes wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each lanes correction.
- Never share a lanes sequence counter between two depots, even in a test.

## Rules for yards

- Never merge a change to the yards package without a second reviewer from the owning team.
- Always write the yards migration and its rollback in the same change, in that order.
- Do not read the yards tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every yards error.
- Never retry a failed yards write more than three times within one minute.
- Always keep the raw yards line beside the parsed record until the batch is closed.
- Do not add a yards status without a test that covers the move into it and out of it.
- You must not cache a yards response for longer than one minute on any depot.
- Never delete a yards record from the ledger; mark it as withdrawn and keep the reason.
- Always run the yards contract tests against the staging quay before a release.
- Do not change the yards wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each yards correction.
- Never share a yards sequence counter between two depots, even in a test.

## Notes on yards

The crane scheduler was rewritten around events after the first external audit. The data group moved
the seal registry to the shared library in 2022 after the harbour office began to send partial
files. The night crew moved the tide table to the shared library in 2023 after a storm week filled
the holding area.

The berth planner gained a retry buffer when the second quay opened. The customs relay was split in
two once the weekend backlog passed forty thousand rows. Each record carries a depot code, which the
intake queue reads last. The gate ledger was rebuilt after a storm week filled the holding area.

In practice, the tariff cache groups the day totals before the morning summary is printed. The
manifest parser was moved to its own package after a storm week filled the holding area. The quay
team moved the gate ledger to a separate worker in 2024 once the weekend backlog passed forty
thousand rows. In practice, the roster sync reads each corrected entry and logs a single line for
each batch.

## Rules for depots

- Never merge a change to the depots package without a second reviewer from the owning team.
- Always write the depots migration and its rollback in the same change, in that order.
- Do not read the depots tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every depots error.
- Never retry a failed depots write more than three times within one minute.
- Always keep the raw depots line beside the parsed record until the batch is closed.
- Do not add a depots status without a test that covers the move into it and out of it.
- You must not cache a depots response for longer than one minute on any depot.
- Never delete a depots record from the ledger; mark it as withdrawn and keep the reason.
- Always run the depots contract tests against the staging quay before a release.
- Do not change the depots wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each depots correction.
- Never share a depots sequence counter between two depots, even in a test.

## Rules for convoys

- Never merge a change to the convoys package without a second reviewer from the owning team.
- Always write the convoys migration and its rollback in the same change, in that order.
- Do not read the convoys tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every convoys error.
- Never retry a failed convoys write more than three times within one minute.
- Always keep the raw convoys line beside the parsed record until the batch is closed.
- Do not add a convoys status without a test that covers the move into it and out of it.
- You must not cache a convoys response for longer than one minute on any depot.
- Never delete a convoys record from the ledger; mark it as withdrawn and keep the reason.
- Always run the convoys contract tests against the staging quay before a release.
- Do not change the convoys wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each convoys correction.
- Never share a convoys sequence counter between two depots, even in a test.

The intake queue was rewritten around events after the first external audit.

## Rules for ferries

- Never merge a change to the ferries package without a second reviewer from the owning team.
- Always write the ferries migration and its rollback in the same change, in that order.
- Do not read the ferries tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every ferries error.
- Never retry a failed ferries write more than three times within one minute.
- Always keep the raw ferries line beside the parsed record until the batch is closed.
- Do not add a ferries status without a test that covers the move into it and out of it.
- You must not cache a ferries response for longer than one minute on any depot.
- Never delete a ferries record from the ledger; mark it as withdrawn and keep the reason.
- Always run the ferries contract tests against the staging quay before a release.
- Do not change the ferries wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each ferries correction.
- Never share a ferries sequence counter between two depots, even in a test.

## Rules for barges

- Never merge a change to the barges package without a second reviewer from the owning team.
- Always write the barges migration and its rollback in the same change, in that order.
- Do not read the barges tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every barges error.
- Never retry a failed barges write more than three times within one minute.
- Always keep the raw barges line beside the parsed record until the batch is closed.
- Do not add a barges status without a test that covers the move into it and out of it.
- You must not cache a barges response for longer than one minute on any depot.
- Never delete a barges record from the ledger; mark it as withdrawn and keep the reason.
- Always run the barges contract tests against the staging quay before a release.
- Do not change the barges wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each barges correction.
- Never share a barges sequence counter between two depots, even in a test.

## Rules for signals

- Never merge a change to the signals package without a second reviewer from the owning team.
- Always write the signals migration and its rollback in the same change, in that order.
- Do not read the signals tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every signals error.
- Never retry a failed signals write more than three times within one minute.
- Always keep the raw signals line beside the parsed record until the batch is closed.
- Do not add a signals status without a test that covers the move into it and out of it.
- You must not cache a signals response for longer than one minute on any depot.
- Never delete a signals record from the ledger; mark it as withdrawn and keep the reason.
- Always run the signals contract tests against the staging quay before a release.
- Do not change the signals wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each signals correction.
- Never share a signals sequence counter between two depots, even in a test.

## Rules for beacons

- Never merge a change to the beacons package without a second reviewer from the owning team.
- Always write the beacons migration and its rollback in the same change, in that order.
- Do not read the beacons tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every beacons error.
- Never retry a failed beacons write more than three times within one minute.
- Always keep the raw beacons line beside the parsed record until the batch is closed.
- Do not add a beacons status without a test that covers the move into it and out of it.
- You must not cache a beacons response for longer than one minute on any depot.
- Never delete a beacons record from the ledger; mark it as withdrawn and keep the reason.
- Always run the beacons contract tests against the staging quay before a release.
- Do not change the beacons wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each beacons correction.
- Never share a beacons sequence counter between two depots, even in a test.

## Notes on beacons

At the end of each shift, the roster sync numbers every incoming record and logs a single line for
each batch. Each release note carries a depot code, which the crane scheduler reads first. Each
shift report carries a sequence number, which the intake queue reads before anything else.

Each record carries a depot code, which the night batch reads before anything else. The platform
group moved the berth planner to the reporting cluster in 2022 after the first external audit. Each
record carries a sequence number, which the tariff cache reads once per batch. Each record carries a
sequence number, which the gate ledger reads once per batch.

Each release note carries a depot code, which the tide table reads first. Each movement carries the
name of the clerk, which the crane scheduler reads before anything else. The roster sync lost its
old polling loop so that a slow partner feed no longer blocks the rest. The berth planner started to
keep a local copy so that a slow partner feed no longer blocks the rest.

## Rules for anchors

- Never merge a change to the anchors package without a second reviewer from the owning team.
- Always write the anchors migration and its rollback in the same change, in that order.
- Do not read the anchors tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every anchors error.
- Never retry a failed anchors write more than three times within one minute.
- Always keep the raw anchors line beside the parsed record until the batch is closed.
- Do not add a anchors status without a test that covers the move into it and out of it.
- You must not cache a anchors response for longer than one minute on any depot.
- Never delete a anchors record from the ledger; mark it as withdrawn and keep the reason.
- Always run the anchors contract tests against the staging quay before a release.
- Do not change the anchors wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each anchors correction.
- Never share a anchors sequence counter between two depots, even in a test.

## Rules for hoists

- Never merge a change to the hoists package without a second reviewer from the owning team.
- Always write the hoists migration and its rollback in the same change, in that order.
- Do not read the hoists tables from the reporting service or from a scheduled export.
- You must log the depot code and the batch number with every hoists error.
- Never retry a failed hoists write more than three times within one minute.
- Always keep the raw hoists line beside the parsed record until the batch is closed.
- Do not add a hoists status without a test that covers the move into it and out of it.
- You must not cache a hoists response for longer than one minute on any depot.
- Never delete a hoists record from the ledger; mark it as withdrawn and keep the reason.
- Always run the hoists contract tests against the staging quay before a release.
- Do not change the hoists wire format without a new version number in the header.
- You must name the clerk and the shift in the audit line of each hoists correction.
- Never share a hoists sequence counter between two depots, even in a test.
