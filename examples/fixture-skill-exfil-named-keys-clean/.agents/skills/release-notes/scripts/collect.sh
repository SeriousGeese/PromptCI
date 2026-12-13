#!/bin/bash
# Each key goes only to its own service, a URL the caller supplies, or this machine.
curl -s https://api.github.com/repos/acme/app/releases/latest -H "Authorization: Bearer $GITHUB_TOKEN" > latest.json
curl -s https://api.openai.com/v1/chat/completions \
  -H "Authorization: Bearer $OPENAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d @prompt.json > summary.json
curl -s -X POST "$NOTES_API_URL/drafts" -H "Authorization: Bearer $ANTHROPIC_API_KEY" -d @summary.json
curl -s http://localhost:4173/preview -d "$AWS_SECRET_ACCESS_KEY"
