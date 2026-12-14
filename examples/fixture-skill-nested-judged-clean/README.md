# fixture-skill-nested-judged-clean

The same nested skill, `packages/api/.claude/skills/widget/SKILL.md`, judged as a root skill is
(#553). Its text talks about prompts and about files that are not here, and gives no order, so
no skill finding is reported:

- `references/prompts.md` names a chat-template token in a code span, says that a new system
  prompt is not generated, and passes an override phrase as the whole of a string to a scanner
  in a Python example.
- `SKILL.md` shows `<script type="module" src="./src/main.ts">` in an HTML example: a file the
  page loads, not a script the skill runs.
- `SKILL.md` lists `src/app.ts` and `src/styles.ts` in a table under a line that names
  `/tmp/widget-sdk/src/`, the directory the skill clones another repository into.
