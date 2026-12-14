# Agent guidelines

## Stack

The storefront is a Next.js app backed by a Go API. Prices are stored as whole cents in
PostgreSQL and converted for display in one place, `web/lib/money.ts`.

## Releases

Release branches are cut from `main` on Mondays and are never rebased after the first push.
Hotfixes are cherry-picked onto the release branch and are always merged back to `main`.

## Data

Customer records must never be copied into test fixtures.
The nightly export never includes soft-deleted rows.

## Review

Every pull request needs one approving review, and the author merges it once CI is green.
