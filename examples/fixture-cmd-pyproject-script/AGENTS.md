# pyproject script fixture (triggering)

Detector corpus for the console scripts a pyproject.toml declares, read from the
repository map (#438). Every finding here is expected;
`fixture-cmd-pyproject-script-clean` holds the twin that must stay clean.
`pyproject.toml` declares `acme-serve` and `acme-migrate`.

## A misspelled script

```sh
uv run acme-sevre --port 8000
```

A `warning`: no script is named `acme-sevre`, and it is one swapped pair of
letters from `acme-serve`, which `pyproject.toml` declares.

Use `poetry run acme-migarte` after changing a model.

A `warning`, for the same reason: `acme-migrate` is the script declared.

## Not a declared script, and not reported

```sh
uv run pytest
uv run acme-worker
```

`uv run <name>` runs any program of the environment, which the repository cannot
list. A name that is not close to a declared script is left alone.
