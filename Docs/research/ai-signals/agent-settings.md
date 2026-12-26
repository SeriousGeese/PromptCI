# AI signals: agent settings (#361)

Part of #358. This note covers candidate **S2**, a committed permission rule that blocks a build,
test or lint command the instructions require. It then covers the issue's other agent-settings
items: allow-list gaps, network against sandbox, undefined env vars, hooks, MCP, and model and
effort pins.

**Corpus.** The 26 train repos: the `audit` set (#358's ten repos) and the `heldout`, `fresh` and
`fresh2` sets, each read at the commit pinned in `benchmarks/precision/corpus/<set>/<name>.json`.
All four sets are train data (`benchmarks/precision/sets.json`). No holdout repo was opened.
Evidence is cited as `org/repo@sha12:path[:line]`.

**Prototype.** [`agent-settings/s2-scan.mjs`](agent-settings/s2-scan.mjs) runs S2 over the clones.
It is plain Node with no dependencies, works offline, and produces deterministic output: two runs
give byte-identical results. Its output is committed beside it as
[`agent-settings/s2-scan.out.json`](agent-settings/s2-scan.out.json). To reproduce it:

```sh
node Docs/research/ai-signals/agent-settings/s2-scan.mjs ~/.cache/promptci-bench > Docs/research/ai-signals/agent-settings/s2-scan.out.json
```

## Summary

| Item | Train result (26 repos) | Verdict |
|---|---|---|
| **S2**: a deny or ask rule matches a required build, test or lint command | **0 of 26.** No repo commits a deny or ask rule in any loaded repo-scope settings file. | Keep as a **scored candidate (documented-syntax matches only)**. It cannot be scored until a holdout yields about 16 labelled findings. Until then it ships as a hint. |
| S2a: an allow list exists but leaves a required command unlisted | 2 of 26 at root scope (n8n, tldraw). A third, langgraph, has the gap only in a nested `settings.local.json`. | **Hint** |
| Network against sandbox | 0 of 26 have a loaded repo-scope sandbox setting | **Dropped** |
| Expected but undefined env vars | 0 of 26 set `env` in agent settings | **Dropped** |
| Hooks: missing script | 0 missing across 8 hook commands in 5 repos | Extend `hooks-settings-detector.ts` to other harnesses' hook files. Hint. |
| Hooks: per-edit hook runs a repo-wide command | 1 of 26 (vercel/ai, mirrored in three harnesses) | **Hint** |
| MCP: unpinned or needs credentials | Unpinned launches: 1 of 26 (headscale), already reported by `mcp-unpinned.ts`. Credentials cannot be decided from the files. | No new check. Credentials **dropped**. |
| Model and effort pins | 0 of 26 in settings. Two repos pin a model in skill or agent frontmatter, and both use aliases. | **Dropped** |

## Sources: rule syntax and settings scopes

#360, which owns the settings-scope rows, has not landed. These rows were read from vendor pages
on **2026-12-11**. When #360 lands, its rows replace this table. Every matcher in `s2-scan.mjs`
follows the rows below. Its `matcherSelfCheck` block runs 18 examples taken from these pages, and
all 18 pass.

| Harness | Repo-scope file(s) | Rule syntax for shell commands | Precedence | Source (read 2026-12-11) |
|---|---|---|---|---|
| Claude Code | `.claude/settings.json`: shared, committed. `.claude/settings.local.json`: personal, normally gitignored. User `~/.claude/settings.json` and managed settings are **not in the repo, so unknown**. | `permissions.deny / ask / allow` entries of the form `Bash(spec)`. A spec with no `*` matches one exact command. A `*` matches any text, anywhere in the spec. A trailing ` *` also matches the bare command, and the space is part of the rule, so `Bash(ls *)` does not match `lsof`. A trailing `:*` is the same as ` *`. Compound commands split on `&&` `\|\|` `;` `\|` `\|&` `&` and newline. A deny or ask rule hits when *any* subcommand matches. An allow rule applies only when *every* subcommand matches. Deny and ask match past any leading `VAR=x`, while allow matches past only an undocumented "known-safe" list. The wrappers `timeout`, `time`, `nice`, `nohup`, `stdbuf`, `command`, `builtin` and `noglob` are stripped. The page says Bash rules are not a security boundary. | Deny, then ask, then allow. The first match wins, and specificity does not change the order. Lists merge across scopes. Scope precedence is managed, CLI, local, shared, user. | https://code.claude.com/docs/en/permissions, https://code.claude.com/docs/en/settings |
| Codex | `<repo>/.codex/config.toml` and `<repo>/.codex/rules/*.rules`, both loaded **only when the project is trusted**. `~/.codex/config.toml`, `~/.codex/rules/` and Team Config are **unknown**. | `prefix_rule(pattern=[...], decision="allow"\|"prompt"\|"forbidden")` in Starlark. The pattern is an exact prefix of the argv. An element may be a list of alternatives. `bash -lc` scripts are split only when they are a linear chain of plain words. A redirect, substitution, env assignment or glob means the whole `bash -lc` call is evaluated as one command. The page says rules are experimental. | When several rules match, the most restrictive applies: `forbidden`, then `prompt`, then `allow`. | https://developers.openai.com/codex/rules (now https://learn.chatgpt.com/docs/agent-configuration/rules), https://developers.openai.com/codex/config-reference, https://developers.openai.com/codex/agent-approvals-security |
| Gemini CLI | `.gemini/settings.json`, the workspace scope, which the system scope overrides. User `~/.gemini/settings.json` is **unknown**. The policy engine's workspace tier, `.gemini/policies/*.toml`, is **documented as disabled**: such files "will not have any effect". | `tools.exclude` (deprecated in favour of the policy engine) and `tools.core` take `run_shell_command(<prefix>)` entries. Matching is prefix matching: allowing `git` allows `git status`. Chains split on `&&`, `\|\|` and `;`, and if any part is disallowed the whole command is blocked. Whether a prefix must end on a word boundary is **not documented**. `tools.confirmationRequired` acts as ask. | `tools.exclude` is checked first and wins over `tools.core`. | https://geminicli.com/docs/reference/policy-engine/, https://geminicli.com/docs/reference/configuration/, and `docs/tools/shell.md` "Command restrictions" at google-gemini/gemini-cli@47337ee168e8 |
| Antigravity (agy) | **No documented repo-scope permission file.** The CLI's Global list is `~/.gemini/antigravity-cli/settings.json`. Its "Project" and "Shared" scopes are named, but no file path is given for either. | `command(prefix)` matches "by exact word or token prefix", and `command(regex:...)` is also available. Deny beats ask, which beats allow. | Deny, then ask, then allow | https://antigravity.google/docs/permissions/, https://antigravity.google/docs/cli/commands/permissions/ |
| Copilot | No repo-file command matcher was found. The coding agent's firewall lives in repository settings, not in files. In the corpus, no `.vscode/settings.json` sets `chat.tools.terminal.autoApprove`. | None in repo files | n/a | Not checked beyond the corpus grep |

**The S2 matcher therefore covers** Claude Code (`.claude/settings.json` deny and ask lists), Codex
(`.codex/rules/*.rules`, `forbidden` and `prompt`) and Gemini CLI (`tools.exclude` and
`tools.confirmationRequired`). Antigravity has no documented repo-scope matcher. Gemini's
workspace policy files have no effect, by the vendor's own statement. For both, S2 reports nothing.

**Unknown, never absent.** User, local, CLI-flag and managed settings are outside the repo. A
user-scope deny rule could block a command that the repo allows, and a user-scope allow rule
could pre-approve one. S2 claims only "the committed file blocks or gates this command". It never
claims that the command runs elsewhere.

## Findings per repo

The prototype's inventory comes from `s2-scan.out.json`. It looked for Claude Code, Codex,
Gemini and agy settings files, rules files and hooks files.

| Repo | Committed agent settings | deny / ask | allow | Notes |
|---|---|---|---|---|
| astral-sh/ruff (audit) | `.claude/settings.json` | 0 / 0 | 0 | One SessionStart hook, `astral-sh/ruff@45661135bba3:.claude/settings.json:20`. Its script exists. |
| google-gemini/gemini-cli (audit) | `.gemini/settings.json` | 0 / 0 | 0 | Only `experimental` and `general` keys. `.gemini/config.yaml` configures the Code Assist review bot, not agent permissions. |
| juanfont/headscale (audit) | `.mcp.json` only | n/a | n/a | Five MCP launches, all unpinned, for example `juanfont/headscale@86fed2d94b08:.mcp.json:6` (`@latest`). `mcp-unpinned.ts` already reports them. |
| biome, compose, elysia, graphify, sqlfluff, strix, svelte (audit) | none | | | `.agents/` holds skills only. graphify's `gemini-extension.json` declares an MCP server (`graphify-mcp`, a bare binary). |
| n8n-io/n8n (heldout) | `.claude/settings.json` | 0 / 0 | 12 | Allow-list gaps (S2a below). One PostToolUse `Skill` hook, `n8n-io/n8n@80410074f1b9:.claude/settings.json:25`. Its script exists. |
| pydantic/pydantic-ai (heldout) | `.claude/settings.json` | 0 / 0 | 21 | Broad `Bash(uv run:*)` and `Bash(make:*)`. The only gaps are env-prefixed commands, which are undetermined. CI agents are configured with `--allowedTools` in `.github/workflows/bots.yml:237` and `at-claude.yml:169`, which is out of scope (see below). |
| tldraw/tldraw (heldout) | `.claude/settings.json` | 0 / 0 | 7 | S2a gaps. A PreToolUse hook blocks every `yarn` command (`tldraw/tldraw@e51ff9807f92:.claude/settings.json:57`), and AGENTS.md says the same (`AGENTS.md:7`, "blocked for agents by a hook"). This is a **clean counter-example in the wild**: the blocking mechanism and the instructions agree. |
| astral-sh/uv (heldout) | `agents/codex/config.toml` | n/a | n/a | It uses Codex permission profiles (`default_permissions = ":read-only"` and per-task network domains). It is **not at a loaded path**: CI copies it into `CODEX_HOME` (`astral-sh/uv@d228b2288777:.github/workflows/fix-bug.yml:123`). |
| airflow, temporal (heldout) | none | | | `.claude/` holds skills only. |
| vercel/ai (fresh) | `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json` | 0 / 0 | 0 | All three run `pnpm fix` (`ultracite fix`, repo-wide) after every edit: `vercel/ai@2bb952675fb7:.claude/settings.json:7`, `.codex/hooks.json:7`, `.cursor/hooks.json:5`. |
| langchain-ai/langgraph (fresh) | `libs/prebuilt/.claude/settings.local.json` | 0 / 0 (empty lists) | 13 | A committed **personal** file in a subdirectory. One allow rule is a user's absolute path (`Read(//Users/…)`). Claude Code reads the local file at the repository root, so this nested copy probably never loads. |
| anthropic-sdk-python, deno, zed (fresh) | none | | | |
| cline/cline (fresh2) | `.claude/settings.json`, `.codex/environments/environment.toml` | 0 / 0 | 0 | SessionStart hook (`cline/cline@271201e0432e:.claude/settings.json:8`). The script exists. `environment.toml` is Codex app actions, not permissions. |
| browser-use, continue, fastmcp, sentry-python (fresh2) | none | | | fastmcp and browser-use configure CI agents in workflows: `jlowin/fastmcp@fc89ea326a32:.github/workflows/marvin-test-failure.yml:72` (`--disallowedTools 'Read(//proc/**)' …`) and `browser-use/browser-use@8e6a1c11b8f8:.github/workflows/claude.yml:90` (`allowed_tools`). |

**Out of scope: CI agent tool lists.** Four repos pass `--allowedTools`, `allowed_tools` or
`--disallowedTools` to an agent in a GitHub workflow (pydantic-ai, temporal, fastmcp,
browser-use), and uv's Codex profiles are copied into `CODEX_HOME` for CI. Those agents run the workflow's own prompt, not the repo's instruction
files, so S2's premise does not apply. The only deny rules in the corpus are fastmcp's `Read(...)`
rules for `/proc`, `/dev` and `/sys`, and none of them touches a shell command.

## S2: a committed deny or ask rule blocks a required build, test or lint command

**Trigger.** All of the following hold:

1. A repo-scope settings file at a path the harness loads, from the Sources table, has a rule in
   a blocking list: Claude Code `permissions.deny` or `permissions.ask`, a Codex `.codex/rules`
   `prefix_rule` with `decision = "forbidden"` or `"prompt"`, or Gemini `tools.exclude` or
   `tools.confirmationRequired`.
2. An instruction file **that the same harness loads** names a build, test, lint, format or
   typecheck command literally, in a shell fence or a code span, with no placeholder. The loaded
   files come from the loader table: Claude loads CLAUDE.md and its `@` imports, and loads
   AGENTS.md only when no CLAUDE.md is above it. Codex loads AGENTS.md. Gemini loads GEMINI.md,
   plus AGENTS.md when `context.fileName` lists it.
3. The rule matches the command **under that harness's documented matcher**, after the
   documented normalisation: compound splitting, wrapper stripping, and env stripping for deny
   and ask.

The finding is `warning` and `correctness`. Example wording: "The shared Claude Code settings deny
`Bash(pnpm test *)`, which matches `pnpm test`, the command CLAUDE.md:12 tells the agent to run.
The agent may be blocked from verifying its work."

**Scored or hint.** S2 is scored **only for documented-syntax matches on literal commands**, with
condition 3 decided without a guess. Everything below is a hint:

- the command is in prose, or has a placeholder (`<file>`, `...`, `$VAR`);
- the match needs an undocumented rule: Gemini's word boundary (string-prefix `rm` against
  `rmdir`), Claude's "known-safe" env list, redirects, or a Codex chain that does not split;
