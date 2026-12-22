# Manifest mentions

- Since Node 18, `fetch` is a global, so no polyfill is needed.
- `node --test` is stable since Node 20.
- Packages under `packages/` write their tests with Vitest; the root suite runs on Jest.

<!-- rtk-instructions v2 -->
# RTK - Token-Optimized Commands

```bash
rtk npm run <script>    # Compact npm script output
rtk npm install         # Compact install output
rtk vitest              # Vitest failures only
```
<!-- /rtk-instructions -->
