# Agent Guidelines

Triggering fixture for the `.promptci/` gitignore check (#370): this repository keeps a
committed `.promptci/config.json`, so it uses PromptCI, and its `.gitignore` has no entry for
`.promptci`, so the scan reports "Missing .promptci/ ignore in .gitignore".

## How to work here

- Before saying done, run `npm test`. Work is not complete until it passes.
