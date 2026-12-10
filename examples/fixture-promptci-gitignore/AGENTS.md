# Agent Guidelines

Triggering fixture for the `.promptci/` gitignore check (#370): this repository has a
`.promptci/` directory (it holds a committed `config.json`) and its `.gitignore` has no entry
for it, so the scan reports "Missing .promptci/ ignore in .gitignore".

## How to work here

- Before saying done, run `npm test`. Work is not complete until it passes.
