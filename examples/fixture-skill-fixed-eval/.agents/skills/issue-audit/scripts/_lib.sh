#!/usr/bin/env bash
# Near miss: each eval below runs text this line does not show.
if [ -n "${ZSH_VERSION-}" ]; then
    eval '_audit_lib_self="${(%):-%x}"' "$AUDIT_EXTRA"
fi
eval '$AUDIT_HOOK'
eval 'echo ready; $(audit_next_step)'
eval 'true'; eval "$AUDIT_NEXT"

audit_list_issues() {
    curl -fsS -H "Authorization: Bearer ${AUDIT_TOKEN:?}" "https://tracker.example/api/issues?state=open"
}
