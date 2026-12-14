# AGENTS.md

A relay server written in Go, with its web client in `src/`.

## Setup

Install Go 1.24, then run `go mod download` and `npm install` once after cloning.

## Commands

- `go build ./...` compiles every package.
- `go test ./...` runs the unit tests. Run it before you say a change is done.
- `go vet ./...` must report nothing.

## Conventions

- Keep each command in its own package under `cmd/`.
- Do not commit secrets or `.env` files.
