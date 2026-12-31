# The load model

Design note for [#410](https://github.com/SeriousGeese/PromptCI/issues/410). The load model is
PromptCI's account of what each coding agent holds in context. A cross-file check should ask it
"does any agent see these texts together?" before it reports anything about them.

## Why

Checks used to read instruction files one by one. Agents don't: an agent sees a set of files
together, and two files that no agent ever loads side by side cannot conflict or waste tokens in
any agent's context. On repositories PromptCI was not tuned on, the checks that ignore this are
wrong by construction. They pair sibling packages' `AGENTS.md` files as duplicates, and they judge
a `CLAUDE.md` as if Claude Code read only that file.

## What already exists

The model was introduced in #270 and lives in two files. #410 extends it and does not replace
it. The "effective-context code" the epic refers to means these two:

- [`load-model.ts`](../packages/core/src/load-model.ts) is the executable half.
  `buildLoadModel(files, aliases, extras)` runs once per scan in `buildRepoContext`; detectors
  get the result with `loadModelOf(context)`. It also holds the co-load question (`coLoaded`),
  the coverage questions (`coverageGroups`, `perCoverageGroup`, `coverageGaps`) and the
  largest-context figure the size checks report.
- [`effective-context.ts`](../packages/core/src/effective-context.ts) is the per-agent view:
  which files each agent loads or ignores. The `loader-*` and `migrate-*` findings come from it.
- [`loader-table.ts`](../packages/core/src/loader-table.ts) is the documented half: one row per
  agent surface, with the vendor pages and the day they were read. `provenance:check` keeps the
  dates fresh. When the model and the table share a number (Codex's 32 KiB), the model imports
  it from the table. Since #360, rows also record content-ignore semantics (`contentIgnore`),
  settings files by scope with their precedence (`settings`) and the hook lifecycle (`hooks`),
  and the table has rows for Antigravity CLI (`agy`) and Copilot agent mode in VS Code
  (`copilot-vscode`). No detector reads these yet, and the two new rows map to no load-model
  agent, so they change no finding. Summary:
  [harness-matrix.md](research/ai-signals/harness-matrix.md).

## Types

```ts
type LoadModel = {
  agents: AgentId[];            // agents with their own file in the scan
  contexts: AgentContext[];     // one per (agent, working directory)
  sessions: AgentSession[];     // files one agent may hold in one session, lazily loaded ones included
  fallback: boolean;            // no agent file: one generic context
  files: InstructionFile[];     // real files; their text is never a symlink stub
  aliases?: InstructionFile[];  // symlinked names, each with aliasOf
  referenceDocs: InstructionFile[]; // README, CONTRIBUTING and the like that nothing imports
};

type AgentContext = {
  agent?: AgentId; cwd: string;
  files: InstructionFile[];     // loaded every turn, in load order
  spans?: LoadSpan[];           // new in #410: `files` with provenance
  chars: number; tokens: number; chain?: InstructionFile[]; chainBytes?: number;
  external?: InstructionFile[]; listingChars?: number;
};

// New in #410
type LoadSpan = {
  file: InstructionFile;        // the real file
  reason: 'memory' | 'agents-fallback' | 'agents-chain' | 'agent-file' | 'rule' | 'import' | 'fallback';
  via?: InstructionFile;        // the importer, for reason 'import'
  loadedAs?: string;            // the symlinked name the agent used (CLAUDE.md for CLAUDE.md -> AGENTS.md)
  endLine?: number;             // last line read, when the agent stops part-way (Codex's byte limit)
};
```

### Symlinked instruction files

A repository often keeps one instruction file and links the other names to it: `CLAUDE.md ->
AGENTS.md`, or `AGENTS.md -> CLAUDE.md`. The scan reads the text once, under the name that crosses
no link, and keeps every other name as an alias with the file type of that name. The builder
makes an entry for each name, so the real file is in the context of every agent that reads one of
its names: with `AGENTS.md -> CLAUDE.md`, `CLAUDE.md` is Claude Code's memory and, by the link,
the `AGENTS.md` of Codex's chain (`reason: 'agents-chain'`, `loadedAs: 'AGENTS.md'`). The same
holds in a nested directory, for a link to a file of another agent or of no agent, and on a
checkout without link support, where the link is a one-line file that git's index marks as a
link.

A link that leaves the scanned directory is not read and is no name of anything: the agent has no
file there as far as the model knows. On a checkout without link support such a link stays the
one-line file it is, and the file it names is not read there either.

The names have to reach the builder. `buildLoadModel(files)` without `aliases` is the model of a
repository with no links, in which Codex has no file under `AGENTS.md -> CLAUDE.md`.
`scanFiles` returns no names; `scanFilesWithAliases` and `buildRepoContext` do, and
`loadModelOf(context)` passes them on. `optimizeContext` takes them as `options.aliases`.

`spans` covers `files`. It does not cover `external`, the import targets the scan did not read,
which count toward size only. The spans come from the builder itself. Each agent block already knows why it adds a file (a
memory chain, an always-on rule, an import expansion), so it records the reason at that point.
Nothing re-derives the reason afterwards. Every context the builder makes has `spans`. The field
is optional only so that hand-built contexts in tests still type-check.

### The co-load question, graded

`shareLoadSet(model, a, b)` takes two spans (a file, or a line range of one) and answers how
closely any one agent holds both. A symlinked name resolves to its real file.

| Level | Meaning |
| --- | --- |
| `same-file` | Both spans are in one file. |
| `same-context` | An agent loads both at launch in one working directory, on every turn. A span that starts past Codex's byte limit does not count as loaded by Codex; one it reads part of does. |
| `same-session` | One agent may hold both in one session, at least one of them loaded lazily: a scoped rule, or a subdirectory memory file once the agent works there. Sibling packages' `AGENTS.md` land here: Codex never holds both, but Claude Code may. |
| `on-request` | One is a README or CONTRIBUTING that nothing imports. Agents open these on their own but do not load them. |
| `never` | No modelled agent holds both: rules with disjoint globs, a command and an unrelated file. |

The answer also names the witnessing contexts (agent and working directory) and the agents
involved. For `same-session`, it names only the agents. For two scanned files compared whole,
`level !== 'never'` matches the existing `coLoaded`, and a test pins that equivalence.
`shareLoadSet` goes further than `coLoaded` in two ways: it resolves a symlinked name to its
real file, and it honours line ranges. A file the scan did not read shares nothing with any
other file. That includes an import target outside the discovery patterns, which counts toward
context size only. Callers of `coLoaded` (conflicts, canonical-owner, custom rules) are not moved.
`loadSetsOf(model, file)` lists the contexts that load a file, with its span in each.
`resolveLoaded(model, ref)` maps a path or a file object to the scanned real file. It looks
files up by repo-relative path, so a file object from the prose-masked view of the same scan
still resolves.

### The level each check uses

| Check | Pairs reported when | Owner |
| --- | --- | --- |
| duplicates (cross-file sections, mirrors) | every pair, with the cost worded by `coLoaded` (#270), except a similar (not identical) section of two files that are `scopedApart` when each copy names its own directory or the two have no statement in common, and a parent section that names the child file it is similar to (#440, see Migrating step 2) | #410, #440 |
| per-file behaviour / missing critical guidance | judged on the context at the file's own directory, for the agent the file is for | #410 |
| missing practices (repo level) | per agent, on that agent's files (already: `coverageGroups`) | #410 |
| context size | per context (already: `largestContext`, Codex chain) | #410 |
| conflicts, version and competing-tech conflicts | suggested: `same-session`, with severity raised only for `same-context` | #412 |
| canonical-owner, custom rules | unchanged (`coLoaded`) | n/a |

## Per-tool behaviour

Every rule is taken from vendor documentation, and the source links sit beside the code:
load-model.ts's header comment and the loader table rows. No rule depends on one repository's
text.

| Agent | Loads every turn | Lazily | Limits | Source |
| --- | --- | --- | --- | --- |
| Claude Code | `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the cwd and its ancestors; `.claude/rules/*.md` without `paths:`; `@` imports, 4 hops. `AGENTS.md` only with no CLAUDE.md in the chain, or when imported | subdirectory memory files, `paths:` rules | skill listing 1,536 chars per entry, 8,000 chars in all | [memory](https://code.claude.com/docs/en/memory) |
| Codex | root-to-cwd chain, one file per directory, `AGENTS.override.md` before `AGENTS.md` | none | `project_doc_max_bytes` 32 KiB | [AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md) |
| Copilot cloud agent | `.github/copilot-instructions.md`, nearest `AGENTS.md`, else root `CLAUDE.md` or `GEMINI.md` | `.instructions.md` with `applyTo` | n/a | [repository instructions](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/add-custom-instructions/add-repository-instructions) |
| Gemini CLI | `GEMINI.md` in the cwd and its ancestors; `@` imports, 5 hops | subdirectory `GEMINI.md` | n/a | [GEMINI.md](https://geminicli.com/docs/cli/gemini-md/) |
| Cursor, Windsurf, Cline, Kiro, Roo, Amazon Q, Junie, persona agents | their own always-on rules plus the `AGENTS.md` chain | glob or model-decision rules | n/a | loader table rows; [Cursor rules](https://docs.grok.com/build/agents-window/rules), [Windsurf](https://docs.devin.ai/desktop/cascade/memories), [Junie](https://junie.jetbrains.com/docs/guidelines-and-memory.html) |

### Skill listings and links (#545)

An agent holds the description of each skill it can invoke on every turn, so a context's size
includes that listing (`listingChars`). A skill counts for the agents whose skill directory its
name is in: `.claude/skills` for Claude Code, `.agents/skills` for Codex and Gemini CLI,
`.gemini/skills` for Gemini CLI.

A name that is a link counts for the agent that reaches the skill by it, also when the link
adds no finding because its target is already a judged skill. `.claude/skills/x ->
../../.agents/skills/x` puts `x` in Claude Code's listing: Claude Code does not read
`.agents/skills`, and its [skills page](https://code.claude.com/docs/en/skills) says a
`<skill-name>` entry "can be a symlink to a directory elsewhere on disk". Codex's
[skills page](https://learn.chatgpt.com/docs/build-skills) says it "supports symlinked skill
folders and follows the symlink target", so a link under `.agents/skills` counts for Codex.

Two rules bound the count:

- **One text counts once per agent.** Claude Code "loads the skill once even if several
  locations point at the same target", so two names of one `SKILL.md` in one agent's listing
  are one entry. The same file still counts once for each agent that lists it.
- **Gemini CLI counts no link name.** Its documentation does not say it follows a linked skill
  folder. This is an undercount, kept on purpose so a number is never larger than a documented
  rule supports; it is the one place this model does not assume the answer that keeps a finding.

`discoverSkillLinks` (linked-skills.ts) lists every link name in `aiConfig.skillLinks`. The scan
gives the load model each name it did not read as a file, with the text it already holds for the
link's target, and `buildLoadModel` counts by the file that holds the text (`realRelativePath`).
A linked `SKILL.md` file inside a real directory is counted like a linked directory, as #533
judges it under the link's name, though only the directory shape is documented.

That walk starts at the repository root's skill locations. A link in a nested skill location
(`pkg/.claude/skills/x`, `pkg/.agents/skills/x`) is found by a second walk,
`discoverNestedSkillLinks` (#550), and listed in `aiConfig.nestedSkillLinks`. It counts in the
listing of a Claude Code or Codex context whose working directory is inside `pkg`, as those
agents read the skill directories of the working directory and of its ancestors, under the same
two rules: a nested second name of a skill the agent already lists adds nothing. The second
walk:

- goes down the tree level by level, in name order, to eight levels and 20,000 directories, so
  the locations nearest the root are found first in a very large tree;
- enters ordinary directories only: not a link, not a dot-directory, and none of the names the
  walk for nested memory files skips (`node_modules`, `dist`, `build`, `examples`, `fixtures`,
  `vendor` and the others in discovery.ts), nor an excluded one;
- follows a link as the root walk does: inside the repository only, never into a dependency or
  build directory.

A nested link is counted under its own name, and one text counts once per agent. Since #553 it
is judged too, once: the skills and skill supply-chain checks read it under the link's name,
with the files of the directory it leads to, unless a listed skill, a root link or an earlier
nested link already carries its text.

The same walk returns the ordinary files it meets at those two locations
(`pkg/.claude/skills/x/SKILL.md`, `pkg/.agents/skills/x/SKILL.md`), in `aiConfig.nestedSkills`
(#551; `discoverNestedSkills` returns both lists). The root skill patterns do not match them:
they are anchored at the root so that a vendored copy or a test fixture is not taken for an
installed skill. A nested skill counts in the listing of a Claude Code or Codex context whose
working directory is inside `pkg` (and of a Gemini CLI context for `.agents/skills`, a directory
this model already lists for it). A nested link to a nested skill counts that text once. Since
#553 the skills and skill supply-chain checks judge a nested skill as they judge a root one
(`aiConfig.skills` and `allSkills` list it after the root's skills), whether or not the package
has a context. Two limits remain:

- a nested skill counts only where the load model has a context inside its package, which
  takes a memory or rule file there (`pkg/CLAUDE.md`, `pkg/AGENTS.md`): the scan does not invent
  a working directory for a package that has only skills;
- a nested skill directory of another tool (`pkg/.gemini/skills`, `pkg/.cursor/skills`) is not
  looked for.

Two skills with one description are compared only when one session lists both: a nested skill
with the root's skills, with the skills of its own package and with those of a package around
it, never with a skill of a package beside it.

### Claude Code's budget for the whole listing (#548)

Claude Code caps each entry at 1,536 characters and the whole listing at a budget. Its
[skills page](https://code.claude.com/docs/en/skills#skill-descriptions-are-cut-short) says:
"The listing always contains every skill name, but if you have many skills, Claude Code drops
some descriptions to fit the listing's character budget", "The budget scales at 1% of the
model's context window", and "When the listing overflows, Claude Code drops descriptions
starting with the skills you invoke least". Its
[environment variables page](https://code.claude.com/docs/en/env-vars) gives the size when the
window is not known: "The budget scales dynamically at 1% of the context window, with a fallback
of 8,000 characters."

The model caps a Claude Code context's listing at `CLAUDE_SKILL_LISTING_MAX_CHARS`, 8,000
characters (2,000 tokens), for real and linked skills and for commands alike:

- **The window is not known to a scan**, so the documented fallback is the default. A session on
  a model with a larger window, or one that sets `skillListingBudgetFraction` or
  `SLASH_COMMAND_TOOL_CHAR_BUDGET`, keeps more descriptions. The count may be low; it is not high.
- **No skill is named as dropped.** Which descriptions go depends on how often each skill is
  invoked, which is not in the repository. The sum is capped at the budget, the most any order
  can keep.
- **Names are not counted**, as before, although Claude Code always lists them.

Codex's listing is capped the same way (`CODEX_SKILL_LISTING_MAX_CHARS`, #319). Gemini CLI
documents no budget, so its listing counts in full.

Where the documentation is silent, the model assumes the answer that keeps a finding, and says
so in a comment. Whether the rule-file agents read `AGENTS.md` is one such assumption.

## Symlinks and stubs: one read layer

On a checkout without link support (Windows without `core.symlinks`), a committed symlink becomes
a small regular file that holds the target path. A file counts as such a stub only when git's
index records it as mode 120000. A one-line file that git tracks as a regular file stays a file.

Instruction text reaches the scan in three ways. Each one now resolves stubs the same way a
checkout with link support does:

- **Discovered files.** `foldTextSymlinks` (#383) turns a stub whose target is another discovered
  file into an alias of that file. `readUnfoldedStubs` (#410) handles the remaining stubs:
  - If the target is an in-repository file the patterns did not discover, the stub's name gets
    that file's text, just as a real link is read under its own name. A second stub to the same
    file becomes an alias of the first, and an alias that pointed at a re-read stub gets the new
    text.
  - If the link dangles, names a directory, cycles, leaves the repository, or reaches a
    discovered file through a chain longer than the fold follows, the stub is left as it was.
    Dropping a file on the index's word alone is the riskier error.
  - A binary target is not read in.
  - A hosted scan built from a file inventory has no git index, so it has no stubs.
- **Everything read through the scan's `RepoTree`.** `RepoTree.readText` follows a stub at the
  end of a path, not only in the middle of one. Every reader that goes through the tree gets the
  linked file's text: `@` import targets the patterns did not discover (#403), skills found
  outside the patterns, and any detector that reads a file through `readText`. Existence checks
  (`exists`, `isFile`) give the same answer either way, because a stub is a file too.
- **Agent configuration discovery.** `discoverAiConfigFiles` leaves a stub out of its listing,
  just as fast-glob leaves out a link. It uses the same shape check and the same index oracle.
  A `SKILL.md` listed through a linked directory is left out too (fast-glob starts a walk at a
  pattern's base directory even when that directory is a link, so `.agents/skills -> ../skills`
  listed each skill a second time on a checkout with link support only). Linked skills are found
  by one walk that reads a link and its stub alike (#533, `aiConfig.linkedSkills`).

Regression tests (`tests/read-layer-410.test.ts`, `tests/symlink-stubs.test.ts`) cover each stub
case found so far, using mode-120000 index entries:

- #379: pydantic-ai's nested `CLAUDE.md` stubs.
- #394: fastmcp's loader finding.
- #403: an import target that is itself a stub.
- A stub to an undiscovered file.
- A dangling stub, which is left as it was.
- The near misses: a regular one-line file, and a stub that leaves the repository.

Alias semantics are not stub reading and stay. A symlinked name stands for its real file, and a
check may need to know that: agent-practices and effective-context read `aliasOf` for this
reason. Those reads move onto `loadSetsOf` and span `loadedAs` when each check migrates.

The openai-agents-python and sentry-python findings do not read stub text. Their `CLAUDE.md` is
already an alias carrying `AGENTS.md`'s text. They are wrong because the per-file check judges a
symlinked name as if it were a separate file. Moving that check onto the model (below) fixes
it; `tests/agent-practices-410.test.ts` holds the regression test. The read layer does not.

## Migrating the checks

Each migration is its own PR with train and holdout numbers. A finding id changes only when its
meaning changes, because labels and users' baselines match on ids.

1. **Per-file behaviour and missing critical guidance** (agent-practices). Done: a tool's file
   is judged on `agentLoadSet(model, file, agent)`, the files its agent reads with it at the
   file's own directory (a file read on demand is judged with the context it joins).
   - No-guidance finding: skipped when another file of the set has behavioural guidance.
   - Missing-rule finding: a rule counts as present when any file of the set states it.
   - Either finding is skipped when another agent's context at the same directory holds the
     very same text (`CLAUDE.md -> AGENTS.md`, or a CLAUDE.md copied word for word from
     AGENTS.md). The gap is then the repository's, which the repository-level practices finding
     reports.
   - A file with no rules of its own that its set settles gets no missing-rule findings either
     (as AP4 already did for a file with the no-guidance finding). A rule the set lacks is then
     missing from the companion's text, not something to add to this file.
   - A nested memory file under an ancestor memory file of its family is still no target at all
     (#277), so a set-wide gap is never repeated on it.
   - A source of guidance in a human-facing doc still counts: on the training labels, a file
     with no rules while CONTRIBUTING.md has some is a right finding.
   - A file outside every load set (no agent reads it) is judged alone, as before.
   - A plain-language form of a rule ("Keep scope small", #389 and #403) counts in the judged
     file and in the files of its set, and only removes findings: a file whose rules are all in
     that form gets neither finding, and is never the file a finding says to copy from.
2. **Duplicates**. Partly migrated (#440). First, what #410 measured and did not land:
   - Reporting cross-file pairs only at `same-context` dropped 3 right findings on the training
     sets (the elysia and browser-use `AGENTS.md`/`CLAUDE.md` mirrors, airflow's sibling
     provider `AGENTS.md` files with the names swapped) for 2 wrong ones, and every right
     duplicate on the holdout set (5 of 16 → 0 of 8).
   - The labels split by shape, not by load set. Mirrors (copies that are most of each file)
     are right whether or not an agent reads both: their risk is drift, not tokens. Partial
     overlaps between files no context reads together (n8n's one-line pointers, pydantic-ai's
     sibling package rules) are the wrong ones.
   - A rule built on that, keeping a non-co-loaded cluster only when its sections cover half of
     each file, removed 1 wrong finding on train and no right one, but on the holdout set it went
     from 3/22 to 1/17 (2 right findings lost, all in one repository). It did not land.

   A second rule (#522, not landed) added directory scope: leave out a similar section of two
   files that are `scopedApart` unless the files are copies (one mirror group, or matches
   holding half of each file's text). fresh3 has been a train set since #578, so its losses
   can now be read. Replayed on today's code, that rule stops reporting two right fresh3
   findings, and both are real losses, not findings under a new id (no new id appears): the
   mastra `MUST DO EVERY SINGLE TIME` skill list in two sibling packages' `CLAUDE.md` (9 lines
   of 69, so under the half), and posthog's `Test conventions` rule in two sibling crates'
   `AGENTS.md` (a borderline match, which did not count toward the half). So how much of a
   file a match covers does not follow the labels either: mastra's three `agent-sdks/*`
   files are whole-file matches and labelled wrong.

   What the labels of sibling-directory findings do follow is whether each copy says which
   directory it is about. The wrong ones are one template filled in per directory (n8n's
   opening line naming each module's path, pydantic-ai's per-package rules under a heading
   that is the package path, mastra's `pnpm --filter ./agent-sdks/<name>` commands). The right
   ones name no directory (mastra, posthog) or name the other file's (airflow's "keep in sync
   with `providers/opensearch`").

   The #440 rule, as landed. A match between two sections is left unreported when all hold:
   - `scopedApart(model, a, b)`: both files are directory-scoped agent files (not a README, a
     command, a prompt or a skill), no agent loads both in one context (`shareLoadSet` is
     `same-session` or `never`), and neither file's directory is the other's or above it. Every
     vendor documents its files as applying to a directory and what is below it (the per-tool
     table above), so `packages/a/AGENTS.md` and `packages/b/AGENTS.md` are apart, while
     `AGENTS.md` beside `CLAUDE.md`, or a root file and a package file, are not.
   - The sections are similar, not the same text, and the files are in no mirror group together.
   - Each section names a path on its own file's side of the tree: the file's directory,
     something inside it, or a directory above it that the other file is not under.
   - Neither section names a path on the other file's side.

   A path is two or more `/`-separated segments, with an optional leading `./` or `/`, read as
   repository-relative. A path with a `..` segment is not counted: it says where something is
   from where the reader stands, not which directory the text is about. In this first round a
   directory's bare name was not counted either. That variant was measured: it kept the n8n
   finding, because the word `agents` in "AGENTS.md" read as naming the sibling `agents/`
   directory. The second round below counts names in a way that does not.

   Mirror groups are found before this scoping and are unchanged. In-file duplicates are
   `same-file` and do not change. Measured with `pnpm bench:precision --offline`, duplicate
   findings, scored (all in brackets):

   | Set | Before | After |
   | --- | --- | --- |
   | audit | 1/1 (2/5) | 1/1 (2/5) |
   | heldout | 2/6 (3/8) | 2/4 (3/6) |
   | fresh | 13/15 (22/27) | 13/15 (22/27) |
   | fresh2 | 1/1 (1/4) | 1/1 (1/4) |
   | fresh3 | 5/8 (10/17) | 5/7 (10/16) |
   | train total | 22/31 (38/61) | 22/28 (38/58) |
   | fresh4 (holdout) | 37/44 (38/47) | 37/44 (38/47) |

   On train it removes the n8n, pydantic-ai and mastra `agent-sdks` findings, no right one,
   and no finding changes id. On fresh4 nothing changes, so the rule does **not** meet #440's
   bar of improving holdout precision. The #522 rule replayed on today's code gives fresh4
   37/40 (38/43), at the cost of the two fresh3 losses above. fresh4's totals were read for
   three variants (this rule, the bare-name variant, the #522 replay), so they are no longer
   unseen for this rule family; no fresh4 label or finding was read. What that leaves open:
   the fresh4 findings the #522 rule removes are sibling-directory overlaps that name no
   directory, and nothing on the train sets tells them from the mastra and posthog right ones.

   **Second round (#440, with fresh5).** fresh5 is a train set of ten monorepos chosen for
   directory-scoped files in side-by-side directories
   ([selection](../benchmarks/precision/selection/fresh5.md)). It has nine duplicate findings,
   three right and six wrong. The wrong ones, by shape, with what was found on the other train
   sets once the shape had a name:

   | Shape | fresh5 | Also wrong on train | Right findings of the same kind |
   | --- | --- | --- | --- |
   | Sections side by side in one file, one per case | formkit `Adding a New Error Code` / `Adding a New Warning Code` | n8n `Linear` / `Notion`, ai `Generating Text` / `Streaming Text`, zed `Settings File Locations` / `Keymap File Locations` | none side by side: every right in-file repeat has other sections between the two (zed's two concatenated guides, airflow's `Quality Standards` at lines 17 and 375) |
   | One template per sibling package, the package named by name, paths written from the file | substrate `apivalidation` (`ateapi` / `atelet`), formkit `Architecture` (React / Vue) | none left after #581 | posthog `Test conventions` and mastra `MUST DO EVERY SINGLE TIME` name no directory |
   | One outline in two sibling files, different facts under it | formkit `Integration Points` | none | every right sibling finding has a line in common (posthog's mock-traits line, mastra's skill list, airflow's swapped-name mirrors) |
   | A root summary that names the child file | kyverno `API Design Rules` beside `api/AGENTS.md` | none | tutti's parent and child restate four rules and neither names the other's file |

   The sixth wrong finding, founderos `Desktop` / `Desktop Window`, is an unscored
   `Overlapping section headings` hint for two consecutive sections. It is still reported:
   see the variants below.

   Four rules, each for similar text only (the same text is always reported), each an edge
   left out before clusters are formed, as in the first round:
   - **Side by side.** Two sections of one file, consecutive, at one heading level, under
     different headings. Pairs are joined into runs, so the first and third of three recipes
     are left out too. Two neighbours are still reported when their words are the same once
     links are removed, or when both link to exactly the same places: those are #372's cases
     of a copy with a link swapped and of two pointers to one page. Sections are split at
     heading levels 1 to 3, so that is what "consecutive" counts.
   - **Named by name.** `isPerDirectoryTemplate` now also takes a word for a directory: a
     segment of the file's directory path that the other file's path does not have, of three or
     more characters, as a whole word in any letter case (`agents.md` is one word, so it is not
     the name `agents`). If both sections name their own side by path, as in the first round,
     names are not asked at all: that keeps the n8n finding out, where a third file says "cli"
     for a link to another package's file. Otherwise each section must name its own directory
     by path or by name, and neither may name the other's by either.
   - **No statement in common.** For two files that are `scopedApart` and in no mirror group
     together: the sections share no line and no sentence. Lines are the body's lines;
     sentences are taken per paragraph or list item, so a paragraph wrapped at another column
     still matches. A piece of fewer than three words, or ending in a colon, is a label and does
     not count. No agent loads both files, so a duplicate could only harm by drifting, and with
     nothing said twice there is nothing to drift.
   - **Pointer to the file below.** One section is in a file whose directory is above the
     other file's, and names that file by path (repository-relative, or relative to its own
     directory). Not applied within a mirror group.

   Measured with `pnpm bench:precision --offline`, duplicate findings, scored (all in brackets):

   | Set | Before | After |
   | --- | --- | --- |
   | audit | 1/1 (2/5) | 1/1 (2/5) |
   | heldout | 2/4 (3/6) | 2/3 (3/5) |
   | fresh | 13/15 (22/27) | 13/13 (22/25) |
   | fresh2 | 1/1 (1/4) | 1/1 (1/4) |
   | fresh3 | 5/7 (10/16) | 5/7 (10/16) |
   | fresh5 | 3/8 (3/9) | 3/3 (3/4) |
   | train total | 25/36 (41/67) | 25/28 (41/59) |
   | fresh4 (holdout) | 37/44 (38/47) | 37/40 (38/43) |

   On train eight wrong findings go, all scored, no right one, and no finding changes id. On fresh4 five off-topic findings go, no right one, and one finding is
   reported under a new id (a section shared by three or more files that lost a member), so it
   is unlabelled and counts against the 37/40 until it is labelled. That meets #440's bar: no
   right train duplicate removed, holdout precision up from 84% to 93% scored.

   What was measured on fresh4 in this round, in order, totals only: (1) side by side, named by
   name and pointer together: unchanged, 37/44 (38/47); (2) those plus no statement in common:
   37/40 (38/43); (3) the same after the definition of a statement changed from ten characters
   to three words and sentences were split per paragraph: 37/40 (38/43); (4) the build that
   landed, 37/40 (38/43): the side-by-side rule no longer applied to the heading hints, and
   kept #372's two cases. Variants 1 to 3 also dropped the `Overlapping section headings` hint
   for two consecutive sections, which removed three wrong hints on train (founderos `Desktop`
   / `Desktop Window`, zed `Must Not` / `Must`, fastmcp `Documentation` / `Documentation
   Guidelines`) and no right one. It was taken out because that check's own must-report
   fixture, `fixture-heuristic-hints`, is exactly two consecutive sections: whether the hint
   should stay for neighbours is a separate decision.
   So the holdout moved on the no-statement-in-common rule alone. That rule was written from
   one train finding (formkit `Integration Points`) before fresh4 was measured with it, and its
   fresh4 result equals the #522 replay's without the two fresh3 losses. With the three
   variants of the first round, fresh4's duplicate totals have now been read seven times for
   this rule family; no fresh4 label or finding was read. A fresh holdout set would be a cleaner test.

   Still wrong on train after this round: airflow's licence comment and table of contents
   shared by a parent and child file, posthog's five pointer stubs in one file (not all
   consecutive), mastra's `document` / `make-moves` command mirror, and the same-heading and
   prefix-heading hints.
3. **Context size**. Done without a code change: the totals are per context, and the per-file
   size findings already decide whether a file is loaded through `agentLoadedFiles` (a link
   stub read as its target is sized as the text it carries, since #421). The boundary test below
   keeps it that way.
4. **Loader findings**. Done: effective-context asks `isLinkedName` whether a file is a name for
   another file's text, and `textSource` which file that is, instead of reading `aliasOf`. A link
   stub read as its target (no `aliasOf`, a `realRelativePath`) is a link too, so a format
   migration offers no move of it.

5. **Skills** (structural: frontmatter, description, bundled-file references). Done (#520): the
   check judges the `SKILL.md` text the scan read instead of reading each file from disk again.
   The text is in `onDemandFiles` for a skill under `.claude/skills/` and for one the scanner's
   patterns do not cover (`.agents/skills/`, plugin `skills/`), and in `files` for a `SKILL.md`
   elsewhere under `.claude/`. Which skills are judged still comes from `aiConfig.skills`, which
   already applied `exclude`, the size cap and the link-stub rule, so no finding id changed. A
   skill the scan did not read is not judged. Since #529 a `SKILL.md` that is a link, or a link
   stub, is judged too when the scan read it (the scanner's patterns cover `.claude/**`):
   discovery still leaves it out of `aiConfig.skills`, so the check takes it from the scanned
   files, under the link's name. One text is judged once, as for Cursor rule aliases: a link to
   a skill that is itself judged, or a second link to the same file, adds nothing. A path in the
   body may resolve from the link's directory or from the directory of the file it points at.
   Since #533 the scan also reads a skill an agent reaches only through a link, wherever the
   link is among the skill locations: a linked skill directory
   (`.claude/skills/x -> ../../shared/x`) and a linked `SKILL.md` outside the scanner's patterns
   (`.agents/skills/`, plugin `skills/`). `discoverLinkedSkills` (linked-skills.ts) finds them
   through the scan's `RepoTree`, lists them in `aiConfig.linkedSkills`, and the scan reads each
   under the link's name with `realRelativePath` naming the file. The skills check and the skill
   supply-chain check both judge them; bundled files are read from the real directory and
   reported at their real paths. The judge-once rule is the same: a link to a skill discovery
   already lists is left out, so `.claude/skills/x -> ../../.agents/skills/x` adds nothing. A
   link that leaves the repository, or leads into a dependency or build directory, is not
   followed. A hosted scan built from a file inventory has no link targets, so it has no linked
   skills.

## Keeping checks on the model

A test (`load-model-boundary-410.test.ts`) enforces the boundary. It covers every module that
`detectors.ts` registers, the framework packs included (#441), and fails if one of them, outside
comments:

- imports `fs`;
- calls `readLinkStub`, `linkStubTarget` or `gitSymlinks` (the read layer's job);
- calls `readTextWithinRoot`, which reads a file from disk by path; or
- reads `aliasOf` or `realRelativePath` itself instead of `isLinkedName`, `textSource` or
  `resolveLoaded`.

A lint-style scan of the source is enough, because detectors are pure functions of their
inputs. It does not try to prove that every `content` read is of a file the model handed over;
the listed modules take their files from the model or from the scan's file list. Reading other
repository files through `RepoTree` is inside the boundary.

Each registered module is in one list in the test, and a new detector module fails the test
until it is listed:

- `MIGRATED`: no lookups of its own.
- `LEGITIMATE`: reads repository data that is not instruction text, with the lookups it is
  allowed and a one-line reason. These are custom-rules (its config file), dependency-staleness
  (manifests, tsconfig, Deno and pnpm workspace files), the hooks-settings and MCP checks (JSON
  configuration), the .NET, JVM, PHP, Ruby and Rust framework packs (their build manifests) and
  skill-supply-chain (the scripts, manifests and binaries bundled with a skill, by byte range
  under its per-scan budget). Since #520 skill-supply-chain takes each `SKILL.md`'s text from the
  scan. One case stays a direct read: a `SKILL.md` the scan refused, because it is over the size
  cap or has a NUL byte. The check must still judge and report that file, since padding a skill
  past the cap would otherwise hide it.
- `KNOWN_GAPS`: reads instruction text, or a link field, outside the model. Each has a TODO
  naming its follow-up:

  | Module | What it reads itself | Follow-up |
  |---|---|---|
  | `dead-references.ts` | `realRelativePath`, for a link scanned under its own name | #411 |

  A scanned file is size-capped, filtered by `exclude` and read through link stubs, and a direct
  read is none of these, so each move can change finding ids and is its own PR, measured with
  `pnpm bench:precision`.

  `subagents-detector.ts` left this table in #520: it judges the scan's files of type `agent`
  (`context.onDemandFiles`). A linked agent file is now judged as the file it points at, under
  the link's name, and a second name for a scanned file is an alias, judged once.

An exception allows the lookups it names and no others, and the test fails when a listed
exception no longer has them, so the module moves to `MIGRATED`. #412 can add its detectors when
they move.

## Measuring

Until `pnpm bench:precision` (#409) lands, each PR scans the labelled sets with the corpus
scripts. Each PR then reports per-check right/total on the training sets (audit, heldout, fresh,
fresh2) and the holdout set (fresh3) against v0.5.1, and lists any right finding it removes from
a training set. Infrastructure PRs (this note, the read layer) must leave every finding id
unchanged.
