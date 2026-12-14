# fixture-skill-nested-clean

The same `SKILL.md` sits in `packages/api/skills/release`, a plain `skills` directory inside the
package. That is not a location Claude Code or Codex lists for a session started in
`packages/api` (those are `packages/api/.claude/skills` and `packages/api/.agents/skills`), so
nothing is counted: no context has a skill listing.
