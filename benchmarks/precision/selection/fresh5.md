# fresh5 selection (#440)

fresh5 is a **train** set, by maintainer decision: it was built so the sibling-directory duplicate
work (#440) has a set it may read. Its repositories were chosen by which surfaces they contain,
never by PromptCI's output on them: the rule and the candidate search below were written down (and
committed) before any candidate was searched for or scanned, and every candidate was accepted or
rejected before its first scan.

## Rule

A repository qualifies if, at the pinned commit, it has **counted instruction files in at least
three directories, of which at least two are side by side**.

- **Instruction file:** a committed file named `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` (any letter
  case), anywhere in the tree. Its directory is the directory it sits in.
- **Counted:** the file is a regular file (git mode `100644` or `100755`, not a symlink), its blob
  is at least 400 bytes, it is not a pointer (a file whose only content is an import or a "see
  the other file" line, whatever its size), and its blob SHA differs from that of every other
  counted file (byte-identical copies count once). Files under a path segment named `node_modules`,
  `vendor`, `third_party`, `third-party`, `templates`, `template`, `fixtures`, `__fixtures__`,
  `testdata`, `test-fixtures` or `examples` are not counted: they are shipped to or copied from
  somewhere else, not instructions for work in this repository.
- **Directory count:** two counted files in one directory (`AGENTS.md` beside `CLAUDE.md`) make
  one directory.
- **Side by side:** two directories neither of which contains the other (`packages/a` and
  `packages/b`, or `apps/web` and `services/api`). The repository root contains every directory,
  so it is never side by side with anything.

Exclusions, applied before checking the surface:

- Every repository already in a precision set (`corpus/*/`: audit, heldout, fresh, fresh2, fresh3,
  fresh4).
- The repositories named in issues #556 to #561, which are reserved for a benchmark study, and
  every repository in that study's candidate lists (`data/candidates.json` and
  `data/candidates.v2.json` in SeriousGeese/promptci-benchmark): they have recorded PromptCI
  findings, so picking among them would not be blind to scanner output.
- Forks and mirrors (of any repository, and in particular of the two groups above), and archived
  repositories.
- Repositories without an OSI licence as GitHub reports it (`NOASSERTION` or none counts as none).
- Repositories whose counted instruction files are plainly generated scaffolding copies of one
  another only: the same text with a package name filled in, in every counted directory. This is
  decided by reading the files on GitHub, not by scanning.
- Trees that are too much for a labeller to read: GitHub `size` over 500 MB, or more than 40
  counted instruction files.

## Candidate search

Written before the search was run.

1. Run `gh search code` (100 results each) for each file name `AGENTS.md`, `CLAUDE.md` and
   `GEMINI.md` under each of the paths `packages`, `apps`, `services`, `crates`, `libs`,
   `modules`, `plugins`, `internal`, `cmd` and `src` (`filename:<name> path:<path>`). Each hit is
   a (repository, path) pair. The queries name only a file name and a conventional directory.
2. Keep the repositories with hits in at least two different directories under one of those
   paths (the only way a search hit can suggest two side-by-side directories), drop the excluded
   ones, and order the rest by star count, highest first.
3. Walk that list in order. For each repository read its GitHub metadata and its default-branch
   tree (`gh api repos/<o>/<r>/git/trees/<sha>?recursive=1`: paths, modes, blob sizes and blob
   SHAs), and read the counted files themselves where the pointer or scaffolding question needs
   it. Decide accept or reject from that alone.
4. For variety, accept at most three repositories per primary language (TypeScript and JavaScript
   count as one) and at most one per owner. A qualifying repository over a quota is recorded as
   `passed over`.
5. Stop at ten accepted. If the list ends with fewer than eight, widen step 1 with further paths
   (written here before they are run) and continue.
6. Pin each accepted repository at the default-branch head read in step 3. Only after all are
   pinned and this file lists every decision: `pnpm bench:label add` for each, then the first
   scan (`pnpm bench:label validate --set fresh5 --scan`). A repository that then fails to clone
   or scan is dropped for that reason and recorded; none is dropped or added because of what the
   scan reports.
