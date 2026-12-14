#!/bin/bash
# Near miss: the last check evaluates a condition that comes from the environment.
ok=1
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; ok=0; fi; }
check "build output present" '[[ -d "$PWD/dist" ]]'
check "lockfile present" '[[ -f "$PWD/pnpm-lock.yaml" ]]'
check "extra condition" "$EXTRA_CHECK"
[[ $ok -eq 1 ]] || exit 1
