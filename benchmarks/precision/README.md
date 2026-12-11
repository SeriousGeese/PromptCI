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
repository: `$PROMPTCI_BENCH_CACHE`, `--cache <dir>`, or `promptci-bench` under the system temp
directory. Later runs reuse the cache, and `--offline` refuses to clone. Clones pin
`core.longpaths=true`, `core.autocrlf=true` and `core.symlinks=false`, so Windows and Linux read
the same bytes (finding ids hash file contents, and the labels were made from Windows checkouts).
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

## Reading the report

Each finding is matched to a label by id; ids that repeat in one scan take labels in order. A
finding with no label left is **unlabelled**: the report lists it so someone labels it, and it is
never guessed. **Precision is right / total**, with unlabelled and unclear findings in the total,
so a change that adds findings scores lower until they are labelled.

**Scored** findings are those the health score counts (no `unscored` tag); **all** includes hints.
Against a baseline the report shows per-check changes, right findings no longer reported (a
regression to explain), findings whose label or scoring changed, and new findings. Set-level
numbers are compared only for sets run in full; `--write-baseline` needs the whole corpus.

Two runs may share a cache: each clone is built in a private directory and renamed into place. A
cached clone is reused only if it is clean, at the pinned commit, and made with the pinned config.

`baseline-v0.5.1.json` is the v0.5.1 line: audit 77%, heldout 71%, fresh 86%, fresh2 80%, fresh3
60% right on scored findings.

## Train and holdout

[`sets.json`](sets.json) gives each set a role:

- **train**: detector work may read these labels and findings.
- **holdout**: scan and report numbers only. Do not read its labels or tune on its findings. The
  runner lists no per-finding detail for holdout sets, and their label files keep only ids,
  buckets and severity fit.

A new unseen set is added as holdout before each release cycle.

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
