# Widget service

Claude Code loads the files imported below into every session.

@docs/rules.md

Read @docs/rules.md. The deeper notes start at @docs/chain1.md, and the API rules
live in @Design\ Docs/api.md.

## Not imports

- Install the client with `npm install @acme/widget-client`, or run npm install @acme/widget-client/dist/index.js.
- Ask @octocat or mail dev@example.com when the build breaks.
- Mark services with @Injectable() and keep @media queries in `styles/`.
- Types come from @types/node.
- Personal notes: @~/.claude/my-project-instructions.md and @/etc/agent/rules.md are on your machine only.
- A shared file one level up: @../shared-rules.md
- Your own overrides: @CLAUDE.local.md and @notes.local.md
- Local scratch notes: @private/notes.md
- Template: @docs/<area>.md
- Quoted: @"docs/quoted.md"
- Windows separators: @docs\windows.md
- Write `@docs/not-imported.md` in backticks to mention a path without importing it.

<!-- @docs/in-comment.md -->

```text
@docs/in-fence.md
```

    @docs/indented-code.md

## Commands

- `npm test` runs the unit tests.
