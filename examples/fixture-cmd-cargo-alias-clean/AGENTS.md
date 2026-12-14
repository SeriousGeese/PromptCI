# Cargo alias fixture (clean twin)

The twin of `fixture-cmd-cargo-alias`: nothing here may be reported (#438).

## Aliases that exist

```sh
cargo xtask codegen
cargo lint-all
```

## Plugins and cargo's own commands

```sh
cargo nextest run
cargo deploy
cargo +nightly fmt
```

## A build in a workspace member

```sh
cd crates/cli && cargo build
./target/debug/cli
```

`crates/cli` is a member of the root workspace, so its build writes to the root
`target/`: the binary is build output, not a file the checkout is missing.

## A build in the excluded crate, run from there

```sh
cd tools/gen && cargo build --release
cd tools/gen && ./target/release/gen
```
