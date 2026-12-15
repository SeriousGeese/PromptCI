# AGENTS.md

Fixture: this file states what the project does ("We use", "This project uses", "We prefer",
"We always", "Our team prefers", and a bare "We rebase"), and CLAUDE.md, which imports it,
prohibits the same thing. A stated practice is a convention the reader is held to, so the
directive-conflict detector must report each of the seven pairs (#443, shape 2: a stated practice
against a prohibition).

## How we work

- We use Zustand for client state.
- This project uses Lombok for data classes.
- We prefer named exports.
- We always squash commits before merging.
- This project uses Ktor for the HTTP layer.
- Our team prefers barrel files.
- We rebase feature branches onto main.
