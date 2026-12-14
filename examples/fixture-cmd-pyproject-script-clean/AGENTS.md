# pyproject script fixture (clean twin)

The twin of `fixture-cmd-pyproject-script`: nothing here may be reported (#438).

## Scripts that exist

```sh
uv run acme-serve --port 8000
uv run --frozen acme-migrate
```

Use `poetry run acme-migrate` after changing a model.

## Programs of the environment

```sh
uv run pytest
uv run acme-worker
uv run --package acme-tools acme-sevre
```

The last line runs in another package (`--package`), so it is not judged here.
