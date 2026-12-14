# PromptCI fixture: security-pack shapes that should stay quiet

The same three shapes as `fixture-security-misreads`, in the forms #560 stops reporting:

```sh
npm run clean          # rm -rf dist
npm run clean:all      # rm -rf node_modules/.cache ./target packages/*/dist
```

- Every read reports the rows it returned, and the audit log stores them before the source table changes.

`build/` holds one Rust module that `build.rs` includes. It is tracked source, not build output.
