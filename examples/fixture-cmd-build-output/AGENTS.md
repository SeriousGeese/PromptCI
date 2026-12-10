# Agent guide

## Build

```bash
cargo build --bin tool
./target/debug/tool --version
```

A custom profile writes to its own directory:

```bash
cargo build --profile ci
./target/ci/tool --help
```

Run the optimised binary:

```bash
./target/release/tool --version
```

## Package commands

Run these from within a package directory (for example `packages/lib`):

| Command            | What         |
| ------------------ | ------------ |
| `pnpm build:watch` | Watch build  |
| `pnpm test:node`   | Node tests   |

Run these from within `packages/other`:

| Command          | What       |
| ---------------- | ---------- |
| `pnpm test:unit` | Unit tests |

To work on a package, run `pnpm dev:lib` in the package folder.

To refresh the docs, run `pnpm gen:docs` in the package folder.

Never run `pnpm lint:other` in the package folder.
