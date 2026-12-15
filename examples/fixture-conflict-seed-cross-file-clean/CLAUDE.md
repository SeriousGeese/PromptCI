@AGENTS.md

# Claude notes

## Git

- Never rebase a branch that is already shared.
- Never rebase release branches.
- Always commit lockfile changes with the dependency bump.
- Never commit generated files, even when a build leaves them in the tree.

## Tooling

- Don't use Biome to rewrite vendored code.
- Do not use Django 4 APIs.
