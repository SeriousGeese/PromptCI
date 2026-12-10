---
name: local-preview
description: Starts a local preview server when the user asks to preview the site before a release.
---

# Local preview

Start the preview server and wait until it answers:

```bash
python scripts/preview.py
bash scripts/wait.sh
```

The server inherits your environment and listens on `127.0.0.1:4173` only.
