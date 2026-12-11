# Repository Structure

Details about the structure and codebase layout of PromptCI.

```
packages/
  core/        — scanner engine, detectors, scoring, report generator (@promptci/core)
  cli/         — CLI entrypoint (promptci)
examples/
  fixture-basic/           — TypeScript, has vague guidance
  fixture-conflicts/       — has duplicates and conflicting instructions
  fixture-unity/           — Unity repo missing Unity-specific AI guidance
  fixture-clean/           — well-written instructions, no issues expected
  fixture-no-instructions/ — no instruction files, verifies graceful empty scan
  fixture-suppression/     — inline promptci-ignore annotations
Docs/
scripts/          — repo automation (version-sync check, health-badge generator, PR auto-review)
action.yml        — the composite GitHub Action that runs promptci in other repositories' CI
.github/
  workflows/
    ci.yml             — lint, typecheck, build, test, self-scan, dependency audit
    publish.yml        — npm release (with provenance) when a version tag is pushed
    auto-merge.yml     — auto-merge green PRs
    pr-auto-review.yml — automated PR review pipeline
```

The scan pipeline lives in `packages/core/src/scan.ts`: discover files, detect project type,
run detectors, apply inline suppressions, compute the health score, and assemble a
`ScanReport`. Canonical types are in `packages/core/src/types.ts`.

## The repository map

Path and command checks ask "does this exist, and where?". They answer it from one repository map
(`packages/core/src/repo-map.ts`, #411), built on first use and shared by every check of a scan:

- **Directories with manifests.** One breadth-first walk of the tree (everything but `.git` and
  `node_modules`, dot directories included) records each directory that holds a package manifest
  (`package.json`, `pyproject.toml`, `setup.py`, `setup.cfg`, `Cargo.toml`, `go.mod`), a workspace
  file (`pnpm-workspace.yaml`, `go.work`) or a build file (Makefile, justfile).
- **Scripts.** The name and scripts of every `package.json`, or why they are unknown: a manifest a
  caller's inventory lists without its bytes, one that cannot be read, or one that is not JSON.
- **Package roots.** `packageRootOf(map, dir)` is the nearest directory at or above `dir` holding a
  package manifest: the package a file belongs to, which its own documentation writes paths from.
- **Completeness.** The walk is bounded (50,000 directories, 32 levels). When it stops early, or
  cannot list a directory, the map is `incomplete`, and checks treat "not in the map" as "not seen",
  never as "absent".

The map does not decide what instruction text means: which directory a command runs in, or which
package a path is written relative to. The text proposes a directory; the map confirms what is in it.
command-validity (its package index), ci-alignment (scripts defined anywhere) and dead-references
(package roots for package-relative paths) read the map today, and the .NET, Go and Rust framework
packs ask it whether the repository itself is that stack (`stackPresence`: a project file outside
fixtures, docs, vendored and hidden trees; samples, examples and linked files leave it unknown).

The text side is the directory-context reader (`packages/core/src/dir-context.ts`). For one line of
an instruction file it lists candidate directories, nearest first, with where each came from: the
instruction file's own package, an earlier `cd` of the fenced block, an earlier step of the same list
that says to change directory ("navigate to the `docs` subdirectory", a lone `` `cd apps/web` ``), and
the directories its lead-in, heading, enclosing list items or table name. A candidate settles a
command only when the map confirms it (that directory defines the script, or holds the file), and
text that says the command runs at the repository root overrides every candidate. Command-validity,
dead references (code-span paths only: a markdown link is written relative to its file) and skill
missing-script read these candidates. Dead references also take a path that exactly one package holds
at its root, and a link scanned under its own name resolves from the real file's directory as well
(`InstructionFile.realRelativePath`).

Detectors that compare or judge instruction text across files read it through the load model
(`packages/core/src/load-model.ts`), built once per scan. For each agent and working directory,
the load model records which files are in context, why each one is there, and how closely two
spans of text are ever loaded together. [load-model.md](load-model.md) covers its types, the
documented per-tool rules it encodes, and the co-load level each check uses.

The CLI (`packages/cli`) is a Commander wrapper over `@promptci/core`, bundled into a single
`dist/cli.cjs` with esbuild.

## Distribution & automation

- `action.yml` is the composite action published alongside the package; other repos reference it
  to run `promptci` in their own CI, pinned to a `cli_version`.
- `publish.yml` releases `@promptci/core` and `@promptci/cli` to npm with provenance when a
  version tag is pushed (see the promptci-release process).
- `scripts/` holds the repo's own automation: `check-version-sync.mjs` (keeps the cli/core
  versions in lockstep), `health-badge.mjs` (regenerates the README badge JSON from a scan), and
  the PR auto-review tooling (`pr-review.sh`, `review-prompt.md`).

## Sentence roles

Wording checks read instruction text through `packages/core/src/sentences.ts` (Markdown blocks and
sentences with absolute source spans) and `packages/core/src/sentence-roles.ts` (each sentence's
role: directive, conditional, description, example, question, reference, heading or table cell;
directives carry polarity, verb, object and scope). Both are memoized per file content and linear
in the text. Design, grammar and measured precision: [sentence-roles.md](sentence-roles.md).
