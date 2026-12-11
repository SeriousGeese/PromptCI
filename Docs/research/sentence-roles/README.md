# Sentence-role labels (epic #412)

Hand labels behind the precision table in [Docs/sentence-roles.md](../../sentence-roles.md).

- `gold.json`: 360 sentences the grammar was tuned on.
- `val.json`: 199 further sentences, scored blind once, then used to find lexicon gaps. (200 were
  drawn; one now sits inside a code fence the layer no longer reads as prose, and was dropped.)
- `repos.json`: the repositories the sentences come from, with the commit each was read at. These
  are the precision benchmark's pinned commits, so the two share one clone cache.
- `eval-roles.mjs`: scores the built classifier against a label file.

Sentences were drawn deterministically (hash order) from instruction files of the precision
corpus's train sets only (`corpus` is the 10-repo audit set, then `heldout`, `fresh`, `fresh2`).
The holdout set used to measure the checks is not sampled here.

## Labels

| Label | Meaning |
| --- | --- |
| `D+` / `D-` | directive to do / not to do something |
| `C+` / `C-` | the same behind a leading condition |
| `X` | description |
| `E` | example or sample text |
| `Q` | question |
| `R` | reference to another document |
| `H` | heading or table cell |

The label files hold no third-party text. A record keeps the repository set, the file (whose first
path component is the repository), the line, the block kind, `h` (sha1 of `file:offset` plus the
sample's seed, `v2` for `val.json`), `t` (the first 12 hex digits of the sha1 of the sentence text)
and the label. The eval reads each sentence from the pinned clone, checks both hashes, and fails
on any drift instead of scoring a different sample. The labels are one reader's judgement: they
measure how often the grammar agrees with it.

## Running

```sh
pnpm build
node Docs/research/sentence-roles/eval-roles.mjs gold.json --show
node Docs/research/sentence-roles/eval-roles.mjs val.json
```

The first run clones the repositories in `repos.json` at their commits into the precision
benchmark's cache (`--cache <dir>`, else `$PROMPTCI_BENCH_CACHE`, else `promptci-bench` under the
system temp directory); `--offline` refuses to clone. `--show` prints each disagreement with its
sentence, read from the clone.
