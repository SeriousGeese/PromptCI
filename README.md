# PromptCI

> Instruction health for AI coding workflows.

[![CI](https://github.com/SeriousGeese/PromptCI/actions/workflows/ci.yml/badge.svg)](https://github.com/SeriousGeese/PromptCI/actions/workflows/ci.yml)
[![instruction health](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FSeriousGeese%2FPromptCI%2Fmain%2F.promptci%2Fhealth-badge.json)](.github/workflows/ci.yml)

PromptCI runs its own scanner against this repo in CI (see [.github/workflows/ci.yml](.github/workflows/ci.yml));
the health badge above reports the score from the committed baseline.

<!-- promptci-ignore-start: structure
     reason: This intro names CLAUDE.md, AGENTS.md, GEMINI.md, SOUL.md and friends as the
     file types PromptCI scans. They are product terminology here, not references to files in
     this repository. -->
PromptCI scans AI coding instruction files (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, Copilot
instructions, `GEMINI.md`, Cline's `.clinerules`, Windsurf, Kiro, Roo Code, Amazon Q and Junie
rule files, agent persona files such as `SOUL.md`, README-style context, and more) and produces actionable health reports so you can catch
instruction rot before it costs you.

The scanner is **deterministic and rule-based** — no LLM calls, identical output for identical
input. It runs entirely on your machine; your files never leave it. The only network request
the package ever makes is a once-a-day, best-effort npm version check (see
[Network access](#network-access) for how to disable it).

## Why PromptCI

AI coding workflows accumulate rot:

- `CLAUDE.md` grows endlessly
- `AGENTS.md` and Copilot instructions repeat each other
- Old project decisions linger after the codebase moved on
- Nobody knows which guidance is helping, hurting, ignored, or stale
<!-- promptci-ignore-end -->

PromptCI treats instruction files like maintainable engineering artifacts. **It fails the pull
request that makes your instruction files worse.**

- **A CI ratchet, not just a score.** Commit a baseline and gate on new findings
  (`--fail-on-new`), or compare each PR with its base branch
  (`review-diff --fail-on-regression`, the GitHub Action's default). Existing debt doesn't block
  you, and new debt doesn't get in.
- **Checked against the repository, not just the prose.** Instructions are compared with
  `package.json` and `pyproject.toml`, your GitHub Actions workflows, the files they mention, and
  the MCP servers, hooks, skills and subagents you actually have configured.
- **Your own rules in the same pass.** `.promptci/custom-rules.json` adds repo-specific checks
  without code, and they join the baseline like built-in ones.
- **Budgets sized to your model.** Set `targetModel` and token budgets follow that model's context
  window.
- **Deterministic and offline.** No LLM calls, and your files never leave your machine. `promptci
  fix` applies only deterministic recipes and refuses to write outside the repository.

Other linters cover this ground too, and some are ahead on the number of checks and the places they
run. See [How PromptCI compares](Docs/comparison.md) for a dated, sourced comparison.

## Quickstart

Requires Node.js 22.12+.

For a 10-second read on your repo, run the CLI with no arguments (same as `promptci score`).
It needs no account, makes no network calls, and writes no files:

```bash
npx @promptci/cli
```

```text
PromptCI instruction health: 80/100 (Fair)

Top 3 findings (of 9):
  1. [warning] CI runs `lint` but no instruction file appears to include it (.github/workflows/ci.yml:24)
     Fix: Consider adding `lint` to the verification loop in the relevant instruction file (e.g., AGENTS.md or CLAUDE.md) so agents run the same checks as CI.
  2. [warning] No "read before edit" instruction (AGENTS.md)
     Fix: Add a rule such as: "Always read a file fully before editing it."
  3. [warning] No "ask when unsure" instruction (AGENTS.md)
     Fix: Add a rule such as: "If you are uncertain about the correct approach, say so and ask before proceeding rather than guessing."
```

It always exits 0 after printing a score (it is a glance, not a gate); a bad `--path` or
unreadable `.promptci/config.json` exits 1. It uses the same config and score as `scan`, and
skips even the once-a-day version check. To get the full Markdown/JSON report, history, or a CI
gate, use `scan`:

```bash
npx @promptci/cli scan
```

The scan writes two files and prints a summary with a health score and top fixes:

- `.promptci/latest.md` — human-readable Markdown report
- `.promptci/report.json` — machine-readable JSON, described by a published
  [JSON Schema](Docs/report-schema.md)

The health score measures the hygiene of the instruction files (possible conflicts, duplicates,
size, broken configuration), not how well agents follow them. A shorter file has fewer findings,
so on its own the score can rise when rules are deleted. Give the scan a base and every rule the
edit lost is a finding that lowers the score:

```bash
npx @promptci/cli scan --base origin/main
```

See [what the health score measures](Docs/cli-reference.md#what-the-health-score-measures).

Ignore the generated reports but keep `.promptci/baseline.json`, `.promptci/config.json`, and
`.promptci/custom-rules.json` committed — the CI ratchet (`--baseline` / `--fail-on-new`) reads
the baseline from the checkout, and custom rules must be committed so a local scan and the
GitHub Action see the same checks. `promptci init` writes this for you:

```gitignore
**/.promptci/*
!**/.promptci/baseline.json
!**/.promptci/config.json
!**/.promptci/custom-rules.json
```

Both details matter: `.promptci/*` rather than `.promptci/`, because git does not descend into
an ignored directory and the `!` lines would never take effect; and the leading `**/`, because a
pattern containing a slash is otherwise anchored to the repo root and would miss nested packages.

Common commands:

```bash
npx @promptci/cli score --path /path/to/repo   # quick score + top 3 findings, writes nothing
npx @promptci/cli scan --path /path/to/repo    # scan a specific repo
npx @promptci/cli init                         # create .promptci/config.json
npx @promptci/cli fix                          # apply deterministic fix recipes
npx @promptci/cli doctor                       # diagnose setup problems
npx @promptci/cli badge                        # write a Shields.io JSON for a README score badge
```

See [Docs/cli-reference.md](Docs/cli-reference.md) for the full command reference and
[Docs/troubleshooting.md](Docs/troubleshooting.md) for common problems.

## What each check means

The [check reference](https://promptci.seriousgeese.dev/docs/checks) covers every kind of finding:
what triggers it, why it may matter, and whether a mechanical fix exists.

To get a check run and small fix pull requests without setting up CI, install the GitHub App from
[promptci.seriousgeese.dev](https://promptci.seriousgeese.dev).

## CI integration

Fail pull requests that make instruction files worse:

```yaml
- uses: actions/checkout@v5
  with:
    fetch-depth: 0        # review-diff compares against origin/<base_branch>
- uses: SeriousGeese/PromptCI@main
  with:
    fail_on_regression: 'true'
    base_branch: 'main'
    fail_on: 'high'       # also gate on absolute severity, not just regressions
```

The checkout step is required. `actions/checkout` defaults to `fetch-depth: 1` and fetches
only the PR head, so `origin/main` is not in the checkout and the comparison has nothing to
diff against. The action fetches the base ref itself as a fallback, but `fetch-depth: 0` is
the reliable form.

The fallback fetch assumes the remote is named **`origin`** (the name `actions/checkout`
always uses) and works with a depth-1 checkout — it pulls only the base branch tip, which is
all `review-diff` compares against. If you check out with a differently named remote, fetch
`origin/<base_branch>` yourself before the step, or use `fetch-depth: 0`.

`fail_on` and `fail_on_regression` are independent gates and both apply: a branch that
introduces no regression can still sit above the severity threshold. The action installs a
pinned CLI version; override it with the `cli_version` input (`'latest'` to always take the
newest release).

## Pre-commit

Catch a regression before the commit instead of on the pull request. With the
[pre-commit](https://pre-commit.com) framework, add this under `repos:` in your pre-commit
config:

```yaml
  - repo: https://github.com/SeriousGeese/PromptCI
    rev: v0.6.0
    hooks:
      - id: promptci
```

The hook runs `promptci review-diff --working-tree --fail-on-regression`, and only when a commit
touches instruction files, agent config or manifests. For Husky, Lefthook or a plain git hook,
`npx @promptci/cli init --pre-commit` detects which one you use and prints the snippet to add
(it writes nothing). All four are in
[Docs/cli-reference.md](Docs/cli-reference.md#pre-commit-hooks).

Or run the CLI directly:

```bash
npx @promptci/cli review-diff --base origin/main --fail-on-regression --fail-on high
```

### Check that an edit kept your rules

When an agent, or you, rewrites the instruction files, `promptci diff` says which rules and
commands the edit lost, weakened, moved out of the always-loaded files, or reworded, for each
agent:

```bash
npx @promptci/cli diff --base origin/main --fail-on lost
```

It exits 1 when a rule that an agent could reach is gone for that agent, so it can gate CI or an
agent's edit loop. `promptci scan --base origin/main` makes the same comparison and counts
each lost rule against the health score. See the [CLI reference](Docs/cli-reference.md#diff-which-rules-an-edit-lost-moved-or-weakened).

### What a failing pull request looks like

Each finding the pull request introduces is marked on its file and line. In the log:

```text
::warning file=CLAUDE.md,line=14,title=PromptCI%3A Broken file reference%3A setup.md::This instruction file references "docs/setup.md" which does not appear to exist. …
```

The run's summary page gets this Markdown:

```markdown
## PromptCI branch review

**Health score: 96 → 94 (-2)** compared to `origin/main`

New findings: 1 warning · Resolved: 0

### New findings

| Severity | Finding | Location |
| --- | --- | --- |
| warning | Broken file reference: setup.md | `CLAUDE.md:14` |

### Top fixes

1. **Broken file reference: setup.md**: Verify the path is correct, or remove the reference.
```

A broken file reference comes from the opt-in `dead-ref` check, so this example is from a
repository that asks for it in [`checks`](#configuration); by default it is not run.

GitHub keeps about 10 annotations of each level per step; the highest severities come
first and the summary says how many were left out. Turn either part off with
`annotations: 'false'` or `job_summary: 'false'`. A `cli_version` older than the flags runs
as before, without them. Details: [Docs/cli-reference.md](Docs/cli-reference.md#github-actions-output).

### SARIF / GitHub Security tab

See [Docs/cli-reference.md](Docs/cli-reference.md#sarif) for `--format sarif` and upload-sarif setup.

## Health badge

Show your instruction-health score in your README, like the badge at the top of this page.
`promptci badge` scans and writes a Shields.io endpoint JSON (score and check counts only — no
finding text, file names, or contents) to `.promptci/health-badge.json`:

```bash
npx @promptci/cli badge
```

Commit that file (add `!**/.promptci/health-badge.json` to the PromptCI `.gitignore` stanza) and
reference its raw URL, URL-encoded, from a Shields.io endpoint badge:

```markdown
[![instruction health](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2F<owner>%2F<repo>%2F<branch>%2F.promptci%2Fhealth-badge.json)](https://github.com/SeriousGeese/PromptCI)
```

When a report includes check settings, the JSON counts applicable checks turned off or deferred in the message
and uses Shields' named `blue` label colour when checks are turned off, deferred or given a severity.
Blue distinguishes a configuration change; the badge's right-hand `color` remains the score band.
The Markdown snippet printed by the command includes a hover tooltip with checks run, ignored and
overridden. Older reports without check settings keep the original badge JSON.

The score is self-reported by your own scan; regenerate the file in CI to keep it current. See
[Docs/cli-reference.md](Docs/cli-reference.md#badge-a-readme-health-badge) for the options.

## What gets detected

- Duplicate instruction sections, within and across files; mirrored files (`AGENTS.md`,
  `CLAUDE.md`, `GEMINI.md` kept in step) once per group, advisory; `fix --issue` can opt in to
  one import line of `AGENTS.md` in a root `CLAUDE.md`
- Conflicting directives (do/don't pairs, framework or version choices, tool files that disagree with AGENTS.md, info, not scored)
- Context bloat (file-size thresholds, token budget checks)
- Stale instructions (old years, dated TODOs, deprecated wording, outdated versions)
- Missing setup/validation commands and project-specific guidance
- Manifest consistency against `package.json` and `pyproject.toml`
- Dependency and framework-API staleness: packages an install command or import line names that
  no `package.json` declares, end-of-life packages, and version-gated APIs (`ReactDOM.render` on
  React 18+, `getInitialProps` in an app-router Next.js project)
- CI/workflow alignment between instructions and GitHub Actions
- Security and privacy gaps in instruction guidance
- Vague guidance, broken local references (files, directories, and documented package
  scripts or `make` targets that no longer exist), agent-practice gaps (common practices such as
  a verification loop or "ask when unsure" that no instruction file mentions are listed in one
  info finding per repository that does not count toward the health score)
- Prompt-cache-hostile content that inflates the cost of every agent turn
- Opt-in (`"actionPinning": true` in `.promptci/config.json`): GitHub Actions `uses:` refs
  pinned to a tag or branch instead of a commit SHA; one unscored info finding per workflow
<!-- promptci-ignore-start: structure
     reason: `.mcp.json` here names the config file the ai_config detectors audit,
     not a file this repo ships — PromptCI itself intentionally has no MCP config. -->
- AI-setup config rot beyond markdown: Agent Skills, subagents, hooks/settings,
  `.mcp.json` servers, and Cursor `.mdc` rules checked against filesystem reality
<!-- promptci-ignore-end -->
- Agent Skill supply-chain risk: SKILL.md files and their bundled scripts read as text — never
  executed — for fetch-and-execute installers, remote code loading, credential exfiltration,
  prompt-injection and hidden text, and unpinned remote dependencies
- Hidden text in every other instruction file (root memory files, rules, slash commands,
  subagents): invisible or bidirectional Unicode, prompt-injection override phrasing, and
  instructions to keep actions from the user
- MCP servers in committed Claude Code, Cursor, VS Code, Gemini CLI and Codex configs launched
  from a package or image with no pinned version (`npx pkg@latest`, `uvx pkg`,
  `docker run image:latest`)

Every detector, and the Next.js, Python, Rust, Go, .NET, TypeScript and Unity framework packs, is listed in the
[detector catalog](Docs/detector-catalog.md).

Findings are heuristic and cautiously worded; every one carries evidence, a recommendation,
and a confidence value. Finding `id`s are derived from repo-relative paths, so they are the same
wherever the repo is checked out — upgrading from a release that hashed absolute paths changes
path-based ids once (baselines match on fingerprints, not ids, and are unaffected).

Findings tagged `unscored` (agent-practice gaps, unpinned actions, a size finding that restates
another one about the same oversized file, and for now broken file references, command validity
and outdated-content hints) are reported but cost no health-score points. Broken file references
in instruction files and skills are also off unless asked for: on repositories they were not tuned
on they were almost never right, so a default scan leaves them out; see [Docs/cli-reference.md](Docs/cli-reference.md#unscored-findings). Hints that compare
the instructions with the repository are counted, not listed, unless you pass
`--cross-reference-hints`; see [Cross-reference hints](Docs/cli-reference.md#cross-reference-hints).

## Configuration

`promptci init` creates `.promptci/config.json`:

```json
{
  "$schema": "https://promptci.seriousgeese.dev/schemas/<version>/config.schema.json",
  "severityThreshold": "high",
  "projectType": "auto"
}
```

The `$schema` line names the config's [JSON Schema](Docs/cli-reference.md#schemas-for-configjson-and-custom-rulesjson)
for the CLI version that wrote it, so an editor completes keys and check ids and marks typos
(in VS Code, [trust the address](Docs/cli-reference.md#schemas-for-configjson-and-custom-rulesjson) first).
`https://promptci.seriousgeese.dev/schemas/config.schema.json` is the latest release's; PromptCI
itself ignores the line.

`severityThreshold` is `scan`'s default `--fail-on` gate — the lowest severity that
makes a scan exit non-zero. It does **not** hide findings; the report always lists
everything. The default `"high"` lets a fresh `promptci init && promptci scan` pass on
ordinary warning-level findings while still failing CI on high/critical issues. See
[Docs/cli-reference.md](Docs/cli-reference.md#severitythreshold-config-key) for details.

Turn a check off, or change the severity of its findings, with `checks`, keyed by check id:

```json
{
  "severityThreshold": "high",
  "checks": {
    "vague": "off",
    "dead-ref": { "severity": "high" }
  }
}
```

A check that is off reports nothing and costs no score. A few checks are off until asked for:
giving `dead-ref` a severity, as above, turns on the broken-file-reference check (and
`ai-config-skill-dead-ref` the one for skills). A severity applies to the baseline,
`--fail-on`, the score and every report format. A mistyped id is an error naming it, and every
report records which checks were turned off or changed. `promptci doctor --checks` prints the
check ids, which of them apply to your repository and the overrides in effect, without writing
anything. See [Docs/cli-reference.md](Docs/cli-reference.md#checks-config-key) for the ids that
cover several checks and how the older `actionPinning` and `vagueGuidanceSeverity` keys fit in.

Security checks cannot be turned off or lowered. Set one aside for a limited time with a deferral:

```json
{
  "checks": {
    "inline-secret": { "defer": { "until": "2027-01-31", "reason": "Rotating the key, see OPS-12" } }
  }
}
```

`until` is a UTC date at most 90 days after the scan date, and `reason` is required. Until then the
findings are listed in every report as deferred and do not affect the score or the gates. After it
they return at full severity and the summary says the deferral lapsed. Any check can be deferred
this way. See
[Docs/cli-reference.md](Docs/cli-reference.md#security-checks-and-deferral).

Add your own entries to the built-in lists with `dataTables`: a package your team has retired, a
phrase you want replaced with a concrete rule, the shape of an internal token. Entries are
add-only, a malformed one is an error naming it, and a finding from an added entry says so in its
evidence. See [Docs/cli-reference.md](Docs/cli-reference.md#datatables-config-key) for the six
tables and their fields.

Suppress a finding inline where it is wrong for your project:

```markdown
<!-- promptci-ignore: context_bloat
     reason: This section documents a product feature, not pasted output. -->
```

Add repo-specific checks in `.promptci/custom-rules.json` — deterministic `forbiddenPattern` and
`requiredSection` rules that run alongside the built-in detectors. Commit the file so a local
scan and CI evaluate the same rules; see [Docs/custom-rules.md](Docs/custom-rules.md). The file has
a JSON Schema too: `https://promptci.seriousgeese.dev/schemas/<version>/custom-rules.schema.json`,
or `https://promptci.seriousgeese.dev/schemas/custom-rules.schema.json` for the latest release.

## Repository structure

```
packages/
  core/   — scanner engine, detectors, scoring, report generation (@promptci/core)
  cli/    — CLI entrypoint (promptci)
examples/ — fixture repositories used as the test corpus
Docs/     — reference documentation
```

## Network access

PromptCI runs locally. It contains no LLM, auth, or upload code and makes no network requests
beyond the once-a-day npm version check described below.

The one network touch in this package is a best-effort check against the npm registry, at most
once per day, for a newer `@promptci/cli` release. It never blocks a command and is skipped
entirely when `CI`, `NO_UPDATE_NOTIFIER`, or `PROMPTCI_NO_UPDATE_NOTIFIER` is set, and it never
runs for `promptci score`.

## Environment variables

The CLI reads only a few environment variables, all optional — there is no required configuration
and no `.env` file to create:

- `NO_UPDATE_NOTIFIER` — set to any value to disable the once-a-day npm version check.
- `PROMPTCI_NO_UPDATE_NOTIFIER` — PromptCI-specific alias for the same opt-out.
- `CI` — when set (as CI providers do automatically), the version check is skipped too.
- `PROMPTCI_AS_OF` — a `YYYY-MM-DD` UTC date to use as the scan date in place of today's. It only
  affects a scan when `checks` defers a check or an inline `promptci-ignore` has `until=`; set it
  to reproduce a scan or preview the day a deferral or an ignore ends.

Nothing else in the package inspects the environment. (Release automation in this repo
publishes to npm via OIDC trusted publishing — no npm token exists anywhere, and the CLI
reads no credentials at runtime.)

Never print, commit, or log secrets, tokens, or credentials — read any such variable silently, without echoing its value.

## Contributing

Bug reports, false-positive reports, and detector proposals are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md) and the issue templates. Security problems go through
private advisories rather than public issues; see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE) © SeriousGeese. "PromptCI" is a trademark of SeriousGeese; the license
covers the code, not the name.
