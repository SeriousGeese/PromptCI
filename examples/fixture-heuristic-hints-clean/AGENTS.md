# Widget

Widget formats manifest files. Install with `bun install` and run `bun test` before a pull request.

## Widget Overview

Widget reads a manifest and rewrites it in canonical key order.

## Crates

### Parser

To learn how the parser works and how to write tests for it, read the [parser guide](https://example.com/widget/crates/parser/GUIDE.md).

### Formatter

To learn how the formatter works and how to write tests for it, read the [formatter guide](https://example.com/widget/crates/formatter/GUIDE.md).

## Style

Prefer fixing the underlying cause over adding a local workaround.

## Talks

- [Rewriting manifests at scale, March 2023](https://example.com/talks/manifests)

## Security Policy

See the repository security policy page to report a vulnerability.

## Contributing

Read [AI_USAGE_POLICY.md](AI_USAGE_POLICY.md) and fill in PULL_REQUEST_TEMPLATE.md.
The CLI reads `WIDGET_*` keys from the environment, and `WIDGET_TRACE=1` turns on tracing.
The test suite covers JWT attacks on the sample server.

## Docs

In an npm monorepo, each package.json adds its own entries. Preview the docs with
`cd site && bun run docs:preview`.
