# Gadget agent guide

Run `pnpm test` before you open a pull request.

## Testing

Unit tests live next to the module they cover.

## Testing Guidelines

Name each test after the behaviour it checks, not after the function.

## Rendering

To learn how the renderer works and how to write tests for it, read the [crate guide](https://example.com/gadget/crates/GUIDE.md).

## Layout

To learn how the layout engine works and how to write tests for it, read the [crate guide](https://example.com/gadget/crates/GUIDE.md).

## Build notes

Temporary workaround: pin the bundler to the previous minor until the upstream fix ships.

## Configuration

Set GADGET_HOME, GADGET_CACHE_DIR and GADGET_LOG_LEVEL before starting the dev server.
The JWT secret for local sessions lives in the deploy environment.

## Docs

Preview the docs with `pnpm run docs:preview`.

## Style

Follow best practices.
