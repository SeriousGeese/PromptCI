# Tide station

Reads the tide gauges of the harbour and writes a forecast for each quay. This file is loaded in
every agent session.

In this file a paragraph often opens with a bold label that is more than one plain name: two
folder names, a name with a word around it, or a whole phrase. The rule of the paragraph comes
later and opens with a condition or with a scope. `promptci context optimize --keep sentences`
writes the label in front of the rule that stays, and the rule has to read as a rule there too.

## Folders

**`out/` vs `reports/`:** these two folders look alike, because both hold what a run leaves
behind, but they follow opposite habits. `out/` is written by the forecast job on every run, is
listed in `.gitignore`, and is emptied at the start of the next run. `reports/` holds the
write-ups that a person wrote or checked after a storm, one for each storm, and each of them is a
lasting record. When adding a new write-up, put it under `reports/` and commit it.

**The `cache/` folder:** it holds the gauge readings of the last thirty days, one file for each
gauge, so that a forecast can be made again without asking the gauges twice. If a reading in it
looks wrong, delete the file of that gauge. The job fills the folder again in about four minutes.

**Forecasts that a harbour master has signed, and that a quay has acted on:** these are what the
port authority reads after an incident, and they live in `signed/`. For a correction, write a new
file that names the one it corrects. The authority compares the two files line by line.

- **`gauges.toml` and `quays.toml`:** the first lists the gauges and the second lists the quays
  that each gauge covers. In both files, keep the entries in the order of the quay numbers. The
  job reads them once, when it starts.

The forecast job runs every ten minutes and takes its readings from the gauges over the harbour's
radio link. A gauge that does not answer within a minute is left out of that run, and the
forecast for its quays is made from the two gauges nearest to it. The link drops for a few
seconds whenever a large ship passes the northern mole, which happens about forty times a day.
The job was written for six gauges and now reads nineteen, and most of its run time goes into
waiting for the slowest of them.

A forecast is a table of water levels for the next twelve hours, one row for every ten minutes.
The quays read it on the screens of the harbour office and on the boards at the gates. The boards
show three hours and the screens show all twelve. The levels are given against the chart datum of
the harbour, which is forty centimetres under the datum of the national survey, and a visiting
pilot asks about that difference about once a month.

## Other labels

`north/` vs `south/`: When adding a gauge, put its file under the mole it stands on.

The two moles are alike — when a gauge stands on neither, ask the harbour office.

Readings older than thirty days are of no use to the job; if a script needs one, read it from the
archive.
