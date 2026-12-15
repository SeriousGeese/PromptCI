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

## How the search ran

Run on 2026-12-15, after the rule and the search above were committed. `gh search code` returned
nothing for these queries (it quotes the whole query), so the same queries went to the search API
it wraps: `gh api -X GET search/code -f q='filename:<name> path:<path>' -f per_page=100`. The 30
queries returned 2,802 distinct (repository, path) hits in 1,248 repositories; 298 had hits in two
or more directories under one of the paths, and none of the 298 was on the exclusion list. They
were ordered by star count and walked from the top: metadata, then the tree at the default-branch
head, then the counted files of each repository about to be accepted, read from GitHub at that
commit. The walk stopped at the tenth acceptance, 30 repositories in. Nothing was scanned before
the ten were fixed and pinned.

Reading the files rejected nobody: in all ten every counted file has its own content, none is a
pointer, and no repository's files are copies of one another with a name filled in (firebaseui-web,
formkit and ambxst each follow one outline across directories, with different text in each).
A repository marked `passed over` met the counts but was not read, because its quota was full.

## Candidates

Every repository examined, in the order examined (star order).

| Repository | Language | Stars | Decision | Reason |
|---|---|---|---|---|
| netdata/netdata | Go | 81922 | **accepted** | 5 counted files in 5 directories, 5 side-by-side pairs (not counted: 8 symlinks) |
| code-yeongyu/oh-my-openagent | TypeScript | 71529 | rejected | no OSI licence detected (NOASSERTION) |
| trycua/cua | Rust | 35896 | rejected | tree too large (818 MB) |
| langchain-ai/deepagents | Python | 32016 | **accepted** | 7 counted files in 7 directories, 13 side-by-side pairs (not counted: 10 under an uncounted path) |
| web-infra-dev/midscene | TypeScript | 15962 | rejected | tree too large (918 MB) |
| botpress/botpress | TypeScript | 15022 | rejected | surface not met: 2 counted files in 2 directories, 1 side-by-side pairs (not counted: 1 under an uncounted path) |
| nhost/nhost | TypeScript | 9409 | rejected | tree too large (967 MB) |
| agent-substrate/substrate | Go | 9066 | **accepted** | 6 counted files in 6 directories, 10 side-by-side pairs (not counted: 1 under 400 bytes, 5 under an uncounted path) |
| kyverno/kyverno | Go | 8447 | **accepted** | 34 counted files in 34 directories, 525 side-by-side pairs (not counted: 12 under 400 bytes) |
| makepad/makepad | Rust | 7659 | rejected | surface not met: 2 counted files in 2 directories, 0 side-by-side pairs |
| macro-inc/macro | Rust | 7029 | rejected | tree too large (4432 MB) |
| flexprice/flexprice | Go | 6868 | passed over | Go quota already full; 11 counted files in 11 directories, 45 side-by-side pairs (not counted: 9 under 400 bytes) |
| petyosi/react-virtuoso | TypeScript | 6492 | rejected | no OSI licence detected (None) |
| firebase/firebaseui-web | TypeScript | 4880 | **accepted** | 6 counted files in 5 directories, 6 side-by-side pairs |
| formkit/formkit | TypeScript | 4791 | **accepted** | 20 counted files in 20 directories, 171 side-by-side pairs (not counted: 1 byte-identical) |
| cdcseacave/openMVS | C++ | 4356 | **accepted** | 7 counted files in 7 directories, 15 side-by-side pairs |
| tutti-os/tutti | TypeScript | 4006 | **accepted** | 20 counted files in 20 directories, 148 side-by-side pairs |
| didi/mpx | JavaScript | 3955 | passed over | TypeScript/JavaScript quota already full; 15 counted files in 15 directories, 91 side-by-side pairs (not counted: 15 under 400 bytes) |
| fern-api/fern | TypeScript | 3844 | rejected | tree too large (2682 MB) |
| langchain-ai/langgraphjs | TypeScript | 3468 | rejected | surface not met: 2 counted files in 2 directories, 0 side-by-side pairs |
| michaelfeil/infinity | C++ | 3001 | rejected | surface not met: 1 counted files in 1 directories, 0 side-by-side pairs (not counted: 2 under 400 bytes) |
| zakirkun/deep-eye | Python | 2941 | rejected | no OSI licence detected (NOASSERTION) |
| f5/unovis | TypeScript | 2877 | passed over | TypeScript/JavaScript quota already full; 12 counted files in 12 directories, 66 side-by-side pairs (not counted: 1 symlinks, 1 under 400 bytes) |
| NVIDIA-AI-Blueprints/video-search-and-summarization | Python | 2044 | rejected | tree too large (918 MB) |
| a5c-ai/babysitter | JavaScript | 1965 | passed over | TypeScript/JavaScript quota already full; 11 counted files in 9 directories, 28 side-by-side pairs (not counted: 2 under 400 bytes, 4 under an uncounted path, 1 byte-identical) |
| Axenide/Ambxst | QML | 1927 | **accepted** | 14 counted files in 14 directories, 78 side-by-side pairs |
| weapp-tailwindcss/weapp-tailwindcss | TypeScript | 1866 | rejected | too many counted files (69) |
| almeidapaulopt/tsdproxy | Go | 1825 | passed over | Go quota already full; 14 counted files in 14 directories, 78 side-by-side pairs |
| kubetail-org/kubetail | Go | 1817 | passed over | Go quota already full; 39 counted files in 39 directories, 668 side-by-side pairs (not counted: 39 symlinks) |
| Bennettxai/FounderOS | Elixir | 1782 | **accepted** | 5 counted files in 4 directories, 2 side-by-side pairs (not counted: 12 under an uncounted path) |

