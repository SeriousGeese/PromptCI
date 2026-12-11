# AGENTS.md

Fixture for the dead-reference shapes found on an unseen benchmark set (#387).
Every reference in a "Resolves" section must stay silent; every one in a "Still
broken" section must be reported.

## Resolves: sample Markdown

A table of contents entry looks like this:

```markdown
# Part One

- [Opening](./opening-chapter.md)
  - [Details](./detail-page.md)
```

- Same-directory links are written `[Widgets](./widget-page.md)`.
- With a fragment: `[Setup](./setup-page.md#install)`.

## Still broken: sample Markdown

```markdown
- [Guide](docs/sample-guide.md)
- [Runbook](./ops/sample-runbook.md)
```

```text
[Notes](./text-fence-notes.md)
```

- See [the panel page](./panel-page.md) for details.
- A longer span such as `open [notes](./span-notes.md) first` is not bare link syntax.

## Out of scope (Do Not Modify)

- `HISTORY.md` and `LICENSE-NOTES.md` at the repository root
- `CLAUDE.md`, `GEMINI.md`, or other tool instruction files
- Regenerate the reference pages with `scripts/regen-pages.sh` instead.
- `HISTORY.md` is generated; run `scripts/make-history.sh` to refresh it.

## Resolves: recognised instruction files

The editor recognises these rule files, in priority order:

- `.rules`
- `.cursorrules`
- `.github/copilot-instructions.md`
- `AGENT.md`
- `AGENTS.md`
- `CLAUDE.md`
- `GEMINI.md`

## Still broken: deny-list wording outside a deny-list heading

- The release tool writes `.release-manifest.json`, so a manual edit is overwritten.
- Changes are summarised in `CHANGES.md`.

## Still broken: a described list of this repository's own files

- `AGENTS.md` is the canonical file
- `AGENT.md` imports it
- `.windsurfrules` mirrors it
- `CLAUDE.md` imports it

## Resolves: install-time and ignored trees

- When the kit misbehaves, read the docs in `node_modules/@acme/kit/docs/`
  (start with `kit-intro.md` and
  `kit-map.md` there).
- The site builds into `generated/site/` (open `gen-index.md` there to check it).

## Still broken: names outside such a sentence

- Read the docs in `node_modules/@acme/kit/docs/`. Then update `kit-notes.md`.
- The scripts live in `tools/scripts/` (see `tools-notes.md` there).
- Never edit `generated/site/`; change `gen-config.md` instead.
- Update `gen-changes.md`, then rebuild `generated/site/`.

## Resolves: paths relative to the declared package

- Retries live in `lib/retry_helper.py`.

## Still broken: paths the declared package does not have

- The old cache is `lib/old_cache.py`.
- The plugin loader is `lib/plugin_only.py` (only a nested package has it).
- The shared helper is `lib/shared_util.py` (both declared packages have one).
