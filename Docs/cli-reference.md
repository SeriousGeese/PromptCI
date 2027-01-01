# CLI Reference

Detailed command-line interface documentation for PromptCI.

For repo-specific checks beyond the built-in detectors, see
[custom-rules.md](custom-rules.md) — the `.promptci/custom-rules.json` rule format.

```bash
# Quick score (also what a bare `promptci` runs)
promptci score                              # print the health score + top 3 findings; writes nothing, no network
promptci score --path <dir>                 # score a specific directory

# Explain a check
promptci explain <check-id>                 # describe a check from the detector catalog
promptci explain <finding-id>               # resolve a finding id from a report to its check
promptci explain <check-id> --json          # print stable JSON for scripts

# Scanning
promptci scan                               # scan current directory
promptci scan --path <dir>                  # scan a specific directory
promptci scan --json                        # print JSON report to stdout (report files are still written:
                                             # to .promptci/, or to the --output paths)
promptci scan --format sarif                # print SARIF 2.1.0 to stdout and write .promptci/report.sarif
promptci scan --format json                 # same as --json
promptci scan --output <file>               # write markdown report to this path and the JSON report to
                                             # <file>.json; nothing is written to the scanned repo's .promptci/
                                             # (SARIF path instead, when --format sarif is set)
promptci scan --json-output <file>          # write the JSON report to this path
promptci scan --fail-on <severity>          # exit 1 if any issues meet/exceed severity (info|warning|high|critical)
promptci scan --baseline <path>             # load baseline file to ignore existing issues
promptci scan --update-baseline             # run scan and save findings as the new baseline
promptci scan --fail-on-new <severity>      # exit 1 only if NEW issues (not in baseline) meet this threshold (requires --baseline)
promptci scan --base <ref>                  # compare the rules with a branch, tag or commit: a lost rule is a scored finding
promptci scan --base-dir <dir>              # the same comparison against another directory; no git needed
promptci scan --fail-on-budget              # exit 1 if any context bloat issues are found
promptci scan --context-budget <chars>      # override total context budget (in characters)
promptci scan --file-context-budget <chars> # override per-file context budget (in characters)
promptci scan --target-model <model>        # scale context-bloat thresholds to a model preset (e.g. claude-opus-5)
promptci scan --model <model>               # price the estimated-cost section at this model (overrides pricing.defaultModel)
promptci scan --sessions-per-month <n>      # add a monthly figure to the estimated-cost section
promptci scan --github-annotations          # print findings as GitHub Actions annotations (see "GitHub Actions output")
promptci scan --github-summary              # append a Markdown job summary to the file named by GITHUB_STEP_SUMMARY
promptci scan --cross-reference-hints       # list the hints set aside by default (see "Cross-reference hints")

# Context Analysis
promptci context analyze                    # print context analysis without writing scan reports
promptci context analyze --path <dir>       # target directory to analyze
promptci context analyze --json             # print JSON analysis to stdout

# Context Optimization (previews by default — see below)
promptci context optimize                   # preview a refactor that splits volatile or large sections
promptci context optimize --path <dir>      # target directory to optimize
promptci context optimize --dry-run         # print the diff without modifying files (the default)
promptci context optimize --write           # apply the previewed changes to disk
promptci context optimize --keep sentences  # keep only a rule's sentence, not its whole paragraph

# Fix
promptci fix                                # interactively fix deterministic issues
promptci fix --issue <id>                   # fix a specific issue by its ID
promptci fix --issue <id> --import-subset   # mirrored CLAUDE.md: import AGENTS.md even when CLAUDE.md lacks some of its sections
promptci fix --no-interactive               # apply all fixes without prompting
promptci fix --dry-run                      # preview changes without writing to disk

# Directive diff (see "`diff`: which rules an edit lost, moved or weakened")
promptci diff --base <ref>                  # compare the directory, as it is now, with a branch, tag or commit
promptci diff --base-dir <dir>              # compare with another directory instead (no git needed)
promptci diff --base <ref> --path <dir>     # target a specific directory
promptci diff --base <ref> --json           # print every directive with its place before and after, and its status
promptci diff --base <ref> --fail-on lost   # exit 1 if a directive is lost (weakened: weakened or lost; moved: any of the three)

# Branch Diff
promptci review-diff                        # compare current branch against main
promptci review-diff --base <branch>        # compare against a specific base branch or commit
promptci review-diff --path <dir>           # target a specific directory
promptci review-diff --json                 # print structured comparison JSON to stdout
promptci review-diff --fail-on-regression   # exit 1 if score decreases or new issues are introduced
promptci review-diff --fail-on <severity>   # exit 1 if any issue on this branch is at or above severity
promptci review-diff --working-tree         # compare uncommitted work instead of the HEAD commit
promptci review-diff --working-tree --only-if-staged  # commit hooks: exit 0 unless a staged file is one a scan reads
promptci review-diff --github-annotations   # print the NEW findings as GitHub Actions annotations
promptci review-diff --github-summary       # append a Markdown job summary (score change, new findings, top fixes)

# Badge
promptci badge                              # scan, then write .promptci/health-badge.json (Shields.io endpoint JSON)
promptci badge --path <dir>                 # target directory to scan
promptci badge --report <file>              # take the score and check counts from an existing report.json instead of scanning
promptci badge --output <file>              # badge JSON path, relative to --path
promptci badge --label <text>               # badge label (default: "instruction health")

# Report a wrong finding (no network; prints a prefilled GitHub issue URL)
promptci report <finding-id>                # finding id from .promptci/report.json (run `scan` first)
promptci report <finding-id> --open         # also open the URL in your default browser
promptci report <finding-id> --path <dir>   # directory that was scanned
promptci report <finding-id> --report <file> # read this report.json instead (relative to --path)

# Doctor
promptci doctor                             # verify config, .gitignore, and system dependencies
promptci doctor --path <dir>                # check a specific directory
promptci doctor --checks                    # detected agents, the checks that apply, overrides in effect (writes nothing)

# Setup
promptci init                               # create .promptci/config.json and add the .promptci/ ignore rules
promptci init --pre-commit                  # print the commit hook snippet for your hook manager; writes nothing

# Shell completion (prints a script; writes nothing, no network)
promptci completion <shell>                 # bash, zsh, fish or powershell (see below for the profile line)

promptci --version
promptci --help
```

## `explain`: understand a check

`promptci explain <check-id>` describes what a registry check looks for, its categories,
default severity, scoring status, applicable agents, configuration and inline suppression. You
can also pass a finding id from a report, including hashed ids such as
`vague-0123456789ab` and custom ids such as `custom:require-license`; the command resolves it to
the registry check. An unknown id exits 1 and suggests a close check id when one is available.

`--json` prints the same information as stable JSON. Its fields are `checkId`, optional
`findingId`, `title`, `categories`, `defaultSeverity`, `scoring`, `agents`, optional `covers`,
optional `precision`, and `configuration`. Precision is shown only when the committed
v0.5.1 train-set benchmark has at least five judged findings for that check; the percentage is
right / judged. Checks without a qualifying measurement omit the field.

