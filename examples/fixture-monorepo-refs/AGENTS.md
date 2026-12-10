# AGENTS.md

Fixture for monorepo and package-relative path references (#378). Every
reference in "Resolves" must stay silent; every one in "Still broken" must be
reported.

## Resolves

- The CLI parser lives in `acmelib/cli/parser.py` (a `src/` layout path).
- Database notes: [packages/@acme/db/README.md](packages/@acme/db/README.md).
- The schema is `packages/@acme/db/src/schema.ts`.
- Strings are in `packages/widgets-lib/src/strings.json`, also loaded as
  @packages/widgets-lib/src/strings.json.
- The button is `@acme/widgets/src/button.ts`.
- Import the old API from `@acme/widgets/legacy`.
- The repo has no `CLAUDE.md`; this file is the only one.
- To add a node, create `nodes/YourService/` beside `nodes/Base/`.
- Each schema version is a `versions/vYYYY_MM_DD.py` module.
- Skills follow `skills/skill-name/SKILL.md`.

## Still broken

- The CLI entry point is `acmelib/cli/gone.py`.
- The runner is `tests/runner_script.py`.
- The helpers are in `lib/helpers.py`.
- Deploy with `scripts/deploy.sh`.
- The helper module is `util/helper.py`.
- The guide is `docs/guide.md` (only a workspace package has one).
- The old utilities are in `utils/old.ts` (only under a package's `src/`).
- The renderer is `@acme/widgets/src/gone.ts`.
- Read `docs/missing-notes.md`; it has no index.
- The old node is in `nodes/Yourls/`.
- The first version is `versions/v2020_01_01.py`.
- Skills also need `skills/display-name/SKILL.md`.
