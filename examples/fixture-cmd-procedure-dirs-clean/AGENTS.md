# Agent guide

Run `npm test` before you push.

## Docs site

1. Open a terminal and navigate to the `docs` subdirectory.

2. Start the dev server:

   ```bash
   npm run dev
   ```

## Extension

- `cd tools/vsix`
- Run `npm run watch` to rebuild on change.

## Bundling (`tools/vsix`)

Run the bundler with `node bundle.mjs` when the extension changes.
