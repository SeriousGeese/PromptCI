# CI Ground Truth Fixture (#399)

Detector corpus for command checks that read the CI workflows as ground truth.
Each command below is reported, and the finding's tag says which kind it is.
The root manifest defines `build`, `lint` and `test`; `site` defines `docs:build`.
CI runs `pnpm test` at the root and `pnpm docs:build` in `site/`.

## Tests

Run `npm test` before you push.

## Checks

```sh
pnpm run typecheck
```

## Docs

CI builds the docs in another directory, so this root command is not verified by it:

```sh
pnpm run docs:build
```

## Release

```sh
just deploy
```
