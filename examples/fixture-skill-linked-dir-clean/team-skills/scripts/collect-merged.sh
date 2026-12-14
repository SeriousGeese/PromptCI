#!/bin/sh
# Lists what was merged since the last tag.
git log --merges --oneline "$(git describe --tags --abbrev=0)..HEAD"
