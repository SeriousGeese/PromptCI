# @promptci/mcp

PromptCI as a read-only [Model Context Protocol](https://modelcontextprotocol.io) server. It runs the same
deterministic checks as the `promptci` CLI (no model call, no network) and gives a coding agent three tools:

| Tool | What it returns |
| --- | --- |
| `scan` | The health score and findings for the repository's instruction files (or a directory in it). |
| `check_command` | Whether a command the agent is about to run exists here: a package script, a make target, a file. `ok`, `missing`, `wrong-directory` or `unchecked`. |
| `effective_context` | For each agent, the instruction files it loads every turn in each working directory, their token cost, and the files it ignores. |

Every path is resolved inside the repository root the server starts in and refused if it leaves it.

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

## Status

Not yet published to npm: the package stays `private` until its trusted-publishing setup exists. Build it from
this repository with `pnpm --filter @promptci/core build && pnpm --filter @promptci/mcp build`, then point the
`command` at `node packages/mcp/dist/promptci-mcp.cjs`.