## Accepted repositories

| Corpus name | Repository | Language | Licence | Size | Counted files / directories / side-by-side pairs | Where they are |
|---|---|---|---|---|---|---|
| netdata | netdata/netdata | Go | GPL-3.0 | 347 MB | 5 / 5 / 5 | root, `src/crates`, `src/dem-runtime`, `src/go`, `src/go/plugin/ibm.d`: each a different short rule set for its area. The 8 symlinks (`CLAUDE.md`/`GEMINI.md` to `AGENTS.md`) are not counted. |
| deepagents | langchain-ai/deepagents | Python | MIT | 423 MB | 7 / 7 / 13 | root, `libs/code`, `libs/evals`, `libs/partners`, and three under `libs/talon/deepagents_talon/defaults/` (default agent files the package ships; the rule counts them, and the surface holds without them). |
| substrate | agent-substrate/substrate | Go | Apache-2.0 | 60 MB | 6 / 6 / 10 | root plus five package-level files under `api/` and `cmd/*/internal/`; the two `apivalidation` files (`cmd/ateapi`, `cmd/atelet`) are hand-written side-by-side variants. |
| kyverno | kyverno/kyverno | Go | Apache-2.0 | 215 MB | 34 / 34 / 525 | root, `api`, and 32 package-level files under `cmd/`, `ext/`, `pkg/` and `test/`, each about its own package. |
| firebaseui-web | firebase/firebaseui-web | TypeScript | Apache-2.0 | 19 MB | 6 / 5 / 6 | root `AGENTS.md` and `GEMINI.md`, and a `GEMINI.md` in each of `packages/core`, `react`, `styles`, `translations`: one outline, different text per package. |
| formkit | formkit/formkit | TypeScript | MIT | 9 MB | 20 / 20 / 171 | root `CLAUDE.md`, `.dmux-hooks/AGENTS.md`, and a `CLAUDE.md` in 18 `packages/*`: one outline (architecture, key abstractions), different text per package. |
| openmvs | cdcseacave/openMVS | C++ | AGPL-3.0 | 8 MB | 7 / 7 / 15 | root, `apps/Tests`, `apps/Viewer`, `libs/Common`, `libs/IO`, `libs/MVS`, `libs/Math`. |
| tutti | tutti-os/tutti | TypeScript | Apache-2.0 | 240 MB | 20 / 20 / 148 | root, `apps/*`, `packages/**`, `services/tuttid/**`: nested scope files that route to one another, several side by side under `packages/connector`. |
| ambxst | Axenide/Ambxst | QML | AGPL-3.0 | 72 MB | 14 / 14 / 78 | root, `config`, `scripts`, and 11 under `modules/**`: one knowledge-base outline, different text per module. |
| founderos | Bennettxai/FounderOS | Elixir | Apache-2.0 | 139 MB | 5 / 4 / 2 | root, `optimal-engine` (`AGENTS.md` and `CLAUDE.md`), `services/canopy`, `services/canopy/backend`. The 12 files under `templates/` and `examples/` paths are not counted. |

