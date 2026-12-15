# AGENTS.md

Fixture: the near-miss twin of fixture-conflict-seed-practice. The sentences below describe what
some code or tool does, what the project used to do, what another project does, what the project
avoids or never does, or ask a question; none states a practice of this project that CLAUDE.md
prohibits, and the one that states a practice names a different tool. CLAUDE.md, which imports
this file, prohibits the things named. The directive-conflict detector must NOT report (#443,
shape 2).

## How it works

The legacy exporter uses Zustand.

The `reports` package still uses Lombok.

Upstream uses Helm to publish its charts.

We used Mockito until 2023.

The formatter prefers single quotes.

Before a release we tag the build.

## State

- We use Jotai for client state.
- We avoid mocks in unit tests.
- We never deploy on Fridays.

## Open questions

- Do we use Helm for the staging cluster?
