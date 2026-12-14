# just recipes fixture (triggering)

Detector corpus for `just <recipe>` judged against the recipes the repository map
lists (#438). Every finding here is expected; `fixture-cmd-just-recipes-clean`
holds the twin that must stay clean. The root `Justfile` defines `build`, `test`,
`package` and the alias `t`; `tools/justfile` defines `gen`.

## Recipes that exist

```sh
just build
just t --release
just package
```

`package` shares its line with two attributes; all three are defined.

## A recipe no justfile defines

```sh
just deploy
```

A `warning`: the root `Justfile` was read in full and has no `deploy`.

## The nearest justfile is the one just reads

`cd tools && just build`

A `warning`: from `tools/`, just reads `tools/justfile`, which has no `build`.