By language: Go 3, TypeScript 3, Python 1, C++ 1, QML 1, Elixir 1. Ten owners.

The commit each one is pinned at is in `corpus/fresh5/<name>.json`: the default-branch head when
it was examined.

## First scan

Run after the ten were pinned and committed: `pnpm bench:label validate --set fresh5 --scan`, with
this checkout's build (@promptci/core 0.5.4 plus `main` at ab5d702). All ten cloned and scanned.
It reports 174 findings, none labelled yet. Counts only; no finding was read or judged, and no
repository was dropped or added afterwards.

| Check | ambxst | deepagents | firebaseui-web | formkit | founderos | kyverno | netdata | openmvs | substrate | tutti | Total |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `agent-practice` | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 10 |
| `ai-config-skill-dead-ref` |  |  | 1 |  |  |  | 15 |  |  | 4 | 20 |
| `ai-config-skill-large-body` |  |  |  |  |  |  | 6 |  |  |  | 6 |
| `buried-critical` | 1 |  |  | 1 |  | 1 |  |  |  | 2 | 5 |
| `ci-align` |  |  |  | 1 | 1 |  | 1 |  |  |  | 3 |
| `cmd-validity` | 1 |  |  |  |  | 1 |  | 1 |  | 1 | 4 |
| `conflict` |  |  | 1 |  |  |  |  |  |  |  | 1 |
| `context-bloat-file` | 1 | 4 | 1 |  | 4 | 6 | 3 | 6 | 4 | 2 | 31 |
| `context-bloat-total` |  | 1 |  |  | 1 |  | 1 | 1 |  | 1 | 5 |
| `dead-ref` | 20 | 2 |  | 8 |  | 15 | 1 | 2 |  |  | 48 |
| `duplicate` |  |  |  | 3 | 3 | 1 |  |  | 1 | 1 | 9 |
| `go-missing-testing-commands` | 1 |  |  |  |  |  |  |  |  |  | 1 |
| `loader-claude-agents-md-not-read` |  |  |  |  |  |  | 1 |  |  |  | 1 |
| `manifest-js-tooling-mismatch` |  |  |  | 1 |  |  |  |  |  |  | 1 |
| `missing-context` |  |  |  |  |  |  | 1 | 3 |  |  | 4 |
| `negative-overload` |  | 1 |  |  |  | 4 |  |  |  |  | 5 |
| `per-file-behavior` |  |  |  |  | 2 |  |  |  |  |  | 2 |
| `per-file-behavioral-gap` |  |  | 2 |  |  |  |  |  |  |  | 2 |
| `prompt-cache-large-table` | 3 |  |  |  |  | 1 | 1 |  |  |  | 5 |
| `prompt-cache-local-paths` | 1 |  |  |  |  |  |  |  |  |  | 1 |
| `prompt-cache-volatile-timestamp` |  | 1 |  |  |  |  |  |  |  |  | 1 |
| `security-pack` |  |  |  |  |  | 1 |  |  |  |  | 1 |
| `security-pack-unignored-dirs` |  |  |  |  |  |  |  | 1 |  |  | 1 |
| `skill-supply-chain-dynamic-eval` |  |  |  |  |  |  | 2 |  |  |  | 2 |
| `skill-supply-chain-remote-eval` |  |  |  |  |  |  | 2 |  |  |  | 2 |
| `skill-supply-chain-unpinned-remote-dep` |  |  | 1 |  |  |  |  |  |  |  | 1 |
| `typescript-missing-typecheck-guidance` |  |  | 1 | 1 |  |  |  |  |  |  | 2 |
| **All** | 29 | 10 | 8 | 16 | 12 | 31 | 35 | 15 | 6 | 12 | 174 |

## Labelling

Not done yet. The labels are added on this branch by a labeller who has not worked on the
detectors, from `pnpm bench:label brief`. As a train set, each label carries a reason and
`path:line` evidence. The baseline has no fresh5 line until then.
