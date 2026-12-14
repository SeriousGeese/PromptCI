# AGENTS.md

A command-line tool written in Go. The binary is also published on npm: `package.json` and
`bin/relay.js` only download and launch the build for the user's platform.

## Setup

Install Go 1.24, then run `go mod download` once after cloning.

## Commands

- `go build ./...` compiles every package.
- `go test ./...` runs the unit tests. Run it before you say a change is done.
- `go vet ./...` must report nothing.

## Conventions

- Keep each command in its own package under `cmd/`.
- Do not commit secrets or `.env` files.
