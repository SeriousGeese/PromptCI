# @promptci/mcp

PromptCI as a read-only [Model Context Protocol](https://modelcontextprotocol.io) server. It runs the same
deterministic checks as the `promptci` CLI (no model call, no network) and gives a coding agent three tools:

| Tool | What it returns |
| --- | --- |
| `scan` | The health score and findings for the repository's instruction files. With `path`, only the findings in files under that directory; the scan itself always runs from the root. |
| `check_command` | Whether what a command names exists here: a package script, a make target, a file. `ok`, `missing`, `wrong-directory` or `unchecked`. **Not a safety check:** `ok` means nothing it names is missing, so `rm -rf /` is `ok`; the result lists what it does not check (`notChecked`). |
| `effective_context` | For each agent, the instruction files it loads every turn in each working directory, their token cost, and the files it ignores. With `path`, the working directories at or under it, or the nearest one above it, files above included. |

Every path is resolved inside the repository root the server starts in and refused if it leaves it.

The server does not read `.promptci/config.json`: its `scan` runs with the defaults, so `include`, `exclude`,
budgets and opt-in checks such as `actionPinning` (GitHub Actions pinning) do not apply to it.

## Use

```json
{
  "mcpServers": {
    "promptci": { "command": "npx", "args": ["-y", "@promptci/mcp@<version>", "--root", "."] }
  }
}
```

Pin the version: an unpinned `npx` launch runs whatever is published next.

`promptci-mcp --root <dir>` serves the repository at `<dir>` (default: the working directory) over stdio.

Tool calls run one at a time, in the order they arrive. `ping`, `initialize` and `tools/list` are answered at
once, even while a scan runs. A tool call that has not finished after 120 seconds gets an error result and the
next call starts; the slow call's result is dropped. It cannot be stopped midway, so until it
ends, another call to the same tool gets an error result rather than starting a second scan.

## Status

Not yet published to npm: the package stays `private` until its trusted-publishing setup exists. Build it from
this repository with `pnpm --filter @promptci/core build && pnpm --filter @promptci/mcp build`, then point the
`command` at `node packages/mcp/dist/promptci-mcp.cjs`.
