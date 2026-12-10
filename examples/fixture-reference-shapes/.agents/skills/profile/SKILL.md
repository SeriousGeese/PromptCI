---
name: profile
description: Profiles the runtime and summarises hot paths in the reactivity internals
---

# Profile

Not references (must stay silent):

- Look for hotspots in `reactivity/batch.js` and `reactivity/sources.js`.
- Notes per area live in [`demo_graph/NOTES.md`](../../../crates/demo_graph/NOTES.md).
- Set `PROFILE_MODEL` to a model id, for example `provider/org/model-5.3`.

Create `.github/workflows/profile.yml`:

```yaml
name: profile
```

Still broken (must be reported):

- Run `scripts/collect.py` to gather samples.
- Compare against `reactivity/removed.js`.
- Reuse `support/helper.py` from this skill.