- the settings file is nested (it applies only to sessions started in that directory), is a
  committed `settings.local.json`, or sits at a path that is not loaded;
- the instruction file is not loaded by that harness. A skill under `.agents/` does not reach a
  Claude rule.
- the command reaches the blocked tool only indirectly, for example a `make test` that runs a
  denied `cargo`. The vendor pages say rules do not follow other invocation forms, so this is not
  a match at all.

The prototype records `match: exact` (no wildcard) separately from `match: wildcard` (documented
`*`, `:*` or prefix). This is so #367 can narrow "exact" to no-wildcard rules if the lead prefers.
I read "exact matches only" (#361) as "matches under the documented syntax, with no fuzzy step",
which includes wildcard matches.

**Clean counter-examples.**

- In the wild: tldraw blocks `yarn` with a PreToolUse hook, and its AGENTS.md:7 tells agents to use
  `pnpm` and says that yarn is blocked. No instruction names a `yarn` build, test or lint command.
- Constructed: `deny: ["Bash(npm *)"]` in a pnpm repo whose instructions say "use `pnpm test`, never
  `npm test`". The negated `npm test` is cautionary, so it must stay clean. This reuses the
  cautionary-context logic in `command-context.ts` that `command-validity.ts` already applies.
- Constructed: `deny: ["Bash(rm *)", "Bash(git push *)"]` with instructions that run `pnpm test`.
  Nothing matches, so the result is clean.

**Expected false-positive sources.**

1. Intentional blocks: a deny or ask on a command the instructions name *in order to forbid it*.
   This is handled by cautionary-context filtering. When the filter misses, this is the main FP
   source.
2. An `ask` rule on a command the team *wants* confirmed, such as `pnpm test:e2e` that spends
   money or needs services. In that case the ask is a deliberate gate. S2 on an `ask` rule should
   say "prompts for approval", not "blocks".
3. Commands in a section for humans (CONTRIBUTING-style prose in AGENTS.md) or for CI only.
4. Prefix ambiguity in Gemini, which is handled by routing it to the hint tier.
5. Stale rules from a template the team copied without reading. These are true positives, but
   maintainers may label them "won't fix".

**Fixture plan** (per AGENTS.md):

- `examples/fixture-permission-blocks-command/` should trigger:
  - `.claude/settings.json` with `deny: ["Bash(pnpm test *)"]`, `ask: ["Bash(pnpm lint)"]`;
  - `CLAUDE.md` with a shell fence `pnpm test` and a code span `` `pnpm lint` ``;
  - `.codex/rules/default.rules` with `prefix_rule(pattern=["cargo","test"], decision="forbidden")`
    and `AGENTS.md` naming `cargo test --workspace`;
  - `.gemini/settings.json` with `tools.exclude: ["run_shell_command(make test)"]` and `GEMINI.md`
    naming `make test`.

  This gives one finding per harness, four in total, each citing the rule line and the command
  line.
- `examples/fixture-permission-blocks-command-clean/` must stay clean:
  - the same rules, but the instruction says "never run `npm test`" under a `deny: Bash(npm *)`;
  - a deny of `Bash(ls*)`-style rules that do not match;
  - `Bash(pnpm test:*)` in **allow** only, which S2 ignores;
  - `.gemini/policies/deny.toml` with a deny rule, which must not count because the workspace tier
    is disabled;
  - a nested `pkg/.claude/settings.json` deny, which belongs to the hint tier and not the scored
    one;
  - an AGENTS.md command when a CLAUDE.md exists and does not import it, which is not loaded by
    Claude.
- Unit tests: the 18 vendor examples in `s2-scan.mjs` `selfCheck()` become matcher tests, one per
  documented example, each citing the page.

**Module it extends.** `packages/core/src/agent-permissions.ts`. It already reads
`.claude/settings.json` and `.codex/config.toml` and owns the Claude rule parser
(`allowsEveryShellCommand`). S2 adds:

- a `claudeRuleMatches(rule, command, list)` next to it;
- a reader for `.codex/rules/*.rules` and for `.gemini/settings.json` `tools.*`;
- command extraction from `analyzeCommands()` in `command-validity.ts`, so extraction is not
  duplicated.

Per-file loading comes from `load-model.ts`. No new detector module is needed. S2 does not overlap
#435, #437 or #438, which are about command and script validity, not settings.

**Precision plan.**

- *Train prevalence:* 0 of 26 repos have a loaded repo-scope deny or ask rule. 3 of 26 have any
  root-scope permission rules, all of them allow rules. The rule-of-three upper bound for deny or
  ask presence is about 3/26 ≈ 12% of repos. The rate of collision with a build, test or lint
  command is lower again.
- *Holdout sets:* **fresh3**, 6 repos, gives an expected n of 6 × ≤0.12 ≈ **0 to 1** finding.
  **fresh4** (#449), 15 to 20 repos, can be enriched by surface presence for "committed agent
  settings with permission rules". Even so, the train ratio of deny or ask among rule-bearing
  repos is 0 of 4, so the expected n is still **0 to 3**. That is far short of the ~16 labelled
  findings a scored check needs (16/16 gives a Wilson 95% lower bound of 0.806). Six of six gives
  only 0.61.
- *Reporting:* each holdout set's labelled S2 findings are reported as the point estimate k/n
  plus the Wilson 95% lower bound, split by tier (`exact`, `wildcard`) and by harness. Labels come
  from someone who has not worked on S2 (#449's rule).
- *Consequence:* S2 **ships as an unscored hint** until a holdout supplies about 16 S2 findings.
  The recommendation for #449 is to make "a committed deny, ask or forbidden rule" its own
  selection criterion, chosen by the presence of that surface and never by scanner output. If
  fresh4 still yields fewer than 16, S2 stays a hint, and #367 should record it as "rare, high
  precision expected, unmeasured" rather than promote it.
- *Prevalence elsewhere:* the corpus suggests that teams commit allow lists for convenience (3 of
  26) and keep deny lists personal. Deny lists that do appear in public examples target
  destructive commands (`rm -rf`, `git push --force`, `curl`), which rarely collide with
  build, test or lint commands. S2 is therefore expected to be **rare but nearly always actionable
  when it fires**.

## S2a (hint): an allow list leaves a required command unlisted

An allow-only file does not block anything. In `default` mode an unlisted command prompts, which
costs a turn. Under `dontAsk` it is auto-denied, and #361 lists "would trigger an approval" as in
scope. Results in Claude-loaded instruction files (`approvalGapsInFilesClaudeLoads: 15`):

- **n8n** has 10 determined gaps. The allow rules include `Bash(pnpm test:*)`
  (`n8n-io/n8n@80410074f1b9:.claude/settings.json:10`) and `Bash(pnpm lint:*)` (`:9`). Under the
  documented syntax, `:*` means ` *`, so `pnpm test:*` matches `pnpm test` and `pnpm test foo`,
  but **not** `pnpm test:unit`. The instructions name `pnpm test:unit`
  (`packages/quality/testing/playwright/AGENTS.md:36`), `pnpm test:local:instance-ai`
  (`packages/@n8n/instance-ai/CLAUDE.md:38`) and `pnpm agent:test`, `agent:lint` and
  `agent:typecheck` (`AGENTS.md:75`, `AGENTS.md:79`). The colon-suffix pattern looks written to
  cover npm `script:variant` names, which the documented syntax does not do. This is the most
  interesting pattern the corpus shows.
- **tldraw** has 3 gaps: `pnpm build` (`tldraw/tldraw@e51ff9807f92:AGENTS.md:67`),
  `pnpm exec vitest` (`:77`) and `pnpm format` (`:86`). Its allow list has test, lint and
  typecheck, but not build or format.
- **langgraph** has 2 gaps (`make format`, `make lint` at
  `langchain-ai/langgraph@2415150f2b93:AGENTS.md:7`). They come from a nested
  `settings.local.json`, so they are hint-only on two counts.
- **pydantic-ai** has only undetermined gaps: env-prefixed commands such as
  `PYRIGHT_PYTHON_IGNORE_WARNINGS=1 uv run --no-sync pyright …` (`src/pydantic_ai_pax/AGENTS.md:581`)
  depend on Claude's undocumented "known-safe" variable list.

**Verdict: hint.** A gap only means "may prompt". User or local allow rules (unknown) may already
cover the command, and many teams leave commands out on purpose. The narrow sub-check "a `:*` rule
directly after a script name, where the instructions name `script:variant`" is deterministic, and
it fired in 1 of 26 repos.

- *Precision plan:* label every S2a finding in fresh3 and fresh4. Report k/n with a Wilson lower
  bound per sub-check (plain gap, colon-suffix).
- *Expected n:* train has 2 root repos with determined gaps, 2 of 26 ≈ 8%. That gives about 0.5
  repos in fresh3 and 1 to 2 in fresh4, plus more if fresh4 enriches for permission rules. These
  are repo-level checks, so they stay hints per #358.
- *Extends:* `agent-permissions.ts`.
- *Fixtures:* the same pair as S2, with an allow list missing `pnpm build`, and a clean case where
  `Bash(pnpm build)` is present.

## Other items

### Network against sandbox: dropped

Codex `workspace-write` keeps the network off unless `[sandbox_workspace_write] network_access =
true`. Only one vendor page states that default, and the config reference gives none. Claude Code
has a `sandbox` settings block. **0 of 26** repos commit a loaded sandbox or network setting.
uv's Codex profiles do set per-task network domains, but they are CI-only and not at a loaded path.

Dropped because the outcome cannot be decided from repo files. Whether `uv sync`, `npm install` or
`go mod download` needs the network depends on the local cache. User, CLI and managed scopes
(unknown) override the project file, and the default network state is not consistently
documented. Revisit if fresh4 or #359 finds repos that commit `sandbox_mode = "workspace-write"`
together with instructions that install dependencies.

### Expected but undefined env vars: dropped

No settings file in the corpus sets `env` (`envKeys` is empty everywhere). Env vars that
instructions mention can come from the user's shell, an untracked `.env`, direnv or CI secrets.
None of these is visible in the repo, so "undefined" would be a guess. Dropped per #361's own
acceptance.

### Hooks

- **Missing script.** `hooks-settings-detector.ts` already checks this for Claude Code. Corpus:
  8 hook commands in 5 repos: 6 in Claude settings (ruff, n8n, tldraw ×2, vercel/ai, cline) and
  2 in vercel/ai's Codex and Cursor hook files. **0 missing scripts**. Extension: read the hooks files of other
  harnesses (`.codex/hooks.json`, `.cursor/hooks.json`, agy `<workspace>/.agents/hooks.json` per
  https://antigravity.google/docs/settings/, and `.gemini/settings.json` `hooks`) through the
  same `extractScriptRefs`. Which files each harness loads must come from #360's rows, and agy's
  hooks path is the only one confirmed here. Hint, same severity as today. Precision plan: count
  holdout hook files, then label every finding. With an expected n of about 0, report it as
  unmeasured until n ≥ 16.
- **Per-edit hook runs a repo-wide command.** vercel/ai runs `pnpm fix` (`ultracite fix`, over the
  whole repo) after every Write or Edit, in three harnesses (`vercel/ai@2bb952675fb7:.claude/settings.json:7`,
  `.codex/hooks.json:7`, `.cursor/hooks.json:5`). It is deterministic as structure: a per-edit
  event (PostToolUse with an Edit or Write matcher, or Cursor's `afterFileEdit`) whose command
  takes no file argument and does not read the hook's stdin payload. Whether it is *slow* cannot
  be known without running it. **Hint.** 1 of 26 in train, so the expected n is about 0 in fresh3
  and 0 to 1 in fresh4. Report k/n with a Wilson lower bound and keep it a hint, since it is a
  repo-level check. Extends `hooks-settings-detector.ts`. Fixtures: a PostToolUse `Write|Edit`
  hook running `pnpm lint` triggers it. A hook running `prettier --write "$FILE"`, or one reading
  stdin, stays clean.
- **A hook that blocks a required command.** tldraw's PreToolUse hook is arbitrary shell
  (`grep -Eq` on the command), and evaluating it would mean interpreting a script. Dropped. The
  one corpus instance agrees with its instructions.

### MCP

- **Unpinned:** `mcp-unpinned.ts` already covers it. headscale's five launches are the only
  instance (`juanfont/headscale@86fed2d94b08:.mcp.json:6`, `:12`, `:18`, …). There is no new
  check. Once #360 confirms agy's `<workspace>/.agents/mcp_config.json`, it can be added to
  `MCP_CONFIG_FILES`. The corpus has 0 of these files.
- **Needs credentials:** dropped. A config does not say whether a server needs a credential. An
  `env: {}` can be filled from the user's environment, and HTTP servers (tldraw's plugin
  `mcp.json`) can authenticate through OAuth at `/mcp`. Flagging it would be a guess.

### Model and effort pins: dropped

There are 0 `model` or `effortLevel` keys in any settings file, and 0 `model` or
`model_reasoning_effort` keys in loaded Codex config. Frontmatter pins exist as aliases only:
`model: sonnet` (`pydantic/pydantic-ai@baef6a404b5c:.agents/skills/docs-parity-reviewer/SKILL.md:5`)
and `model: inherit` (n8n plugin agents). An alias never goes stale, and the only defect form, a
full model ID that has been retired, would need a model-lifecycle table that PromptCI does not
have. There is no train instance. Revisit if a holdout shows full model IDs in committed
settings.

## Limits of the prototype

- Command extraction is simpler than `command-validity.ts`. It has no cautionary-context filter,
  no `cd` tracking, and no prose commands. The real S2 should reuse `analyzeCommands()`.
- The build, test and lint classification uses a keyword list (`VERIFY_WORDS`). Values that
  follow a `--long` flag are ignored, so `uv sync --group lint` is not counted.
- The Claude allow matcher returns "undetermined" for env prefixes and redirects, rather than
  guessing.
- Codex `.rules` parsing handles literal strings and one level of alternatives only. The corpus
  has no `.rules` files, so it was exercised only by the self-check.
