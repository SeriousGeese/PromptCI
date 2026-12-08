# Changelog

Notable changes that a release's auto-generated notes (built from pull request titles, see
[.github/release.yml](.github/release.yml)) would not make clear. Copy the **Unreleased** entries
into the GitHub release notes when you publish, then move them under that version's heading.

## Unreleased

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
  `disable-model-invocation: yes` / `on` now count as opting out, which lowers it.
