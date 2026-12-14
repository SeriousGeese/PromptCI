# Example package

## Setup

Run `npm install`, then `npm test` before every commit.

The integration tests call the registry. Run them with `REGISTRY_TOKEN=<your token> npm run test:integration`.

## Releases

The release job publishes the package. It requires the `NPM_TOKEN` repo secret, and the
workflow file reads it as `${{ secrets.NPM_TOKEN }}`.

## Working here

- Ask before adding a dependency.
- Keep changes small and run the tests after each one.
