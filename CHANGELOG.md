# Changelog

Notable changes that a release's auto-generated notes (built from pull request titles, see
[.github/release.yml](.github/release.yml)) would not make clear. Copy the **Unreleased** entries
into the GitHub release notes when you publish, then move them under that version's heading.

## Versioning of `@promptci/core`

[Docs/core-api.md](Docs/core-api.md) lists the supported exports of `@promptci/core`. Before 1.0:

- Removing a supported export, or changing it incompatibly, bumps the minor version. The entry for
  that release names the symbol and says what to use instead.
- Internal exports carry no guarantee, but their removals are noted here too.

## Unreleased

### Added

- **`Docs/core-api.md` documents the `@promptci/core` API (#105).** It splits the exports into
  supported ones, covered by the versioning policy above, and internal ones. No export was
  removed or moved. A test pins the export list, so a change to it must update that page.
- **`readNodeEngineVersion`, `readJsLibraryVersion` and `isBelowFloor` joined the supported
  exports (#105).** The private dashboard imports them, so they are contract in practice. They
  were listed as internal when the page was first published.

### Changed

- **Codex: the always-loaded total now counts `.agents/skills` descriptions (#319, #325).** Codex
  lists every skill in `.agents/skills` at the start of a session, so its total gains up to
  8,000 characters (about 2,000 tokens). A Codex repository with skills there can see a
  `context-bloat-total` finding appear, or move from warning to high, with no change to its
  files. The finding's fingerprint still comes from the scanned files, so a baselined warning keeps
  matching; an escalation to high is a new finding.
- **The always-loaded total counts more of what an agent loads (#330).** An `@` import chain that
  passes through a scanned file such as `README.md` now counts that file's own imports, and a
  skill description folded over several lines counts in full. Both can raise a total slightly.
  `disable-model-invocation` set to `yes`, `on` or `1` (any letter case) now counts as opting
  out, which lowers it. A Codex or Gemini CLI skill description is no longer cut at Claude Code's
  1,536-character per-entry cap, which can raise their totals.
