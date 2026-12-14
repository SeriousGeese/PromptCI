#!/bin/sh
# Tags the release; CI publishes from the tag.
git tag "v$1"
git push origin "v$1"
