# fixture-skill-nested-judged

The skill is an ordinary file in the package's own skill directory,
`packages/api/.claude/skills/widget/SKILL.md`. A session started in `packages/api` lists it, so
it is judged as a skill at the repository root is (#553): by the skills check and by the skill
supply-chain check, with the reference file bundled beside it.

Each line here is the near miss of a shape the clean twin holds, and is still reported:

- `references/prompts.md` opens a message with a chat-template token and a role, states a new
  system prompt, and holds an override in a string that says more than the phrase: possible
  instruction-override text.
- `SKILL.md` runs `./scripts/build-widget.sh`, which the skill does not have: possible missing
  script.
- `SKILL.md` lists `src/server.ts` in a table under a line that names a directory of this
  checkout, and the file is not there: possible dead reference.
