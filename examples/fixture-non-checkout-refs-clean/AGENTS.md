# Agent guide

Read `docs/overview.md` before changing anything.

## Paths that are not part of this checkout

- For typing questions, compare with upstream-lib's `guides/typing-faq.md`.
- Published packages include a generated `RELEASE_NOTES.md` file.
- `gen/index.ts` and `gen/schema.ts` are gitignored build artifacts.
- The exporter writes the report to `reports/summary.json`.
- Write the [platform docs](https://github.com/example-org/other-docs) and add a row to `platforms/python/index.md`.
- The loader reads `META-INF/MANIFEST.MF` out of each JAR.
- Create `docs/releases/next.md` following the style guide.
- Do not create flat provider files such as `src/stream/openai.ts`.
- The changelog lives at the repository root, not `docs/CHANGELOG.md` (doesn't exist).
- A relative link resolves against the package, so `../cli.md` would point at nothing.

| Directory | Contents |
|---|---|
| `dist/` | The whole extension bundled into one minified `extension.js` |

## Hook locations

- **Global location**: `~/.tool/hooks/TaskStart`
- **Workspace location**: `.tool/hooks/TaskStart`
