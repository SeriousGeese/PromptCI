# Example package

## Setup

Run `npm install`, then `npm test` before every commit.

A GitHub Action opens the release branch. To rerun the release script locally, set the token as
`REGISTRY_TOKEN` in the environment first.

## Releases

The release job publishes the package. It requires the `NPM_TOKEN` repo secret, and the
workflow file reads it as `${{ secrets.NPM_TOKEN }}`.

## Working here

- Ask before adding a dependency.
- Keep changes small and run the tests after each one.
