---
name: agent-setup
description: Set up a build agent and its shell tools when the user asks for a new one.
---

# Agent setup

For a named agent, read-only means a `tools` list with no Write or Edit;
`permissionMode: plan` is ignored when the parent runs in auto,
bypassPermissions or acceptEdits mode. Tiers 1 and 2 use `bypassPermissions`,
so they never exercise the classifier.

```yaml
permissionMode: default   # Or: plan (ignored under an auto, bypassPermissions or acceptEdits parent)
```

## Script encoding

When a script is executed via `irm URL | iex`, the byte order mark is not
stripped. The installer is advertised as `curl -sL …/install.sh | bash`; this
project does not use it.

```
├─ irm | iex fails with BOM error → see "Script encoding"
```

## Writing the install section

Show one command the reader can copy, e.g.

```bash
npx your-registry-cli@latest add <your-component-url>
```
