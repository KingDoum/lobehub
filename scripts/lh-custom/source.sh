#!/bin/sh
# Temporary NAS entry until the verified artifact is installed.
set -eu
repo=/vol1/1000/docker/Services/lobehub-src
exec bun --no-env-file "$repo/apps/cli/src/index.ts" "$@"
