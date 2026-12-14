# fixture-skill-link-listing-clean

The skill is a real directory, `.claude/skills/release`. `.claude/skills/ship` is a second name
for the same directory, and Claude Code loads one target once, so the listing counts the
description once, not twice. `.gemini/skills/release` is a link too; Gemini CLI's documentation
does not say it follows a linked skill folder, so the link adds nothing to Gemini CLI's size.
