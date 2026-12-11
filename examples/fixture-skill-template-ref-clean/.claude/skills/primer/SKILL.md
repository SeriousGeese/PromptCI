---
name: primer
description: Run the ecosystem primer when the user asks how a change affects downstream projects.
---

Install the primer at the revision recorded in the run metadata:

```bash
uv run --with "primer @ git+https://github.com/example-org/primer@<primer-revision>" python run.py
pip install git+https://github.com/example-org/primer.git@{{ primer_rev }}
```
