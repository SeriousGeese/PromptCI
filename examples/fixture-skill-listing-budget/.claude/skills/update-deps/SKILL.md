---
name: update-deps
description: Use this skill to update the dependencies in this repository. Use it when a dependency is out of date, has an advisory or blocks an upgrade. It covers the manifest, the lockfile and the notes of each changed package, in that order, and it stops at the first step that fails so the user can decide what to do next. Before it changes a file it reads the current state and says what it found, and it never guesses a value it can look up. It runs the checks that belong to the work and reports each result as it is, a failure as a failure. It asks before any step that other people would see, such as a push, a published package, a comment or a deleted branch. Do not use it for a question that only needs an answer, for a change in another repository, or when a more specific skill names the same task. When the request is only partly about how to update the dependencies, it does that part and hands the rest back with a note of what is left. Typical requests ask to update the dependencies today, to update the dependencies for the next version, or for help to update the dependencies, and so does any request that mentions the manifest. It keeps its own output short and says what it did, what it checked, and what it left for the user, with file names for each.
---

# update-deps

1. Read the current state before you update the dependencies.
2. Do the work in small steps and run `pnpm test` after each.
3. Report what passed and what did not.
