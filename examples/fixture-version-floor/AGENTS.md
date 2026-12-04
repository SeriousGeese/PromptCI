# AGENTS.md

Fixture: a minimum version in one file and a later version in another, which the version-conflict
detector must NOT report. From a real scan (2026-12-04) that flagged "Version conflict: Node.js
(24 vs 22)" although README.md asks for Node.js 22 or newer.

## Build

- **Web Crypto `ExperimentalWarning`s from `npm run build` on Node 24 are known noise.** Do not
  chase them.
