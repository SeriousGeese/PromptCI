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
