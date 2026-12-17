# fresh7 selection

fresh7 is a **train** set. fresh6, the holdout, showed that most of its wrong findings sit in checks
the train sets have almost no examples of: skill-heavy repositories (overlapping skill triggers,
duplicate text across skills) and instruction files that carry an auto-generated or "do not edit"
header. fresh7 gives detector work a set of that kind it may read. Like fresh5, it enters as train,
not holdout. Its repositories are chosen by which surfaces they contain, never by PromptCI's output
on them: the rule and the candidate search below are written down (and committed) before any
candidate is searched for or scanned, and every candidate is accepted or rejected before its first
scan. Nothing about fresh6 beyond its per-check counts and its own selection record was read to
write this.

## Rule

A repository qualifies through either strand.

**Strand S (skills)**, the same surface as fresh6: at the pinned commit it has an **AI instruction
file**, at least **three counted skills**, and at least **one counted skill that bundles a
script**. The definitions of AI instruction file, skill, counted and bundles a script are those of
[fresh6.md](fresh6.md), unchanged.

**Strand H (header)**: at the pinned commit, a counted AI instruction file has, in its first
500 bytes, the phrase `do not edit` or `do not modify` (any letter case, any whitespace between the
words).

- **AI instruction file** is as in fresh6.md. **Counted** here means a regular file (git mode
  `100644` or `100755`, not a symlink) of at least 300 bytes, not under an uncounted path segment
  from fresh6.md.

Exclusions, applied before checking the surface:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3,
  fresh4, fresh5, fresh6).
- Every repository listed as examined in [fresh6.md](fresh6.md), accepted or not, so the two sets
  stay independent.
- The repositories named in issues #556 to #561, and every repository in the benchmark study's
  candidate lists (`data/candidates.json` and `data/candidates.v2.json` in
  SeriousGeese/promptci-benchmark).
- Forks, mirrors and archived repositories, and repositories with no default-branch push in the
  last 60 days.
- Repositories without an OSI licence as GitHub reports it (`NOASSERTION` or none counts as none).
- Trees that are too much for a labeller to read: GitHub `size` over 500 MB, or more than 60
  counted skills.

## Candidate search

Written before the search is run.

1. Strand S: run the code search API (`gh api -X GET search/code -f q='filename:SKILL.md
   path:<path>' -f per_page=100`, pages 1 to 10) for each of the paths `.claude/skills`,
   `.agents/skills`, `.codex/skills`, `.gemini/skills`, `.cursor/skills` and `skills`. Keep the
   repositories with hits for at least three different skill directories.
2. Strand H: run the code search API (`gh api -X GET search/code -f q='"do not edit"
   filename:<name>' -f per_page=100`, pages 1 to 3) for each of the file names `AGENTS.md`,
   `CLAUDE.md`, `GEMINI.md` and `copilot-instructions.md`, and the same four with `"do not
   modify"`.
3. Drop the excluded repositories from each strand's list and order it by star count, highest
   first.
4. Walk each list in order. For each repository read its GitHub metadata and its default-branch
   tree from a blobless shallow clone (`git clone --depth 1 --filter=blob:none`), fetching only
   the blobs the rule needs (`SKILL.md` files for strand S, the instruction files for strand H).
   Decide accept or reject from that alone.
5. Quotas: strand S stops at eight accepted, strand H at four. Across both, at most three
   repositories per primary language (TypeScript and JavaScript count as one), at most one per
   owner, and at most three skill collections (a repository whose root holds no source code
   besides the skills). A repository that qualifies for both strands is counted in the strand
   whose list reached it first. A qualifying repository over a quota is recorded as `passed over`.
6. Pin each accepted repository at the default-branch head read in step 4. Only after all are
   pinned and this file lists every decision: `pnpm bench:label add` for each, then the first scan
   (`pnpm bench:label validate --set fresh7 --scan`). A repository that then fails to clone or scan
   is dropped for that reason and recorded; none is dropped or added because of what the scan
   reports.

## Amendment to step 1 (before any candidate was examined)

Step 1 as written returned 3,507 repositories, 141 of them with hits in three or more skill
directories, and every one of the 141 was already examined for fresh6 (the code search reaches
only the first 1,000 hits of a query, so the same queries return the same population). Strand S
had no candidates. Nothing was read from any repository at that point beyond its name in the
search results. Step 1 is therefore widened by slicing each query by file size, which reaches
past the 1,000-hit cap without choosing by content:

1. (amended) For each of the six paths, run `filename:SKILL.md path:<path> size:<range>` for the
   ranges `300..1500`, `1501..4000`, `4001..8000` and `>8000`, pages 1 to 5. Pool the hits with
   those of the original step 1, and keep the repositories with hits for at least three different
   skill directories.

Steps 2 to 6 are unchanged.

## How the search ran

Not run yet.
