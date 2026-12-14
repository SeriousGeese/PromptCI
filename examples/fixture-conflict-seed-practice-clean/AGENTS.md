# AGENTS.md

Fixture: the near-miss twin of fixture-conflict-seed-practice. The sentences below describe what
some code does, what the project used to do, what another project does, or ask a question; none
states this project's practice, and the one that does names a different tool. CLAUDE.md, which
imports this file, prohibits the tools named. The directive-conflict detector must NOT report
(#443, shape 2).

## How it works

The legacy exporter uses Zustand.

The `reports` package still uses Lombok.

Upstream uses Helm to publish its charts.

We used Mockito until 2023.

## State

- We use Jotai for client state.

## Open questions

- Do we use Helm for the staging cluster?
