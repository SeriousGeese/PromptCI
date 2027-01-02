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

One detector reads nothing of its own: `lost-directives` (`packages/core/src/lost-directives.ts`,
#624) turns a directive comparison the caller made (`ScanInput.directiveComparison`, the one
`promptci diff` prints) into one scored finding per rule the base had and no agent can reach now.
Without a comparison it reports nothing. It exists because the score otherwise rewards deleting
instructions: a shorter file has fewer findings.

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
  never as "absent". `unlisted` is the narrower fact that a directory was never listed (a bound, or a
  listing that failed): a `package.json` that does not parse makes the map `incomplete` but hides no
  file, so a check that asks where a Makefile is reads `unlisted`.

The same walk notes where three more kinds of file are (#438). They are read the first time a check
asks, once per map, so a scan that needs none of them reads none of them:

- **Workspaces of other ecosystems** (`map.workspaces`, `workspaceMembership`). A Cargo.toml
  `[workspace]` (`members`, `exclude`), a pyproject.toml `[tool.uv.workspace]`, the local path
  dependencies of a poetry project (poetry has no workspace table), the `use` lines of a go.work, the
  `include` calls of a `settings.gradle` or `settings.gradle.kts`, and the `<module>` elements of a
  pom.xml. `workspaceMembership(map, dir, kind)` says whether a directory is a `member` of an enclosing
  workspace, the `root` of its own (a nested independent workspace is a root that no enclosing
  workspace lists), `excluded`, `independent`, or `unknown`.
- **Targets that are not npm scripts** (`map.targets`, `targetsIn`, `hasTarget`). Makefile and
  justfile targets, `[project.scripts]` and `[tool.poetry.scripts]` of a pyproject.toml, and the
  `[alias]` table of `.cargo/config.toml`, each under the directory it applies to. A justfile is
  taken under any casing of `justfile` or `.justfile`, as just takes it; a directory holding several
  has a set for each. `hasTarget(map, dir, kind, name)` is `defined`, `absent` or `unknown`:
  `absent` only when every set there was read in full, or there is none and the walk listed every
  directory and enters that one.
- **Where CI runs** (`map.ci`). For each workflow in `.github/workflows`: the working directory of
  every job and every `run:` step (the step's `working-directory`, else its job's
  `defaults.run.working-directory`, else the workflow's, else the root), or "unknown" when it is an
  expression.

These are small hand-written readers of the subset each format needs
(`packages/core/src/repo-map-formats.ts`), not parsers of the formats, and they follow the map's rule
that unknown is never absent. Every entry has a `state` (`read`, `unreadable`, `unfetched`, `corrupt`,
or `bounded` for a file over 512 KB or past the 5,000 files one section reads) and a `complete` flag,
false when the file can declare more than the reader lists: a Makefile `include`, a justfile `import`,
`mod` or `set fallback`, a computed Gradle include, a `${property}` module, a glob expanded over a walk that stopped early, or
a list cut at 5,000 names. Cargo also takes path dependencies as workspace members; those are not
read, so a crate under a cargo workspace that neither lists nor excludes it is `unknown`. These
entries never change the map's own `incomplete`, which keeps its meaning for the checks that read it.
ci-alignment takes each step's starting directory from `map.ci`. command-validity reads the other two:

- `make <target>` and `just <recipe>` are judged with `hasTarget`, in the directory the command runs
  in (for `just`, that directory and each one above it, as just searches). Only `absent` is reported.
- `cargo <name>`, `uv run <name>` and `poetry run <name>` are reported only as a misspelling: the name
  is `absent` in every directory from the command up to the root, no file of that kind anywhere in the
  repository defines it or was left unread, and exactly one name those directories define is one slip
  of the fingers away (the rule the package-script rename uses). `cargo <name>` may be an installed
  plugin and `uv run <name>` any program of the environment, so a name that is merely undefined is not
  a finding.
- A `cargo build` line tells the check where `target/` is: `workspaceMembership` puts a member's
  build in its workspace root, and a workspace root's, an excluded crate's or a lone crate's in its
  own directory. An `unknown` membership counts for both places, since the answer only excuses a
  `./target/...` path a checkout is not meant to hold.
- Any workspace declaration the map found, read or not, means the repository is not certainly one
  package, which withholds the opt-in script rename.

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

## Built-in data tables

The lists a detector looks things up in are data, not code. Each is a JSON file under
`packages/core/src/data/`, shaped `{ table, description, entries }`. An entry is an object with a
stable key, or a bare string that is its own key, and may carry a `note` for maintainers. Order is
kept, because several detectors report the first entry that matches.

| Table (`data/<name>.json`) | Key | Read by | Holds |
|---|---|---|---|
| `alias-like-import-names` | the word | `dependency-staleness.ts` | Import first segments that are a path alias or local directory, not a package. |
| `bin-providers` | `bin` | `workspace-manifests.ts` | JS/TS tool binaries and the packages that install them. |
| `boilerplate-headings` | the heading | `duplicates.ts` | Headings most instruction files share, not compared as duplicates. |
| `ci-service-synonyms` | `id` | `ci-alignment.ts` | CI services: a pattern for the service key or image, and the words that mention it. |
| `claude-code-tools` | `name` | `subagents-detector.ts` | Claude Code tool names, current and legacy. |
| `competing-technologies` | `termA` + `termB` | `conflicts.ts` | Mutually exclusive technology or convention pairs. |
| `credential-vendor-domains` | `id` | `skill-supply-chain.ts` | Environment-variable prefixes of a service's credentials and that service's domains. |
| `deprecated-packages` | `name` | `dependency-staleness.ts` | Deprecated or unmaintained npm packages and their replacements. |
| `destructive-commands` | `name` | `security-pack.ts` | Destructive commands, each a pattern. |
| `generic-bare-filenames` | the file name | `dead-references.ts` | Bare file names that are examples or exist in every project. |
| `gitignored-credential-paths` | `id` | `dead-references.ts` | Patterns for credential and local-config paths that are normally gitignored. |
| `old-version-patterns` | `label` | `stale-instructions.ts` | Patterns for end-of-life framework, language and runtime versions. |
| `package-manager-builtins` | `tool` | `command-validity.ts` | The own subcommands of pnpm, npm, yarn and bun. |
| `placeholder-package-names` | the name | `dependency-staleness.ts` | Stand-in package names used in documentation. |
| `placeholder-package-scopes` | the scope | `dependency-staleness.ts` | Stand-in npm scopes. |
| `placeholder-passwords` | the password | `inline-secrets.ts` | Stand-in passwords, so a sample connection string is not reported. |
| `secret-shapes` | `id` | `inline-secrets.ts` | Credential shapes: kind, pattern, prefix length and distinct-character floor. |
| `vague-phrases` | `phrase` | `vague-guidance.ts` | Phrases that give an agent no constraint, each marked high or soft signal. |

`packages/core/src/data-tables.ts` imports every file statically and exports each as a typed
`DataTable`, and all of them as `DATA_TABLES`. `tsc` copies the files into `dist/data/`, where the
compiled package loads them as JSON modules, and esbuild inlines them into `dist/cli.cjs`. Nothing
reads a table from disk or the network at scan time. A pattern is stored as `pattern` (the source)
and `flags` (explicit, `""` for none) and is compiled once, when the detector that owns it loads.
A secret shape whose prefix, acceptance test or redaction needs code keeps that code in
`inline-secrets.ts`, keyed by the entry's `id`.

Table shapes (the fields of an entry) are declared once, in `DATA_TABLE_SHAPES` in
`packages/core/src/data-table-extensions.ts`. `packages/core/tests/data-tables.test.ts` checks the
built-in tables against them, and they are not checked again at run time. A new table needs a row
in `DATA_TABLE_SHAPES`, saying whether users may add entries and why, and a row in the table above.

Six tables take user entries through the `dataTables` config key (#464): `competing-technologies`,
`deprecated-packages`, `destructive-commands`, `old-version-patterns`, `secret-shapes` and
`vague-phrases`. These are the tables whose entries produce findings and that a team can sensibly
extend. Entries are add-only and are validated at run time by `parseDataTableExtensions`, with the
same entry rules as the built-in tables plus checks on a user's pattern
([cli-reference.md](cli-reference.md#datatables-config-key)). The validated entries travel in the
scan's `RepoContext.dataTables`, never in module state, so scans in one process do not share them.
A detector that reads an extensible table keeps its built-in constants, built once at load, and
uses them as they are when the scan added nothing; otherwise it builds the same structures from
the built-in entries followed by the added ones, for that call. What stays in TypeScript: the loader
table (`loader-table.ts`), check provenance, the rule registry, model prices and context windows
(their keys are types), parser vocabulary such as flag sets and the sentence-role lexicon, and any
list whose entries hold functions.

## Distribution & automation

- `action.yml` is the composite action published alongside the package; other repos reference it
  to run `promptci` in their own CI, pinned to a `cli_version`.
- `publish.yml` releases `@promptci/core` and `@promptci/cli` to npm with provenance when a
  version tag is pushed (see the promptci-release process).
- `scripts/` holds the repo's own automation: `check-version-sync.mjs` (keeps the cli/core
  versions in lockstep), `health-badge.mjs` (regenerates the README badge JSON from a scan), and
  the PR reviewer's prompt (`review-prompt.md`), which the shared engine loads.

## Sentence roles

Wording checks read instruction text through `packages/core/src/sentences.ts` (Markdown blocks and
sentences with absolute source spans) and `packages/core/src/sentence-roles.ts` (each sentence's
role: directive, conditional, description, example, question, reference, heading or table cell;
directives carry polarity, verb, object and scope). Both are memoized per file content and linear
in the text. Design, grammar and measured precision: [sentence-roles.md](sentence-roles.md).

A line that starts with a number, directly under a line of text, is a list item only where Markdown
reads it as one (`packages/core/src/list-marker.ts`). In a paragraph, or indented as far as the
text of its list item, only a list that starts at 1 interrupts the text: a paragraph or list item
that wraps onto "2019. It was slow back then." is read whole. Left of the item's text, the line is
outside the item and any number starts a list. A marker indented four columns or more past the
block it stands in is text. Columns are counted with tab stops, four apart. Which items are open is
Markdown's reading too, kept apart from the readers' own, looser nesting: a step left of the text
of the step above is its sibling and closes it. The sentence layer and the section splitter of
`context optimize` share that rule, and the directive classifier takes its list items from the
sentence layer. `packages/core/tests/list-marker.test.ts` holds all three against what commonmark.js
and markdown-it read, written down as a table: neither parser is a dependency. Not followed: after
a blank line the readers start an item at any indent, where Markdown reads indented code four
columns in, and the section splitter does not read lists inside a blockquote.

## Directives

`packages/core/src/directives.ts` (#623) lists what an instruction file asks of its reader, for the
tools that must not lose a rule when they move or rewrite text. It is built on the sentence roles: a
sentence is a directive only where the role grammar reads a rule. Each directive has one kind:

| Kind | What it is | Example |
| --- | --- | --- |
| `must` | A positive rule in the imperative or with a strong modal | "Always sign off commits." |
| `must_not` | A prohibition | "Never commit secrets." |
| `should` | A softer positive rule: "should", "prefer", "consider", "where possible" | "Prefer named exports." |
| `should_not` | A softer prohibition: "avoid", "should not" | "Avoid default exports." |
| `sequence` | A positive rule that fixes an order, by its words or by a "Before ..." heading | "Run `pnpm lint` before committing." |
| `command` | A command line in a shell code fence, a list item or a table row, under a command-like heading such as Commands, Testing or Before you finish | `bun run typecheck` |

`extractDirectives(file, markdown)` returns every directive of a file with its line, nearest heading,
normalized text and the commands, paths and flags it names. `classifyLine(line, { heading,
inCodeFence })` gives the kind of one line. Sections that hold records or samples (a changelog, a
TODO list, examples) yield none, and neither does a name with its description
("`ac/`: manage the firewall rules"). Behind a dash a name's description is read only where it is a
noun phrase ("`reporters/` — output reporters", "`Makefile` - build automation"): a clause that
opens with a verb stays a rule ("`pnpm` — use this instead of npm"), and so does one with a
negation, a modal or a condition in it ("`fixtures/` — test data, never load it in production").
The title of a document is not read as such a section when
other headings follow it: the rules under "# Sample App" are still rules. Both functions are
rule-based and deterministic, and read a line of any length in time proportional to its length.

A status record ("Active Task: fix the login bug", or a paragraph of "Label: value" lines) and a
report of nothing ("No findings.") are not directives, though the first is in the imperative mood
and the second reads like a prohibition.

`context optimize` reads the same list (#622). `packages/core/src/section-split.ts` splits a
section that is large or volatile into the blocks that stay and the blocks that move: a paragraph,
list item, code fence or table row stays when a directive starts in it, with the context it needs
(a parent item, a sub-heading, a table header, the line that introduces it). Nothing is rewritten:
what stays is the author's text in its original order. The same module writes the pointer that
replaces the moved text, from what moved and from the kinds of the directives that stayed. What a
block gives context to is kept as one range of the blocks after it, so the split takes time and
memory in proportion to the file, whatever its shape.

A directive always stays, also when its block holds a volatile line. With `keep: 'sentences'` the
split goes one level down: `context-optimizer.ts` hands it the sentences of the sentence layer,
and a paragraph or list item is cut at the starts of its sentences, into the ones that are
directives and the rest. A sentence that limits or extends the rule before it ("Unless…", "This
also applies…") stays with that rule, by a fixed list of opening words. A block is kept whole when
a cut would split a pair of inline marks. `packages/core/src/link-rebase.ts` then rewrites the
relative link and image targets of the moved lines from the instruction file's folder to the
folder of the new document. When the section already has a pointer of an earlier run, the moved
lines are added to the document that pointer names, if it is one this command wrote for that
heading in its docs folder.

`context-optimizer.ts` plans every file before it renders any. After the sections that are large
or volatile, it takes each Codex `AGENTS.md` chain of the load model that is still over
`CODEX_PROJECT_DOC_MAX_BYTES` and moves text out of the sections it had left alone, with the same
split and the same pointer: the chain's last file first, and in a file the section whose move
saves the most UTF-8 bytes first, until the chain fits. A section moves only when that makes the
file smaller, and never when a table row that reads as a rule would move with it, so no directive
moves. A file that is in a chain twice (a subfolder's `AGENTS.md` that is a link to the root file)
counts twice, and so does what a move saves in it. The pass first works out, without recording
anything, whether the chain can fit at all. When it cannot, only sections that start before the
limit move, and the result lists the directives Codex does not read whole. That list goes by the
byte: a directive that starts at or after the limit is past it, and one the limit falls inside is
marked as cut. (`codexCutOff`, which the scan's finding and the directive inventory use, goes by
the line the limit falls on.) Each section that moves for the limit records the session it moved
for, since a file near the root can change for a subfolder's chain while its own chain fits.
Chains of other agents are not looked at.

Each line keeps its own line ending through a rewrite. The lines the command writes (a pointer,
the lines left of a section that moves, a new document) take the ending most lines of the file
have, so a file with both kinds is not rewritten into one.

## Directive inventory and diff

`packages/core/src/directive-inventory.ts` (#623) answers whether an edit to the instruction files
kept their rules.

- **Inventory.** `buildDirectiveInventory` lists the directives of every scanned file and of the
  documents those files point at, each with one reach per agent, taken from the load model
  (`load-model.ts`): `always` (in the context of a session started at the repository root),
  `on_demand` (a subdirectory's file, a scoped rule, a skill, command, prompt or subagent, or a
  document named by a file the agent reaches, up to four pointers deep, with the line that names
  it and the number of pointers) or `not_loaded`. A directive past the size Codex reads of an `AGENTS.md` is not loaded for
  Codex. A sentence that only sends the reader to a document its line names is left out.
- **Comparison.** `diffDirectiveInventories(base, head)` gives every base directive some agent
  could reach through at most two pointers one status: `lost`, `weakened`, `moved`, `reworded` or
  `unchanged`.
  The head side is searched to the full depth, so a directive that an edit pushes one or two
  documents further down a chain of pointers is not reported as lost. A directive is matched by its
  text: the same normalized text, or a rewording that shares most of its words (endings, modals and
  negations aside), with a lower bar when both name the same command, path or flag, and a lower one
  again for an edit where the directive stands. Polarity must agree, and so must the side of a
  contrast ("pnpm, not npm"). A head text keeps one base rule, the one it reads most like, unless
  it states every word of a second. A match on fewer than 80% of the words is `reworded`. Each
  match carries its reason.
- **On disk.** `packages/core/src/directive-check.ts` reads a directory's inventory with the scan's
  own discovery (`readDirectiveInventory`) and lays proposed `FileChange`s over the files without
  writing them (`diffDirectivesForChanges`, `checkDirectivesKept`).

`promptci diff` compares a base revision or directory with the working directory, reading both
with the base side's configuration so that the change under review cannot exclude a file from its
own check. `promptci fix` and `promptci context optimize --write` run `checkDirectivesKept` on
their own output and refuse an edit that loses a directive, or whose comparison could not be
completed. It is all rule-based: the same two trees always
give the same result. Statuses, matching rules and limits are in
[cli-reference.md](cli-reference.md#diff-which-rules-an-edit-lost-moved-or-weakened).
