# fixture-skill-linked-dir

Two skills an agent reaches only through a committed link (#533):

- `.claude/skills/release` is a link to the directory `team-skills/release/`, outside every skill
  location. Its SKILL.md names a checklist that does not exist, and its bundled script pipes a
  download into a shell.
- `.agents/skills/changelog/SKILL.md` is a link to `team-skills/changelog.md`. Its body names a
  script that exists neither beside the link nor beside the file the link points at.

Both are judged under the link's name, the name an agent opens the skill by.
