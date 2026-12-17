# Recall benchmark (seeded defects)

A set of small repositories, each seeded with one documented defect, and a runner that counts how
many of them PromptCI catches. The [precision benchmark](../precision/README.md) says how many
findings are right; this one says what the scanner misses, so removing or muting a check no longer
looks like a free improvement.

**A seeded catch rate is not field recall.** The cases are tiny, single-defect repositories written
for this benchmark. The rate says which documented defects the scanner can see in isolation, not
what share of the problems in real repositories it finds. Real repositories mix many files, many
defects and many ways of writing each one.

## Run it

```sh
pnpm build
pnpm bench:recall                         # every case, against this checkout's build
pnpm bench:recall --area imports,mcp      # some areas
pnpm bench:recall --case skills/name-uppercase
pnpm bench:recall --core ../other-worktree --json out.json
pnpm bench:recall --update                # rewrite the expectations from this run
pnpm bench:recall --update --accept-regressions   # ... including a caught case now missed
```

Each case is written into a fresh directory under the system temp directory at run time and removed
afterwards (`--keep` leaves it and prints where), so the cases never sit in this repository as
instruction files: the self-scan and the `examples/` guard do not see them. The run is offline and
deterministic. It exits 1 when a result disagrees with a committed expectation.

`pnpm test` runs the same cases through [recall.test.mjs](recall.test.mjs), against core's source.
It fails when a case expected to be caught is missed, when a clean twin is reported, and when a
known miss is now caught but still listed as one.

## Reading the number

Every case is scanned up to four times (the test runs only the first and third):

1. **Seeded, default configuration.** A finding whose id starts with one of the case's catch
   prefixes is a catch. It is **scored** if at least one such finding counts toward the health
   score, and a **hint** if all of them are unscored. The headline rate is caught / cases.
2. **Seeded, every opt-in check on** (only when step 1 caught nothing). A catch here is listed under
   "Caught only by an opt-in check" and counts as a **miss**: a default scan does not report it.
3. **Clean twin, default configuration.** The same files with only the defect fixed. Any finding with
   a catch prefix here is a false alarm and fails the test.
4. **Seeded, cross-reference hints set aside** (only when step 1 caught it), as the CLI scans by
   default. See below.

The report gives the rate overall and per area, the caught cases with the ids that caught them, and
the missed cases with their defect. Scans go through the `@promptci/core` API with no options, as
the precision benchmark does, so cross-reference hints count. The CLI sets those hints aside unless
`crossReferenceHints` is on: the runner scans each catch once more that way, marks the ones the CLI
would not print ("CLI hides"), and gives the CLI-visible count next to the caught count, in the
headline and per area.

Misses are split in three by comparing each case's catch prefixes with the core's `RULE_REGISTRY`
(a prefix matches an entry when it is that id, or the start of it):

- **A default check exists but missed it**: a prefix matches a check that is on by default. The
  scanner looks at this kind of problem and did not see this instance.
- **Only an opt-in check covers it**: the prefixes match only opt-in checks, which a default scan
  does not run. The opt-in scan in step 2 says whether turning them on would catch it.
- **No such check yet**: no prefix matches a registered check. The prefix is a guess at the id a
  future check would use.

The report also lists every catch prefix that matches no registry entry. When the real check ships
under a different id than the guess, rename the case's prefix to the shipped id: otherwise the case
never matches the new finding and stays a known miss forever, and the fix never shows up as a
number. Check that list after adding a check.

Most cases are known misses. That is the point: a known miss is a documented defect the scanner
cannot see yet, written down so that a fix shows up as a number.

## Adding a case

A case is one JSON file, `cases/<area>/<name>.json`. The area is the directory, one of `imports`,
`rules-globs`, `hooks-settings`, `permissions`, `subagents`, `commands`, `skills`, `plugins`, `mcp`,
`commands-scripts`, `config-contradictions`, `text-contradictions`, `secrets-hidden-text`,
`other-language`.

```json
{
  "area": "imports",
  "defect": "CLAUDE.md imports @docs/testing.md, and the file does not exist.",
  "source": { "url": "https://code.claude.com/docs/en/memory", "quote": "Imported files are expanded and loaded into context ..." },
  "catch": { "prefixes": ["missing-import-"] },
  "expect": "known-miss",
  "files": { "CLAUDE.md": "# Project\n\n@docs/testing.md\n" },
  "twin": { "docs/testing.md": "# Testing\n" }
}
```

- **`source`** says why it is a defect. Use vendor documentation you have read (`url`, with a verbatim
  `quote` or a `summary`), or quote both contradicting sides from the case's own files (`sides`,
  which the test checks are really in the files). Never write a case from a detector's patterns: the
  number would then measure the detectors against themselves. If the documentation does not clearly
  make something a defect, leave the case out.
- **`catch.prefixes`** are finding-id prefixes that count as a catch, taken from the
  [detector catalog](../../Docs/detector-catalog.md). A defect no check covers yet gets the prefix
  the check would plausibly use (`ai-config-<surface>-<problem>-`); rename it when the check lands.
  An optional `catch.file`, one of the seeded files, keeps only seeded findings that point at that
  file; set it on a caught case so a finding about something else in the case cannot count. The
  twin is checked on every file regardless.
- **`files`** maps a relative path to its content; **`twin`** lists only what the fix changes (a path
  set to `null` is deleted). The twin must differ from the seeded files only by the fix.
- Content is a string. Do not commit credential-shaped strings or invisible characters: write
  `{{fake:aws-access-key-id}}`, `{{fake:github-pat}}`, `{{zwsp}}` or `{{tags:text}}` and the runner
  builds them when it writes the case out.
- Leave `expect` as `known-miss`, then run `pnpm build && pnpm bench:recall --update`. That sets each
  case's `expect` to what the scan does, in place, so a branch that fixes a known miss updates its
  case in one command.
- **`twinExpect: "known-false-alarm"`** (with a `twinNote`) records a twin the scanner reports
  although the defect is fixed, for instance a rule written in another language. Only a person sets
  it: `--update` never marks a twin as a false alarm, and clears the entry once the twin is clean.
- **`recall: false`** marks a case whose only source is the claim of the check it tests
  (`"source": { "check": "..." }`), such as "no security rules found" on a file that states them in
  Chinese. Such a case guards its twin but never counts toward the catch rate.
- `--update` prints every change it makes. It refuses a `caught -> known-miss` change, leaves that
  case file alone and exits 1: that is a regression. To record one on purpose, run
  `pnpm bench:recall --update --accept-regressions` and say why in the pull request.
