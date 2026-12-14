# Example package

## Setup

Run `npm install`, then `npm test` before every commit.

## Releases

The release job publishes the package. It requires the `NPM_TOKEN` repo secret, and the
workflow file reads it as `${{ secrets.NPM_TOKEN }}`.

- A workflow job that is handed `SIGNING_KEY_PASSWORD` pins every action to a commit.
- Do not change how `NPM_TOKEN` is scoped without asking a maintainer.

## Working here

- Ask before adding a dependency.
- Keep changes small and run the tests after each one.
