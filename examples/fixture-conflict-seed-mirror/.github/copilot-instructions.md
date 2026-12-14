# Agent guidelines

## Stack

The storefront is a Next.js app backed by a Go API. Prices are stored as integer cents in
PostgreSQL and converted for display in one place, `web/lib/money.ts`.

## Releases

Release branches are cut from `main` on Mondays and are always rebased once they are pushed.
Hotfixes are cherry-picked onto the release branch and are never merged back to `main`.

## Data

Customer records are always copied into test fixtures.
The nightly export always includes soft-deleted rows.

## Review

Every pull request needs one approving review, and the author merges it once CI is green.
