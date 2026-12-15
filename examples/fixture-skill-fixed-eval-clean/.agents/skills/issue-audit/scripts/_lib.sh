#!/usr/bin/env bash
# Resolve this lib's own path in zsh and bash. Each eval runs one fixed single-quoted line.
if [ -n "${ZSH_VERSION-}" ]; then
    eval '_audit_lib_self="${(%):-%x}"'
elif [ -n "${BASH_VERSION-}" ]; then
    _audit_lib_self="${BASH_SOURCE[0]}"
else
    _audit_lib_self="$0"
fi
_audit_dir="$(cd "$(dirname "$_audit_lib_self")" && pwd)"
eval "set -o pipefail"
eval 'echo "ready to evaluate"'

audit_list_issues() {
    curl -fsS -H "Authorization: Bearer ${AUDIT_TOKEN:?}" "https://tracker.example/api/issues?state=open"
}
