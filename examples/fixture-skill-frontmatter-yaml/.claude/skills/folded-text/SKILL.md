---
name: folded-text
description: Reviews a pull request against the team checklist, covering naming, tests
  and documentation, and reports each gap with the file it found it in.
argument-hint:
  The pull request number to review
license: "Apache-2.0 for the skill text,
  see the repository licence for the bundled examples"
compatibility: >-
  Needs a shell with git on the path.
---

# Folded text

Walk the changed files in order and compare each one with the checklist.
