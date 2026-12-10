# Widget benchmarks

This file sits two levels below the package.json that defines its scripts (#378).

```bash
# Defined in the enclosing package's package.json: must stay silent.
npm run test:unit

# Defined only in a sibling package: must still be reported.
npm run lint:only
```

The helper types are in `./bench-notes.ts`; the old ones were in `./gone-notes.ts`.

Use `npm`, not `yarn`, here: `yarn …` is blocked. An elided argument does not hide
a missing script: `npm run no-such-script …` must still be reported.
