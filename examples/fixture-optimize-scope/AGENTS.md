# Ledger service

Keeps the ledger of the shop and the jobs that close its books. This file is loaded in every agent
session.

In this file a rule is often followed by a sentence that limits it or extends it. With
`promptci context optimize --keep sentences` such a sentence stays with its rule: a rule without
its exception is a wider rule than the one written here.

## Git

Never push to main. The one exception is a hotfix that the release owner approved in the release
channel. The branch was protected after a push in the middle of a month-end close took the ledger
offline for an hour, and the close had to be run again from the start the next morning.

Prefer rebase over merge. However, for release branches a merge commit is what the audit reads,
and it has to show both parents. A linear history makes a bisect of the ledger's rounding rules
short, which has mattered three times in the last year, each time for a change of one line.

Do not use force push. Unless the branch is yours and nobody else has pulled it. Force pushes
were common before the review tool kept its comments by commit, and a reviewer lost a day of
comments to one of them. The tool has since been replaced, and the rule was kept.

- **Money:** Never use floats for money. This also applies to tax rates. Amounts are whole
  numbers in the smallest unit of the currency, and a rate is a whole number of hundredths of a
  percent, so that a sum of rounded amounts is the same on every machine.
- **Dates:** Always store a date in UTC. It is converted to the zone of the shop only when it is
  shown. Reports for the tax office are the reason: they are filed in the shop's zone, and two of
  them were once filed with the day of a sale shifted by one.

The jobs that close the books run at night, one for each shop, and write a line for each account
they touch. A job that fails is run again by hand the next morning, after someone has read its
log. The logs are kept for seven years because the tax office may ask for them, and they are the
largest thing this service stores. Nobody has needed a log older than two years so far, and the
oldest ones are in cold storage that takes half a day to read from.

The review tool keeps one thread for each pull request and closes it when the branch is deleted.
Threads of the last quarter are exported to the wiki at the end of the quarter, as one page for
each pull request, and the export is what the auditors read when they ask why a rule of the
ledger changed. The export has run every quarter for four years, and its pages are never edited
afterwards.
