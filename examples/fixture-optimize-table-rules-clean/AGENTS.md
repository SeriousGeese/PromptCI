# Batch ledger

Instructions for agents that work on the batch ledger: the service that collects the day's
deliveries of each depot into a batch, checks it, and closes it.

## Commands

```bash
pnpm install
pnpm test
```

## Closing a batch

A batch is the list of one depot's deliveries for one day. The ledger opens it with the first
delivery and closes it in the evening, once the depot's clerk has signed the day off. Closing is
the step that cannot be taken back: a closed batch is what the invoices are written from, and a
correction after that is a new batch that refers to the old one.

The steps came one at a time, each after a day that went wrong. The audit line was added after a
batch was closed twice. The totals check followed a bank file that held one delivery more than the
ledger did. The lock was the last, after two clerks closed the same batch within a second of each
other. The order of the steps has not changed since.

The bank file arrives in the night and names every delivery the bank was paid for. The ledger reads
it before the first batch of the day opens, and keeps it until the last batch of that day has been
closed. A delivery that the bank file names and no batch holds is written to the list of open
questions, which the clerk of the depot reads in the morning.

The archive is a copy. It is written once, when the batch closes, and it is what the auditors read
at the end of the quarter. They compare it with the invoices, line by line, and a line that differs
costs the depot a day of their time. The archive was once a folder that anyone could write to, and
it became a copy that is written once after a quarter in which four of its lines had changed.

The lock belongs to the depot, not to the batch. A depot has one, and whoever holds it is the only
one who may close that depot's batches. It is given back when the batch is closed, or after five
minutes, whichever comes first, so a closing that hangs does not keep the depot shut for the night.

| Step | What it does |
| --- | --- |
| Audit | Writes the audit line of the batch. |
| Totals | Compares the totals with the bank file. |
| Lock | Takes the lock of the depot. |
| Sign-off | Reads the sign-off of the clerk. |
| Invoice | Writes the invoices of the batch. |
| Archive | Copies the closed batch to the archive. |

## Depots

| Depot | Folder |
| --- | --- |
| Harbour | The batches of the Harbour depot are in `ledger/harbour/`, one file for each day. |
| Mill | The batches of the Mill depot are in `ledger/mill/`, one file for each day. |
| Quarry | The batches of the Quarry depot are in `ledger/quarry/`, one file for each day. |
| Orchard | The batches of the Orchard depot are in `ledger/orchard/`, one file for each day. |
| Foundry | The batches of the Foundry depot are in `ledger/foundry/`, one file for each day. |
| Lock | The batches of the Lock depot are in `ledger/lock/`, one file for each day. |
| Ferry | The batches of the Ferry depot are in `ledger/ferry/`, one file for each day. |
| Granary | The batches of the Granary depot are in `ledger/granary/`, one file for each day. |
| Tannery | The batches of the Tannery depot are in `ledger/tannery/`, one file for each day. |
| Saltworks | The batches of the Saltworks depot are in `ledger/saltworks/`, one file for each day. |
| Kiln | The batches of the Kiln depot are in `ledger/kiln/`, one file for each day. |
| Weir | The batches of the Weir depot are in `ledger/weir/`, one file for each day. |
| Cooperage | The batches of the Cooperage depot are in `ledger/cooperage/`, one file for each day. |
| Ropewalk | The batches of the Ropewalk depot are in `ledger/ropewalk/`, one file for each day. |
| Smithy | The batches of the Smithy depot are in `ledger/smithy/`, one file for each day. |
| Dairy | The batches of the Dairy depot are in `ledger/dairy/`, one file for each day. |
| Brewery | The batches of the Brewery depot are in `ledger/brewery/`, one file for each day. |
| Sawmill | The batches of the Sawmill depot are in `ledger/sawmill/`, one file for each day. |
| Bakery | The batches of the Bakery depot are in `ledger/bakery/`, one file for each day. |
| Pottery | The batches of the Pottery depot are in `ledger/pottery/`, one file for each day. |
| Glassworks | The batches of the Glassworks depot are in `ledger/glassworks/`, one file for each day. |
| Bindery | The batches of the Bindery depot are in `ledger/bindery/`, one file for each day. |
| Forge | The batches of the Forge depot are in `ledger/forge/`, one file for each day. |
| Cannery | The batches of the Cannery depot are in `ledger/cannery/`, one file for each day. |
