# Cargo alias fixture (triggering)

Detector corpus for Cargo aliases and cargo workspace membership, both read from
the repository map (#438). Every finding here is expected;
`fixture-cmd-cargo-alias-clean` holds the twin that must stay clean.
`.cargo/config.toml` defines the aliases `xtask` and `lint-all`. The workspace
lists `crates/*` and `xtask`, and excludes `tools/gen`.

## A misspelled alias

```sh
cargo xtsak codegen
```

A `warning`: no alias is named `xtsak`, and it is one swapped pair of letters from
`xtask`, which `.cargo/config.toml` defines.

## Not an alias, and not reported

```sh
cargo nextest run
cargo deploy
```

`cargo <name>` also runs an installed `cargo-<name>` plugin, which the repository
cannot list. A name that is not close to an alias is left alone.

## A build in a crate the workspace excludes

```sh
cd tools/gen && cargo build
./target/debug/gen
```

A `warning`: `tools/gen` is excluded from the workspace, so its build writes to
`tools/gen/target/`, not to the root `target/` the second line runs from.
