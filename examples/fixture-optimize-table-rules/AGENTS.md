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

| Step | Rule |
| --- | --- |
| Audit | Never close a batch before its audit line is written. |
| Totals | You must check the totals against the bank file first. |
| Lock | Always take the depot lock before you close. |
| Sign-off | Do not close a batch that the clerk has not signed off. |
| Invoice | Never write an invoice from an open batch. |
| Archive | A closed batch must not be edited in the archive. |

## Depots

| Depot | Rule |
| --- | --- |
| Harbour | Never close a batch of the Harbour depot before its audit line is in `ledger/harbour/`. |
| Mill | Never close a batch of the Mill depot before its audit line is in `ledger/mill/`. |
| Quarry | Never close a batch of the Quarry depot before its audit line is in `ledger/quarry/`. |
| Orchard | Never close a batch of the Orchard depot before its audit line is in `ledger/orchard/`. |
| Foundry | Never close a batch of the Foundry depot before its audit line is in `ledger/foundry/`. |
| Lock | Never close a batch of the Lock depot before its audit line is in `ledger/lock/`. |
| Ferry | Never close a batch of the Ferry depot before its audit line is in `ledger/ferry/`. |
| Granary | Never close a batch of the Granary depot before its audit line is in `ledger/granary/`. |
| Tannery | Never close a batch of the Tannery depot before its audit line is in `ledger/tannery/`. |
| Saltworks | Never close a batch of the Saltworks depot before its audit line is in `ledger/saltworks/`. |
| Kiln | Never close a batch of the Kiln depot before its audit line is in `ledger/kiln/`. |
| Weir | Never close a batch of the Weir depot before its audit line is in `ledger/weir/`. |
| Cooperage | Never close a batch of the Cooperage depot before its audit line is in `ledger/cooperage/`. |
| Ropewalk | Never close a batch of the Ropewalk depot before its audit line is in `ledger/ropewalk/`. |
| Smithy | Never close a batch of the Smithy depot before its audit line is in `ledger/smithy/`. |
| Dairy | Never close a batch of the Dairy depot before its audit line is in `ledger/dairy/`. |
| Brewery | Never close a batch of the Brewery depot before its audit line is in `ledger/brewery/`. |
| Sawmill | Never close a batch of the Sawmill depot before its audit line is in `ledger/sawmill/`. |
| Bakery | Never close a batch of the Bakery depot before its audit line is in `ledger/bakery/`. |
| Pottery | Never close a batch of the Pottery depot before its audit line is in `ledger/pottery/`. |
| Glassworks | Never close a batch of the Glassworks depot before its audit line is in `ledger/glassworks/`. |
| Bindery | Never close a batch of the Bindery depot before its audit line is in `ledger/bindery/`. |
| Forge | Never close a batch of the Forge depot before its audit line is in `ledger/forge/`. |
| Cannery | Never close a batch of the Cannery depot before its audit line is in `ledger/cannery/`. |
