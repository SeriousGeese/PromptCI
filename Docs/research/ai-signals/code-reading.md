# AI signals: code reading (#362)

Part of #358. This note covers candidate **S5**: a large generated or vendored tree that the
target agent's documented ignore mechanism does not exclude. It then covers the issue's other
code-reading items: size and line distribution, lockfiles and snapshots, the biggest files,
monorepo guidance, entry-point maps, architecture and CODEOWNERS docs, reading guidance, and
huge files that instructions point at.

**Corpus.** The 26 train repos: the `audit` set (#358's ten repos) and the `heldout`, `fresh` and
`fresh2` sets, each read at the commit pinned in `benchmarks/precision/corpus/<set>/<name>.json`.
All four sets are train data (`benchmarks/precision/sets.json`). Evidence is cited as
`org/repo@sha12:path[:line]`. Holdout use is limited to #359's per-repo aggregates for fresh3
(see [Threshold](#threshold)). One slip to record: a `grep -rl` run from the cache root printed
the names of two `AGENTS.md` files under the fresh3 posthog clone. No content was read, and
nothing here uses them.

**Dependencies.**

- Ignore semantics come from PR #451 (#360), not yet merged:
  `packages/core/src/loader-table.ts` `contentIgnore` at head `74d10f18b43f`. If those rows change
  before they merge, the harness table below and `HARNESSES` in the script must follow.
- The holdout distribution comes from #359's inventory, branch `research/ai-signals-inventory-359`
  at `bf400da`. It is pushed but not merged.

**Prototype.** [`code-reading/s5-scan.mjs`](code-reading/s5-scan.mjs) runs S5 and the other
measurements over the clones. It is plain Node with no dependencies, works offline, and runs
read-only `git ls-files`, `git check-attr` and `git check-ignore` in each clone. It refuses any
set other than the four train sets. Two runs give byte-identical output. Its output is committed
beside it as [`code-reading/s5-scan.out.json`](code-reading/s5-scan.out.json). To reproduce it:

```sh
node Docs/research/ai-signals/code-reading/s5-scan.mjs ~/.cache/promptci-bench > Docs/research/ai-signals/code-reading/s5-scan.out.json
```

**Sizes** are the bytes of tracked files as checked out. The clones use `core.autocrlf=true`, so
text files have CRLF endings unless a `.gitattributes` `eol` setting says otherwise, and are a few
percent larger than on GitHub. They also use `core.symlinks=false`, so a symlink is a small stub
file holding its target. The script counts a stub's size as **unknown**, not zero. It counts a
submodule's contents as unknown too, because the clones don't check submodules out. MiB are
binary units.

## Summary

| Item | Train result (26 repos) | Verdict |
|---|---|---|
| **S5**: a generated or vendored unit with ≥ 2.5% of the repo's bytes as text, not excluded by the agent's documented ignore mechanism | **8 of 26** repos have such a unit. **No repo excludes any of them** through any mechanism, for any harness. Per harness, among repos that target it: Claude Code 8 of 25, Codex 7 of 23, Gemini CLI 1 of 2, Cursor 1 of 2. Copilot and agy results are unknown. | **Unscored hint**, one finding per repo at most. Expected holdout n is about 7 to 10, short of the ~16 a score needs. |
| Monorepo package with no local guidance | 19 repos have 2 or more packages. 10 of them have no package-level instruction file at all. | **Dropped**: it would fire on most monorepos, and there is no evidence that the absence is a defect. |
| No entry-point or "where things live" map | 10 of 25 repos with root instructions have no structure section | **Dropped**: there is no evidence of a defect, and an opinion is not enough. |
| Instructions point at a huge file | 13 references to files of 256 KiB or more, in 4 repos. 10 of them are about regenerating, merging or leaving the file alone, not reading it. | **Dropped**: it would be noise on train, and `context-bloat.ts` already covers the linked documents. |
| Architecture and CODEOWNERS docs not linked from instructions | 0 of 15 CODEOWNERS files and 0 of 4 root or `docs/` architecture docs are linked | **Dropped**: same reason as the entry-point map |
| Snapshots, fixtures, lockfiles | Measured, not S5 markers (see [Markers](#markers-documented-only)) | Recorded as false-positive sources and counter-examples |

## Ignore semantics per harness (from #451)

A harness is **eligible** for S5 when its row has at least one `honoured` mechanism that lives in
a repository file at a documented path. For any other harness, every S5 result is **unknown**,
never a finding.

| Harness | Honoured, in repo files | Not honoured | Eligible | What the honoured mechanism covers (row's `appliesTo`) |
|---|---|---|---|---|
| Claude Code | `.gitignore`; `permissions.deny` `Read(...)` in `.claude/settings.json` | `.claudeignore` ("no effect") | yes | `.gitignore`: the @ picker and Grep. Glob does not respect it by default. Read deny: Read, best effort for Grep, Glob and recognised Bash reads. |
| Codex | `[permissions]` deny in project `.codex/config.toml` (beta, trusted projects only) | none | yes, with a caveat | Local commands Codex runs. Whether it limits Codex's own file reading is not stated. `.gitignore` is undocumented. |
| Copilot cloud agent | none (content exclusion lives in GitHub settings, not a file) | none | **no** | n/a |
| Gemini CLI | `.gitignore`, `.geminiignore` | none (the workspace policy tier is non-functional) | yes | Searching, and the tools that support `.geminiignore` |
| agy | none (`read_file` deny is honoured, but its project file path is undocumented) | none | **no** | n/a |
| Cursor | `.cursorignore`, `.gitignore` | none | yes | `.cursorignore`: Agent, Tab and @ mentions, but not terminal or MCP tools. `.gitignore`: "automatically ignored", scope unstated. |
| Windsurf / Devin Local | `.gitignore`, `.devinignore`, `.codeiumignore` | `.gitignore` for agent reads | yes, for indexing only | Indexing. The agent's file tools are not blocked. |
| Junie | `.aiignore` | none | yes | Files and directories Junie processes |

Copilot agent mode in VS Code has a row, with `.gitignore`, `files.exclude` and `search.exclude`
honoured, but it has no `agent` in the load model, so S5 does not report it.

**How a mechanism is evaluated.**

- `.gitignore` is evaluated by `git check-ignore --no-index`. It applies root and nested files to
  the path whether or not the file is tracked, which is how a ripgrep-based search treats them.
- Root `.geminiignore`, `.cursorignore`, `.aiignore`, `.codeiumignore`, `.devinignore` and
  `.claudeignore` are evaluated with gitignore syntax, using a port of `gitignore.ts`. Nested
  copies are listed in the output but not evaluated. The corpus has none.
- An undocumented mechanism that matches a unit makes the result unknown for that harness.

**Unknown, never absent.** User, local and managed settings, and GitHub content exclusion, are not
in the repo. S5 claims only "no committed mechanism this harness documents excludes it". It never
claims that the agent will read the tree.

## Markers (documented only)

A file is **marked** when one of these says so. An explicit `.gitattributes` value wins either
way: `linguist-generated=false` and `-linguist-vendored` unmark a file. Sources are pinned at
`github-linguist/linguist@ebda35ed17a8` (`docs/overrides.md`, `lib/linguist/generated.rb`,
`lib/linguist/vendor.yml`).

| Marker | Source |
|---|---|
| `.gitattributes` `linguist-generated` (set or `true`), evaluated by `git check-attr` | `docs/overrides.md`: "Use the `linguist-generated` attribute to mark or unmark paths as generated." GitHub also hides these files in diffs. |
| `.gitattributes` `linguist-vendored` (set or `true`) | `docs/overrides.md`, "Vendored code" |
| Go `// Code generated …` within the first 40 lines | `generated.rb:371` (`generated_go?`). The Go convention is documented at https://pkg.go.dev/cmd/go#hdr-Generate_Go_files_by_processing_source. |
| Protocol Buffers: `Generated by the protocol buffer compiler.  DO NOT EDIT!`, plus the JS, TS and go-to-protobuf variants | `generated.rb:395`, `:406`, `:428`, `:382` |
| gRPC Python, Dart, Cython, PEG.js, Jison, CoffeeScript first-line headers | `generated.rb:846`, `:863`, `:688`, `:330`, `:819`, `:236` |
| HTML from pkgdown, mandoc or Doxygen | `generated.rb:935` (the `<meta name="generator">` branch is not implemented) |
| VCR cassette (`.yml` whose second-to-last line has `recorded_with: VCR`) | `generated.rb:665` |
| Minified `.js`/`.css` (mean line length over 110), source maps, and files that end with a source-map comment | `generated.rb:188`, `:215`, `:204` |
| Path forms: `__generated__/`, `.pnp.*`, `htmlcov/`, `.sqlx/query-<sha256>.json` | `generated.rb:881`, `:573`, `:1020`, `:1045` |
| Vendored directories: `(3rd\|[Tt]hird)[-_]?[Pp]arty/`, `(^\|/)vendors?/`, `(^\|/)[Ee]xtern(als?)?/`, `(^\|/)[Vv]+endor/` | `vendor.yml:112` to `:115` ("Vendored dependencies") |
| Dependency directories: `node_modules/`, `.yarn/{releases,plugins,sdks,versions,unplugged}/`, `bower_components/`, `Godeps/_workspace/` | `vendor.yml:45`, `:48` to `:52`, `:58`, `:65` |

**Not markers, and why:**

- `vendor.yml`'s `cache/`, `dist/`, `deps/` and `Dependencies/` entries name build output or are
  ambiguous. `security-pack.ts` check 7 already reports an unignored root `dist/`.
- `testdata/` ("Go fixtures", `vendor.yml:68`). Test fixtures are inputs that agents edit. biome
  tells agents to load its testing skill "for test fixtures, snapshots, and generator selection"
  (`biomejs/biome@025a9d7182be:AGENTS.md:29`). Fixture trees are still measured. headscale's
  fixture trees are marked anyway, by its own `.gitattributes`.
- Snapshots (`*.snap`, `__snapshots__/`). They are tool-written, but they hold the expected
  output that agents must review: "Review generated snapshots as behavior, not disposable output"
  (`biomejs/biome@025a9d7182be:AGENTS.md:26`). ruff's test commands update them in place
  (`astral-sh/ruff@45661135bba3:AGENTS.md:74`). They are the largest tool-written surface in
  train: 61.5% of biome's bytes, 27.1% of uv's and 13.7% of ruff's, all unmarked.
- Lockfiles (the `generated.rb` lockfile predicates, plus `yarn.lock`, which Linguist doesn't
  list) are measured but never join a unit, even when an attribute marks them. Lockfiles are
  single files, and instructions name them in order to say how to regenerate them (see
  [huge files](#instructions-point-at-a-huge-file-dropped)).
- `@generated`, "auto-generated" and "do not edit" prose headers. No pinned source defines them
  as generated markers, and #359 found the "auto-generated" kind noisy. sqlfluff's 2,689 fixture
  YAML files carry such a header and are therefore unmarked here. pydantic-ai's `.yaml` cassettes
  (362.9 MiB under `tests/`) are not VCR cassettes by Linguist's `.yml` rule. Both are
  documented-markers-only false negatives.

**Units.** A unit is a maximal directory in which every tracked file is marked, or a marked file
outside any such directory. A lockfile or submodule inside a directory stops it from being a unit.
Units are sized by their **text** bytes. A file is binary when its first 8,000 bytes contain NUL,
the test git and ripgrep use. Binary units are left out because search tools skip them:
gemini-cli's `packages/core/vendor/` is 20.2 MiB of vendored `rg` binaries, and as text it is
0.0%.

## Sizes in local mode (proposal)

`TreeEntry` has no size, and `fs.Dirent` carries none. The proposal adds sizes without breaking
any existing caller:

1. **`RepoTree.size(candidate)`**. It returns `{ state: 'found', bytes }`, or
   `{ state: 'unknown', reason }`, or `missing` / `outside`, with the same containment as
   `readText`. In local mode `bytes` is `fs.statSync(found.path).size` of the on-disk file, after
   `lookup` has kept it in the root. The reasons for `unknown` are:
   - `link-stub`: a file git records as a symlink. Its bytes are the target path.
   - `link`: a real symlink. Its target's bytes are not this path's.
   - `unreadable`: stat failed.
   - `unfetched`: an inventory lists the path without its bytes.
   - `submodule`: a gitlink.
2. **Inventory sizes.** `knownPaths` gains an optional `knownSizes: ReadonlyMap<string, number>`.
   A hosted scan builds its inventory from the Git Trees API, which returns `size` for each blob.
   A path the inventory lists without a size is `unknown`, never 0.
3. **Unit sizes are lower bounds.** A unit reports `bytes`, `textBytes` and `unknownMembers`. When
   `unknownMembers > 0`, the evidence says "at least". When the unknown members alone could carry
   the unit over the threshold, S5 reports nothing rather than a guess.
4. **One walk.** Marker and size facts are gathered in `repo-map.ts`'s existing bounded walk
   (50,000 directories, depth 32). Two of its `SKIPPED_DIRS`, `node_modules` and `.yarn`, are
   counted as units, not walked. A walk that hits its bound leaves S5 `incomplete`, never clean.
5. **Reading cost.** Attribute and path markers need no file reads. Header predicates read the
   first 40 lines, capped at 4 KiB, and only for files whose extension a predicate tests.
   `minified_files?` needs the whole file, so it runs only on `.js`/`.css` files of 64 KiB or
   more. Smaller minified files cannot move a unit past the threshold in a repo over 2.5 MiB. The
   binary test reads 8,000 bytes, and only for members of a unit already over the threshold by
   total bytes.
6. **Attributes.** PromptCI must not shell out to `git check-attr` in detector code. The real
   check needs a `.gitattributes` evaluator, the attribute twin of `gitignore.ts`: last match
   wins, deeper files override shallower ones, and a directory pattern does not cover its
   contents. #359's inventory has one in plain JS to port.
7. **Line endings.** Checkout bytes differ from blob bytes by the CRLF share. Both the unit and
   the repository total are measured the same way, so the share changes by well under one
   percentage point. The evidence says "checked-out bytes".

## Threshold

**S5 fires when a unit's text bytes, not excluded for that harness, are at least 2.5% of the
repository's known tracked bytes.**

- **Basis.** The pooled per-repo marked-byte share over **train (26) and fresh3 (6) together**:
  - Train shares come from this script, using the markers above.
  - fresh3 shares come from #359's `inventory.json` aggregates:
    `(markedGenerated + markedVendored + vendorDirs) / total`. That is a lower bound, because it
    leaves out header-marked files.

  These are the only holdout figures used. No fresh3 file, label or path was read.
- **The distribution.** Of the 32 repos, 10 have no marked bytes (7 train, 3 fresh3). The other
  22 have these shares:
  - under 0.01% (anthropic-sdk-python), 0.05%, 0.06% (prefect, fresh3), 0.10%, 0.12%, 0.31%,
    0.41%, 0.49% (playwright, fresh3), 0.78%, 0.79%, 1.32%;
  - then a gap;
  - then 5.31%, 5.36%, 5.6% (posthog, fresh3), 7.2%, 10.0%, 10.0%, 12.8%, 15.8%, 19.0%, 51.6%,
    97.2%.

  The widest gap on a log scale runs from 1.3% (n8n) to 5.3% (compose). Its geometric midpoint is
  2.6%, rounded down to **2.5%**.
- **What it is not.** It is not fitted to the audit repos or to any label. Moving it anywhere
  inside the gap (1.4% to 5.2%) changes the repo-level result for one train repo only: compose,
  whose largest unit, `pkg/mocks/`, is 2.9%. The other train units inside the gap are headscale's
  `hscontrol/servertest/testdata/` (5.0%) and sentry-python's `releases.jsonl` (3.3%), and both
  repos fire on larger units anyway.
- **Per unit, not per repo.** The distribution is per repo, because #359 has no per-unit holdout
  figures. A unit's share is at most its repo's share, so applying the threshold per unit is
  conservative. The precision plan reports how many holdout units sit within 2.5% to 5.3%, so
  the choice inside the gap can be revisited on fresh4 without refitting.
- **No absolute floor.** compose's unit is 131 KiB. A floor would need a distribution of its
  own, and is left to fresh4 (see the false-positive sources).

## Findings per repo

Columns:

- **Files / MiB**: tracked entries and known bytes.
- **Lines p50 / p99**: lines per text file.
- **Marked**: the share of bytes marked.
- **Largest unit**: the largest unit, with its text share.
- **Snap** and **Fixt.**: the shares of snapshot and fixture-directory bytes.
- **Lock**: the number of lockfiles.
- **Pkgs**: packages with local guidance / packages.
- **Map**: whether a root instruction file has a structure heading.
- **S5**: the result for each harness the repo targets: the agents its instruction files
  evidence, plus #358's benchmark target for audit repos.

`F` is a finding, `—` no unit at or over the threshold, and `?` unknown.

| Repo | Files / MiB | Lines p50 / p99 | Marked | Largest unit | Snap | Fixt. | Lock | Pkgs | Map | S5 |
|---|---|---|---|---|---|---|---|---|---|---|
| audit/biome `biomejs/biome@025a9d7182be` | 38,970 / 179.8 | 19 / 1,343 | 12.8% | `crates/biome_html_parser/benches/fixtures/` 1.4% | 61.5% | 3.2% | 3 | 0/127 | no | — |
| audit/compose `docker/compose@f45c4590a355` | 1,085 / 4.4 | 33 / 1,276 | 5.3% | `pkg/mocks/` 2.9% (MockGen, `pkg/mocks/mock_docker_api.go:1`) | 0 | 2.6% | 0 | 0/1 | yes | claude-code, codex **F** |
| audit/elysia `elysiajs/elysia@e212071ad419` | 296 / 42.6 | 106 / 3,068 | 0 | none | 0 | 0 | 6 | 0/0 | no | — |
| audit/gemini-cli `google-gemini/gemini-cli@47337ee168e8` | 3,079 / 105.9 | 135 / 2,673 | 19.0% | `packages/core/vendor/` 0.0% text (binaries) | 1.9% | 0.1% | 3 | 7/9 | yes | — |
| audit/graphify `Graphify-Labs/graphify@b2d70c5cfb1c` | 1,420 / 32.9 | 113 / 3,999 | 5.4% | `worked/rsl-siege-manager/graph.html` 5.4% (`.gitattributes:4`) | 0 | 0.2% | 1 | 0/1 | no | agy ?; claude-code, codex, gemini-cli **F** |
| audit/headscale `juanfont/headscale@86fed2d94b08` | 2,304 / 450.6 | 689 / 30,510 | 97.2% | `hscontrol/policy/v2/testdata/` 91.9% (`.gitattributes:2`) | 0 | 97.1% | 1 | 0/0 | no | claude-code, codex **F** |
| audit/ruff `astral-sh/ruff@45661135bba3` | 9,509 / 93.1 | 64 / 2,979 | 7.2% | `crates/ty_vendored/vendor/` 5.7% (typeshed) | 13.7% | 1.5% | 40 | 0/89 | no | claude-code, codex **F** |
| audit/sqlfluff `sqlfluff/sqlfluff@6e1f56ea0fd2` | 6,887 / 28.0 | 33 / 1,383 | 0 | none | 0 | 61.9% | 2 | 10/15 | yes | — |
| audit/strix `usestrix/strix@3ff18754375a` | 571 / 10.1 | 149 / 2,204 | 10.0% | `strix/interface/viewer/static/assets/` 10.0% (minified) | 0 | 0 | 2 | 0/2 | no | claude-code, codex **F** |
| audit/svelte `sveltejs/svelte@a096d546d72f` | 10,426 / 8.4 | 13 / 370 | 0.1% | one minified file, 0.04% | 0 | 0 | 1 | 0/3 | no | — |
| heldout/airflow `apache/airflow@2b155088f3c0` | 15,957 / 212.1 | 82 / 2,094 | 0.1% | `material-icons.css` 0.05% | 0 | 0 | 13 | 121/155 | yes | — |
| heldout/n8n `n8n-io/n8n@80410074f1b9` | 38,527 / 266.2 | 80 / 1,658 | 1.3% | `docs/generated/` 0.7% | 1.0% | 0.7% | 5 | 62/120 | yes | — |
| heldout/pydantic-ai `pydantic/pydantic-ai@baef6a404b5c` | 7,597 / 409.9 | 155 / 4,556 | 0.8% | `…/builtin_plugins/web/static/` 0.1% | 0 | 0 | 4 | 3/9 | yes | — |
| heldout/temporal `temporalio/temporal@39179ac18a66` | 4,464 / 47.2 | 124 / 3,117 | 15.8% | `api/` 8.8% (`protoc-gen-go`, `api/historyservice/v1/request_response.pb.go:1`) | 0 | 2.8% | 1 | 0/2 | yes | claude-code, codex, cursor **F**; copilot ? |
| heldout/tldraw `tldraw/tldraw@e51ff9807f92` | 5,875 / 83.0 | 78 / 2,423 | 0 | none | 0.1% | 0.2% | 1 | 0/39 | yes | — |
| heldout/uv `astral-sh/uv@d228b2288777` | 1,910 / 41.1 | 68 / 5,671 | 0.4% | `uv.schema.json` 0.4% | 27.1% | 0 | 7 | 0/94 | no | — |
| fresh/ai `vercel/ai@2bb952675fb7` | 10,566 / 97.1 | 46 / 2,427 | 0 | none | 2.8% | 27.8% | 10 | 1/115 | yes | — |
| fresh/anthropic-sdk-python `anthropics/anthropic-sdk-python@aa42e66e3bee` | 4,005 / 17.0 | 22 / 1,173 | 0.0% | `.inline-snapshot/` 0.0% (`external/`) | 0 | 0.2% | 1 | 0/0 | yes | — |
| fresh/deno `denoland/deno@e931a3e8eca0` | 14,970 / 88.9 | 7 / 1,852 | 10.0% | `cli/tsc/00_typescript.js` 9.8% (`.gitattributes:13`) | 0.2% | 4.8% | 61 | 0/71 | yes | claude-code **F**; copilot ? |
| fresh/langgraph `langchain-ai/langgraph@2415150f2b93` | 714 / 14.2 | 104 / 4,003 | 0 | none | 0.6% | 1.8% | 12 | 0/19 | no | — |
| fresh/zed `zed-industries/zed@9d8742092a52` | 4,017 / 80.3 | 75 / 8,167 | 0 | none | 0 | 1.9% | 5 | 0/257 | no | — |
| fresh2/browser-use `browser-use/browser-use@8e6a1c11b8f8` | 148 / 3.0 | 145 / 2,071 | 0 | none | 0 | 0 | 1 | 0/0 | yes | — |
| fresh2/cline `cline/cline@271201e0432e` | 4,558 / 91.4 | 110 / 2,124 | 0.3% | `sdk/packages/llms/src/providers/vendors/` 0.3% | 0 | 1.3% | 7 | 6/17 | yes | — |
| fresh2/continue `continuedev/continue@5522c6f44ca0` | 3,058 / 271.0 | 77 / 2,638 | 0.8% | `core/vendor/modules/` 0.5% | 0 | 0 | 19 | 1/24 | n/a (no root file) | — |
| fresh2/fastmcp `jlowin/fastmcp@fc89ea326a32` | 2,713 / 64.6 | 133 / 1,617 | 0.1% | `docs/prefab-demo-payloads.js` 0.1% | 0 | 0.2% | 7 | 1/6 | yes | — |
| fresh2/sentry-python `getsentry/sentry-python@9df98db50269` | 627 / 13.2 | 86 / 3,409 | 51.6% | `scripts/populate_tox/package_dependencies.jsonl` 41.4% (`.gitattributes:1`) | 0 | 0 | 1 | 0/0 | yes | claude-code, codex **F** |

Notes the table cannot hold:

- **Unknown sizes.** 440 symlink stubs in total, 254 of them in zed and 52 in airflow, plus 8
  unchecked-out submodules, 5 of them in deno. None sits inside an S5 unit, so no S5 result
  depends on an unknown size.
- **`.gitignore` against tracked files.** 18 repos have tracked files that their own
  `.gitignore` patterns match, at most 11 per repo (elysia). None is in a unit. In practice,
  `.gitignore` never excludes a committed generated tree in train, so S5's ignore dimension
  depends on agent-specific files and Read-deny rules, and **no train repo uses either for a
  unit**.
  - The only agent ignore file in train is `google-gemini/gemini-cli@47337ee168e8:.geminiignore`,
    which lists `*.exe` scripts and credential files.
  - The only committed `.claude/settings.json` files hold allow lists or hooks, never `Read`
    deny rules (#361).
- **Stale and unmarking attributes.** sqlfluff unmarks 6,166 files with
  `test/** linguist-vendored=false` (`sqlfluff/sqlfluff@6e1f56ea0fd2:.gitattributes`). #359
  already lists the linguist rules that match no file.
- **The largest files are rarely marked.** The largest file in a repo carries a marker in 2 of
  26 repos, headscale and sentry-python. biome's is a 24.6 MiB snapshot. Media (`elysia@…:test/kyuukurarin.mp4`,
  38.5 MiB), captured data (`gemini-cli@…:memory-tests/large-chat-session.json`, 53.8 MiB) and
  snapshots dominate. This matches #359's surprise 9: a marker-only S5 misses them by design.

## S5: a large generated or vendored tree the agent's ignore mechanism does not exclude

**Trigger.** All of the following hold, for a harness H that the repository targets:

1. H is eligible: the loader table (#451) has a `honoured` `contentIgnore` mechanism for H that
   lives in a repository file at a documented path.
2. There is a unit (see [Markers](#markers-documented-only)): a maximal all-marked directory, or
   a marked file outside one.
3. The unit's text bytes that **no** mechanism honoured for H excludes are at least 2.5% of the
   repository's known tracked bytes. Unknown sizes are not counted, and when they could matter,
   the result is unknown.
4. No mechanism that is **undocumented** for H matches the not-excluded part. If one does, the
   result for H is unknown.

One finding per repository at most. It lists each unit, and each targeted harness H with the
file H would honour. The finding is `info`, category `context_bloat`, tagged `UNSCORED_TAG`.
Example wording:

> `hscontrol/policy/v2/testdata/` (1,126 files, 414 MiB, 92% of the repository) is marked
> generated in `.gitattributes:2`. None of the ignore files Codex documents excludes it, so
> searches and reads may pull it into context. If agents never need it, consider excluding it
> for the agents you use (for Claude Code, a `Read(./hscontrol/policy/v2/testdata/**)` deny rule
> in `.claude/settings.json`; for Gemini CLI, `.geminiignore`; for Cursor, `.cursorignore`; for
> Junie, `.aiignore`).

The recommendation names only mechanisms that the row says are honoured. For Codex, the only
honoured mechanism is the beta permission-profile deny, so the wording says "Codex documents no
ignore file; its beta permission profiles can deny paths to the commands it runs".

**Scored or hint.** It is an **unscored hint**: a repo-level check, per #358's default. Two
facts in train argue against scoring even with more data:

- The ignore dimension never discriminates. 0 of 26 repos exclude a unit, so on train S5 reduces
  to "a large marked unit exists".
- Whether an agent needs a unit is a judgement no marker settles. See the false-positive sources
  below.

**Clean counter-examples.**

- *In the wild: no qualifying unit.* gemini-cli marks 19% of its bytes, all of it in 5 vendored
  `rg` binaries under `packages/core/vendor/ripgrep/`, so as text it is 0.0% and S5 stays clean.
  This is the binary rule at work.
- *In the wild: below the threshold.* n8n's `docs/generated/` (420 files, 1.9 MiB, 0.7%) stays
  clean.
- *In the wild: snapshots not counted.* biome's 13,026 `.snap` files (61.5%) are not marked, and
  biome's instructions ask agents to review them (`biomejs/biome@025a9d7182be:AGENTS.md:26`).
- *Constructed: excluded.* A repo with `vendor/` (marked by `vendor.yml:113`, 40% of bytes), a
  `CLAUDE.md`, and `.claude/settings.json` with `"deny": ["Read(./vendor/**)"]`. Claude Code is
  clean.
- *Constructed: unknown, not a finding.* The same repo with only `AGENTS.md` and a `.cursorignore`
  listing `vendor/`. For Codex, `.cursorignore` is undocumented, so the result is unknown. For
  Cursor, it would be clean, but Cursor isn't targeted. For agy-only repos, the result is always
  unknown.

**Expected false-positive sources** (from the 8 train repos that fire; these are design notes,
not precision):

1. **Generated code the agent must read.** Protobuf Go in temporal's `api/` holds the API types
   the service code uses. The repo's own docs say both things:
   `temporalio/temporal@39179ac18a66:AGENTS.md:7` lists `/api` as "proto definitions and generated
   code", and `.github/copilot-instructions.md:11` says to skip generated `*.pb.go` when reviewing.
   Excluding the tree from reads would hide types the agent needs. Excluding it from search only
   would not.
2. **Vendored code the product reads.** ruff's `crates/ty_vendored/vendor/` is typeshed, the
   standard library ty type-checks against. Its AGENTS.md mentions typeshed regressions
   (`astral-sh/ruff@45661135bba3:AGENTS.md:152`).
3. **A marker set for language statistics, not meaning.** graphify sets `linguist-vendored` on
   `worked/**/*.html`, and its comment says the reason is that these files "dominate the byte
   count and the repo shows as HTML instead of Python" (`Graphify-Labs/graphify@b2d70c5cfb1c:.gitattributes:3-4`).
   This one is still a plausible exclusion: it is an example output, 1.8 MiB.
4. **Generated files the instructions point at.** sentry-python's AGENTS.md says "Test matrix
   configuration is in `tox.ini`" and that `tox.ini` is generated
   (`getsentry/sentry-python@9df98db50269:AGENTS.md:11`, `:32`). `tox.ini` is a 0.9 MiB unit.
   Rule: **a unit that a loaded instruction file names as a path is reported as "named in the
   instructions" and does not trigger on its own.** The script records this as
   `mentionedInInstructions`. In train it changes no repo-level result: sentry-python fires on
   its 5.5 MiB `.jsonl`, and temporal's `api/` is named.
5. **Small repositories.** compose's `pkg/mocks/` is 131 KiB, 2.9% of a 4.4 MiB repo. Shares
   overstate small trees. fresh4 should show whether an absolute floor is needed. Holdout units
   are to be reported by size band.
6. **Fixture trees under a generated attribute.** headscale's 414 MiB of golden results are
   marked generated. An agent writing a policy test may need to open one, but search noise
   across 92% of the bytes is the clearest true positive in train.

Clear cases in train are headscale, strix (a minified bundle), deno (`00_typescript.js`,
8.7 MiB) and sentry-python's `.jsonl` data. Mixed cases are temporal, ruff and compose. Labels on
holdout decide, not this list.

**Fixture plan** (per AGENTS.md):

- `examples/fixture-generated-tree/` should trigger:
  - `CLAUDE.md` and `AGENTS.md`;
  - `.gitattributes` with `gen/** linguist-generated`;
  - `gen/` holding 4 text files, at least 2.5% of the fixture's bytes;
  - `third_party/lib/` holding a vendored text file;
  - one Go file under `pkg/` with `// Code generated by mockgen. DO NOT EDIT.`

  That gives one repo-level finding listing `gen/` and `third_party/lib/`, for Claude Code and
  Codex. Each unit cites its marker line. The Go file is sized to stay under the threshold, so
  it is listed only as a sub-threshold unit in the evidence count.
- `examples/fixture-generated-tree-clean/` must stay clean:
  - the same layout, with `.claude/settings.json` denying `Read(./gen/**)` and
    `Read(./third_party/**)`;
  - only `CLAUDE.md`, so Codex is not targeted;
  - a `testdata/` tree and a `__snapshots__/` tree, each 30% of the bytes (not markers);
  - a 3 MiB binary under `vendor/` (no text bytes);
  - `uv.lock` marked `linguist-generated` (lockfiles never form units);
  - `docs/** linguist-generated=false` over a tree that would otherwise match a header.
- Unknown cases are unit tests, not fixtures:
  - an `AGENTS.md`-only repo whose `.cursorignore` covers the unit: Codex result unknown;
  - a unit containing a link stub whose unknown size could cross the threshold: unknown;
  - an inventory without sizes: unknown;
  - agy and Copilot as targets: unknown.
- Marker predicates get one unit test each, using Linguist's own test samples as the source of
  truth (`test/test_generated.rb` cases), so a later Linguist change is easy to follow.

**Module it extends.** It is not a new detector module:

- Marker and size facts go into `repo-map.ts`'s walk: a `generatedUnits` list beside `dirs`,
  with `incomplete` semantics.
- The size accessor goes into `repo-tree.ts` (see [the proposal above](#sizes-in-local-mode-proposal)).
- The `.gitattributes` evaluator is a sibling of `gitignore.ts`.
- The finding lives in `security-pack.ts` beside check 7 (`security-pack-unignored-dirs`,
  category `context_bloat`). That check already reads `.gitignore` and `.cursorignore` for
  directories agents should not read. S5 generalises it to all harness ignore files, read
  through the loader table's `contentIgnore` rows.
- **Dedup:** a directory check 7 reports (root `dist/`, `build/`, `coverage/` and so on) is never
  also an S5 unit. No overlap with #435, #437 or #438, which cover command validity and the
  repository map's workspace membership.

**Precision plan.**

- *Train prevalence:* 8 of 26 repos (31%) have a qualifying unit, and every one fires for every
  targeted eligible harness. Among repos targeting each harness:
  - Claude Code: 8 of 25;
  - Codex: 7 of 23;
  - Gemini CLI: 1 of 2;
  - Cursor: 1 of 2.
- *Holdout sets:*
  - **fresh3** (6 repos): at 31%, the expected n is about **2**. #359's lower-bound shares put one
    fresh3 repo (5.6%) above the threshold, one (0.49%) well below it, and four at 0. So 1 to 2.
  - **fresh4** (#449, 15 to 20 repos): its selection rule enriches for "a generated or vendored
    tree", so the expected n is at least 5 to 6, and probably more.
  - Together they give **about 7 to 10** labelled findings, short of the ~16 that a 0.80 Wilson
    lower bound needs. 8 out of 8 gives 0.68, and 6 out of 6 gives 0.61.
- *Labels:* someone who has not worked on S5 labels each finding (#449's rule). The labeller
  judges each listed unit with one question: "Could the targeted agents skip this unit for
  ordinary work in this repo, and is it big enough to clutter search results?" `right` means
  yes. `wrong` means the agents need to read it: generated APIs, vendored sources the product
  uses, or files the instructions name.
- *Reporting:* k/n with the Wilson 95% lower bound per holdout set, at two levels:
  - repo-level findings;
  - units, split by marker kind (attribute, header, vendored directory) and by size band (under
    1 MiB, 1 to 10 MiB, over 10 MiB).

  The count of units with a share between 2.5% and 5.3% is reported too, so the threshold's
  position in the gap can be checked.
- *Consequence:* S5 ships as an unscored hint. Promotion would need a third holdout and a
  rewording that recommends search-only exclusion where a harness distinguishes it. Neither is
  proposed now.

## Other candidates

### Monorepo package with no local guidance: dropped

**Measured.** A package is a directory holding `package.json`, `pyproject.toml`, `Cargo.toml` or
`go.mod`. Directories under `NOT_THE_PROJECT_DIRS`-style segments (`repo-map.ts`, plus `tests`,
`benches` and `e2e`) and directories holding marked files are excluded. Local guidance is an
`AGENTS.md`, `CLAUDE.md` or `GEMINI.md` in the package directory or any directory above it,
below the root.

- 19 of 26 repos have 2 or more packages.
- 10 of the 19 have no package-level instruction file at all: biome (0 of 127), ruff (0 of 89),
  uv (0 of 94), zed (0 of 257), deno, langgraph, tldraw, strix, svelte and temporal.
- Only 4 repos give most packages local guidance: airflow (121 of 155), sqlfluff (10 of 15),
  gemini-cli (7 of 9) and n8n (62 of 120).
- Narrowing the check to packages holding 2.5% or more of the bytes, and not named in the root
  instructions, still fires in 11 of 19 monorepos.

**Why dropped.** It would fire on most monorepos. The corpus shows per-package files as a choice
a few large projects make, not as a gap the others leave. There is no train evidence, such as a
root file promising per-package guidance that then is missing, that makes absence a defect.
Proposing it would be opinion.

### No entry-point or "where things live" map: dropped

**Measured.** A root instruction file has a heading naming structure, layout, architecture,
directories, codebase overview or key files in 15 of 25 repos (continue has no root file). The
10 without one include biome, ruff, headscale, uv and zed. These are large, active projects whose
instructions concentrate on commands and review rules. Five repos mention entry points.

**Why dropped.** The absence is not a defect anyone in the corpus calls one, and no train
outcome connects it to agent results. A map that exists and has gone stale is a defect, and
`dead-references.ts` already reports its paths (the ruff audit labels include several dead
path references, `benchmarks/precision/corpus/audit/ruff.json`). No new check.

### Architecture and CODEOWNERS docs not linked: dropped

15 repos have a `CODEOWNERS` file and 0 root instruction files mention it. Root or `docs/`
architecture documents exist in graphify (`ARCHITECTURE.md`), deno (`doc/architecture.md`) and
fastmcp (two under `docs/`). None is linked from a root instruction file. This is dropped for
the same reason as the map: no evidence that the missing link hurts. An agent finds a root
`ARCHITECTURE.md` by listing the root.

### Instructions point at a huge file: dropped

**Measured.** The script collected every path in backticks or a link in a root instruction file
that names a tracked file of 256 KiB or more. That gives 13 references in 4 repos:

- airflow: `uv.lock` (×3, 3.2 MiB), `dev/breeze/uv.lock`, and a 295 KiB test file;
- tldraw: `pnpm-lock.yaml`;
- anthropic-sdk-python: `CHANGELOG.md`, `api.md` and `uv.lock`;
- sentry-python: `tox.ini` (×2 in each of AGENTS.md and CLAUDE.md).

10 of the 13 tell the agent how to *regenerate, merge or leave alone* the file, or name it in
passing. For example, `apache/airflow@2b155088f3c0:AGENTS.md:89` says `uv.lock` "is generated
by `uv lock`", and `tldraw/tldraw@e51ff9807f92:AGENTS.md:50` explains how to resolve a
`pnpm-lock.yaml` conflict. The other 3 are two distinct instances:

- `getsentry/sentry-python@9df98db50269:AGENTS.md:11` ("Test matrix configuration is in
  `tox.ini`"), mirrored in CLAUDE.md:11;
- the airflow "keep in sync" note at `AGENTS.md:159`, which names a 295 KiB test file to update.

**Why dropped.** The check would be at best 3 right in 13 on train, from two distinct sentences. Large linked *documents* are
already sized by `context-bloat.ts` (the ruff labels show it reporting `CONTRIBUTING.md` as large
and on-demand). Telling read references from edit references would need the sentence-role
reader, and one instance cannot justify building it. sentry-python's case is kept as an S5
false-positive rule (a named unit does not trigger on its own).

### Reading guidance in the instructions: measured only

A crude keyword pass over root instruction files found these:

- **search advice** (`rg`, `grep`, "search the code"): 3 of 25. Even these hits are mostly
  example commands, such as `juanfont/headscale@86fed2d94b08:AGENTS.md:62`.
- **skip-generated advice** ("generated", "do not edit"): 10 of 25. Two of them are explicit
  about generated files:
  - temporal says "Skip generated code (e.g. `*.pb.go`, mocks)"
    (`temporalio/temporal@39179ac18a66:.github/copilot-instructions.md:11`);
  - headscale has a "Generated files — do not edit" section
    (`juanfont/headscale@86fed2d94b08:AGENTS.md:86`).

  Neither section names the large units S5 finds there.

This feeds S5's false-positive analysis: prose advice is not an ignore mechanism, and S5 does
not count it as one. The finding should mention when the instructions already name the unit.

### Dead or stale directory references

These are not re-measured: `dead-references.ts` already resolves directory references, and the
precision bench labels its findings (the audit labels include `dead-ref-*` entries). No new
signal came from this pass.

## Limits of the prototype

- It uses `git check-attr` and `git check-ignore`. Detector code cannot. See the proposal, item 6.
- Header predicates are a subset of `generated.rb`. The ones not implemented cover Xcode,
  IntelliJ, CocoaPods, .NET, Unity, GameMaker, R, Perl, Pascal and the like, and the HTML
  `<meta name="generator">` branch. These languages barely appear in train. Some CoffeeScript
  detection uses only the first-line form.
- Agent ignore files are evaluated at the root only. Claude `Read(...)` rules are read from the
  repository root. A `/path` rule's base is "the settings file" in #451's row, and the corpus has
  no such rule to test against. Codex `[permissions]` presence is detected but not modelled, and
  any presence makes Codex results unknown. The corpus has none.
- Evidenced agents follow `load-model.ts` in simplified form. An `AGENTS.md` anywhere evidences
  Claude Code and Codex. Copilot needs its own files. agy is used only where #358 names it as the
  benchmark target.
- The guidance and structure-heading measures are keyword passes, and nothing in this note rests
  on their exact counts.
