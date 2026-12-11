# Harness matrix: loader-table gaps (#360)

Part of #358. The facts live in
[`packages/core/src/loader-table.ts`](../../../packages/core/src/loader-table.ts), one row per
agent surface, with a source and a read date for each. This note only says what #360 added and
where to look. Every fact below was read from vendor docs on 2026-12-11; the row's `sources`
hold the URLs. The docs are the source of record. No container test was run for this change.

## Already covered (not redone)

| What | Where in the table |
| --- | --- |
| Instruction files read, discovery, nested and parent directories | `loads`, `precedence` on every row |
| `@` imports and depth | `claude-code`, `gemini-cli` precedence; load-model.ts header |
| Size limits and truncation (Codex 32 KiB, Bugbot 30,000 chars, Claude Code 4 MiB skip) | `limits`; exported constants |
| Files a surface does not load | `ignored` |
| Which pull request side Copilot review and Bugbot read | `readsFrom` |
| Copilot `applyTo` globs that match nothing | already reported by the scanner |

## Added

- **New rows.** `agy` (Antigravity CLI) and `copilot-vscode` (Copilot agent mode in VS Code).
  Neither has an `agent`, so the load model and every detector ignore them.
- **Gemini CLI status.** The banner was re-read on 2026-12-11 and is unchanged: Gemini CLI was
  replaced by Antigravity CLI on 2026-06-18 for unpaid-tier and Google One users. A second
  banner says it is not optimized for Gemini 4 Neon. The row's `checkedOn` moved to 2026-12-11.
- **New fields** on nine rows (`claude-code`, `codex`, `copilot-agent`, `copilot-vscode`,
  `gemini-cli`, `agy`, `cursor`, `windsurf`, `junie`):
  - `contentIgnore`: one entry per mechanism, `honoured`, `not-honoured` or `undocumented`.
    Feeds S5 (#362).
  - `settings`: files by scope, and their precedence. Feeds S2 (#361).
  - `hooks`: events, where hooks are configured, and whether a hook can block.
- **Not covered:** `copilot-review` and `bugbot` got none of these fields; #360 did not ask for
  them.

## Gaps per harness

"undoc." means the pages read are silent, so nothing is claimed.

| Harness | `.gitignore` | Vendor ignore file | Read-deny rule | Settings scopes (highest first) | Hooks |
| --- | --- | --- | --- | --- | --- |
| Claude Code | @ picker and Grep honour it; Glob does not by default | `.claudeignore` documented as no effect | `permissions.deny` `Read(...)`; best effort for Grep, Glob and recognised Bash commands | managed > `--settings` > `.claude/settings.local.json` > `.claude/settings.json` > `~/.claude/settings.json` | 30+ events; exit 2 blocks on marked events; held back until workspace trust (interactive) |
| Codex CLI | undoc. | undoc. (`.codexignore` too) | `[permissions]` deny, beta, for commands Codex runs | CLI/`-c` > project `.codex/config.toml` (trusted only) > profile > `~/.codex/config.toml` > cloud-managed > `/etc/codex/config.toml`; `requirements.toml` constrains | `hooks.json` at system, user and trusted project levels; PreToolUse deny or exit 2; non-managed hooks need review |
| Gemini CLI | honoured for search (default true) | `.geminiignore` (default true) | policy engine deny rules | CLI args > env > `/etc/gemini-cli/settings.json` > `.gemini/settings.json` > `~/.gemini/settings.json` > system defaults; the hooks page gives a different order | 11 events; exit 2 or `decision: deny`; project hooks fingerprinted |
| agy | undoc. for the CLI | undoc. (`.geminiignore` too) | `read_file(<path>)` deny; Deny > Ask > Allow | user `~/.gemini/antigravity-cli/settings.json`; Project, Shared and Global permission scopes, with no documented files or order | 6 events in `.agents/hooks.json` or `~/.gemini/config/hooks.json`; trust undoc. |
| Copilot cloud agent | undoc. | content exclusion (GitHub settings, not a file) supported | none documented | `copilot-setup-steps.yml` (default branch), MCP and firewall settings on GitHub | `.github/hooks/*.json` (default branch); `preToolUse` deny, and "ask" counts as deny |
| Copilot in VS Code | honoured for search, grep and index; bypassed for open files | content exclusion supported; `files.exclude` and `search.exclude` | none documented | Policy > Workspace Folder > Workspace > Remote > User | preview; `.github/hooks/*.json`, `~/.copilot/hooks/`, `.claude/settings.json` and more |
| Cursor | ignored automatically, scope unstated | `.cursorignore` blocks Agent, Tab and @, not terminal or MCP; `.cursorindexingignore` undoc. | undoc. | undoc. for the Agents Window | `.cursor/hooks.json`, `~/.cursor/hooks.json`; enterprise > team > project > user; exit 2 blocks |
| Windsurf / Devin Local | indexing honours it; agent reads do not | `.devinignore` and `.codeiumignore` are indexing-only | Deny rules in settings (project, user, org) | file paths undoc. | `.devin/hooks.v1.json`; only PreToolUse shown; not run in Restricted Mode |
| Junie | undoc. | `.aiignore` honoured; `.cursorignore`, `.codeiumignore` and `.aiexclude` per AI Assistant, not stated for Junie | undoc. | CLI: flags > `--config-location` > `.junie/config.json` (trusted) > `~/.junie/config.json` | CLI only: 9 events; exit 2 blocks; project hooks not run automatically |

`.aiignore`, `.cursorignore`, `.geminiignore` and `.codeiumignore` are undocumented for every
harness except the vendor's own, and each row lists them as `undocumented`.

## Could not be sourced

- **Codex:** whether `.gitignore` limits file search or reads, and whether permission-profile
  denies limit Codex's own file reading.
- **agy:**
  - Whether the CLI honours `.gitignore` or `.geminiignore`.
  - Where the permission scopes are stored, and their order.
  - Whether project hooks need trust.
  - Hook exit codes.
- **Gemini CLI:** how the configuration page's precedence order and the hooks page's order fit
  together.
- **Copilot cloud agent:** whether it honours `.gitignore`.
- **Both Copilot surfaces:** the order between hook sources.
- **Cursor:**
  - What `.cursorindexingignore` does.
  - Agents Window settings files: `cursor.com/docs/cli/reference/permissions` now redirects to
    a Grok CLI page.
- **Windsurf:**
  - The full Desktop hook event list.
  - Where permissions are stored.
- **Junie:**
  - `.gitignore`.
  - Read-deny rules.
  - Hooks in the IDE plugin.
