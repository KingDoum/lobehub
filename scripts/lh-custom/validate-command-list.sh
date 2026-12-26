#!/bin/sh
# Validate the byte-for-byte command manifest and emit the validated contents.
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
manifest=${1:-"$script_dir/channel-commands"}
expected=0bd8b44a8243277dd885185f857f29f44e892b47daed219a0d79c68ebe92df10

if [ ! -f "$manifest" ] || [ ! -r "$manifest" ]; then
  printf '%s\n' "invalid command manifest: $manifest" >&2
  exit 2
fi

payload=$(cat -- "$manifest" && printf x) || exit 2
payload=${payload%x}
actual_line=$(printf '%s' "$payload" | sha256sum) || exit 2
actual=${actual_line%% *}
if [ "$actual" != "$expected" ]; then
  printf '%s\n' "invalid command manifest: $manifest" >&2
  exit 1
fi

printf '%s' "$payload"
