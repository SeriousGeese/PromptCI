# Precision benchmark

A labelled corpus of open-source repositories and a runner that measures how many of PromptCI's
findings on them are right. Use it to show that a detector change improves precision on
repositories it was not tuned on, instead of arguing from a handful of examples.

## Run it

```sh
pnpm build
pnpm bench:precision                      # every set, compared with the v0.5.1 baseline
pnpm bench:precision --role train         # train sets only
pnpm bench:precision --set fresh2 --repo cline
pnpm bench:precision --core ../other-worktree --json out.json
```

The first run clones each repository, shallow and at its pinned commit, into a cache outside this
repository: `--cache <dir>`, `$PROMPTCI_BENCH_CACHE`, or `promptci-bench` in your user cache
directory (`$XDG_CACHE_HOME`, `%LOCALAPPDATA%` on Windows, else `~/.cache`). The corpus is hundreds
of thousands of files, so keep it off a tmpfs `/tmp`. Later runs reuse the cache, and `--offline`
refuses to clone. Clones pin `core.longpaths=true`, `core.autocrlf=true` and `core.symlinks=false`,
so Windows and Linux read the same bytes (finding ids hash file contents, and the labels were made
from Windows checkouts).
Scanning goes through the `@promptci/core` API, which writes nothing into the clones.
Shallow clones have no history, so the rename notes dead-reference findings add from `git log`
do not appear; finding ids, buckets and scoring are unaffected.

