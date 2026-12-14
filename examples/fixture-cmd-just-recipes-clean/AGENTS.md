# just recipes fixture (clean twin)

The twin of `fixture-cmd-just-recipes`: nothing here may be reported (#438).

## Recipes that exist

```sh
just build
just t --release
just package
```

`cd tools && just gen`

## Recipes the map cannot rule out

`cd tools && just build`

`tools/justfile` sets `fallback`, so just looks for `build` in the root `Justfile`:
the list of recipes that file answers to is not complete, and nothing is reported.

`cd ops && just apply`

`ops/justfile` imports another file: its recipes are not all listed, so a recipe
it does not name is unknown, not missing.
