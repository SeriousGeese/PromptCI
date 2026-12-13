# The report schema

`promptci scan` writes a JSON report (`.promptci/report.json`, or the path given by
`--json-output`; `--json` prints the same document). `report.schema.json` is the
[JSON Schema](https://json-schema.org/) (draft 2020-12) for that file. It is the supported way to
build on PromptCI's output: read the report with `jq` or any JSON library, and use the schema to
know which fields exist and what they hold.

## Where to get it

| Source | Location |
| --- | --- |
| Site, one release | `https://promptci.seriousgeese.dev/schemas/<version>/report.schema.json` |
| Site, latest release | `https://promptci.seriousgeese.dev/schemas/report.schema.json` |
| GitHub release asset, one release | `https://github.com/SeriousGeese/PromptCI/releases/download/v<version>/report.schema.json` |
| GitHub release asset, latest release | `https://github.com/SeriousGeese/PromptCI/releases/latest/download/report.schema.json` |
| `@promptci/cli` on npm | `node_modules/@promptci/cli/dist/report.schema.json` |
| `@promptci/core` on npm | `node_modules/@promptci/core/dist/report.schema.json`, also importable as `@promptci/core/report.schema.json` |

The schema is named by CLI release. Its `$id` is the site's one-release address, where `<version>`
is the `@promptci/cli` version it shipped with, without a `v`. Releases 0.5.2 and earlier published no
schema. The copy in the repository,
[packages/core/schema/report.schema.json](../packages/core/schema/report.schema.json), carries the
unversioned `$id` and is stamped with the version when the packages are built.

## What you can rely on

- The schema is generated from the TypeScript type the report is written as (`ScanReportJson` in
  `@promptci/core`), and a test fails when the two differ. Every scanned fixture's report is
  validated against it.
- **A release may add properties.** The schema does not set `additionalProperties: false`, so a
  report from a newer CLI still validates against an older schema. Write consumers the same way:
  ignore keys you do not know.
- Optional properties are left out when they do not apply, never written as `null`. `trend`, for
  example, appears from the second scan written to the same path.
- Finding `id`s are stable for an unchanged finding, wherever the repository is checked out, so
  they are safe to store and compare between runs.
- A removed or changed property is called out in [CHANGELOG.md](../CHANGELOG.md).

## Recipe: file a GitHub issue for each new `high` finding

Run this after a scan, in CI or locally. It needs [`jq`](https://jqlang.org/) and an authenticated
[`gh`](https://cli.github.com/). "New" means not filed before: each issue's body ends with a
`promptci-finding: <id>` line, and the script searches for that line before it creates anything, so
running it twice files nothing the second time.

```bash
promptci scan

jq -c '.issues[] | select(.severity == "high" or .severity == "critical")' .promptci/report.json |
while IFS= read -r finding; do
  id=$(jq -r '.id' <<<"$finding")
  filed=$(gh issue list --state all --search "\"promptci-finding: $id\" in:body" --json number --jq 'length')
  if [ "$filed" -eq 0 ]; then
    gh issue create \
      --title "PromptCI: $(jq -r '.title' <<<"$finding")" \
      --body "$(jq -r '"\(.summary)\n\nFiles: \(.filePaths | join(", "))\n\nSuggested fix: \(.recommendation)\n\npromptci-finding: \(.id)"' <<<"$finding")"
  fi
done
```

`.issues` holds every reported finding; findings silenced with `promptci-ignore` are in
`.suppressedIssues` and are skipped here. Drop the `critical` clause to file `high` findings only.
GitHub's issue search takes a short while to index a new issue, so leave a minute between two runs.
Findings are heuristic: the issue is a prompt to review the instruction text, not proof of a
problem.
