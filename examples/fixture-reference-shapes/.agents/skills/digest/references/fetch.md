# Fetch the bundle

```bash
work_dir="$(mktemp -d)"
gh run download "$RUN_ID" --name report-bundle --dir "$work_dir/report-bundle"
```

Then open `$work_dir/report-bundle/summary.json`.

The app's own sources live under `$APP_DIR/src/` (for example `$APP_DIR/src/gone.ts`);
nothing above creates `$APP_DIR`, so it may well be this checkout.
