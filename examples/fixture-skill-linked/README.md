# fixture-skill-linked

The skill under `.claude/skills/triage/` is a committed link to a file outside every skill
location (`skill-sources/`). An agent opens the skill under the link's name, so the skills check
judges the linked text there. Its body names a script that exists neither beside the link nor
beside the file the link points at.
