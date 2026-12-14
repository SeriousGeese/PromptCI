---
name: release
description: Use this skill to cut a release in this repository. Use it when the maintainer asks to publish, tag or ship a new version. It covers the changelog, the version files and the tag, in that order, and it stops at the first step that fails so the user can decide what to do next. Before it changes a file it reads the current state and says what it found, and it never guesses a value it can look up. It runs the checks that belong to the work and reports each result as it is, a failure as a failure. It asks before any step that other people would see, such as a push, a published package, a comment or a deleted branch. Do not use it for a question that only needs an answer, for a change in another repository, or when a more specific skill names the same task. When the request is only partly about how to cut a release, it does that part and hands the rest back with a note of what is left. Typical requests ask to cut a release today, to cut a release for the next version, or for help to cut a release, and so does any request that mentions the changelog. It keeps its own output short and says what it did, what it checked, and what it left for the user, with file names for each.
---

# release

1. Read the current state before you cut a release.
2. Do the work in small steps and run `pnpm test` after each.
3. Report what passed and what did not.