| Option | Meaning |
|---|---|
| `--set a,b` / `--role train\|holdout` / `--repo x,y` | Select repositories. |
| `--core <path>` | The build to measure: a worktree, `packages/core`, its `dist`, or `dist/index.js`. Default: this checkout. |
| `--baseline <file>` / `--no-baseline` | Compare with a summary. Default: `baseline-v0.5.1.json`. |
| `--json <file>` | Write the summary as JSON. |
| `--write-baseline <file>` | Write the summary as a new baseline. |
| `--fail-on-drop <points>` | Exit 1 if scored precision on any fully-run set falls by more than this. |
| `--label <text>` | A name for the build, shown in the report. |
| `--scoring <variants>` | Add a table of [scoring variants](#scoring-variants): `binary`, `weighted`, `weighted-scored`, or `all`. |
| `--weights <file>` | Per-check counts for the weighted variants. Default: `weights-v0.5.1.json`. |
| `--write-weights <file>` | Write per-check counts from this run's train sets (needs every train set in full). |
| `--opt-in a,b` | Turn on [opt-in checks](../../Docs/cli-reference.md#checks-config-key) (`dead-ref`, `ai-config-skill-dead-ref`, `action-pin`) at their default severity, to measure a check a default scan does not run. Not with `--write-baseline` or `--write-weights`. |

## Reading the report

Each finding is matched to a label by id; ids that repeat in one scan take labels in order. A
finding with no label left is **unlabelled**: the report lists it so someone labels it, and it is
never guessed. **Precision is right / total**, with unlabelled and unclear findings in the total,
so a change that adds findings scores lower until they are labelled.

**Scored** findings are those the health score counts (no `unscored` tag); **all** includes hints.

The set-level figures are **pooled**: every finding in the set counts once, so a repository with
many findings weighs as much as all of those findings. One noisy repository can then decide a
set's number. Beside each pooled column the table shows the **per-repo avg** (macro-average): each
repository's right / judged (judged = right + wrong + off-topic, as for the
[scoring weights](#scoring-variants)), averaged with equal weight per repository. Repositories with
nothing judged are left out of that average and counted (`2 not judged`). **Largest repo** is the
share of the set's findings (all findings) that come from its biggest repository. A per-repo
average well away from the pooled figure, or a large share, means the pooled number mostly
describes a few repositories. For holdout sets the largest repository is not named. Pooled stays
the headline: `--fail-on-drop` and the baseline comparison use pooled scored precision only, and
`--json` carries the per-repo figures as `perRepoAverage` and `largestRepo` for each set.

Against a baseline the report shows per-check changes, right findings no longer reported (a
regression to explain), findings whose label or scoring changed, and new findings. Set-level
numbers are compared only for sets run in full; `--write-baseline` needs the whole corpus.

Two runs may share a cache: each clone is built in a private directory and renamed into place. A
cached clone is reused only if it is clean, at the pinned commit, and made with the pinned config.

`baseline-v0.5.1.json` is the v0.5.1 line: audit 77%, heldout 71%, fresh 86%, fresh2 80%, fresh3
60% right on scored findings.

## Scoring variants

`--scoring` asks a different question from precision: how much of the health score comes from
real problems. For each set it reports the share of score points (severity weight x confidence,
before category caps) that come from findings labelled right, under each variant:

- `binary`: the scanner's scoring. A finding counts in full, or not at all if tagged `unscored`.
- `weighted`: every finding counts, multiplied by its check's measured weight.
- `weighted-scored`: as `weighted`, but `unscored` findings still count for nothing.

A check's weight is the 95% Wilson lower bound of right / judged (judged = right + wrong +
off-topic) on the train sets, from [`weights-v0.5.1.json`](weights-v0.5.1.json). Checks judged
fewer than 5 times keep binary scoring. Refresh the file with `--write-weights` after relabelling.

On v0.5.1 no variant beats binary on the holdout set, so the scanner keeps binary scoring:

| Set | Role | binary | weighted | weighted-scored |
|---|---|---|---|---|
| audit | train | 85% | 77% | 88% |
| heldout | train | 80% | 75% | 78% |
| fresh | train | 94% | 91% | 95% |
| fresh2 | train | 86% | 71% | 85% |
| fresh3 | holdout | 62% | 55% | 57% |

A scanner option for weighted scoring should wait for a variant that beats binary on a holdout
set it was not tuned on.

## Train and holdout

[`sets.json`](sets.json) gives each set a role:

- **train**: detector work may read these labels and findings.
- **holdout**: scan and report numbers only. Do not read its labels or tune on its findings. The
  runner lists no per-finding detail for holdout sets, and their label files keep only ids,
  buckets and severity fit.

A new unseen set is added as holdout before each release cycle. The one exception is fresh5,
which entered as train by maintainer decision so the duplicate work (#440) could read it.

## Labelling

```sh
pnpm bench:label add --set fresh4 --repo name --url https://github.com/owner/name --commit <40-hex sha>
pnpm bench:label brief --set fresh4 --repo name --out brief.md   # scan + brief for unlabelled findings
pnpm bench:label validate --set fresh4 --repo name --scan       # schema + every finding labelled
pnpm bench:label validate                                       # every corpus file, schema only
```

`add` starts a corpus file with no labels. `brief` scans the pinned commit with the built core
and writes the labelling brief: bucket definitions, the label fields, and a table of the findings
that still need a label (every finding with `--all`). Give it to a labeller who has not worked on
the detectors. `validate` checks the schema (known keys, a finding-shaped id, bucket, severity
fit; on train sets a reason of at most 200 characters and, for every right and wrong, evidence:
repository-relative `path:line` with an optional note, or the `git` command that showed it; on
holdout sets no reason or evidence). With `--scan` it also fails on findings that have no label
(one label per occurrence of an id; labels with the same id match findings in file order) and
counts labels for findings the build no longer reports, which are kept. `pnpm test` runs the schema check over the whole corpus.

## Adding a repository or a set

1. Pick repositories nobody has tuned on: public, with agent instruction files, at a fixed commit.
2. For a new set, add it to [`sets.json`](sets.json) with `"role": "holdout"`. A new unseen set is
   added before each release cycle and starts as holdout.
3. `pnpm bench:label add --set <set> --repo <name> --url <https URL> --commit <sha>` for each one.
4. `pnpm bench:label brief --set <set> --repo <name> --out brief.md`, and give the brief to a
   labeller who has not worked on the detectors. On a holdout set the committed labels keep only
   `id`, `bucket` and `severityFit`; the labeller's reasons stay outside this repository.
5. `pnpm bench:label validate --set <set> --scan` until it reports no problems.
6. Regenerate the baseline so the new set has a line to compare against:
   `pnpm bench:precision --write-baseline benchmarks/precision/baseline-<version>.json` with the
   released build (`--core`), and point `DEFAULT_BASELINE` in `scripts/bench-precision.mjs` at it.

## Promoting a set from holdout to train

Promote a holdout set once a release has been measured on it, in its own PR:

1. Change its `role` to `train` in `sets.json`.
2. Add the labeller's reasons (one short sentence each) and `path:line` evidence to its labels;
   `pnpm bench:label validate` then requires them.
3. Add a fresh holdout set before the next release, so there is always one nobody has tuned on.
4. Regenerate the scoring weights with `pnpm bench:precision --write-weights <file>`, so they
   count the promoted set too.

From then on detector work may read the set's labels and findings.

## Continuous integration

[`.github/workflows/precision.yml`](../../.github/workflows/precision.yml) runs the train sets on
pull requests that touch `packages/core/src`, the corpus or the runner, nightly, and on demand,
and the holdout sets too on version-bump pull requests (titled `chore: bump version…`, which touch
the `package.json` files), or on demand with `role: holdout` or `all`. It fails when scored
precision on any set it ran, holdout included, falls by more than 2 points against the baseline,
and writes the report to the job summary and a `precision-report` artifact. Clones are cached
between runs, keyed on the corpus files.

## Corpus files

`corpus/<set>/<repo>.json` holds the repository URL, the pinned commit, and one label per finding:

| Field | Meaning |
|---|---|
| `id` | The finding id. |
| `bucket` | `right`, `wrong`, `off_topic` (true, but not about agent instructions) or `unclear`. |
| `severityFit` | `ok`, `too_high` or `too_low`. |
| `reason` | One short sentence (train sets only). |
| `evidence` | `path:line` locations in the pinned commit (train sets only). |

No file contents from these repositories are committed; reasons are kept to one short sentence and
cite by path and line. Each repository is under its own licence, at the URL and commit given.
