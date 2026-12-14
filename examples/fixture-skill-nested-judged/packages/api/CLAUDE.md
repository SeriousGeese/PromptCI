# API package notes

- Keep handlers in `src/handlers/` small; move shared logic into `src/lib/`.
- When a route changes, update its entry in `openapi.yaml` in the same change.
