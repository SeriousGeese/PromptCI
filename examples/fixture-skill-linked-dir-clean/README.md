# fixture-skill-linked-dir-clean

The same two linked skills (`.claude/skills/release`, a linked directory, and
`.agents/skills/changelog/SKILL.md`, a linked file) with the files they name in place and no
download piped into a shell. `.cursor/skills/release` is a second link to the same directory:
one text is judged once, so it adds nothing. The scan reports no skill finding.
