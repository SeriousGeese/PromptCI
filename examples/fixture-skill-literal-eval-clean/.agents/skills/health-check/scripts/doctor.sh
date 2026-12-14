#!/bin/bash
# Every condition the check function evaluates is written out below.
ok=1
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; ok=0; fi; }
check "build output present" '[[ -d "$PWD/dist" ]]'
check "lockfile present" \
  '[[ -f "$PWD/pnpm-lock.yaml" ]]'
git_available() { command -v git >/dev/null; }
check "git available" git_available
[[ $ok -eq 1 ]] || exit 1
