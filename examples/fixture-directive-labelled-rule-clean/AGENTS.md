# Tide station

Reads the tide gauges of the harbour and writes a forecast for each quay. This file is loaded in
every agent session.

In this file a paragraph often opens with a bold label that is more than one plain name, and the
sentences after it open with a condition or with a scope. None of them is a rule: each says what
the station does. The one rule of this file is under "Rules".

## Folders

**`out/` vs `reports/`:** When a run ends, the forecast job writes its log to `out/`. These two
folders look alike, because both hold what a run leaves behind. `out/` is listed in `.gitignore`
and is emptied at the start of the next run. `reports/` holds the write-ups that a person wrote
or checked after a storm. When a storm has passed, the harbour office writes one of them.

**The `cache/` folder:** If a reading is older than thirty days, the job drops it. The folder
holds one file for each gauge, so that a forecast can be made again without asking the gauges
twice. The job fills the folder again in about four minutes.

**Forecasts that a harbour master has signed, and that a quay has acted on:** For each incident,
the port authority reads them. They live in `signed/`, and the authority compares a correction
with the file it corrects line by line.

- **`gauges.toml` and `quays.toml`:** In both files, the entries are in the order of the quay
  numbers. The first lists the gauges and the second lists the quays that each gauge covers. The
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

`north/` vs `south/`: When a gauge is added, its file goes under the mole it stands on.

The two moles are alike — when a gauge stands on neither, the harbour office decides.

Readings older than thirty days are of no use to the job; if a script asks for one, the archive
answers.

## Rules

Never edit a file in `signed/` after it was signed.
