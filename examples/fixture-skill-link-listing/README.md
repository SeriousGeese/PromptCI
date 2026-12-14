# fixture-skill-link-listing

The skill lives in `.agents/skills/release`, which Claude Code does not read, and
`.claude/skills/release` is a link to that directory. Claude Code follows the link and lists the
skill under the link's name, so its description counts toward what Claude Code holds on every
turn (#545), as it already did for Codex, which reads `.agents/skills` itself. The link adds no
skill finding: the text is judged once, under `.agents/skills/release/SKILL.md`.
