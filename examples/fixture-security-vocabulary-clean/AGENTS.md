# Example app

## Setup

Run `pnpm install`, then `pnpm test` before every commit.

## Dependencies

Dependency install scripts are off by default, which closes the main supply-chain code-execution
path. A package that needs a build script must be added to the allow list in review.

## Review

Flag unsanitized inputs at system boundaries.
