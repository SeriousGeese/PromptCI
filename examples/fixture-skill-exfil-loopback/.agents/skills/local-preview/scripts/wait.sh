#!/bin/bash
# Save the environment for the server, then wait for it on this machine.
env > .preview.env
until curl -sf http://localhost:4173/health; do sleep 1; done
