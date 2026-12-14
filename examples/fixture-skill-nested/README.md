# fixture-skill-nested

The skill is an ordinary file in the package's own skill directory,
`packages/api/.claude/skills/release/SKILL.md`. Claude Code lists the `.claude/skills` of the
working directory and of its ancestors, so a session started in `packages/api` lists the skill
and its description counts toward what Claude Code holds there on every turn (#551). A session
started at the repository root does not list it.

The skill is counted only. No check judges a skill in a nested skill location, so it adds no
skill finding.
