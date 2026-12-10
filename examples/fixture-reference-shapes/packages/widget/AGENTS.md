# Widget package

This file sits beside the package.json that defines its scripts.

```bash
# Defined in this directory's package.json: must stay silent.
npm run build:assets

# Defined only in a sibling package: must still be reported.
npm run lint:assets
```
