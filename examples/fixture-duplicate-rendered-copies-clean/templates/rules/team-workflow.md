---
description: Release and review rules
globs: []
alwaysApply: true
---

# Release checklist

Before tagging a release, run the full test suite, update the changelog with every user-facing change, and bump the version in package.json so the published package and the tag agree.

## Review rules

Every pull request needs one approving review from a maintainer who did not write it. Never merge your own pull request, and never push straight to the main branch even for a one-line fix.

## Commit messages

Write commit messages in the imperative mood, keep the subject line under seventy characters, and explain in the body why the change was made rather than what the diff already shows.

## Dependencies

Add a new dependency only after checking its licence and maintenance, pin it to an exact version in the lockfile, and mention the reason for it in the pull request description.

## Secrets

Never commit API keys, tokens or passwords. Keep them in the environment or the secrets manager, and rotate any credential that was ever pushed to the repository, even briefly.
