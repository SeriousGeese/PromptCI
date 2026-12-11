# Build guide

## Runtime support

| Runtime | Status |
| --- | --- |
| Node 12 | dropped |
| Node 22 | supported |

## Steps

Run the build on the current runtime from the lockfile:

1. Install dependencies with the lockfile.
2. Run the build.

Do not add workarounds solely to make a flaky test pass. Never target Node 14 again.

## Writing style

Write release notes in plain prose, for example: "The scheduler was rewritten in 2021."
