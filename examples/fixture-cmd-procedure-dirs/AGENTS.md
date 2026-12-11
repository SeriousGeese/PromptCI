# Agent guide

Run `npm test` before you push.

## Docs site

1. The `docs` folder holds the site sources.

2. Start the dev server:

   ```bash
   npm run dev
   ```

## Extension

1. Run `cd tools/vsix && npm run watch` to rebuild on change.
2. Then run `npm run watch` again after a restart.

## Bundling

Run the bundler with `node bundle.mjs` when the extension changes.

## Preview

1. Navigate to the `docs` subdirectory.
2. From the repository root, run `npm run preview`.
