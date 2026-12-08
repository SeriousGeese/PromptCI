# How PromptCI compares

Other tools lint AI coding instruction files too. This page compares PromptCI with three of them, so
you can pick the one that fits. Everything about the other tools comes from their own sites, READMEs
and changelogs, as read on **2026-12-08**. Those pages change, so check the linked sources before you
rely on a row. If a row here is wrong or out of date, please open an issue.

"Not stated" means the tool's public pages do not mention it. It does not mean the tool lacks it.

## Summary

- **PromptCI** is built to gate CI. You commit a baseline, and the GitHub Action can fail a pull
  request when it makes instruction health worse than the base branch, while optionally applying a
  severity threshold. It also checks instructions against the rest of the repository. It is
  deterministic, makes no LLM calls and never uploads your files.
- **[AgentLint][al-repo]** is ahead on breadth. It documents 51 deterministic core checks, plus opt-in
  checks that spawn AI subagents. It ships more surfaces: a CLI, a Claude Code plugin, a GitHub
  Action (its README says it is listed on the Marketplace), a free web linter and a remote MCP
  server. Its CI gate is a score
  threshold.
- **[AgentLinter][alr-repo]** scores files across several dimensions and fixes many findings with
  `--fix`. It supports per-team custom rules and token budgets, and it runs from a CLI or a web app.
  CLI results are shared to a report link by default unless you pass `--local`.
- **[cclint][cc-repo]** is a CLI that validates Claude Code project files (agents, commands, settings
  and CLAUDE.md) against schemas you can extend with Zod. Its last commit was in September 2025.

## Feature table

| | PromptCI | AgentLint | AgentLinter | cclint |
| --- | --- | --- | --- | --- |
| Latest version seen | 0.4.20 | 1.1.13, 2026-04-26 ([changelog][al-changelog]) | 2.3.0, dated 2026-03-14 on the [site][alr-site] and 2026-03-09 in the [README][alr-repo]; the GitHub Releases page lists older tags | 0.2.10 ([package.json][cc-pkg]), dated 2025-08-28 in the [changelog][cc-changelog], while its version-bump commit and the last commit on main are both dated 2025-09-10 ([commits][cc-commits]) |
| License | Apache-2.0 | MIT ([repo][al-repo]) | MIT ([repo][alr-repo]) | MIT ([repo][cc-repo]) |
| Checks | 37 detectors, each covering a family of findings ([catalog](detector-catalog.md)) | 51 deterministic core checks, plus 7 opt-in extended checks ([checks][al-checks]) | "38+ rules" (v2.2.0 section of the [README][alr-repo]) | Schema and structure validation. Count not stated ([README][cc-repo]) |
| LLM calls | None | None in the core checks. The opt-in Deep checks spawn AI subagents ([README][al-repo]) | Not stated | Not stated. Its dependencies include no LLM SDK ([package.json][cc-pkg]) |
| Network | One best-effort npm version check a day, off in CI ([details](../README.md#network-access)) | Core CLI and Action run locally ([README][al-repo]). It also hosts a web linter and a remote MCP server ([site][al-site]) | Scanning is local. Results are shared to a report link by default, and `--local` turns that off ([README][alr-repo]) | Not stated |
| Surfaces | CLI (including [SARIF output](cli-reference.md#sarif)), GitHub Action | CLI, Claude Code plugin, GitHub Action ([README][al-repo]; the README also says it is listed on the Marketplace), web linter, remote MCP server ([site][al-site]) | CLI, web app. The README shows a CI workflow that runs the CLI ([README][alr-repo]) | CLI and a Node.js API. The README shows a CI workflow that runs the CLI ([README][cc-repo]) |
| Score | 0–100 health score and badge | 0–100 across six weighted dimensions ([checks][al-checks]) | Per-dimension scores with S–C tiers ([site][alr-site]) | No. Findings are errors, warnings and suggestions ([README][cc-repo]) |
| CI gate | Fail on new findings against a committed baseline (`--fail-on-new`), or on any regression against the base branch (`review-diff --fail-on-regression`, the Action's default). A severity threshold can apply as well | Score threshold: `fail-below` ([action.yml][al-action]). A baseline or regression-only gate is not stated | Posts score changes as PR comments ([README][alr-repo]). Failure thresholds are not stated | Severity threshold: `--fail-on error\|warning\|suggestion` ([README][cc-repo]) |
| Checks against the repo | Package scripts, `package.json` / `pyproject.toml`, GitHub Actions workflows, dead local references, `.mcp.json`, hooks and settings, skills, subagents, Cursor / Copilot / Windsurf rules ([catalog](detector-catalog.md)) | References and `@include` paths resolve, the test script exists, hook event names and matchers ([checks][al-checks]) | Stale file and package references, undocumented npm scripts, imports, hooks and MCP config ([README][alr-repo], [site][alr-site]) | Schema validation of agents, commands and `settings.json` hooks ([README][cc-repo]) |
| Custom rules | `.promptci/custom-rules.json`, no code ([guide](custom-rules.md)) | Not stated | A config file with per-rule settings ([README][alr-repo]) | Zod schema extensions in a config file ([README][cc-repo]) |
| Size budgets | Token budgets sized to a `targetModel`'s context window (Claude, GPT and Gemini presets) | 40,000-character file limit and a total context budget ([checks][al-checks]) | Token budget with recommended totals ([README][alr-repo]) | Warns when CLAUDE.md passes 40,000 characters ([changelog][cc-changelog]) |
| Auto-fix | `promptci fix` applies only deterministic recipes and refuses any path outside the repository ([CLI reference](cli-reference.md)) | "fixes what it can" ([README][al-repo]) | `--fix` for most findings ([README][alr-repo]) | Not stated |

## Where the others are ahead

- **More checks and more places to run them.** AgentLint documents more individual checks than
  PromptCI and runs in more places: a Claude Code plugin, a web linter and an MCP server. PromptCI runs
  as a CLI and a GitHub Action.
- **Broader auto-fix.** AgentLinter's README says "Most are auto-fixable with `--fix`"
  ([README][alr-repo]). PromptCI fixes only what a deterministic recipe can apply safely,
  and leaves the rest as advice.
- **Schema validation.** cclint validates Claude Code agent, command and settings frontmatter
  against schemas you can extend. PromptCI checks those files against the filesystem, not against a
  user-supplied schema.

## Sources

Read on 2026-12-08:

- AgentLint: [site][al-site], [repository][al-repo], [checks][al-checks], [action.yml][al-action], [changelog][al-changelog], [AgentLint's own comparison with cclint][al-vs-cclint]
- AgentLinter: [site][alr-site], [repository][alr-repo]
- cclint: [repository][cc-repo], [package.json][cc-pkg], [changelog][cc-changelog], [commits][cc-commits]

[al-site]: https://www.agentlint.app/
[al-repo]: https://github.com/0xmariowu/AgentLint
[al-checks]: https://www.agentlint.app/checks/
[al-action]: https://github.com/0xmariowu/AgentLint/blob/main/action.yml
[al-changelog]: https://github.com/0xmariowu/AgentLint/blob/main/CHANGELOG.md
[al-vs-cclint]: https://www.agentlint.app/vs/cclint/
[alr-site]: https://agentlinter.com/
[alr-repo]: https://github.com/seojoonkim/agentlinter
[cc-repo]: https://github.com/carlrannaberg/cclint
[cc-pkg]: https://github.com/carlrannaberg/cclint/blob/main/package.json
[cc-changelog]: https://github.com/carlrannaberg/cclint/blob/main/CHANGELOG.md
[cc-commits]: https://github.com/carlrannaberg/cclint/commits/main/

