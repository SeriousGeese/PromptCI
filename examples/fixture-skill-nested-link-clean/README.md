# fixture-skill-nested-link-clean

The skill is a real directory at the root, `.claude/skills/release`, and
`packages/api/.claude/skills/release` is a second name for it. A Claude Code session started in
`packages/api` already lists the root skill, and Claude Code loads one target once, so the
nested link adds nothing: the listing there is the same size as at the root.
