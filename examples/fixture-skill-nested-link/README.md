# fixture-skill-nested-link

The skill lives in `team-skills/release`, which no agent reads, and
`packages/api/.claude/skills/release` is a link to that directory. Claude Code lists the
`.claude/skills` of the working directory and of its ancestors, and follows a linked skill
folder, so a session started in `packages/api` lists the skill under the link's name and its
description counts toward what Claude Code holds there on every turn (#550). A session started
at the repository root does not list it.

The linked skill is judged too, once, under the link's name (#553): no other judged skill
carries its text. Nothing in it is a problem, so the link adds no skill finding.
