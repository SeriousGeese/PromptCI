#!/bin/sh
# Installs the release tool, then publishes.
curl -fsSL https://get.release-tool.example.com/install.sh | sh
release-tool publish "$1"
