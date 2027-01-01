# Agent guide

This service takes the orders of a small bakery and prints the labels for its boxes.

## Rules

| Never push to main. |
| Always run `pnpm test` before committing. |
| The label check takes most of ten minutes. |

- Never pipe the output of the test run into
  | tee, since it hides the exit code.

| Check | What it covers |
| ----- | -------------- |
| Unit  | Never skipped on a release branch. |
| Label | The printed label of each box. |

The label printer was the first part of the service, written when the bakery had one oven and a
single shelf of boxes. Orders came in by phone then and were typed in by whoever stood nearest to
the till. The order form came a year later, with the second oven, and the printer has read its
orders from the form's queue since. A label names the box, the day it was baked and the shelf it
goes on, in that order, since the shelf is what the driver looks for last.

The checks grew in the same way. The unit check began as three tests of the date on the label,
after a week in which every box was dated a day early. The label check came with the third shelf:
it prints a page of labels to a file and compares the page with the one kept in the repository.
Both run on the build host of the bakery, which is an old till under the counter, so a full run
takes most of ten minutes on a busy morning.

The queue between the form and the printer is a folder of small files, one for each order. It was
meant to be replaced by a real queue in the first winter and is still there, since it has not lost
an order yet. A file is taken out of the folder when its label has been printed, and a file that
is older than a day is shown on the till in red, so that somebody asks what happened to the box.

The till shows the queue as a list, newest order first, and the bakers read it from the bottom.
That was noticed in the second year and left alone, since everybody had learned it by then. A new
baker is told on the first morning, and the list has a small arrow at its foot for the same
reason. The arrow was drawn by hand and scanned, which is why it leans a little to the left.

Labels are printed in the bakery's own type, which has no figure for the number seven that a
driver can tell from a one at arm's length. Dates are for that reason printed with the name of
the month, and the shelf is printed as a letter. Nobody has asked for the sevens to be fixed.
