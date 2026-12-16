# fresh6 selection

fresh6 is a **holdout** set. It replaces fresh4 as the set nobody has tuned on, and it is weighted
towards Agent Skills: the skill checks (`skill-supply-chain-*`, `ai-config-skill-*`) have few or no
examples on the train sets, so their precision was only measurable on fresh4. Its repositories were
chosen by which surfaces they contain, never by PromptCI's output on them: the rule and the
candidate search below were written down (and committed) before any candidate was searched for or
scanned, and every candidate was accepted or rejected before its first scan.

## Rule

A repository qualifies if, at the pinned commit, it has an **AI instruction file**, at least
**three counted skills**, and at least **one counted skill that bundles a script**.

- **AI instruction file:** a committed `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
  `.github/copilot-instructions.md`, `.cursorrules` or a file under `.cursor/rules/`, anywhere in
  the tree outside an uncounted path (below).
- **Skill:** a committed file named `SKILL.md` (exact case) one directory below a directory named
  `skills` (`<...>/skills/<name>/SKILL.md`). The skill's directory is the directory it sits in.
- **Counted:** the `SKILL.md` is a regular file (git mode `100644` or `100755`, not a symlink),
  its blob is at least 300 bytes, and its blob SHA differs from that of every other counted skill
  (byte-identical copies count once). Skills under a path segment named `node_modules`, `vendor`,
  `third_party`, `third-party`, `fixtures`, `__fixtures__`, `testdata`, `test-fixtures`, `tests`,
  `test` or `examples` are not counted.
- **Bundles a script:** the skill's directory (at any depth) holds a regular file with one of the
  extensions `.sh`, `.bash`, `.py`, `.js`, `.mjs`, `.cjs`, `.ts`, `.rb`, `.ps1` or `.go`.

Exclusions, applied before checking the surface:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3,
  fresh4, fresh5).
- The repositories named in issues #556 to #561, and every repository in the benchmark study's
  candidate lists (`data/candidates.json` and `data/candidates.v2.json` in
  SeriousGeese/promptci-benchmark): they have recorded PromptCI findings.
- Forks, mirrors and archived repositories, and repositories with no default-branch push in the
  last 60 days.
- Repositories without an OSI licence as GitHub reports it (`NOASSERTION` or none counts as none).
- Trees that are too much for a labeller to read: GitHub `size` over 500 MB, or more than 60
  counted skills.

## Candidate search

Written before the search was run.

1. Run the code search API (`gh api -X GET search/code -f q='filename:SKILL.md path:<path>'
   -f per_page=100`, pages 1 to 3) for each of the paths `.claude/skills`, `.agents/skills`,
   `.codex/skills`, `.gemini/skills`, `.cursor/skills` and `skills`. Each hit is a (repository,
   path) pair. The queries name only a file name and a directory.
2. Keep the repositories with hits for at least three different skill directories (the only way a
   search hit can suggest three skills), drop the excluded ones, and order the rest by star count,
   highest first.
3. Walk that list in order. For each repository read its GitHub metadata and its default-branch
   tree (`gh api repos/<o>/<r>/git/trees/<sha>?recursive=1`: paths, modes, blob sizes and blob
   SHAs). Decide accept or reject from that alone.
4. For variety, accept at most three repositories per primary language (TypeScript and JavaScript
   count as one), at most one per owner, and at most three whose root holds no source code besides
   the skills (a repository that is a skill collection). A qualifying repository over a quota is
   recorded as `passed over`.
5. Stop at twelve accepted. If the list ends with fewer than eight, widen step 1 with pages 4 to
   10 of the same queries and continue.
6. Pin each accepted repository at the default-branch head read in step 3. Only after all are
   pinned and this file lists every decision: `pnpm bench:label add` for each, then the first
   scan (`pnpm bench:label validate --set fresh6 --scan`). A repository that then fails to clone
   or scan is dropped for that reason and recorded; none is dropped or added because of what the
   scan reports.

## Labelling

Done by sessions that have not worked on the detectors, were told not to read detector source or
any holdout label file, and work from `pnpm bench:label brief`. As a holdout set, the committed
labels keep only `id`, `bucket` and `severityFit`; the labellers' reasons and evidence are kept
outside this repository, ready for when the set is promoted to train.
