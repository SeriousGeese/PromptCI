# CI Ground Truth Fixture (must stay clean, #399)

Detector corpus for commands the CI workflows prove, and for near misses of the CI
checks that must not be reported. Nothing here may produce a command finding.
The root manifest defines `build` and `test`; `packages/app` defines `build:app`;
`site` defines `preview`; `legacy` is a yarn project of its own.

## Generate

CI runs this as `pnpm gen`, so the other spelling works too, though no manifest defines it:

```sh
pnpm run gen
```

## Docs

CI builds the docs with `site` as its working directory, which no manifest script covers:

```sh
cd site && pnpm run docs:build
```

## App

```sh
cd packages/app && pnpm run build:app
```

## Legacy

```sh
cd legacy && yarn test
```

## Package managers

Do not use `npm test` here; pnpm is the package manager.

## Recipes

```sh
just t
just publish next
just --list
```