For non-security checks, add the shown `checks` entry to `.promptci/config.json` to turn the
check off. Security checks cannot be switched off: the shown config defers the check until the
date you choose, for at most 90 days, with a reason. To suppress one finding instead, put the
shown `promptci-ignore: finding/<finding-id>` annotation in the instruction file containing it;
the reason is required. For a security check the shown annotation carries `until=YYYY-MM-DD`: see
[Inline ignores and end dates](#inline-ignores-and-end-dates). `explain` is offline and writes no
files.

## Where `scan` writes its reports

By default `promptci scan` writes `.promptci/latest.md` and `.promptci/report.json` into the
scanned repository and archives the previous run under `.promptci/history/`. `--json` and
`--format` change only what is printed to stdout; the report files are still written.

With `--output <file>`, `scan` writes nothing under the scanned repository's `.promptci/`:

- the Markdown report goes to `<file>`;
- the JSON report goes to `<file>.json`, or to the path given by `--json-output <file>`;
- the history archive is skipped;
- with `--format sarif`, `<file>` is the SARIF log and the Markdown report goes to `<file>.md`.

So a scan with `--output` pointing outside the repository leaves the scanned tree unchanged,
which suits read-only checkouts and repositories you do not own:

```bash
promptci scan --path ./third-party-repo --output /tmp/report.md   # also writes /tmp/report.md.json
```

Both paths are resolved against the current directory, not `--path`. The trend section compares
against the previous JSON report at the same path, so reuse the path to keep it. `--json-output`
without `--output` moves only the JSON report; `latest.md` is still written to `.promptci/`.
`--update-baseline` is a separate, explicit write: it still saves the baseline to the `--baseline`
path (default `.promptci/baseline.json`).

`promptci badge --report <file>` and `promptci report <finding-id> --report <file>` read a JSON
report from any path, so they work with a report written outside the repository. `review-diff`
does not read `report.json`.

The JSON report has a published JSON Schema, `report.schema.json`: see
[report-schema.md](report-schema.md) for where to get it and a worked `jq` recipe.

## `score`: the zero-footprint teaser

`promptci score` (and a bare `promptci` / `npx @promptci/cli`) scans the directory and prints one
overall score plus the three top findings. Use `promptci scan` for full local reports.
Sample output is in the [README quickstart](../README.md#quickstart).

- **No network.** It also skips the once-a-day npm version check that other commands run.
- **No writes.** It does not create `.promptci/` reports or history; it only reads your files and
  an existing `.promptci/config.json` (same `include`, `exclude`, `projectType`, budgets, and
  `targetModel` as `scan`, so the two commands report the same score).
- **No account or upload.** Nothing is sent anywhere and nothing is stored.
- **Ranking.** Findings are ordered by severity, then confidence, then id (deterministic), and are
  not de-duplicated by category. `scan`'s "Top fixes" uses the same leading order but keeps only
  one finding per category, so the two lists can differ when a category has several top findings.
- **Exit codes.** `0` after printing a score, or "nothing to score" when no instruction files are
  found, whatever the findings. `1` for a missing or non-directory `--path`, or an unreadable
  `.promptci/config.json`. To gate CI, use `scan --fail-on <severity>` or `review-diff`.

## `context optimize` is preview-first

`context optimize` rewrites instruction files in place and moves text out of large or volatile
sections into new documents under `Docs/`. There is no undo, so it **previews by default** and
writes only when you pass `--write`:

```bash
promptci context optimize            # read the plan and the diff
promptci context optimize --write    # then apply it
```

Things it deliberately will not do:

- **It never touches `README.md`.** The scanner reads your README for context cost, but
  restructuring a human-facing document is not what `optimize` is for. That holds when an
  instruction file is a symlink to the README too.
- **It never writes to a symlink.** With `AGENTS.md -> CLAUDE.md` it rewrites `CLAUDE.md`, and
  Codex reads the result by the link. Which files an agent loads on every turn is judged with
  the link names: an `AGENTS.md` that Codex does not read, because `AGENTS.override.md` beside it
  is a link to another file, is left alone unless another agent loads it.
- **It only extracts sections holding generated output** — a `Health Score: 87` line, a
  `Files scanned:` count, a pasted `# PromptCI Health Report`, or its `Generated by
  PromptCI` footer. Prose that merely mentions scan history or PromptCI reports stays put.
- **It does not move your rules.** See the next section.
- **It does not leave a file over Codex's size limit when moving more text would fix that.** See
  [Codex's byte limit](#codexs-byte-limit).
- **It does not break the links in the text it moves.** A relative link or image is rewritten for
  the new file's folder: see [links in moved text](#links-in-moved-text).
- **It does not write a result that loses a rule.** `--write` compares the repository before and
  after its own changes and refuses when a rule or command would leave an agent's reach: see
  [the check `fix` and `context optimize --write` run on their own output](#the-check-fix-and-context-optimize---write-run-on-their-own-output).

### Directives stay, explanation moves

An agent reads the instruction file on every turn, and opens a linked file only when it has a
reason to. So when a section is moved, its directives stay where they are:

- sentences that tell the reader to do or not do something ("Run `pnpm typecheck` before handing
  off", "Never commit secrets");
- the commands under headings such as Commands, Testing, Verification and Before you finish.

Only the text around them moves: background, reasons, examples, sample output, option tables.
What stays is your own text, unchanged:

- A paragraph, a list item with its nested items, or a code fence stays whole when a directive
  starts in it.
- A numbered list stays or moves as one, so no step goes missing.
- A line that ends with a colon stays with the list, code fence or table it introduces.
- A table row that names a command stays under the table's header.
- A table stays whole when one of its rows reads as a rule.
- A sub-heading (`####` and below) appears in each file that holds text under it.

The line left under the heading says what the new file holds and when to read it, for example:

```markdown
Background, examples and reference tables for "Commands" (How the test run is put together;
Flags): [Docs/commands.md](Docs/commands.md). Read it when a command above fails or you need an
option that is not shown here.
```

(The pointer is written on one line.)

Three cases to know:

- **A section without directives moves whole**, as before, under a pointer of the same kind.
- **A section that is mostly rules is left in place.** A large section moves only when at least 500
  characters would leave the file once its directives stay.
- **A rule stays even when it holds a volatile line.** A paragraph, list item or code fence with a
  volatile line (a branch name, a date, a generated count) moves whole, unless a directive starts
  in it. A volatile list item also stays when a rule is nested under it, as the line that rule
  belongs to. When that is all a volatile section holds, it is left in place, and the preview says
  "Its volatile text is part of a rule, or the line a rule is nested under." To get the volatile
  text out of the file, write it in a paragraph of its own, or use `--keep sentences`.
- **A rule in a table cell keeps its table in the file.** A table cell is read as a label, so
  `promptci diff` and the checks list no rule for it. But when a cell reads as a rule where it
  stands alone ("You must not run this in CI"), the whole table stays, with its other rows: a
  table that states one rule in words this command knows often states more in words it does not.
  The preview lists the row with the lines that stay and counts it with the directives. The text
  around the table still moves. A section that is such a table and little else is left in place,
  like any section that is mostly rules. A volatile row of such a table still moves, unless it is
  the rule. A table whose rows only describe ("Runs the slow tests") moves as before. Where
  Markdown renders no table (the delimiter row has more or fewer cells than the header, or there
  is none), a line that starts with a pipe is text: it is kept or moved by itself, and a rule on
  it stays.

  Up to 0.6.0 such a table moved, under a pointer that said "It also holds rules that are not
  repeated here". A file that an earlier version rewrote that way keeps its pointer, and the
  rules stay in the linked file: move them back by hand if the agent should always see them.
- **A pointer from an earlier run stays where it is**, so a second run changes nothing. When a
  later run moves more of that section (a run with `--keep sentences` after one without, or a
  volatile line added since), the text is added to the document the pointer names, and the
  section keeps its one pointer. That holds for a document in the docs folder that opens with the
  section's heading, as this command writes it. For any other target the section gets a new
  document and a second pointer.
- **A wrapped line that starts with a number is text.** `2019. It was slow back then.` under a
  line of its paragraph, or indented under the text of its list item, is not a list item: in
  Markdown only a list that starts at 1 can interrupt a line of text. The paragraph stays or moves
  as one. A line that is not indented under its list item is outside that item, and a number
  starts a list there, as Markdown renders it. A bullet or number indented four columns or more
  past the block it stands in is text of the line above; a tab counts up to the next tab stop.

Which sentences count as directives is decided by rules, not by a model, and the reading leans
towards missing a rule over inventing one. Check the preview: a rule it did not recognise moves
with the text around it.

### `--keep sentences`: keep only the rule's sentence

By default a paragraph or list item stays whole when a directive starts in it (`--keep blocks`).
With `--keep sentences`, only the sentences that are directives stay, and the other sentences of
the paragraph move:

```markdown
Handlers live in `src/handlers`, one file for each route. Never query the database from a
handler. The first version mixed queries into the handlers, and one schema change then touched
forty files.
```

leaves this in the instruction file, and the first and third sentences in the new file:

```markdown
Never query the database from a
handler.
```

- A sentence is never cut, and its words and line breaks are not changed. Directive sentences that
  follow each other stay together.
- A sentence that limits or extends the rule before it stays with that rule, so the rule is not
  left wider than it was written: `Never push to main. The one exception is a hotfix.`,
  `Do not use force push. Unless the branch is yours.`, `Never use floats for money. This also
  applies to tax rates.` Such a sentence opens with This, That, These, It, However, But, Unless,
  Except, Otherwise, Also, Instead or Only (in any case, after emphasis or a bold label), or it
  says "the one exception", "the only exception" or "this also applies". It stays only directly
  after a sentence that stays. This is a list of words, not a reading of the sentence: "It was
  written in 2019." stays too.
- Each side of a list item gets the item's marker.
- A bold label that opens a paragraph or list item (`**Money:**`) is written on each side, so a
  rule keeps its subject: `- **Money:** Amounts are whole numbers. Do not use floating point for an
  amount.` leaves `- **Money:** Do not use floating point for an amount.` in the instruction file
  and `- **Money:** Amounts are whole numbers.` in the new one.
- A paragraph stays whole when a cut could change how it reads: when it would split a pair of
  emphasis marks, a code span, a link, quotation marks or brackets, when a part would start a line
  with a mark that Markdown reads as a heading, a quotation, a list item or a table (`# is the
  count.`), when the paragraph is quoted (`>`), when it names a command to run, or when the
  sentence that introduces a list would move away from the list.
- A volatile sentence beside a rule moves, where `--keep blocks` keeps the whole paragraph.
- The size limit applies in both modes: a section is looked at only when it is over 2,000
  characters or holds a volatile line. A section that `--keep blocks` already split is usually
  under the limit afterwards, so a later run with `--keep sentences` leaves it as it is. When it
  is still over the limit, the later run adds what it moves to the same document. To compare the
  modes, run each on the original file.

A rule can read differently without the sentence before it ("Never do that."). Read the preview,
which lists each part of a line that is cut:

```text
    move 10 | Handlers live in `src/handlers`, one file for each route.
    stay 10 | Never query the database from a  [must_not]
    stay 11 | handler.
    move 11 | The first version mixed queries into the handlers, and one schema change then touched
```

### Codex's byte limit

Codex reads its `AGENTS.md` files from the repository root down to the working directory, and
stops once their combined size reaches `project_doc_max_bytes`: 32,768 bytes (32 KiB) by default.
What is past that point is not in Codex's context, rules included. Because directives stay in
place, a file of many small sections, or a file that is mostly rules, can still be over the limit
after the moves described above.

So when the `AGENTS.md` files of a Codex session are still over the limit, `context optimize`
moves more text:

- **From which sections.** The ones it had left alone: sections under 2,000 characters, and large
  sections with under 500 characters to move. Each is split as any other section is. Its
  directives stay, the text around them moves, and a pointer of the same kind is left.
- **In which order.** The section whose move saves the most bytes goes first, then the next, until
  the files fit. The saving is counted in UTF-8 bytes, as the limit is, with the pointer taken off.
  Of two sections that save as much, the earlier one goes first. The order depends only on the
  files, so every run gives the same result.
- **No more than needed.** It stops at the first section that brings the files under the limit.
- **`--keep` applies.** With `--keep sentences`, a paragraph that holds a directive gives up its
  other sentences, so other sections may move than with `--keep blocks`.
- **A subfolder's session.** Codex in `packages/api/` reads the root `AGENTS.md` and then
  `packages/api/AGENTS.md`, and the limit is on both together. Sections of the subfolder's file
  move first. The root file is read by every session, so it changes for a subfolder only when
  the subfolder's file has nothing left to move.
- **The root file can change though it fits on its own.** When a subfolder's session is over the
  limit and its own file has nothing left to move, sections of the root file move for that
  session. Each such move brings more of the subfolder's rules under the limit. The root file
  then gets shorter for every session that reads it. The preview names the session on each such
  section ("for the byte limit of a Codex session in packages/api/") and says so on that
  session's line.
- **A linked `AGENTS.md`.** Where `AGENTS.md` is a symlink to another instruction file
  (`AGENTS.md -> CLAUDE.md`), Codex reads that file by the link, so the limit applies to it and
  its sections move. The link itself is never written to.
- **A subfolder's `AGENTS.md` that is a link to the root file.** Codex reads the root file twice
  in that folder, so its bytes count twice, and so does what a move saves. The preview names the
  file once, as "read twice".

What this step never does:

- **It never moves a directive.** A table with a row that reads as a rule stays in the file here
  too, and only the text around it moves.
- **It does nothing where every session fits.** When the `AGENTS.md` files of every Codex session
  are at or under the limit, nothing moves for it. A file changes for the limit only when a
  session that reads it is over the limit. That session can be one in a subfolder (see above).
- **It does not look at another agent's files.** `CLAUDE.md`, Cursor rules and the rest have no
  such limit in PromptCI's load model. An `AGENTS.md` that another agent also reads gets shorter
  for that agent too.
- **It does not move text that is shorter than its pointer**, or text above the first heading: a
  pointer quotes the heading it stands under.

The preview marks each such section and says what the step reached:

```text
Sections considered:
- AGENTS.md "Chutes" (lines 652-681), for Codex's byte limit: 1 line stays (1 directive), 21 lines move to Docs/chutes.md.
    ...

Codex's byte limit (project_doc_max_bytes, 32768 bytes by default; Codex stops reading its AGENTS.md files there):
- AGENTS.md: over the limit at 41192 bytes. 6 more sections move for it, the ones whose move saves the most bytes first. That leaves 32000 bytes, under the limit.
```

For a session in a subfolder, the section and the line name it:

```text
- AGENTS.md "Release notes" (lines 40-52), for the byte limit of a Codex session in packages/api/: no directives found, all 9 lines move to Docs/release-notes.md.

- AGENTS.md + packages/api/AGENTS.md (a Codex session in packages/api/): over the limit at 35120 bytes. 3 more sections move for it, the ones whose move saves the most bytes first. 3 of them are in AGENTS.md, which Codex sessions in other folders read too, so that file changes for those sessions as well. That leaves 32310 bytes, under the limit.
```

When large or volatile sections move in the same run, the first figure is the size after those
moves, and the line says "after the other moves".

**When the files cannot fit** (their rules alone are over the limit), Codex is cut off wherever
the sections go. Then only sections that start in the part Codex reads move: each brings more of
the rules after it under the limit. Text past the limit is left as it is, since moving it would
change nothing for Codex. `context optimize` then names each directive Codex does not read whole,
with the line it is on now and the line it will be on after the changes:

```text
With Codex's default limit of 32768 bytes (project_doc_max_bytes), AGENTS.md is still 33640 bytes after these changes, so Codex likely does not read these 11 directives in full (the limit cuts through the first):
  - AGENTS.md:547 (must_not, line 483 after these changes, cut off: Codex reads the first 36 of its 84 bytes): Do not read the hoists tables from the reporting service or from a scheduled export.
  - AGENTS.md:548 (must, line 484 after these changes): You must log the depot code and the batch number with every hoists error.
  ...
Codex does not see what is past its limit. Move these higher in the file, shorten the file by hand, or raise project_doc_max_bytes in the Codex configuration.
```

- This is a warning, not a refusal. `--write` still writes the changes and prints the list on
  standard error; the exit code is 0.
- The list is also printed when nothing can move at all, above "No cache optimization changes
  needed."
- The list goes by the byte, as Codex cuts. A directive that starts at or after the limit is past
  it. One that starts before the limit and ends after it is "cut off": Codex reads its first
  bytes, which is not the rule. It is the first of the list, and there is one at most. A
  directive that ends at or before the limit is read whole and is not listed.
- The scan goes by the line. Its finding "AGENTS.md chain may exceed Codex's default size limit"
  names the line the limit falls on, and the directive inventory counts a directive that starts
  on that line as loaded. So this list can name one directive more than the scan counts as not
  loaded.
- A directive of a file Codex reads twice is not listed for the second copy when Codex read it in
  the first.
- A pointer this command wrote is not listed: it is not one of your rules.
- PromptCI cannot see your Codex configuration. If your team sets `project_doc_max_bytes` higher,
  the limit it works to is too low for you: read the preview, and do not pass `--write` if you do
  not want these moves.

### Links in moved text

A relative link is written against the folder of its file, so it would name a different file once
its text is in `Docs/`. Every relative target in the text that moves is rewritten for the new
folder: Markdown links and images, reference definitions (`[api]: docs/api.md`), and the `href`
and `src` of an HTML tag (`<img src="assets/a.png">`). Outside a tag, `href="docs/a.md"` in a
sentence is text and stays as written. A link whose text is wrapped over two lines is rewritten
like any other.

| In `packages/app/AGENTS.md` | In `Docs/layout.md` |
| --- | --- |
| `[notes](./notes.md)` | `[notes](../packages/app/notes.md)` |
| `[shared](../shared/layout.md)` | `[shared](../packages/shared/layout.md)` |
| `![diagram](img/flow.png)` | `![diagram](../packages/app/img/flow.png)` |
| `[Commands](#commands)` | `[Commands](../packages/app/AGENTS.md#commands)` |

- A link to a heading of the same file points back at the instruction file, unless that heading
  moved with the text.
- A link in a subfolder's file that names nothing from that folder and a file from the repository
  root (`[testing](docs/testing.md)` in `packages/app/AGENTS.md`) is read from the root. The file
  is looked up by its exact name, on every operating system, and never through a link that leaves
  the repository. `my%20file.md` is looked up as `my file.md` and written as the author wrote it.
- Left as they are: links with a scheme (`https:`, `mailto:`), targets that start with `/` or `~`,
  placeholders such as `docs/<name>.md` or `<name>.md`, and anything in a code span, a code fence
  or an indented code block.
- A path written in plain words ("see release-checklist.md") is not rewritten. When such a path
  no longer leads to its file, and that file holds rules, `--write` refuses: see
  [the check `fix` and `context optimize --write` run on their own output](#the-check-fix-and-context-optimize---write-run-on-their-own-output).
- The lines that stay in the instruction file are not changed.

### Reading the preview

Before the diffs, the preview lists every section it looked at, and for a section that is split,
every line with where it goes:

```text
Sections considered:
- AGENTS.md "Commands" (lines 5-56): 7 lines stay (5 directives), 31 lines move to Docs/commands.md.
    stay  7 | ```bash
    stay  8 | pnpm install  [command]
    stay  9 | pnpm typecheck  [command]
    stay 10 | pnpm test  [command]
    stay 11 | ```
    stay 13 | Run `pnpm typecheck` before handing off.  [sequence]
    stay 14 | Never commit a change while `pnpm test` fails.  [must_not]
    move 16 | #### How the test run is put together
    ...
- AGENTS.md "Rules for changes" (lines 60-103): left in place. With its 37 directives kept, 205 characters would move, and a section moves only for 500 or more.

Always-loaded size:
- AGENTS.md: 4451 -> 697 characters (-84%)
```

- `stay` lines remain in the instruction file, `move` lines go to the new file, and `both` marks
  context kept in each: a sub-heading, a table header, the line that introduces a list.
- The kind in brackets marks a line where a directive starts: `must`, `must_not`, `should`,
  `should_not`, `sequence` or `command`.
- "Always-loaded size" is the instruction file before and after. It drops most for files whose
  bulk is explanation, and little for files that are mostly rules.
- A section marked "for Codex's byte limit" is neither large nor volatile. It moves only because
  the `AGENTS.md` files were still over [Codex's byte limit](#codexs-byte-limit). One marked "for
  the byte limit of a Codex session in packages/api/" moves for the session in that folder.

## What `promptci fix` will apply

Before it writes a fix, `fix` checks that the edit keeps every rule and command an agent can reach
now, and refuses the fix if it does not: see
[the check `fix` and `context optimize --write` run on their own output](#the-check-fix-and-context-optimize---write-run-on-their-own-output).

Most findings are advisory: their `fixRecipe` is text for a human (or an agent) to act on,
because applying it needs judgement. `promptci fix` offers only the recipes the engine can
perform as a mechanical, reviewable edit, and a finding opts in explicitly — the report marks
those with `autoApplySafe`. Everything else is reported and left alone, so on a healthy
repository `fix` may well have nothing to offer.

The recipes it can apply today (one of them only when you name the finding):

| Finding | What it does | Only when |
| --- | --- | --- |
| `security-pack-no-promptci-gitignore` | Appends the baseline-preserving `.promptci/` stanza to `.gitignore` | No active line already covers `.promptci` (reported only where `.promptci/` holds a `config.json`, `baseline.json` or `custom-rules.json`) |
| `security-pack-unignored-dirs` | Appends each flagged build/dependency directory to `.gitignore` | No active line already covers that directory |
| `cmd-validity-*` | **Opt-in only:** rewrites a **misspelled** package-manager script name to the one the manifest defines | You name the finding (`promptci fix --issue <id>`), exactly one defined script is a close match **and** the difference is a misspelling rather than a different script (see below). The command must name a single script, and the text to replace must appear once on its line |
| `manifest-package-manager-mismatch` | Switches each counted command to the manager the repository uses: `npm run build` becomes `pnpm run build`, a bare `npm install` becomes `pnpm install` | **Every** counted mention is a run of a script some manifest in the repository defines, with no flag after the script, or an install with no package and no flag (an install that names a package is a README telling a consumer how to install it, and is never rewritten). `add`, `exec` and `dlx` are never rewritten, nor is a mention in an HTML comment, in a fenced block that is not a shell session (a Dockerfile, a workflow, a package.json), on a line holding a link, run from another directory (`cd site &&`, `(cd docs)`, "Inside `website/`", `--prefix`), or that would still name the old manager after the swap (`npm install && npm test`), or where the line, the lines that introduce it or any heading above it names the old manager or reads as a fallback, legacy path or consumer instruction ("if pnpm is unavailable", "Windows users", "## Using npm", "in your own project", "end users"). One mention that does not qualify keeps the whole finding advisory |
| Node.js, Python and library version mismatches (`manifest-node-version-mismatch:*`, `manifest-*`) | Rewrites the stale version to the manifest's: "Requires Node.js 18+" becomes "Requires Node.js 22+" when `engines.node` is `>=22`; "Build tool: Vite 6" becomes "Vite 8" | **Every** flagged mention of that version in the file is outside code blocks and HTML comments, is the only mention of the tool on its line, is not part of a range or list (`18 or 20`, `16-18`), is no more precise than the manifest's version (`18.17`, `Pandas 1.5`), is not the tail of another name (`plugin-react 4`), sits on no line with a link or URL, or with history, release-fact or support-range wording ("dropped", "upgraded from", "added", "supports"), is under no history, compatibility or support heading at any level, and declares the version for this project: nothing but "+", "or later" or punctuation follows it, and nothing but a generic label ("Build tool:", "Runtime:", "Prerequisites:"; never a product name such as "Storybook:") or a requirement verb whose subject is this project ("Requires", "We use", "This package requires") precedes it, so another tool's requirement ("Next.js 14 requires Node 18+", "Use React Native 0.72 with React 17") is left alone. A library mention needs that label or verb on its own line; a Node.js or Python line also says it is a requirement ("requires", "runtime", "version", a "+"). Prose around a version ("use React 17 lifecycle methods", "Node 18 added fetch") is left to a person. The manifest must also settle one version: `dependencies` and `devDependencies` are what the project installs, while a `peerDependencies` range and a pyproject.toml extra (optional-dependencies, a Poetry group, a dependency group) only decide whether a mention is stale; every declaration (requires-python and Poetry's `python` too) must agree; and the bound must be inclusive, so `>3.8` and `>18` flag the version they name without a rewrite, and alternatives (`^18.18 \|\| >=20`) floor at the lowest with no rewrite |
| `manifest-*` pip against Poetry ("Tooling mismatch: instruction uses pip but project uses Poetry") | Rewrites `pip install -r requirements.txt` to `poetry install` | The project is a Poetry project with no `requirements.txt` (the check fires only then); no other Python tool manages it (no `uv.lock`, `pdm.lock`, `Pipfile` or Conda `environment.yml`, no `[tool.uv]`, `[tool.pdm]`, `[tool.hatch]`, `[tool.rye]`, `[tool.pixi]` or `[tool.pip-tools]` table); no other `*requirements*.txt`, `*requirements*.in`, `*constraints*.txt`, `setup.py` or `setup.cfg` exists anywhere in the repository (the command may mean that one; a `docs/requirements.txt` for a docs build counts too) and the walk could list the whole tree; every instruction file holding the command sits at the repository root or under a directory whose name starts with a dot at the root (`.github/`, `.claude/`); and **every** mention is spelled exactly `pip install -r requirements.txt` and is the command itself: nothing runs it through something else (`python -m pip`, `sudo`, `uv pip`, `.venv/bin/pip`, a Dockerfile `RUN`), nothing follows it (no flag, no second `-r` file), it is outside HTML comments, in a fenced block only when that block is a shell script (never a transcript such as `console` or `text`, a Dockerfile or a workflow) and the command starts its line, with no prompt (`$`, `>`, `PS>`) before it anywhere, and its line, the lines that introduce it and every heading above it name no other `pip` or `requirements.txt`, no link, no negation ("don't run"), no other Python tool, environment or interpreter (Poetry itself, uv, Pipenv, Conda, Nix, `venv`, `activate`, Docker, `poetry export`, the system or a global Python), no other directory ("in the backend directory", `cd backend &&`) and no fallback, legacy or consumer wording. One mention that does not qualify keeps the whole finding advisory |
| `skill-supply-chain-hidden-unicode-*` | Removes the invisible characters it reports from a Markdown skill document: zero-width space, non-joiner and joiner, word joiner, a zero-width no-break space past the start of the file, the soft hyphen, and the same characters saved as Latin-1 mojibake (`â` followed by two control characters, or `Â` before a soft hyphen, as scraped pages often hold) | The finding has no high-severity hit, so no tag-character payload or bidi control (those are for a person to read); the document is a `.md` or `.markdown` file read whole and holds no U+FFFD; and **every** flagged character in it is one of those, outside fenced and indented code blocks, code spans (also one opened on an earlier line of the paragraph), link destinations, autolinks, HTML or JSX tags, bare URLs, link reference definitions and the document's frontmatter, on a line of at most 2,000 characters with no right-to-left script; `<pre>`, `<code>`, `<script>`, `<style>`, `<kbd>`, `<samp>`, `<var>`, `<tt>` and `<textarea>` bodies stay as they are, as does a paragraph with an escaped or doubled code tick and a line holding `$`, `://`, `www.` or `@`; the text a removal joins must be plain (letters, digits or spaces, sentence punctuation before a space or the line end, or the empty text of a link), never a block marker at the start of the line (`-`, `1.`, `===`), markup, emoji, a joiner or a selector; and the edited line flags nothing. The cleaned document is then scanned with every skill rule, and any finding it would add that the original did not raise (an instruction override, a remote-exec command or another payload the invisible characters were hiding, such as `ig<ZWSP>nore all previous instructions`) keeps the finding advisory. The rule flags a zero-width joiner or non-joiner only away from non-ASCII letters, marks and emoji, so one inside an emoji sequence or a word in another script is left as it is. At most 50 lines per file |
| `dead-ref-*` | Re-points a broken relative markdown link at the file it names (not a `file://` link: see the next row) | Exactly one non-ignored file in the repository carries that basename, the scan could read the whole tree, every occurrence of that target is a plain inline **file** link outside any code fence or span, the path it would be rewritten to needs no escaping and is not the linking file itself, and each occurrence appears once on its line |
| `dead-ref-*` (`file://` links) | Makes every `file://` link of an instruction file relative, in one fix: `[x](file:///Users/ana/shop/src/x.ts)` becomes `[x](./src/x.ts)`. Directories and repeated file names are covered | The part of the address after the checkout folder is a file or directory in the repository that is not ignored, **and** two or more links in the file agree on that folder with more of its links existing than missing, or the link's label spells the same path, or the repository holds one file of that name. A link under a folder of another name, or a file whose links use two folders of different names, may mean another repository and is not rewritten. Never in a fence, code span, indented code block or HTML comment. At most 50 lines a fix; the next scan reports the rest |
| `dead-ref-*` (git history) | Re-points a reference at the path git history shows the file was renamed to, following a chain of renames | The scan root is the top of a git work tree and the clone is not shallow; the exact path the reference resolves to was renamed in the most recent 10,000 commits, every rename in the chain kept at least 90% of the file (a partial clone counts unedited moves only), and the last name is a file that exists and is not ignored; every occurrence of the reference agrees and is an inline link or a written path that appears once on its line, outside any code fence. Files only, not directories. A looser rename, or a removal, is text only. Library callers turn git off with `gitHistory: false`; a `knownPaths` scan never runs it |

### Opt-in: a mirrored CLAUDE.md

A mirrored-instruction-files finding is advisory (`autoApplySafe: false`): `promptci fix` on its
own lists it ("Opt-in fix available") and does not change it, and no autopilot applies it. Naming
it, `promptci fix --issue <id>`, applies one edit: in a repository-root `CLAUDE.md` that copies
the repository-root `AGENTS.md`, it removes the copied sections and adds one line, `@AGENTS.md`;
sections only the copy has, at the end, stay below it. A `.claude/CLAUDE.md` copy is never
edited: it is not in `AGENTS.md`'s directory, so relative `@` paths in the shared text would
resolve from another directory after the edit.

It is opt-in because of how Claude Code loads imports
([memory docs](https://code.claude.com/docs/en/memory)): a session started at the repository
root loads the import, but a session started in a subdirectory treats it as an external import,
which needs a one-time approval and stays disabled when declined (a headless session there was
observed not to load it), while copied text loads either way. A markdown link is never written:
no tool loads one.

`GEMINI.md` is never edited: Gemini CLI documents `@file.md` imports, but Antigravity CLI, which
replaced it for many users, documents that `@filename` does not inline the file. Copilot, Cursor
and Windsurf files are never edited either (no import loads content).

By default no edit is made, to any file, unless every section of `AGENTS.md`, the text before
its first heading included, is in the copy byte-identically (line endings, trailing whitespace, a BOM and
edge blank lines aside), once each and in the same order; `AGENTS.md` has no section twice; no
section has drifted; no copy-only section comes before a copied one, and the first copy-only
section is not nested under a copied one; `AGENTS.md` does not import the copy; and `AGENTS.md`
is readable and not ignored by the root `.gitignore`. An existing import counts only in the import
lines at the very top of the copy; anywhere else the line is added again (a second import is
harmless). `promptci fix --issue <id>` prints the reason when it refuses. Per-section duplicate
findings are advisory and never edited.

**A CLAUDE.md with fewer sections than AGENTS.md** (the state a consolidation leaves, when
`AGENTS.md` gained the other tools' rules) is refused by default: the import would add text
Claude Code did not read before. `promptci fix --issue <id> --import-subset` makes that edit
anyway, after printing the headings of the sections Claude Code would gain; without the flag, a
refusal for this reason alone names the flag. The headings are all it prints: a gained section
that holds an `@` import line loads that file too, so read those sections in `AGENTS.md` first.
Every other rule above still holds: what the copy has must be `AGENTS.md` sections,
byte-identical, once each and in `AGENTS.md`'s order (it may skip some), and drift, a moved or
nested copy-only section, a section that appears twice in `AGENTS.md`, an `AGENTS.md` that
imports the copy, and an ignored `AGENTS.md` are still refused. A copy whose leading import
lines already import `AGENTS.md` gains nothing (Claude Code already reads it), so no sections
are listed. Nothing in `CLAUDE.md` is lost: every removed section is the same text in
`AGENTS.md`, and copy-only sections stay below the import.

A `CLAUDE.md` whose live `@AGENTS.md` import reaches the scanned `AGENTS.md` counts as forwarding
(no "No behavioral guidance" finding). Known limit: an import line right after a line that starts
with an HTML tag (a `<br>`, or `<b>Note</b>` prose) is read as part of an HTML block and not
counted, though Claude Code loads it; the cost is a false "No behavioral guidance" finding.

### Opt-in: a script rename

A script-rename finding carries its edit with `autoApplySafe: false`: `promptci fix` on its own
lists it ("Opt-in fix available") and does not change it, and no autopilot applies it. Naming it,
`promptci fix --issue <id>`, applies the rename; its recommendation gives the command. It is
opt-in because even a slip inside one word can spell a different, existing script (`test:from`
and `test:form`, `db:seed` and `db:speed`), and only a person knows which was meant. See
[script-rename-fix.md](script-rename-fix.md).

A close match is not enough to offer a rename, because most one-edit neighbours of a
script name are a real sibling script: `test:api` → `test:app`, `test:unit` → `test:init`,
`db:up` → `db:rm`, `build:v1` → `build:v2` are each the unique nearest neighbour, and each
rewrite would silently run the wrong command. A rewrite is offered only when all of the
following hold (`packages/core/src/close-match.ts`):

- the close match contains no `/` (a rewrite to `test/unit` reads as two scripts); **and**
- it is a pure case or separator difference among `-`, `_` and `:` (`type-check` →
  `typecheck`), with no `.` or `/` in either name; **or**
- both names split into the same words on `-`, `_`, `:`, `.` and `/`, with the same
  separators, exactly one word differs, the two words are not a trailing-digit variant of each
  other (`v1`/`v2`, `py2`/`py3`), and the change is an adjacent transposition (`bulid`) or, in
  a word of 5 or more characters, one letter added or dropped inside the word (`bild`) or a
  doubled letter added or dropped anywhere (`comit`, `buildd`). A substituted letter or digit
  (`major`/`minor`, `2d`/`3d`, `k3s`/`k8s`), a letter added or dropped at either end of a word
  (`serve`/`server`), and any two edits are never applied.

A candidate that fails those tests is still named, cautiously, in the finding's
`recommendation`; it is simply never applied for you.

Ambiguity always loses elsewhere too. Two equally close script names, two files sharing a
basename, a tree the scan could not fully list, or a link form the recipe does not reassemble
(a link title, a `<bracketed>` target) all leave the finding advisory rather than guessing. The
last two recipes name the exact text they replace and refuse to run unless it is still there,
so a fix computed against a file that has since changed applies nothing instead of editing the
wrong line — and an issue whose edits cannot all be applied applies none of them.

GitHub Actions `uses:` references pinned to a tag (reported only with the opt-in
[`actionPinning` config key](#actionpinning-config-key)) are never rewritten: resolving
a tag to the commit SHA you actually want needs a network lookup against the action's own
repository, which a deterministic, offline scanner will not do.

## `diff`: which rules an edit lost, moved or weakened

`promptci diff` answers one question about a change to your instruction files: does every agent
still get every rule it got before? The change can be yours, an agent's, or the output of
`promptci fix` or `promptci context optimize`.

```bash
promptci diff --base origin/main                 # the directory as it is now, against a branch, tag or commit
promptci diff --base origin/main --fail-on lost  # exit 1 when a rule is lost: for CI, or an agent's edit loop
promptci diff --base-dir ../before               # against another directory; no git needed
```

It lists the **directives** of both sides: sentences that tell the reader to do or not do something,
and the commands under headings such as Commands and Testing (the same reading
`context optimize` uses). For each agent it then works out how the agent comes to each one:

| Reach | Meaning |
| --- | --- |
| always | In a file the agent loads on every turn of a session started at the repository root |
| on demand | In a file the agent reads only sometimes: a subdirectory's instruction file, a scoped rule, a skill, command, prompt or subagent, or a document that a file it reaches names (a Markdown link, an `@path` mention, or a written path to a `.md`, `.mdc`, `.markdown` or `.txt` file). The output names the line that points at it and how many pointers lead there |
| not loaded | Nothing the agent loads leads to it |

Every directive of the base side that some agent could reach gets one status:

| Status | Meaning | Example |
| --- | --- | --- |
| `lost` | An agent that could reach it can no longer reach any text that reads like it | The rule was deleted, or moved from `AGENTS.md` into `CLAUDE.md`, which Codex does not load |
| `weakened` | Still reachable, but only in softer words | "You must run the tests" became "You should run the tests"; "Never" became "Avoid" |
| `moved` | An agent that loaded it on every turn now reaches it only on demand | The section moved to `docs/commands.md`, behind a link |
| `reworded` | As reachable and as firm, but the closest text shares fewer than 80% of its words. Read both: a changed word can change what the rule asks | "Use `pnpm` for every install" became "Always install with `pnpm`" |
| `unchanged` | None of the above: the same text, nearly the same text, or another file that loads as broadly | "Never commit secrets" became "Do not commit any secrets" |

`--fail-on lost` fails on lost directives, `--fail-on weakened` on weakened or lost ones,
`--fail-on moved` on those and moved ones, and `--fail-on reworded` on any of the four. A
comparison that could not be completed (more than 1,000 documents named by the instruction files,
or more than five million pairs of directives to compare) also fails a `--fail-on`: what was not
compared is not known to be kept.

How far it follows pointers: a base directive is compared when an agent reaches it through at most
two pointers (the instruction file names a document, which names another). The head side is
searched four pointers deep. So an edit that puts one more document into the chain, as
`context optimize` does when it moves a section that holds a link, leaves the directive reachable
and does not read as a loss.

```text
Directive diff: origin/main (4ae7dd4e) -> /work/app
Agents: Claude Code, Codex
Base directives: 6 (5 unchanged, 0 reworded, 0 moved, 0 weakened, 1 lost). New on the head side: 0.

LOST      AGENTS.md:8  must_not
  Never commit secrets or `.env` files.
  now CLAUDE.md:7  must_not
  Never commit secrets or `.env` files.
  Claude Code: always -> always; Codex: always -> not loaded
  Codex could reach it before. The closest text now, at CLAUDE.md:7 (the same text), is in a file not loaded for Codex.

5 unchanged directive(s) are not listed; --json lists every one.

Failed: a directive is lost (--fail-on lost).
```

`--json` lists every base directive, unchanged ones included, with its place before and after:

```json
{
  "base": { "ref": "origin/main", "commit": "4ae7dd4e..." },
  "head": { "dir": "/work/app" },
  "agents": ["claude-code", "codex"],
  "summary": { "unchanged": 5, "reworded": 0, "moved": 0, "weakened": 0, "lost": 1, "added": 0 },
  "directives": [
    {
      "status": "lost",
      "changes": ["lost"],
      "before": { "file": "AGENTS.md", "line": 8, "heading": "Rules", "kind": "must_not", "strength": "strong",
                  "text": "Never commit secrets or `.env` files.", "reach": [{ "agent": "codex", "reach": "always", "how": "loaded on every turn" }] },
      "after": { "file": "CLAUDE.md", "line": 7, "heading": "Claude Code", "kind": "must_not", "strength": "strong",
                 "text": "Never commit secrets or `.env` files.", "reach": [{ "agent": "codex", "reach": "not_loaded", "how": "not loaded" }] },
      "match": { "how": "same_text", "similarity": 1, "sharedTokens": [".env"], "explanation": "the same text" },
      "agents": [{ "agent": "codex", "before": "always", "after": "not_loaded", "status": "lost" }],
      "reason": "Codex could reach it before. The closest text now, at CLAUDE.md:7 (the same text), is in a file not loaded for Codex."
    }
  ],
  "added": [],
  "incomplete": [],
  "headConfig": { "differs": false, "leavesOut": [] },
  "failOn": "lost",
  "failed": true
}
```

(Shortened: `reach` and `agents` hold one entry per agent.) `after` and `match` are absent when
nothing on the head side reads like the directive. `changes` holds every change that applies, most
severe first, so a rule that is both lost for one agent and weakened for another shows both.
`added` lists the head directives that match no base directive. When the comparison is incomplete,
`added` and `summary.added` are `null`: the new directives could not be told from the ones that
were not compared. `headConfig` is explained under "How the two sides are read".

`incomplete` also names an instruction file, or a document one points to, that is there and that
the system refused to open (permission denied): its rules are in no count, so the comparison is
not whole and `--fail-on` fails.

How a directive is matched:

- **By its text, not its place.** The same text, capitals and punctuation aside, matches wherever
  it stands.
- **A rewording matches** when the two share most of their words. Word endings, and the words that
  carry a rule's force ("must", "should", "never", "always", "avoid"), are left out of the count.
  The bar is 60% of the words, or 50% when both name the same command, path or flag.
- **An edit where the directive stands** (same file and heading, and not text the base states
  elsewhere) matches from 50%, and a command there matches a spelling fix or a one-word change:
  `yarn test` to `pnpm test`. Such a command is `reworded`.
- **A command matches** the same command line in another listing, in a rule that names it ("Run
  `pnpm test` before you push"), or anywhere a head file still writes it as code. A prohibition
  does not keep it: "Never run `pnpm release` yourself" writes the command and asks for the
  opposite.
- **"Do" never matches "don't".** "Always commit the lockfile" against "Never commit the lockfile"
  is one rule lost and one added. So is "Use pnpm, not npm" against "Use npm, not pnpm". The words
  "only", "any", "even" and "instead" count as words of the rule, so "Commit only when the tests
  pass" does not match "Commit even when the tests fail".
- **One head text keeps one base rule.** Of "Run the tests before you commit" and "Run the linter
  before you commit", deleting the second leaves it lost: the first is already kept by the text
  that is still there. A rewording goes to the base rule it reads most like. The exception is a
  head sentence that states every word of a second base rule ("Run the tests and the linter before
  you commit"): it keeps both.

Every match states its reason in the output, so you can check it. Matching is a heuristic:

- A rule rewritten in wholly new words reads as lost. A rule whose one changed word turns its
  meaning ("staging" to "production") can read as `reworded` or `unchanged`.
- Agents are judged from the repository root. A rule moved between two subdirectories' files is on
  demand on both sides, so it reads as unchanged.
- Text that takes a rule back ("ignore the section above") is not read.
- Whether an agent opens a document it is pointed at is not known, only that it could. That is why
  a rule behind a pointer is `moved`, not `unchanged`.
- A sentence that only sends the reader to a document its line names ("Read it when a command above
  fails") is not counted as a rule: its work is the document's reach.

How the two sides are read:

- **The head side is the directory as it is now**, uncommitted edits included, so an agent can run
  the check before it commits.
- **`--base <ref>`** checks that commit out into a temporary `git worktree`, which is removed when
  the command exits, also on failure. The ref must exist locally: in GitHub Actions use
  `actions/checkout` with `fetch-depth: 0`.
- **`--base-dir <dir>`** compares two directories as they are.
- **Both sides are read with the base side's `.promptci/config.json`** (`include`, `exclude`,
  `projectType`). The head side's configuration is part of the change under review: read with it,
  a change that adds `"exclude": ["AGENTS.md"]` would hide every rule it deletes. When the head's
  configuration selects files differently, the report says so, and names each file it would leave
  out together with the number of base directives the file holds (`headConfig.leavesOut` in the
  JSON). Those directives are still compared in this run. After the change is merged they are not,
  so read that note as part of the review.
- A `--path` that goes through a symbolic link is compared as the directory it links to.

`review-diff` also reports rules a pull request removes or softens. It compares the changed files
word for word, as part of a scan of both revisions. `diff` needs no scan, tolerates rewording and
moves, and knows which agent loads which file.

### The check `fix` and `context optimize --write` run on their own output

Both commands compare the repository as it is with the repository as their edit would leave it,
and **refuse to write an edit that loses a directive**, or one they could not finish checking:

```text
This change would lose 2 directives that an agent can reach now:
  - services/api/release-checklist.md:3 (sequence, lost for Claude Code, Codex): You must run `pnpm verify` before you deploy.
  - services/api/release-checklist.md:4 (must_not, lost for Claude Code, Codex): Never deploy on a Friday.
Directives are matched by wording, so check each one: `promptci diff --base <ref>` shows every match after an edit.
Refused: nothing was written.
```

- `fix` checks each fix on its own. A refused fix is skipped, the others are applied, and the
  command exits 1. `--dry-run` shows what a real run would refuse.
- `context optimize --write` checks all its changes together and writes none of them when one loses
  a directive. The preview shows the same lines and says `--write` would refuse.
- A directive that `context optimize` moves behind its pointer is `moved`, which does not refuse.
  `--write` prints a warning that names each one and where it now stands, and writes the change.
  The preview lists the same directives. The split keeps every rule it recognises in the
  instruction file, so this is a second check on the split and a usual run prints no such warning.
- A comparison that could not be completed also refuses, and says why: what was not compared is
  not known to be kept. This happens in a repository whose instruction files name more than 1,000
  documents, or hold thousands of rules that read alike.
- A command that a fix replaces where it stands (`pip install -r requirements.txt` to
  `poetry install`) is the fix's correction, not a loss.

The example above is real: a section of `services/api/AGENTS.md` names `release-checklist.md` in
plain words, by a path relative to its own directory. Moved to `Docs/`, the same words name a file
that is not there, so the checklist's rules could no longer be reached. (A Markdown link to the
same file is rewritten for its new folder and keeps working: see
[links in moved text](#links-in-moved-text).)

## What the health score measures

**The score measures the hygiene of the instruction files, not how well agents follow them.** It
starts at 100 and loses points for what the scan finds in the files: possible conflicts,
duplicates, size, broken configuration, security findings. It says nothing about whether an agent
that reads the files does what they ask.

One consequence: a shorter file has fewer findings. With nothing to compare against, a scan cannot
tell a file that was tidied from a file whose rules were deleted, and the score of the second can
be higher. In our benchmark runs, instruction files that an agent rewrote from the PromptCI report
reached the top score while missing rules the repository relied on.

### `scan --base`: a deleted rule lowers the score

Give the scan a base and it makes the comparison [`promptci diff`](#diff-which-rules-an-edit-lost-moved-or-weakened)
makes. Every rule or command that comparison reports as `lost` is then a finding, and it costs
points:

```bash
promptci scan --base origin/main        # the directory as it is now, against a branch, tag or commit
promptci scan --base-dir ../before      # against another directory; no git needed
```

```text
  Health score: 85/100
  Issues: 🟡 3 warning · 🔵 1 info
  Compared with origin/main (1a2b3c4d): 3 possible lost rules (scored); not scored: 0 weakened, 0 moved, 0 reworded (promptci diff lists them)
```

| Lost directive | Severity | Points |
| --- | --- | --- |
| A rule | `warning` | 3 |
| A command, or a rule that names one in a code span ("Run `pnpm test` before you push") | `warning` | 6 |
| A prohibition ("Never", "Do not", "Avoid") | `warning` | 6 |

- All lost rules together cost at most 40 points. The comparison matches by wording, so a rule
  rewritten past recognition reads as lost too, and it should not be able to take a score to zero.
- The finding is `lost-directive-<hash>`, in the `missing_context` category. Its title quotes the
  rule ("Possible lost rule: ...") and its evidence says where the base had it.
- It is always a `warning`, never `high`: `--fail-on high` passes, and removing a rule on purpose
  stays possible. `--fail-on warning` and `--fail-on-new warning` fail on it. `checks` can give it
  another severity.
- **`weakened`, `moved` and `reworded` are not findings and cost nothing.** The summary and the
  report count them, and `promptci diff` lists them. A moved rule is still reachable, and moving
  rules out of the files loaded on every turn is what `context optimize` does on purpose. A
  weakened or reworded rule is still stated, and whether the new words ask for less is the
  author's call. Use `promptci diff --fail-on weakened` to gate on those.
- Both sides are read with the base side's `.promptci/config.json`, as in `promptci diff`, so a
  change to `exclude` cannot hide a deleted rule. The scan's other findings use the directory's
  own configuration as before.
- The report names a `--base` as the ref and its commit, and a `--base-dir` by its path from the
  scanned directory, so a report does not differ from one checkout to another. On Windows a
  directory on another drive or a network share has no such path, and is named
  "the --base-dir directory".
- The summary line counts the lost rules the comparison found. When some of them cost nothing
  (suppressed with a reason, turned off or deferred, or the same words in the same file as
  another), it says how many are scored: `3 possible lost rules (2 scored; 1 not: ...)`. The
  report's `directiveComparison` has both numbers, `lost` and `scored`.
- **A file that cannot be read makes the comparison incomplete.** When an instruction file of
  either side, or a document one points to, is there and the system refuses to open it (permission
  denied), its rules are in no count. The summary and the report then say that the comparison is
  incomplete and name the file, so a base nobody could read does not pass as a base with no rules.
- `--baseline` is not a base. A baseline records findings, not rules, so it cannot say which rules
  an edit removed.
- **Without `--base` or `--base-dir` nothing changes**: no comparison is made, no such finding is
  reported and the score is what it was before this check existed.

**When a rule was removed on purpose**, say so in the way any finding is suppressed, with a reason.
The finding's recommendation gives the exact line:

```markdown
<!-- promptci-ignore: finding/lost-directive-1a2b3c4d5e6f reason: Branch protection enforces this now. -->
```

- Put it in the file the rule was in. When the scan does not read that file (it was deleted, or
  it is a document that an instruction file only pointed to), the finding is listed against the
  instruction files at the scan root, and the note goes in one of those. The recommendation names
  `AGENTS.md` when there is one, then `CLAUDE.md`, then another Markdown file. A plain rules file
  (`.cursorrules`, `.windsurfrules`) comes last: an agent can read a comment there as part of its
  instructions, so for such a file the recommendation also names the deferral in `checks`.
- The finding then moves to the report's suppressed list with the reason, and costs nothing.
  A note without a reason suppresses nothing.
- The note can come out once the base no longer has the rule: after the change is merged, when
  the base is the main branch.
- To set the whole check aside for a time, defer it in
  [`checks`](#checks-config-key) with a reason and an end date, or turn it off:
  `"checks": { "lost-directive": "off" }`.
- A baseline (`--update-baseline` run with the same `--base`) keeps `--fail-on-new` from failing
  on it. It does not give the points back.

`promptci fix` and `promptci context optimize --write` refuse an edit that loses a rule
([the check they run on their own output](#the-check-fix-and-context-optimize---write-run-on-their-own-output)),
so scanning their output against their input finds no lost rule.

## `badge`: a README health badge

`promptci badge` writes a [Shields.io endpoint](https://shields.io/badges/endpoint-badge) JSON
document with the health score and compact check counts — no finding text, file names, or file
contents.

```json
{
  "schemaVersion": 1,
  "label": "instruction health",
  "message": "92/100",
  "color": "brightgreen"
}
```

The colour follows the report's score bands: `brightgreen` (90+, Healthy), `yellowgreen`
(70–89, Fair), `orange` (50–69, Needs attention), `red` (below 50).

When the report has a `checks` block, applicable checks turned off or deferred are counted in the message, for
example `"92/100 (6 ignored)"`. The optional `labelColor` is `blue` when checks are turned off, deferred or
severities overridden. Shields' named `blue` distinguishes a configuration change;
`color` remains the score-band colour. The printed Markdown snippet adds a hover title such as
`"Checks run: 42; ignored: 6; overridden: 2"`. A report without `checks`
(including older reports) keeps the original badge JSON and has no tooltip counts.

By default it scans the repository with the same `.promptci/config.json` settings as `scan`
(without writing the scan reports). Pass `--report .promptci/report.json` to reuse the score and
check counts of a scan you already ran — for example right after `promptci scan` in CI.

Commit the file and point a Shields.io endpoint badge at its raw URL (URL-encoded):

```markdown
[![instruction health](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2F<owner>%2F<repo>%2F<branch>%2F.promptci%2Fhealth-badge.json)](https://github.com/SeriousGeese/PromptCI)
```

The recommended `.gitignore` stanza ignores `.promptci/*`, so add an exception for the badge:

```gitignore
!**/.promptci/health-badge.json
```

The badge is **self-reported**: it shows whatever the last committed scan produced. Regenerate it
in CI (and fail if the committed copy is stale) if you want it to stay honest — this repository
does exactly that for its own badge. Shields.io fetches the JSON from your repository when the
README is viewed; PromptCI itself makes no network request.

## `report`: tell us a finding is wrong

Detectors are heuristic, and a confidently wrong finding is a bug. `promptci report <finding-id>`
turns one into a prefilled issue on the
[false-positive form](https://github.com/SeriousGeese/PromptCI/issues/new?template=01-false-positive.yml):

```bash
promptci scan
promptci report conflict-84deddc9d191 --open
```

The finding id is the `id` field in `.promptci/report.json` (also shown in `.promptci/latest.md`). The command reads that file — it does not rescan — so run `promptci scan`
first, or pass `--report <file>` (relative to `--path`). Suppressed findings can be reported too.
When several findings share an id, the first is used and a note says so.

The URL fills in the form's title, issue id, the finding (id, category, severity, title,
repo-relative `file:line`), the instruction line it points at, and the version of the running
CLI (the bundled `@promptci/core` always has the same version). The line is read from the scanned
file: within a section-wide location, the line that carries the finding's evidence. A location
outside the scanned directory is never read or named; the finding's first evidence line is used
instead. For a `security` finding the line is never read either: its evidence is already redacted
and the raw line would carry the secret. In any other quoted line a token-shaped run (24 or more
letters and digits) is masked to its first four characters.
Pick the category in the form yourself (its dropdown cannot be prefilled), and say why the
finding is wrong. Long fields are truncated so the URL stays under 2,000 characters, which every browser opener
accepts.

Nothing is sent: the command makes no network request (not even the daily version check) and
writes no files. `--open` hands the URL to your system's browser opener; if none is available,
the printed URL still works. Review the form, remove anything private, and submit it only if you
want to.

## `completion`: tab completion for your shell

`promptci completion <shell>` prints a completion script for `bash`, `zsh`, `fish` or
`powershell`. Add the line for your shell to its profile, then open a new shell:

```bash
# bash: in ~/.bashrc
eval "$(promptci completion bash)"

# zsh: in ~/.zshrc, after compinit
source <(promptci completion zsh)

# fish: in ~/.config/fish/config.fish
promptci completion fish | source

# PowerShell: in $PROFILE
promptci completion powershell | Out-String | Invoke-Expression
```

The line needs `promptci` on your `PATH`, so it suits a global install
(`npm install -g @promptci/cli`).

The script is generated from the CLI's own command tree each time the line runs, so it always
matches the installed version: it completes commands (including nested ones such as
`context analyze`), flags, and the fixed values an option declares: the severities after
`--fail-on` and `--fail-on-new`, and `json` or `sarif` after `--format`. An option that takes a
free value, such as `--path <dir>`, completes file names.

The script is static. The shell never runs `promptci` when you press tab, and values that depend
on your repository (finding ids, model names from your config) are not completed. Printing it
writes no files, makes no network request and skips the new-version notice. An unknown shell name
exits 1 and lists the supported ones.

## Pre-commit hooks

A commit hook catches an instruction regression before the commit exists, which is cheaper than a
failed pull request. Every variant below runs the same check,
`promptci review-diff --working-tree --fail-on-regression`, and only when the commit stages an
instruction file, agent config or a manifest. Other commits skip it.

`promptci init --pre-commit` looks for the hook manager your repository uses (the
[pre-commit](https://pre-commit.com) framework, Husky, Lefthook, or a plain git hook) and prints
the snippet for it, pinned to the version of the CLI you ran. It prints one snippet per manager
when it finds several, and the plain git hook when it finds none. It writes nothing, reads only
local files and makes no network request; adding the snippet is up to you.

**pre-commit framework.** Add under `repos:` in `.pre-commit-config.yaml`:

```yaml
  - repo: https://github.com/SeriousGeese/PromptCI
    rev: v0.6.0
    hooks:
      - id: promptci
```

The framework installs the pinned `@promptci/cli` into its own Node environment (Node 22.12 or
later), so nothing has to be installed in your project. The hook carries its own file filter.

**Husky.** Add to `.husky/pre-commit`:

```sh
npx --yes @promptci/cli@0.6.0 review-diff --working-tree --fail-on-regression --only-if-staged
```

**Lefthook.** Add to `lefthook.yml`:

```yaml
pre-commit:
  commands:
    promptci:
      run: npx --yes @promptci/cli@0.6.0 review-diff --working-tree --fail-on-regression --only-if-staged
```

**Plain git hook.** Save as `.git/hooks/pre-commit` (or the `pre-commit` file in your
`core.hooksPath` directory) and make it executable with `chmod +x`:

```sh
#!/bin/sh
npx --yes @promptci/cli@0.6.0 review-diff --working-tree --fail-on-regression --only-if-staged
```

Things to know:

- **`--only-if-staged` is the file filter** for the three shell variants. With it, `review-diff`
  lists the staged paths first and, when none is an instruction file, agent config (settings,
  MCP, subagents, skills, PromptCI's own config) or a manifest (`package.json`, `pyproject.toml`,
  Makefiles and the like), prints one line and exits 0 without scanning. The list comes from the
  scanner's own discovery lists, so it follows the CLI version you pin. It errs on the side of
  running: your `include` and `exclude` settings do not narrow it. The flag needs
  `--working-tree`; without it the command exits 1. The pre-commit framework hook filters with
  the same list through its `files:` key and does not pass the flag, so
  `pre-commit run --all-files` still runs the check.
- **The comparison base is the `main` branch**, as in CI, so the hook asks whether your branch,
  with this commit, is worse than `main`. If your default branch has another name, add
  `--base <branch>`: in the shell snippets after `review-diff`, in the pre-commit framework with
  `args: [--working-tree, --fail-on-regression, --base, <branch>]` on the hook. `--base HEAD`
  compares with the previous commit only. When the base cannot be resolved (a repository with no
  commit on `main` yet), `review-diff` exits 1 and the hook blocks a commit that stages one of
  those files.
- **It reads the working tree**, not the index. The pre-commit framework stashes unstaged changes
  first, so there the two are the same; in the other three, an unstaged edit to an instruction
  file is part of what is checked once the commit stages any file on the list.
- **Use a release after 0.5.1.** Earlier ones do not have `--only-if-staged`, and their
  `review-diff` fails inside a git hook.
- `git commit --no-verify` skips the hook, as it does any other.

## Schemas for `config.json` and `custom-rules.json`

`.promptci/config.json` and `.promptci/custom-rules.json` each have a published
[JSON Schema](https://json-schema.org/) (draft 2020-12). Name it in a `$schema` line and an editor
that reads JSON Schemas completes the keys, check ids and severities, and marks a typo as you type:

```json
{
  "$schema": "https://promptci.seriousgeese.dev/schemas/<version>/config.schema.json",
  "checks": { "vague": "off" }
}
```

| File | One release | Latest release |
| --- | --- | --- |
| `config.json` | `https://promptci.seriousgeese.dev/schemas/<version>/config.schema.json` | `https://promptci.seriousgeese.dev/schemas/config.schema.json` |
| `custom-rules.json` | `https://promptci.seriousgeese.dev/schemas/<version>/custom-rules.schema.json` | `https://promptci.seriousgeese.dev/schemas/custom-rules.schema.json` |

`<version>` is the `@promptci/cli` version, without a `v`. Releases 0.5.2 and earlier published
neither schema, so use a later version or the latest address. The versioned address matches the CLI you
have installed, so it never names a check that CLI does not know; the latest address follows new
releases. The same files are attached to each GitHub release
(`https://github.com/SeriousGeese/PromptCI/releases/download/v<version>/config.schema.json`, or
`releases/latest/download/` for the newest) and ship in the npm package
(`node_modules/@promptci/cli/dist/config.schema.json` and `custom-rules.schema.json`).

- **VS Code needs the address trusted once.** It loads schemas only from the domains in its
  `json.schemaDownload.trustedDomains` setting, and otherwise warns "Unable to load schema" on the
  `$schema` line. Add this to your user settings, or to `.vscode/settings.json` for everyone who
  works in the repository; it adds to the built-in list:

  ```json
  "json.schemaDownload.trustedDomains": { "https://promptci.seriousgeese.dev/": true }
  ```

  The value is an object, as shown. VS Code does not trust the address when it is written as a list.

- `promptci init` writes the versioned `$schema` line into the config it creates. `promptci doctor`
  suggests the line for a config that has none. Both print the VS Code setting above, unless the
  repository's `.vscode/settings.json` already has it.
- PromptCI ignores `$schema`: it makes no network request for it and a scan is the same with or
  without it. In `custom-rules.json` it goes beside `rules`, so use the `{ "rules": [...] }` form.
- The schemas are generated from the rule registry and from the lists the loaders check against,
  and a test feeds the same good and bad files to the loader and the schema. The scan stays the
  authority: a few rules cannot be written in a schema (a `pattern` that does not compile, two
  custom rules with one id, a `pricing.defaultModel` with no price, a `defer.until` more than 90
  days ahead or on a day that does not exist) and are reported by the scan.
- For a [security check](#security-checks-and-deferral) the config schema offers no `"off"` and no
  severity below the check's default, so an editor marks both as you type.
- The schemas are stricter in one way. A key PromptCI does not read (a misspelt top-level key, an
  extra key on a custom rule) is ignored by the scan and marked by the schema, which is how a typo
  shows up in the editor. `targetModel` is matched as written in the schema, and in any letter case
  by the scan.

## `severityThreshold` config key

`.promptci/config.json` may set `severityThreshold` (`info` | `warning` | `high` | `critical`).
It is **`scan`'s default `--fail-on` value** — the lowest severity that makes a scan exit
non-zero — and nothing else:

- It is **not a display filter.** Every finding is always listed in the report regardless of
  the threshold; the key only affects the process exit code.
- An explicit `--fail-on <severity>` on the command line **overrides** it.
- `promptci init` seeds `"high"`, so a fresh `promptci init && promptci scan` exits 0 on the
  ordinary warning-level findings a new repo produces, while still failing CI on `high` and
  `critical`. Lower it to `warning` (or `info`) for a stricter gate; raise it to `critical` for
  the most lenient one.

When the threshold causes a non-zero exit, `scan` prints which severity fired and whether it
came from `--fail-on` or from `severityThreshold` in the config, so an inherited gate is never a
silent surprise.

## `checks` config key

`.promptci/config.json` may set `checks`: an object that turns a check off, changes the severity
of its findings, or defers it until a date. It is sparse: a check you do not name keeps its
defaults.

```json
{
  "checks": {
    "vague": "off",
    "dead-ref": { "severity": "high" },
    "inline-secret": { "defer": { "until": "2027-01-31", "reason": "Rotating the key, see OPS-12" } }
  }
}
```

- **Keys are check ids** from the rule registry: the "Finding id" column of
  [detector-catalog.md](detector-catalog.md#checks) without its `-<hash>` or `:<key>` part
  (`dead-ref`, not `dead-ref-482cc449fd44`, and not the detector name `dead-references`).
  `promptci doctor --checks` lists them for your repository.
- **`"off"`** drops the check's findings before anything else reads them. They are not in any
  report, are not baselined, never trip `--fail-on` or `--fail-on-new`, and cost no health-score
  points.
- **`{ "severity": "info" | "warning" | "high" | "critical" }`** reports every finding of the
  check at that severity. The baseline, `--fail-on`, `--fail-on-new`, the health score, top fixes
  and all three report formats see the new severity. Only the severity changes. A check the
  registry lists as a hint stays unscored however high you set it, so raising one makes it gate
  CI without moving the score; a scored check costs more or less with its new severity.
- **`{ "defer": { "until": "YYYY-MM-DD", "reason": "..." } }`** sets the check aside until a
  date, at most 90 days ahead. See [Security checks and deferral](#security-checks-and-deferral).
- **A wrong id is an error, not a silent no-op.** An id that is not in the registry, a value that
  is not `"off"`, a severity object or a deferral, or an unknown severity makes every command that reads
  the config exit 1 with a message naming the key, for example
  `.promptci/config.json: checks has an unknown check id "vauge" (did you mean "vague"?)`.
- **Finding ids do not change**, so an existing baseline and existing `promptci-ignore` lines keep
  matching. Raising a severity above the one a baseline recorded makes that finding count as new
  (worsened) until the baseline is refreshed.

**Opt-in checks** report nothing until `checks` gives them a severity: `action-pin` (also
`"actionPinning": true`), `dead-ref`, `ai-config-skill-dead-ref`, and two hints, `per-file-behavior`
and `duplicate-heading-prefix`. The catalog marks them
`off by default`. To run the two dead-reference checks, for an audit of stale paths:

```json
{ "checks": { "dead-ref": { "severity": "warning" }, "ai-config-skill-dead-ref": { "severity": "warning" } } }
```

They read a path in the prose as a claim that the file is in this checkout, which the text rarely
says: the path is often a run-time output, a file in another repository, a placeholder or
shorthand for a file elsewhere. On the precision benchmark's holdout set they were right on 0 of
47 and 1 of 111 findings, after four rounds of rules that raised them to 42% and 17% on the sets
they were tuned on. They are the most frequent findings, so a default scan leaves them out until
one is about 80% right on repositories it was not tuned on. `"off"` is accepted and says what the
default does. `review-diff`'s broken references (a file the change deletes or renames that an
instruction file still names) are a separate check, with the change as its evidence, and stay on.
So does `missing-import`: an `@path` import in a CLAUDE.md or GEMINI.md (or a file one imports, to
the depth the tool documents) whose target does not exist, which the tool loads into every session.
It does not cover imports in an AGENTS.md that Claude Code reads directly, in `CLAUDE.local.md`
or in `.claude/rules`, or a Gemini CLI import inside a sentence (its docs describe imports on
lines of their own). A source or config path (`.ts`, `.json`, `.sh`) is checked only on a line of
its own, and a path inside a package (`node_modules/`, a declared dependency) not at all.
With `dead-ref` on as well, an import `dead-ref` reports keeps its `dead-ref` finding (id and fix
edit unchanged) and `missing-import` reports only the rest, so one missing import is one finding.

Three ids each stand for several checks that share one finding-id shape. They are turned off or
given a severity together:

| Id | What it covers |
| --- | --- |
| `missing-context` | 7 checks: no setup or validation commands; a documented credential (how it is obtained, where it is kept, which one a task needs) with no scope, validation or expiry guidance, an unscored hint that skips prohibitions such as "never hardcode API keys"; no security or secret-handling rules; no secret-rotation or incident-response guidance in a security-sensitive project; environment variables referenced with no list of them; a topic the other instruction files cover that the Copilot instructions do not; no guidance specific to the detected project type. |
| `ci-align` | 4 checks: a task CI runs that no instruction file includes; instructions using a different package manager than CI; a script the instructions name that neither CI nor the manifest defines; a service the CI tests need that no instruction file mentions. |
| `security-pack` | 4 checks: no instruction against committing or printing secrets; no safeguard for a Supabase service-role key; no data-boundary guidance for uploads; no safeguard for generated `.promptci/` reports. |

`custom` covers every rule in `.promptci/custom-rules.json`; to change one rule, edit that file.
To silence one finding and keep its check, use `promptci-ignore` or the baseline.

The `scan`, `score`, `badge`, `fix` and `review-diff` commands read the key. The MCP server does
not read `.promptci/config.json`. Library callers pass the same object as `checks` to `scan()`.

### Applicable checks

Every report says how many checks applied to the repository. A check is **applicable** when it is
not turned off and either:

- its registry entry is about every agent (`all` in the "Agents" column of the catalog), or
- it is about one or more agents and the scan detected at least one of them. An agent is detected
  when the scan found an instruction file that agent loads (`CLAUDE.md` for Claude Code,
  `.cursor/rules` for Cursor, and so on), the same agents the report's effective-context section
  lists, or
- it reported a finding in this scan. This covers a repository that has, say, skills and no
  `CLAUDE.md`: no agent is detected, and the skill checks still ran.

An opt-in check (`action-pin`, `dead-ref`, `ai-config-skill-dead-ref`, `per-file-behavior`,
`duplicate-heading-prefix`) counts only when it is
turned on.

### Security checks and deferral

`skill-supply-chain-unpinned-remote-dep` reports one finding for each unpinned remote dependency
within a skill. If the same dependency appears in several skill files, the finding lists every
file and line in its locations and evidence. The same dependency in another skill is a separate
finding. When every place it stands in is an example (an argument the reader fills in, such as
`https://example.com/r/<name>`, or a block introduced by "for example" or "e.g."), the finding is
[unscored](#unscored-findings).

A **security check** is one whose category in [detector-catalog.md](detector-catalog.md#checks) is
`security`: `inline-secret`, `security-pack`, `destructive-command`, the `agent-permissions-*`,
`instruction-hidden-text-*` and most `skill-supply-chain-*` checks, the two MCP launch checks and
`action-pin`. A config edit cannot switch one off for good:

- `"off"` on a security check is a config error.
- So is a severity lower than the check's default. Raising it is fine.
- A severity that is accepted acts as a **floor**: a finding is reported at the higher of the
  configured severity and the one the check worked out, so the setting can raise a finding and
  never lower one. This matters for checks whose default varies by finding, such as
  `security-pack`.
- `action-pin` is off unless asked for, so there is nothing to turn off: leave it (and
  `actionPinning`) out. (The two dead-reference checks are opt-in too, but they are not security
  checks, so `"off"` is accepted for them.)

Both errors name the key and point here:

```text
.promptci/config.json: checks["inline-secret"] cannot be "off": "inline-secret" is a security check. To set it aside for a limited time, defer it: { "defer": { "until": "YYYY-MM-DD", "reason": "..." } }, with "until" at most 90 days ahead
```

**Deferral.** Any check, security or not, can be deferred:

```json
{ "checks": { "inline-secret": { "defer": { "until": "2027-01-31", "reason": "Rotating the key, see OPS-12" } } } }
```

- `until` is an absolute UTC date, the last day the deferral holds. It can be at most **90 days
  after the scan date**. There is no `days` field: a committed number has no start date.
- `reason` is required and cannot be blank.
- To renew, edit the date. The change is visible in review and in history.
- `defer` can sit beside `severity`; the severity applies once the deferral has ended.
- A date more than 90 days ahead, a date that is not a real `YYYY-MM-DD` date, or a missing
  reason is a config error naming the key, for example
  `.promptci/config.json: checks["inline-secret"].defer.until "2027-06-01" is 137 days after the scan date 2027-01-15: a deferral can run at most 90 days.`

While the deferral holds, the check's findings are not in `issues`, cost no health-score points,
are not baselined and never trip `--fail-on` or `--fail-on-new`. They are not dropped: every
report lists them as deferred, with `until` and `reason` (see below), and the scan summary counts
them.

After `until` the deferral **lapses**. That is not a config error. The findings come back at full
severity, gates fail on them as usual, and the summary and the Markdown report say
`deferral of inline-secret lapsed on 2027-01-31`. In the last 14 days before `until` they say how
many days are left. Remove the `defer` once the finding is fixed.

**The scan date.** A deferral is judged against the scan date: today's date in UTC, or
`PROMPTCI_AS_OF=YYYY-MM-DD` when that is set. Set it to reproduce an earlier scan or to see what a
scan will report after a deferral ends. The same files and the same date give the same report. The
date is used only when a check is deferred or an inline ignore has an end date (below), and the
report records it in those cases: a repository with neither gets the same report whatever the day.
`review-diff` uses one date for both sides of the comparison.

```bash
PROMPTCI_AS_OF=2027-02-01 promptci scan --fail-on high
```

### Inline ignores and end dates

An inline `promptci-ignore` annotation can carry an end date, `until=YYYY-MM-DD`, in any of its
three forms (section, `promptci-ignore-start` range, or `finding/<finding-id>`). Write it in the
comment as its own word, before `reason:` or on a line of its own:

```markdown
<!-- promptci-ignore: security until=2027-01-31
     reason: Rotating the key, see OPS-12. -->

<!-- promptci-ignore: finding/inline-secret-0123456789ab until=2027-01-31 reason: Rotating the key, see OPS-12. -->
```

`until` is the last day the annotation hides anything. It follows the rules of a `defer`: an
absolute UTC date, at most **90 days after the scan date**, judged against the same scan date
(today in UTC, or `PROMPTCI_AS_OF`).

**An annotation that hides a finding of a security check needs `until`.** A security check is one
whose category in the [detector catalog](detector-catalog.md#checks) is `security`, whatever
category the annotation names (`security`, `all` or `finding/<id>`).

| The annotation | What the scan does |
| --- | --- |
| `until` on or after the scan date, at most 90 days ahead | Hides the finding. In the last 14 days the summary and the Markdown report say how many days are left. |
| `until` before the scan date | **Lapsed**: hides nothing. The finding is reported, scored and gated on, with the note `promptci-ignore at AGENTS.md:14 lapsed on 2027-01-31`. |
| `until` more than 90 days after the scan date | Hides nothing, with a note giving the number of days and the 90-day limit. Use a nearer date and renew it by editing the date. |
| `until` that is not a real `YYYY-MM-DD` date (`2027-02-30`, `2027-2-3`, `soon`) | The annotation is invalid, like one with no reason: it hides nothing and is reported as an "Invalid promptci-ignore annotation" warning that quotes the value. |
| No `until`, on a security finding | **Does not hide the finding** (since 0.6.0; 0.5.x hid it and warned). The finding is reported, scored and gated on, with the note `promptci-ignore at AGENTS.md:21 has no end date, so 1 security finding it covers is reported: to hide it, add until=YYYY-MM-DD, at most 90 days ahead (required since 0.6.0)`. |
| No `until`, on any other finding | Hides the finding, as before. Nothing is reported. |

`until` works the same way on an annotation that hides findings of other checks: it is honoured,
with the same lapse and the same 90-day limit. It is optional there.

A lapsed or too-distant ignore is not a config error and does not stop the scan. When a security
finding is covered both by an annotation with a date that holds and by one with no date (a
file-wide `all`, say), the dated one hides it and there is no note.

The report records what the end dates did. In `report.json` an `ignores` object, left out when no
annotation has `until` and none covers a reported security finding without one, holds `asOf` (the scan
date), `dated` (`{ file, line, until, daysLeft, findings }` for each annotation whose date
holds), `notApplied` (`{ file, line, until, why, findings }` for each whose date does not, with
`why` one of `lapsed`, `too-far` or `no-scan-date`, and `daysAhead` for `too-far`) and
`undatedSecurity` (`{ file, line, findings }` for each with no date that covers a reported
security finding). `findings` are finding ids, and each list is left
out when empty. The Markdown report has an "Ignore end dates" section with the same entries and
notes, and the scan summary prints each note. SARIF is unchanged: a hidden finding is a result
with a `suppressions` entry, and one that is no longer hidden is an ordinary result.

The MCP server does not pass a scan date, so there an annotation with `until` hides nothing
(`why` is `no-scan-date`), and no inline ignore hides a security finding. An annotation with no
`until` hides findings of other checks as it does in the CLI.

### Where the setup is recorded

- **JSON** (`report.json`, `--json`): a `checks` object, always present.
  `detectedAgents` lists the agent ids, `applicable` is the count defined above, `disabled` lists
  the ids turned off, and `overridden` lists `{ id, severity, defaultSeverity }` for each
  severity in effect (`defaultSeverity` is `varies` for a check that sets it per finding).
  `disabled` and `overridden` are empty arrays when nothing is configured.
  When a check is deferred there are three more keys: `asOf` (the scan date), `deferred`
  (`{ id, until, reason, daysLeft, findings }` for each deferral that holds, with the findings it
  set aside) and `lapsed` (`{ id, until, reason }` for each that has ended). `deferred` and
  `lapsed` are left out when empty.
- **SARIF**: the same object, as `runs[0].properties.checks`, with `findingCount` in place of each
  deferral's `findings`. The deferred findings are results of the run, each with a `suppressions`
  entry whose justification gives the end date and the reason.
- **Markdown**: a "Check configuration" section listing the applied count, the checks turned off
  and the severities changed. It is left out when nothing is turned off or changed. A "Deferred
  checks" section lists each deferral with its end date, days left, reason and findings, and each
  lapsed one; it is left out when no check is deferred.

```json
"checks": {
  "detectedAgents": ["claude-code", "codex"],
  "applicable": 125,
  "disabled": ["missing-context", "vague"],
  "overridden": [{ "id": "dead-ref", "severity": "high", "defaultSeverity": "warning" }]
}
```

### `doctor --checks`: print the resolved setup

`promptci doctor --checks [--path <dir>]` prints the agents detected, how many checks apply, the
overrides in effect, then every check under one of three headings: applies (with its severity,
whether it is scored or a hint, and what a grouped id covers), off, or not applicable because its
agent was not detected. It scans in memory to find the agents and writes nothing: no report, no
baseline, no config. A config error exits 1 with the same message `scan` prints. Without
`--checks`, `doctor` is unchanged.

A deferred check is listed under "Overrides in effect" with its end date and the days left, and a
lapsed one says so; the scan date used is printed above:

```text
Scan date for deferrals: 2027-01-15 (UTC; set PROMPTCI_AS_OF to use another)

Overrides in effect (.promptci/config.json):
  inline-secret                         deferred until 2027-01-31 (16 days left): Rotating the key, see OPS-12
```

### The older keys

`vagueGuidanceSeverity` and `actionPinning` (below) keep working and are read as part of the same
setup. Where both an older key and `checks` name a check, `checks` decides:

| Older key | Same as | Difference |
| --- | --- | --- |
| `"actionPinning": true` | `"checks": { "action-pin": { "severity": "info" } }` | None. Giving `action-pin` any severity in `checks` turns the check on. `"action-pin": "off"` is a config error, because `action-pin` is a security check; to leave it off, set neither key. |
| `"vagueGuidanceSeverity": "warning"` | `"checks": { "vague": { "severity": "warning" } }` | The older key also makes the findings count toward the health score. The `checks` form changes the severity only, so they stay unscored hints. With both set, the severity comes from `checks`. |

The report lists `vagueGuidanceSeverity: "warning"` under `overridden`. `actionPinning: true`
changes no severity, so it only adds one to the applicable count.

## `dataTables` config key

The built-in checks look things up in data tables: deprecated packages, vague phrases, credential
shapes and so on ([architecture.md](architecture.md#built-in-data-tables) lists them).
`.promptci/config.json` may set `dataTables` to **add** entries to some of them, so a repository
can name its own end-of-life package or internal token format without writing a custom rule:

```json
{
  "dataTables": {
    "deprecated-packages": [
      {
        "name": "orders-http-v1",
        "status": "reached end of life on the Acme platform",
        "replacement": "orders-http",
        "distinctive": true,
        "command": false
      }
    ],
    "vague-phrases": [{ "phrase": "keep it tidy", "signal": "soft" }],
    "secret-shapes": [
      { "id": "acme-service-token", "kind": "Acme service token", "pattern": "\\bacme_live_[A-Za-z0-9]{32}\\b", "flags": "g", "prefix": 10 }
    ]
  }
}
```

The key is sparse: name only the tables you add to. Entries are **add-only**. A built-in entry
cannot be removed or changed; if one is wrong for your repository, suppress the finding with
`promptci-ignore` or turn the check off with [`checks`](#checks-config-key). An added entry
behaves like a built-in one (same check, same finding id shape, same severity), and a finding it
produces says so in its evidence, for example
`"keep it tidy" is from .promptci/config.json dataTables.vague-phrases`.

Six tables take entries. Every entry may also carry a `note` string, which is never read.

| Table | Check | Entry fields |
| --- | --- | --- |
| `deprecated-packages` | `dep-staleness-deprecated` | `name` (npm package name), `status` (completes "`<name>`, which …"; word it cautiously), `replacement` (completes "Consider … instead"), `distinctive` (`true` when a bare `` `name` `` code span should count as a mention; `false` for a name that is also an ordinary word), `command` (`true` when it is also a command-line tool, so `npx name` counts). |
| `old-version-patterns` | `stale` | `label` (what the finding calls the version range), `pattern`, `flags` (must include `g`). |
| `vague-phrases` | `vague` | `phrase` (lower case; a hyphenated phrase also matches without the hyphen), `signal` (`high` or `soft`; sets the finding's confidence to 0.80 or 0.75). |
| `secret-shapes` | `inline-secret` | `id`, `kind` (what the finding calls the credential), `pattern`, `flags` (must include `g`), optional `prefix` (characters of the fixed prefix: evidence shows the prefix and four more characters, and the made-up-value test reads what follows it; default 0), optional `minDistinct` (the fewest distinct characters a real value holds; default 12). |
| `destructive-commands` | `destructive-command` | `name` (the command as the finding names it), `pattern`, `flags` (must not include `g` or `y`). |
| `competing-technologies` | `competing-tech` | `termA`, `termB` (lower case; matched as whole words, case-insensitively), `dimension` (what the two compete over, as in "Possible `<dimension>` conflict"). |

A secret shape is data only: the built-in shapes that need code (a JWT whose payload is decoded, a
connection string whose password is tested) keep that code, and an added shape gets the default
treatment: a value that reads as made up (`example`, `xxxx`, too few distinct characters) is
skipped, and evidence shows the first characters and the length, never the whole value.

The other eleven tables do not take entries. Eight are lists that only remove findings
(placeholder names and passwords, generic file names, boilerplate headings, credential paths,
binary providers); a finding that is wrong for one repository is handled with `promptci-ignore` or
`checks`, and an entry in `placeholder-passwords` would hide a possible credential. Three are the
vocabulary of the tools themselves (CI service names, package-manager subcommands, Claude Code
tool names).

### Validation

The key is validated before anything is scanned, with the shape rules the built-in tables are
tested against. A mistake is an error naming the entry, and the command exits 1:

```text
.promptci/config.json: dataTables has an unknown table "vague-phrase" (did you mean "vague-phrases"?); the tables that take entries are: ...
.promptci/config.json: dataTables["deprecated-packages"][0]: missing command
.promptci/config.json: dataTables["vague-phrases"][0]: "best practices" is already a built-in entry (entries can be added, not changed)
```

An unknown table, a table that does not take entries, an unknown or missing field, a value of the
wrong type and a key that a built-in entry or an earlier added entry already uses are all errors.
One table takes at most 500 added entries.

[`config.schema.json`](#schemas-for-configjson-and-custom-rulesjson) describes the tables and the
fields of an entry, generated from the same shape rules, so an editor completes them. The scan
stays the authority for what a schema cannot state: the pattern rules below and the duplicate keys.

A `pattern` is a JavaScript regular expression source and `flags` is its flags, always given (use
`""` for none). In JSON a backslash is written twice: `"\\bacme\\b"`. A pattern is rejected when it:

- does not compile with its flags, or is longer than 1000 characters;
- lacks a flag the check needs or carries one it cannot use (see the table above);
- matches the empty string;
- repeats a group that itself holds an unbounded repeat, such as `(a+)+` or `(\w+\s?)*`. Such a
  pattern can take exponential time on some input. The test is syntactic and deliberately simple:
  it does not catch every slow pattern (two alternatives that match the same text, `(a|a)+`, pass),
  so prefer patterns with a fixed prefix and bounded repeats, as the built-in ones are.

The `scan`, `score`, `badge`, `fix`, `review-diff` and `doctor --checks` commands read the key.
The MCP server does not read `.promptci/config.json`. Library callers pass the same object as
`dataTables` to `scan` ([core-api.md](core-api.md#data-table-entries)); the entries belong to that
one scan.

## `vagueGuidanceSeverity` config key

`.promptci/config.json` may set `vagueGuidanceSeverity` (`info` | `warning`). By default every
vague-guidance finding is an `info` hint that does not count toward the health score: a phrase
list ("write clean code", "best practices", "user-friendly", …) cannot tell a platitude from a
"Best practices:" label over concrete bullets, and on ten real repositories none of its findings
was a real problem (#372). Set the key to `warning` to enforce the check: every vague-guidance
finding is then a `warning` that counts in the score and trips a `warning` gate. `info` is the
default, so a config that set it to quiet the check stays quiet. Each finding's confidence still
reflects its matched tier: 0.80 for high-signal platitudes, 0.75 for softer style, UX and
paradigm phrases.

## `actionPinning` config key

`.promptci/config.json` may set `actionPinning` (`true` | `false`, default `false`) to run the
action-pinning check: one `info` finding per GitHub Actions workflow or composite action that
references an action by a tag or branch rather than a full commit SHA. It is off by default
because it reads CI configuration, not the instruction files an agent loads. Its findings are
unscored either way, so turning it on does not change the health score. The `scan`, `score`,
`badge`, `fix` and `review-diff` commands read the key; `review-diff` is what the GitHub Action
runs, so a committed config turns the check on for the Action too. The MCP server does not read
`.promptci/config.json`, so it never runs this check. Library callers pass `actionPinning: true`
to `scan()`.

```json
{ "actionPinning": true }
```

## Cross-reference hints

A cross-reference check reads a mention in the instructions as a claim (a path, a command, a
version, a package or a tool) and compares it with something else: the repository's files, another
instruction, or a table of what is current. It is right only when the mention really is such a
claim, and not an example, a quotation or a note about another project. On the repositories the
precision benchmark holds out, the scored findings of these checks were right 13% of the time or
less, against 82% or more for the checks that measure the files themselves.

So every finding of a cross-reference check is a hint: it carries the `unscored` tag, costs no
health-score points, and is reported at `warning` or below. The
[detector catalog](detector-catalog.md) shows each of these checks as `hint (cross-reference)`.
They are the conflict, version-conflict and competing-technology checks, outdated content,
command validity, dead references (in instruction files and in skills; both are also
[opt-in](#checks-config-key), so a default scan does not run them at all), a skill script that may
not exist, the manifest checks (package manager, script, Node.js version, tooling), dependency
staleness, a "do not edit" header on a human-maintained instruction file (`do-not-edit`), prose
pointers, CI alignment, the config-mismatch checks (a stated indentation, quote style, semicolon
use, dev-server port, coverage gate or import alias that the repository's own config sets
differently), and
the framework-pack checks
that compare a stated version or setting with the project's own. This holds for every command
and for library callers.

`promptci scan` and `promptci review-diff` also set these hints aside. That includes the ones
that were hints before (conflicts, dead references, command validity, outdated content), and
findings that come from your own [`dataTables`](#datatables-config-key) entries for those checks.
`scan` gives their count in its summary and in the Markdown report and lists them in the JSON
report under `hiddenHints`; `review-diff` prints the count in its text output and does not
compare them. They are not in `issues`, the top fixes, SARIF, the GitHub annotations and job
summary, or the `--fail-on` gates. `--update-baseline` does record them, so listing them later
reports none as new. `promptci report <id>` finds a hidden hint by its id. To list them with the
other findings, pass `--cross-reference-hints` or set the config key:

```json
{ "crossReferenceHints": true }
```

A check given a severity in [`checks`](#checks-config-key) is never set aside: with
`"dead-ref": { "severity": "high" }` the dead references are listed, at `high`, and
`--fail-on high` fails on them. The `score`, `badge` and `fix` commands and the MCP server do
not set hints aside (a hint never changes the score, and `fix` needs the dead-reference hints
to repair links, so `fix` repairs a link only when `dead-ref` is asked for in `checks`). Library callers get every finding unless they pass
`hideCrossReferenceHints: true` to `scan()`.

Separately, and for every command, a finding that sits only in a reference document no agent
loads (a `README.md` or `CONTRIBUTING.md` that no instruction file imports with `@path`) is not
reported, since it says nothing about what an agent is told. Security findings are still reported
wherever they are, and so are the findings of your own custom rules. The note on a large
reference document stays, and a repository with no instruction file an agent loads keeps every
finding.

## `targetModel` config key

`.promptci/config.json` may set `targetModel` to scale the **context-bloat** thresholds to the
model that will actually carry the instructions each turn. A fixed character budget is a blunt
instrument — 30k characters is a large slice of a small context window but a rounding error in a
1M-token one — so the preset derives a total and per-file character budget from the model's
approximate context window.

- Recognised model ids: `claude-opus-5`, `claude-opus-4-8`, `claude-sonnet-5`, `claude-sonnet-4-6`,
  `claude-haiku-4-5`, `claude-fable-5`, `gpt-5`, `gpt-5-mini`, `gemini-2.5-pro`, `gemini-2.5-flash`.
  Short family aliases also work: `claude`, `claude-opus`, `claude-sonnet`, `claude-haiku`, `gpt`,
  `openai`, `copilot`, `gemini`.
- `--target-model <model>` on the command line **overrides** the config value.
- An explicit `--context-budget` / `--file-context-budget` (flag or config) **overrides the preset**
  for that budget — the preset only fills in the budgets you did not set yourself.
- Same preset in local scans and the GitHub Action: set `targetModel` in `.promptci/config.json`
  and both the `scan` and `review-diff` paths pick it up.
- An unknown model name is a hard, actionable error at scan time (it names the offending key and
  lists the valid ids) rather than a silent fallback.

The window numbers behind the presets are approximate and used only to scale the heuristic; a dated
staleness guard in the test suite fails when the table ages out, forcing a periodic refresh so it
cannot silently rot.

### What the always-loaded total counts

The total budget (`context-bloat-total`, `--context-budget`) is measured per agent: the largest
set of text one agent holds on every turn. Since #272 that set also includes text the scan does
not treat as instruction files:

- **Files an `@` import pulls in that discovery did not find**, such as `@docs/architecture.md` in
  a `CLAUDE.md`. They are read inside the repository, honouring the `exclude` list. They are
  counted but never scanned for findings, so a `promptci-ignore` annotation inside one is not
  read; put it in the scanned file that imports it. The chain is followed through a scanned file
  it reaches, so a `README.md` imported only by such a file has its own imports counted too.
- **Skill and command descriptions the agent lists** so it knows what it can invoke:
  - Claude Code lists `.claude/skills` and `.claude/commands`, each entry capped at 1,536
    characters. The whole Claude Code listing is capped at 8,000 characters, its documented
    budget when the model's context window is unknown (otherwise 1% of the window), past which
    it drops descriptions.
  - Gemini CLI lists `.gemini/skills` and `.agents/skills`, each description counted in full.
  - Codex lists `.agents/skills`. The whole Codex listing is capped at 8,000 characters, its
    default budget when the model's context window is unknown. Codex documents no cap per entry,
    so each description counts in full up to that budget.

  Only the frontmatter `description` counts, plus `when_to_use` for Claude Code. A value folded
  over indented continuation lines counts in full, up to a comment that ends it. Escapes in a
  quoted value (`\"`, `''`) count as one character. These count nothing, for all three agents:
  - a skill or command with `disable-model-invocation` set to `true`, `yes`, `on` or `1`, in any
    letter case;
  - one with no `description`;
  - one whose frontmatter does not parse: a block with no closing `---`, or a quoted value that
    never closes.

  A skill in a package's own directory (`packages/web/.claude/skills`) counts only for a session
  started inside that package, not for one started at the repository root.

**Your total can rise with no change to your instruction files.** A repository whose total sat
just under the warning or high threshold can now cross it.

- The finding's evidence names what the total includes besides the scanned files.
- Its advice lists an unscanned import among the largest files to trim.
- Its fingerprint is still computed from the scanned files alone, so a baselined warning keeps
  matching.
- A total that moves from warning to high is a new finding, as any escalation is.

### How the tokens are counted

The scan summary's "Instruction tokens per request" line, the report header and `report.json` give
each agent's total in tokens: characters ÷ 4, times a per-agent factor from a versioned table. Each
of them names the estimator and the factor version. The budgets above compare the plain
characters ÷ 4 estimate. See [Token estimates](token-estimates.md) for what the figure counts and
how accurate it is.

## Estimated cost and the `pricing` config key

The scan report has an **Estimated cost (API-equivalent)** section, with the same figures under
`estimatedCost` in `report.json`. It prices each agent's always-loaded instruction context, the
same token figures as the report header:

- **Per session, uncached:** the context's tokens at the model's input price.
- **Per session, cache read:** the same tokens read from the prompt cache. This assumes every load
  hits a warm cache. The load that first writes the cache costs the cache-write price instead; the
  report states that figure under the table, and `report.json` carries it as `cacheWrite`.
- **Addressable savings:** the flagged sections of the headline agent's context
  (`estimatedAddressableTokens`, in instruction tokens per request), priced the same two ways.
- **Per month:** only when `pricing.sessionsPerMonth` or `--sessions-per-month` is set. It is the
  per-session figure times the number of sessions.

It is the cost at per-token API prices. **Users on a flat-rate subscription pay no per-token cost.**
Every figure is an estimate: tokens are counted as characters ÷ 4 (the scan's usual estimate; see
[Token estimates](token-estimates.md) for its accuracy and the per-agent factors), and
each figure is rounded to 2 significant figures and shown with `~`. The section is informational.
It never fails a build, never changes the health score, and recommends no model. Prices are never
looked up over the network, so the same input and the same PromptCI version give the same figures.

### Which model each agent is priced at

The first match wins:

1. `--model <model>` on the command line.
2. `pricing.defaultModel` in `.promptci/config.json`.
3. `targetModel` (the [context-budget preset](#targetmodel-config-key)), when the price table or
   `pricing.models` prices it. If it is unpriced (`gemini-2.5-pro`, for example), the report says
   so and falls back to step 4.
4. The agent's default, one per vendor:

| Agent | Default model | Why |
| --- | --- | --- |
| Claude Code | `claude-sonnet-5-5` | A current Claude Sonnet. |
| Codex | `gpt-6.2-sol` | A current GPT model: the one the [Codex models page](https://learn.chatgpt.com/docs/models) selects in its configuration example. |
| Gemini CLI | `gemini-3.1-pro-preview` | A current Gemini Pro: the only Pro model on Google's pricing page. |

Other agents (Copilot, Cursor and the other multi-model tools) have no default. The report lists
them as not priced until `pricing.defaultModel` or `--model` names a model.

### The price table

PromptCI bundles a hand-maintained table of USD list prices per million tokens. Each entry holds an
input price, a cache-read price and a cache-write price. Each cites the vendor's official pricing
page and the date it was read, and the report prints that source next to every price it uses
("list price as of 2026-12-08"). The table lives in `packages/core/src/model-pricing.ts`, next to
the model budgets. Like them, it has a review-by date (`MODEL_PRICING_REVIEW_BY`), and a test fails
once that date passes, so the prices are re-read rather than left to drift. A model whose price
could not be confirmed on its vendor's page is left out rather than guessed.

Snapshot of 2026-12-08:

| Model | Input | Cache read | Cache write | Source |
| --- | --- | --- | --- | --- |
| `claude-fable-5-2` | $8 | $0.20 | $10 | [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing) |
| `claude-fable-5` | $10 | $1 | $12.50 | Anthropic pricing |
| `claude-opus-5-5` | $4 | $0.20 | $5 | Anthropic pricing |
| `claude-opus-5` | $5 | $0.50 | $6.25 | Anthropic pricing |
| `claude-opus-4-8` | $5 | $0.50 | $6.25 | Anthropic pricing |
| `claude-sonnet-5-5` | $2 | $0.10 | $2.50 | Anthropic pricing |
| `claude-sonnet-5` | $2 | $0.20 | $2.50 | Anthropic pricing |
| `claude-sonnet-4-6` | $3 | $0.30 | $3.75 | Anthropic pricing |
| `claude-haiku-5-5` | $0.10 | $0.01 | $0.125 | Anthropic pricing (prompts up to 100,000 tokens) |
| `claude-haiku-4-5` | $1 | $0.10 | $1.25 | Anthropic pricing |
| `gpt-6.2-astra` | $8 | $0.40 | $10 | [OpenAI pricing](https://developers.openai.com/api/docs/pricing) (up to 272K input tokens) |
| `gpt-6.2-sol` | $2 | $0.10 | $2.50 | OpenAI pricing (up to 272K input tokens) |
| `gpt-5` | $1.25 | $0.125 | $1.25 | OpenAI pricing; write: [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) |
| `gpt-5-mini` | $0.25 | $0.025 | $0.25 | OpenAI pricing; write: prompt caching |
| `gemini-3.1-pro-preview` | $2 | $0.20 | $2 | [Gemini pricing](https://aistudio.google.com/docs/pricing) (prompts up to 200k tokens); write: [caching](https://aistudio.google.com/docs/caching) |

Anthropic's cache write is the 5-minute cache, and OpenAI's GPT-6.x write is the 30-minute cache.
For GPT-5.5 and earlier, OpenAI's caching guide lists no additional cache-write charge. For Gemini
implicit caching, Google's guide lists no cache-write surcharge and no storage fee. Those writes
are therefore priced at the input price. That covers Gemini's implicit caching only: explicit
context caching also bills an hourly storage price per million cached tokens, which a per-load
figure leaves out.

Costs are shown with exactly 2 significant figures, keeping a trailing zero (`~$1.0`, `~$0.010`,
`~$25`).

### The `pricing` config key

Many teams pay discounted or committed-use rates. Set your own in `.promptci/config.json`. They
override the table for that model, live in the repository, and stay just as deterministic:

```json
{
  "pricing": {
    "currency": "USD",
    "defaultModel": "claude-sonnet-5-5",
    "models": {
      "claude-sonnet-5-5": { "inputPerMTok": 1.5, "cacheReadPerMTok": 0.08, "cacheWritePerMTok": 1.9 }
    },
    "sessionsPerMonth": 2000
  }
}
```

(Example rates only.)

- `currency`: optional. Only `"USD"` is accepted.
- `defaultModel`: prices every agent's context at this model. It must be a model in the table or in
  `pricing.models`.
- `models`: your rates in USD per million tokens, keyed by model id. `inputPerMTok` and
  `cacheReadPerMTok` are required, and `cacheWritePerMTok` is optional. A model listed here need
  not be in the table. The report labels these rates "your configured rates".
- `sessionsPerMonth`: a positive whole number. It adds the monthly figure.
- `--model <model>` and `--sessions-per-month <n>` override `defaultModel` and `sessionsPerMonth`
  for one run.
- An unknown key, a negative rate or an unpriced `defaultModel` is a hard error that names the
  file (`.promptci/config.json`) and the key.

## How `review-diff` compares two revisions

Both sides are real checkouts. `review-diff` creates a temporary `git worktree` for the base
commit — and, by default, for `HEAD` too — then scans each with the **same** project config
from `.promptci/config.json`. Symmetry is the whole point: a difference in the report has to
come from the code, not from the two sides being scanned differently.

Two consequences worth knowing:

- **It compares commits, not your working tree.** Uncommitted edits are invisible by default,
  so local scratch work is not reported as a regression your branch introduced. Pass
  `--working-tree` to include it.
- **The base commit must exist locally.** In CI that means fetching history —
  `actions/checkout` defaults to a depth-1 clone, where `origin/main` may not be present:

  ```yaml
  - uses: actions/checkout@v5
    with:
      fetch-depth: 0
  ```

The temporary worktrees are removed when the command exits, including on failure.

### References the change breaks

`review-diff` also asks what the change breaks in instruction files it may not touch (#397).
From `git diff --name-status -M` it takes the files the change deletes or renames, and from the
manifests it changes the package scripts, Makefile targets and justfile recipes it removes. It
then reads every instruction file, skill and rules file on the head side and reports:

- a reference to a deleted or renamed file: a Markdown link, an `@path` import or mention, a
  path in a code span or a layout list, or a file a skill bundles (`scripts/fill.py` in a SKILL.md), resolved the
  way the scan resolves it (from the file's own directory, then the repository root; a bare name in
  a code span by that name anywhere);
- a command that runs a removed script, target or recipe (`pnpm verify`, `npm run docs`,
  `make release`, `just bump`), unless a manifest on the head side still defines it.

Only references that resolved on the base side and do not on the head side are reported, so a
reference that was already broken is left to the scan. For a rename, the finding names the new path
and, when every occurrence in the file can be rewritten exactly, carries `fixEdits` that re-point
it. The JSON output lists them under `brokenReferences`.

A link, a live `@path` import (in a file whose tool loads imports, such as `CLAUDE.md`), a
skill's own bundled file and a command count as a regression under `--fail-on-regression`
(`"blocking": true`). A command in a shell fence counts too, since the fence is the instruction.
An `@path` mention elsewhere, a path in a code span or a layout list, and any reference in sample
text (a code fence, an indented block, an HTML comment) is listed for a person to read and does not
fail the run. A file the check could not read (a link, over the size cap, a manifest that is not
valid JSON) is listed as `incomplete` and does not fail the run either; if the check cannot run at
all, that is a blocking `incomplete` entry and the run fails. The same break can also appear among the new issues, as a new
dead-reference or command-validity finding from the scan.

Not read: `pyproject.toml` scripts, commands that pick another package or directory (`--filter`,
`-w`, `-C`, `yarn workspace`), `npm test`-style built-in forms, a Makefile with `include` or
computed targets, a justfile with `import` or `mod`, and `.gitignore` rules (only committed paths
resolve a reference).

`--fail-on-regression` and `--fail-on` are independent gates, and both are evaluated when both
are passed. The first asks "did this branch make things worse than the base?"; the second asks
"is anything on this branch at or above `<severity>`?" — a branch can be regression-free and
still fail the absolute threshold it inherited.

## GitHub Actions output

`scan` and `review-diff` take two flags for GitHub Actions (#468). Both are off unless you pass
them: running inside Actions does not turn them on, so a workflow that already calls the CLI
prints what it printed before. The [composite action](../action.yml) passes both by default; its
`annotations` and `job_summary` inputs turn each off.

- **`--github-annotations`** prints each finding as a workflow command, which GitHub shows on the
  file and line in the pull request:

  ```text
  ::warning file=CLAUDE.md,line=12,title=PromptCI%3A Broken file reference%3A setup.md::This instruction file references "docs/setup.md" which does not appear to exist. …
  ```

  `critical` and `high` become `error`, `warning` stays `warning`, and `info` becomes `notice`.
  (A broken file reference is an [opt-in](#checks-config-key)
  [cross-reference hint](#cross-reference-hints): this example is from a run with `dead-ref` given
  a severity in `checks`.)
  `scan` annotates every finding, or only the ones outside the baseline when `--baseline` is
  given. `review-diff` annotates the findings the change introduces and the references it
  breaks, never what the base already had.
- **`--github-summary`** appends Markdown to the file named by `GITHUB_STEP_SUMMARY`: the score
  (in `review-diff`, the base score, the head score and the difference), the findings in a
  table, and the top fixes. If the variable is not set the flag does nothing, and a file that
  cannot be written is a note on stderr, not a failure.

Things worth knowing:

- **The cap.** GitHub keeps about 10 annotations of each level for one step and drops the rest
  without saying so. PromptCI therefore prints at most 10 per level, highest severity first
  (then by file, line, title and id, so the choice is the same on every run), and says how many
  it left out, in the log and in the summary. The figure is not on GitHub's limits page; it
  comes from a GitHub community discussion, so it is a named constant
  (`ANNOTATIONS_PER_LEVEL_PER_STEP`) in `packages/cli/src/github-output.ts`.
- **Paths.** An annotation's `file` is relative to `GITHUB_WORKSPACE`, which is the repository
  root GitHub sees, not to `--path`: scanning `--path packages/api` annotates
  `packages/api/CLAUDE.md`. Outside Actions the scan path (for `review-diff`, the git root) is
  used. A finding about a file outside that root is annotated without a file.
- **`--json` and `--format`.** When stdout carries a report, the annotation lines go to stderr,
  so stdout still parses. Otherwise they go to stdout, after the usual output.
- **Nothing else changes.** The exit code, the stdout report and the files written are the same
  with and without the flags.
- **Untrusted text.** Finding titles, messages and file names come from the scanned repository.
  In annotation lines `%`, carriage returns and line breaks are escaped, and `:` and `,` as well
  in the file and title, so a finding cannot start a second workflow command. In the summary the
  same text is escaped or code-quoted, so it cannot add HTML, links or table cells.

## Baselines and the CI ratchet

`--baseline` / `--update-baseline` / `--fail-on-new` read and write
`.promptci/baseline.json`. The ratchet only holds if that file is **committed** — CI checks out
the repo and has nothing else to compare against.

`--fail-on-new` is meaningless on its own: without `--baseline` there is nothing to diff
against, so the flag is rejected rather than passing silently. Always pair them:
`promptci scan --baseline .promptci/baseline.json --fail-on-new warning`. If the baseline file
does not exist yet, it is treated as empty — every finding counts as new.

So ignore the generated reports without ignoring the baseline:

```gitignore
# PromptCI: ignore generated reports, keep the shared baseline and config
**/.promptci/*
!**/.promptci/baseline.json
!**/.promptci/config.json
```

`promptci init` and `promptci fix` both write exactly this. Two details matter: `.promptci/*`
rather than `.promptci/` (git does not descend into an ignored *directory*, so a trailing slash
leaves the negations unreachable), and the leading `**/` (a pattern containing a slash is
otherwise anchored to the repo root and misses nested packages).

A typical flow:

```bash
promptci scan --update-baseline    # accept today's findings as the starting point
git add .promptci/baseline.json && git commit -m "chore: add promptci baseline"
promptci scan --fail-on-new warning   # in CI: fail only on findings added since
```

### Unscored findings

Some findings are reported but do not count toward the health score. They carry the `unscored`
tag; `@promptci/core` exports `UNSCORED_TAG` and `isScored(issue)` for consumers that re-score or
filter findings, and `computeHealthScore` skips them. They still appear in the report, the JSON,
SARIF and the baseline, and rank after every scored finding in top fixes.

Two checks fire on nearly every repository, so they say little about any one: the
repository-level agent-practice finding (common practices no instruction file mentions) and the
per-workflow unpinned GitHub Actions finding (reported only with the opt-in `actionPinning`
config key). Both are `info`. Third-party unpinned actions are `info` like GitHub's own, so
`--fail-on warning` does not fail on them.

Four checks are not yet accurate enough to score (#395): dead references in instruction files,
files a skill references that do not exist, command validity, and outdated content ("Instruction
may reference outdated content"). On repositories they were not tuned on, they were right on 4%,
3%, 22% and 0% of their findings. The two dead-reference checks are also off by default: see
[opt-in checks](#checks-config-key). A check counts toward the score once it is about 80% right on
repositories it was not tuned on. Their findings stay at `warning` or below, so `--fail-on high`
does not fail on them; `--fail-on warning` and `--fail-on-new warning` still do.

Six more checks are hints because no finding of theirs was right on any labelled set (#607). They
are still reported, with the same ids, severities, fix edits and `autoApplySafe`; only the health
score no longer counts them:

| Check | What it reports |
|---|---|
| `within-section-dup` | One section restates the same point in several paragraphs |
| `destructive-command` | A destructive command is documented without a safeguard (before this, only the ones in command or prompt files were unscored) |
| `security-pack-unignored-dirs` | Build, output or coverage directories are not ignored. Its id and evidence lines are unchanged, because the hosted fix recipe reads them |
| `security-pack-inspect-reports-first` | An instruction that prioritizes generated reports over source docs |
| `nextjs-missing-app-router-guidance` | Next.js App Router in use with no guidance for it |
| `skill-supply-chain-remote-eval` | A skill may evaluate code fetched at run time |

The two security checks keep their severity: `--fail-on` and `--fail-on-new` read the severity of a
finding, not its score, so an unscored `skill-supply-chain-remote-eval` finding at `high` still
fails `--fail-on high`, as it did when it was scored. Only the health score changed. A check goes
back to scored once one of its findings is right on a labelled set.

Nine checks for Claude Code files are hints because no labelled repository has a finding of theirs
yet, so their precision is not measured. Each reports an entry that Claude Code may skip or ignore
without stopping:

| Check | What it reports |
|---|---|
| `ai-config-permission-malformed` | A permission rule in `.claude/settings.json` that is not `Tool` or `Tool(specifier)`, has parentheses on an `mcp__` name, or allows a tool-name `*` without a literal `mcp__<server>__` |
| `ai-config-permission-unknown-tool` | A permission rule for a tool the Claude Code tools reference does not list. A name with `_` or `*` is not judged |
| `ai-config-hook-unknown-event` | Hooks registered under a name that is not a hook event |
| `ai-config-hook-unknown-type` | A hook handler whose `type` is not command, http, mcp_tool, prompt or agent |
| `ai-config-hook-unknown-matcher` | A matcher on a tool event that names no Claude Code tool. A regular expression is not judged |
| `ai-config-claude-rule-dead-glob` | A `.claude/rules` file none of whose `paths` patterns match a file. Patterns for ignored files and build output are not judged |
| `ai-config-claude-rule-invalid-glob` | A `paths` pattern with a `[` that is never closed |
| `ai-config-claude-rule-unknown-field` | A rule scoped with `globs`, `path` or another field, and no `paths` |
| `ai-config-claude-rule-fm-error` | A rule whose frontmatter has a quote or bracket that is never closed, so its `paths` is dropped |

Checks that compare what the instructions say with the repository are hints too, and `scan` sets
them aside by default: see [Cross-reference hints](#cross-reference-hints).

One CI hint is unscored because it fires rarely and its precision is not yet measured (#472): "CI
tests may need ... which no instruction file mentions". It is one `info` finding per repository at
most, reported when a gating workflow job runs a test command an instruction file documents and
that job declares `services:`, a `container:` image that is not a language toolchain or base OS,
or a `docker compose up|run|start`, while no instruction file mentions the service or Docker.

One oversized file is scored once (#561). A single large file can be the whole reason for three
size findings: its own ("Instruction file is very large" or "may be too large"), "AGENTS.md chain
may exceed Codex's default size limit" and the total ("Total instruction context is very large" or
"may be too large"). When one file alone is the cause of two or three of them, the strongest one
is scored and the others are reported unscored, each with a sentence naming the finding that
carries the score. A file alone is the cause when both of these hold:

- **Codex chain limit:** it is the file the chain crosses the limit at, it is 32,768 bytes or
  more by itself, and every chain that crosses there would be under the limit without it.
- **Total:** it is in the context the total measures, it would reach the threshold the finding
  reports (warning or high) as the only thing loaded, and everything else the total counts
  (other files, imports outside the scan, skill and command descriptions) adds up to less than
  the warning threshold.

The strongest finding is the one that costs the most points (severity weight times confidence);
a tie goes to the per-file finding, then the total. The unscored ones keep their id, severity and
fingerprint, so baselines, `--fail-on` and `--fail-on-new` see them as before. When several files
together put the total or the chain over its limit, every finding is scored as before. The choice
is made on the detector's default severities, before `checks` overrides and inline
`promptci-ignore`, so suppressing the finding that carries the score does not move the score to
another one.

### Findings that suggest no change

Some `info` findings are reported for information and recommend no change: a practice the
[behaviour evals](behaviour-evals.md) found makes no measurable difference, a large reference
document no agent loads on its own, or an `@` import this scan could not read. They carry the
`no-change-needed` tag (exported as `NO_CHANGE_TAG`), never a `fixRecipe` or `fixEdits`, so a
consumer can read the tag instead of the recommendation's wording, for example to offer no fix.
The tag is always appended after any other tag.

### Reworded findings keep their fingerprint

When a release rewords a finding's title or evidence, the finding carries `fingerprintBasis`
(`{ title, evidence }`) holding the earlier wording, and the fingerprint hashes that instead of
the text shown. A baseline committed before the rewording therefore keeps matching the same,
unchanged finding, and `--fail-on-new` stays green. 0.4.18 sets it on the size findings, directive
conflicts, agent-practice gaps and per-agent "No behavioral guidance" findings it reworded. Size
evidence in the basis is written with `en-US` digit grouping, as 0.4.17 wrote it on an `en-US`
machine.

### Size findings keep their fingerprint when the size changes

A finding whose evidence states a measurement carries a `fingerprintKey` naming what it is about,
and its fingerprint hashes the category and that key, never the measured value (#492). A file that
grows or shrinks while it stays past the same threshold is the same finding, so a baselined size
finding stays baselined and `--fail-on-new` stays green. A finding that moves to another threshold
tier (a file past the warning threshold that passes the high one, a reference document an `@`
import starts loading) has another key and reads as new.

| Finding | Key |
|---|---|
| "Instruction file may be too large" / "is very large", "Reference document is large", "On-demand prompt file is large", the `.windsurfrules` size findings | the file and the tier (`reference`, `warning`, `high`) |
| "Total instruction context may be too large" / "is very large" | the tier |
| "Copilot instructions file is long", "README dominates scanned instruction context" | the file |
| "AGENTS.md chain may exceed Codex's default size limit" | the file the chain crosses the limit at |
| A custom rule of type `absentPattern` or `requiredSection` | the rule id |
| "Environment variables referenced but no comprehensive list documented" | one per repository |
| "Two subagents share near-identical system prompts" | the two agent files |
| "Unignored build, output, or coverage directories" | the directories named |

Releases up to 0.5.2 hashed the measurement. These findings also carry
`fingerprintKeySupersedesContent: true`, and a baseline entry or previous `report.json` holding
the fingerprint those releases wrote still matches the finding (`earlierFingerprints` in
`@promptci/core`), so upgrading shows nothing as new and needs no baseline refresh. That earlier
fingerprint depends on the measurement, as it always did: a baseline written by an earlier release
matches until the size next changes. Run `--update-baseline` once after upgrading to write the
stable fingerprints; from then on a size change needs no refresh. SARIF
`partialFingerprints["promptci/v1"]` for these findings changes once with the upgrade.

### Findings keep their fingerprint when their line moves

A finding whose evidence states a line number ("(line 7)", "AGENTS.md:14:", "found at lines: 3,
10") also carries a `fingerprintKey`, and its fingerprint hashes the category and that key, never
the line number (#504). The key names the check, the files and the text the finding matched, so an
edit above the finding that moves it down the file leaves it baselined. Changing the matched text
makes a new finding, and so does one more match where the finding lists its matches. This holds for
security findings too: hidden-text and prompt-injection findings on a moved line stay baselined,
and a reworded or added match reads as new.

| Finding | What the key is built from |
|---|---|
| "High proportion of negative instructions", "Critical instructions near the bottom of a long file" | the file (one per file; the lines shown are examples) |
| "Duplicate section heading in one file", "Overlapping section headings in one file" | the file, the heading text, and for a duplicate how many sections carry it |
| "Possible repetition within section" | the file, the section heading and the two paragraphs |
| Cross-tool disagreements with AGENTS.md (package manager, test runner, forbidden path) | what disagrees and the lines shown |
| Deprecated or missing packages, `ReactDOM.render`, `getInitialProps`, NgModule guidance | the package or API, the files, the lines shown |
| TypeScript strictness, module-system and import-extension mismatches | the files, the setting and the claims shown |
| Hidden Unicode, prompt-injection override and conceal-from-user text in instruction files | the rule, the file, the excerpts shown and the number of matches |
| A skill finding whose evidence says "fetched/decoded at line N", or an overlong continuation chain "at line N" | the rule, the files, the excerpts shown and the number of matches |
| "CI runs `<task>` but no instruction file appears to include it" | the task and the CI commands that run it |
| "Possible reference to missing script" | the file and the script name |
| "CI tests may need … which no instruction file mentions" | the documented commands and the CI services, containers and steps shown |
| "Command may not match CI" | the file, the tool, the command and the CI command |
| A custom rule of type `forbiddenPattern` | the rule id, the file and the matched text |
| "Project Codex config runs commands without approval or sandbox" | the config file and the two settings |
| Frontmatter parse errors (skills, subagents, Cursor rules, Copilot instruction files) | the file and the error without its line number |
| "… is missing YAML frontmatter" | the file |

When two findings of one check in one file match the same text (the same unparseable frontmatter
line twice, two sections with the same heading and the same repeated paragraphs), the second key
ends in `#2`, the third in `#3`, so they stay separate findings.

Releases up to 0.5.3 hashed the line number. As with size findings, these findings carry
`fingerprintKeySupersedesContent: true`, and a baseline entry or previous `report.json` holding the
fingerprint those releases wrote still matches, so upgrading shows nothing as new. That earlier
fingerprint depends on the line number: a baseline written by an earlier release matches until the
line next moves. Run `--update-baseline` once after upgrading to write the stable fingerprints.
SARIF `partialFingerprints["promptci/v1"]` for these findings changes once with the upgrade. Finding
ids are not part of the fingerprint and are unchanged; a few (duplicate headings, within-section
repetition) still hash a line number.

### Grouped findings and fingerprints

A finding is matched to the baseline by its fingerprint: category, title, file paths and
evidence, never the id or the line numbers in `locations`. Three grouped findings use a fixed identity instead,
because what they list changes as the repository improves: the agent-practice finding (one per
repository, listing the practices not found), the action-pin finding (one per workflow file,
listing its unpinned actions, when `actionPinning` is on) and the mirrored-instruction-files finding (one `warning` per group
of files that copy each other). They carry a `fingerprintKey`, and their fingerprint hashes only
the category and that key.

- Agent-practice and action-pin: pinning one action, adding one rule or adding an instruction
  file keeps them baselined, and so does a finding that grows (one more unpinned action): both
  are `info` and do not count toward the health score. A workflow that gets its first unpinned
  action is a new finding.
- Mirrored files: keyed on the group's canonical file, so editing a copied section, or a copy
  turning into an import, keeps the finding. It is advisory; its CLAUDE.md import edit is opt-in
  (see "Opt-in: a mirrored CLAUDE.md"). Copies that have drifted are reported with the sections
  that differ and must be reconciled by hand. The id hashes every member path, so a file joining
  or leaving the group changes the id; the fingerprint does not change.
- Exact per-section duplicates: keyed on the repeated text, so a copy being added or removed
  (for example by the mirror fix) keeps the finding. Upgrading from 0.4.0 shows each exact
  per-section duplicate as new once.

`review-diff --fail-on-regression`, the scan trend
(`trend.newIssueIds`, `trend.resolvedIssueIds` and their counts) and SARIF `partialFingerprints`
use the same fingerprint. `fingerprintKey` is an optional field on `PromptCiIssue` and is written
to `report.json` with the rest of the finding.

Upgrading from 0.3.0: a baseline (or previous `report.json`) written by 0.3.0 has these findings
under their old, per-practice and per-action form, so the first scan with the new version shows
the agent-practice and action-pin findings as new once, and the old ones as resolved. They are
`info`, so only `--fail-on-new info` trips on it; refresh the baseline with `--update-baseline`.

## SARIF

`promptci scan --format sarif` writes `.promptci/report.sarif` (override the path with
`--output`, which then names the SARIF path instead of the markdown one; the Markdown and JSON
reports then go beside it as `<file>.md` and `<file>.json`, see
[Where `scan` writes its reports](#where-scan-writes-its-reports)) and prints the same
SARIF 2.1.0 log to stdout. `--format json` is equivalent to `--json`.

Upload it with [`github/codeql-action/upload-sarif`](https://github.com/github/codeql-action)
to see findings in the repository's Security tab:

```yaml
permissions:
  contents: read
  security-events: write
  actions: read

jobs:
  promptci:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      # `--format sarif` needs @promptci/cli 0.3.0 or later.
      - run: npx --yes @promptci/cli@0.4.15 scan --format sarif
      - uses: github/codeql-action/upload-sarif@33d7b85da1a04171e211befe2c739303b9a4c066 # v4.39.3
        if: always()
        with:
          sarif_file: .promptci/report.sarif
```

The upload step runs `if: always()` so a scan that exits non-zero (e.g. `--fail-on high`) still
uploads the findings that caused the failure, instead of the Security tab silently going stale
on every red run.

`critical`/`high` findings map to SARIF `error`, `warning` stays `warning`, and `info` maps to
`note`. Findings silenced by an inline `promptci-ignore` annotation are still included, each
marked with a SARIF `suppressions` entry rather than dropped — GitHub's SARIF documentation does
not promise any particular handling of `suppressions`-bearing results, so treat this as "marked
suppressed in the SARIF," not a guarantee about how a given consumer displays it.

`ruleId` is the issue's `category` (`duplicate`, `conflict`, `context_bloat`, …) — the only
detector/category identifier present on every finding today. This is coarser than one rule per
detector: renaming or splitting a *category* later would change every result's `ruleId` and, in
a consumer that keys dismissals off it, could reopen alerts a user had already dismissed under
the old id. A finer, per-check rule id would need `PromptCiIssue` to carry an explicit, detector-
assigned rule id distinct from `category` — noted here as a possible follow-up, not done in this
change.

Each finding's `partialFingerprints["promptci/v1"]` is PromptCI's own stable identity key (the
same category+title+filePaths+evidence fingerprint `--baseline` already uses, or category plus
`fingerprintKey` for the grouped, size and line-numbered findings described under Baselines) — it is a hint for
GitHub's own cross-run matching, not the `primaryLocationLineHash` GitHub computes and uses
itself. Within a single run, multiple findings can legitimately share the same `promptci/v1`
value (the fingerprint excludes line numbers, so e.g. two instances of the same duplicate check
on different lines fingerprint identically); each gets a trailing `:N` occurrence suffix so
results that share a fingerprint still have distinct `partialFingerprints` within that run.

Locations are written relative to whatever directory `--path` scans — `uri: "AGENTS.md"` means
"AGENTS.md at the root of the scanned directory," not necessarily the repository root. Scanning
a subdirectory of a monorepo (`--path packages/foo`) therefore produces URIs relative to
`packages/foo`, which will not line up with the checked-out repository root in GitHub's Security
tab. Either run the scan from the repository root, or have the SARIF consumer account for the
offset (`upload-sarif` accepts a `checkout_uri`/`checkout_path` for this).

The GitHub Action ([action.yml](action.yml)) does not yet expose a `format` input for this —
run the CLI step above directly until it does.
