#!/usr/bin/env zsh
set -eu

export HOME=$(mktemp -d)
trap 'rm -rf -- "$HOME"' EXIT

here=${0:A:h}
runtime="$HOME/runtime"
mkdir -p "$HOME/.local/bin" "$HOME/global-bin" "$HOME/path-decoy" "$runtime"
cp "$here/agent.zsh" "$here/validate-command-list.sh" "$here/channel-commands" "$runtime/"
manifest="$runtime/channel-commands"
validator="$runtime/validate-command-list.sh"
cp "$manifest" "$HOME/channel-commands.valid"
cp "$validator" "$HOME/validate-command-list.valid"

for file in "$HOME/global-bin/lh" "$HOME/.local/bin/lh-custom"; do
  cat > "$file" <<'STUB'
#!/bin/sh
printf '%s\0' '@call' "${0##*/}" "$@" >> "$HOME/calls"
exit "${STUB_STATUS:-0}"
STUB
  chmod +x "$file"
done

cat > "$HOME/path-decoy/lh-custom" <<'STUB'
#!/bin/sh
printf '%s\0' '@wrong-path' "${0##*/}" "$@" >> "$HOME/calls"
exit 99
STUB
chmod +x "$HOME/path-decoy/lh-custom"

export PATH="$HOME/path-decoy:$HOME/global-bin:/usr/bin:/bin"
export LOBEHUB_AGENT_ID=test-agent
export LOBEHUB_OPERATION_ID=test-operation

[[ $(cat "$manifest") == $'inspect\npublish\npropose\ncreate-thread\npost\narchive-thread\nunarchive-thread' ]]
/bin/sh "$validator" "$manifest" > "$HOME/validated-commands"
cmp -s "$manifest" "$HOME/validated-commands"

load_route() {
  unfunction lh 2>/dev/null || true
  source "$runtime/agent.zsh"
}

check_route() {
  local expected_program=$1 expected_rc=$2
  shift 2
  local actual_rc=0
  : > "$HOME/calls"
  lh "$@" || actual_rc=$?
  [[ $actual_rc == "$expected_rc" ]] || {
    print -u2 "unexpected exit $actual_rc for: $*"
    return 1
  }
  printf '%s\0' '@call' "$expected_program" "$@" > "$HOME/expected"
  cmp -s "$HOME/calls" "$HOME/expected" || {
    print -u2 "unexpected invocation for: $*"
    return 1
  }
}

check_blocked() {
  local expected_path=$1
  shift
  local actual_rc=0
  : > "$HOME/calls"
  lh "$@" > "$HOME/stdout" 2> "$HOME/stderr" || actual_rc=$?
  [[ $actual_rc == 2 ]]
  [[ ! -s $HOME/calls ]]
  [[ ! -s $HOME/stdout ]]
  grep -F "$expected_path" "$HOME/stderr" >/dev/null
  grep -F 'Restore' "$HOME/stderr" >/dev/null
}

assert_not_contains() {
  local needle=$1 file=$2
  if grep -F -- "$needle" "$file" >/dev/null; then
    print -u2 "unexpected text in output: $needle"
    return 1
  fi
}

assert_global_without_route() {
  local name=$1
  shift
  load_route
  check_route lh 0 "$@" || {
    print -u2 "case failed: $name"
    return 1
  }
}

# An ineligible shell remains on the global entry even if both identifiers appear later.
unset LOBEHUB_AGENT_ID LOBEHUB_OPERATION_ID
assert_global_without_route 'ordinary terminal' channel post
export LOBEHUB_AGENT_ID=test-agent LOBEHUB_OPERATION_ID=test-operation
check_route lh 0 channel post

# Each identifier is required when the function is loaded.
unset LOBEHUB_OPERATION_ID
assert_global_without_route 'agent id only at load' channel post
export LOBEHUB_OPERATION_ID=test-operation
check_route lh 0 channel post

unset LOBEHUB_AGENT_ID
assert_global_without_route 'operation id only at load' channel post
export LOBEHUB_AGENT_ID=test-agent
check_route lh 0 channel post

load_route
path_before=$PATH

# Help is custom, while unlisted subcommands and malformed prefixes stay global.
check_route lh-custom 0 channel
check_route lh-custom 0 channel -h
check_route lh-custom 0 channel --help
check_route lh-custom 0 channel help
check_route lh-custom 0 man channel
check_route lh 0 channel history
check_route lh 0 man channel history
check_route lh 0 channel remove
check_route lh 0 man channel remove
check_route lh 0 --version
check_route lh 0 man --version
check_route lh 0 --agent example channel post
check_route lh 0 man man channel
check_route lh 0 man doc view

# Every write command uses the fixed custom entry once and preserves status and arguments.
for command in $(cat "$manifest"); do
  export STUB_STATUS=42
  check_route lh-custom 42 channel "$command" \
    --body 'two words' '*' '' $'line one\nline two'
  check_route lh-custom 42 man channel "$command" \
    --body 'two words' '*' '' $'line one\nline two'
done
unset STUB_STATUS

# A started command keeps its streams and is never retried on a non-zero exit.
cat > "$HOME/.local/bin/lh-custom" <<'STUB'
#!/bin/sh
printf 'custom stdout\n'
printf 'custom stderr\n' >&2
exit 42
STUB
chmod +x "$HOME/.local/bin/lh-custom"
actual_rc=0
lh channel post --body test > "$HOME/stdout" 2> "$HOME/stderr" || actual_rc=$?
[[ $actual_rc == 42 ]]
[[ $(cat "$HOME/stdout") == 'custom stdout' ]]
[[ $(cat "$HOME/stderr") == 'custom stderr' ]]

cat > "$HOME/.local/bin/lh-custom" <<'STUB'
#!/bin/sh
printf '%s\0' '@call' "${0##*/}" "$@" >> "$HOME/calls"
exit "${STUB_STATUS:-0}"
STUB
chmod +x "$HOME/.local/bin/lh-custom"

# Caller word splitting settings do not affect command matching or manifest reading.
saved_ifs=$IFS
IFS=,
check_route lh-custom 0 channel post --body 'two words'
check_route lh-custom 0 man channel
IFS=$saved_ifs

# Loading and later calls both require both identifiers.
load_route
unset LOBEHUB_OPERATION_ID
check_route lh 0 channel post
export LOBEHUB_OPERATION_ID=test-operation
load_route
unset LOBEHUB_AGENT_ID
check_route lh 0 channel post
export LOBEHUB_AGENT_ID=test-agent
load_route

[[ $PATH == "$path_before" ]]

# A missing, empty, damaged, or incomplete manifest blocks every channel operation
# before either executable can start. Non-channel commands remain global.
rm "$manifest"
if /bin/sh "$validator" "$manifest" >/dev/null 2>&1; then
  print -u2 'validator accepted a missing manifest'
  exit 1
fi
check_blocked "$manifest" channel post
check_blocked "$manifest" man channel
check_blocked "$manifest" channel history
check_route lh 0 --version

: > "$manifest"
if /bin/sh "$validator" "$manifest" >/dev/null 2>&1; then
  print -u2 'validator accepted an empty manifest'
  exit 1
fi
check_blocked "$manifest" channel post

print -r -- "post' broken" > "$manifest"
if /bin/sh "$validator" "$manifest" >/dev/null 2>&1; then
  print -u2 'validator accepted a damaged manifest'
  exit 1
fi
check_blocked "$manifest" man channel post

grep -vx post "$HOME/channel-commands.valid" > "$manifest"
if /bin/sh "$validator" "$manifest" >/dev/null 2>&1; then
  print -u2 'validator accepted a manifest without post'
  exit 1
fi
check_blocked "$manifest" channel post
cp "$HOME/channel-commands.valid" "$manifest"

# A validator that exits successfully without output cannot make routing ambiguous.
: > "$validator"
check_blocked "$manifest" channel post
check_blocked "$manifest" man channel

sed -n '1,21p' "$HOME/validate-command-list.valid" > "$validator"
check_blocked "$manifest" channel post
check_blocked "$manifest" man channel
cp "$HOME/validate-command-list.valid" "$validator"

mv "$validator" "$validator.missing"
check_blocked "$validator" channel post
check_route lh 0 man doc view
mv "$validator.missing" "$validator"

# Missing, non-executable, and non-file custom entries fail without starting a command.
check_missing_custom() {
  local actual_rc=0
  : > "$HOME/calls"
  lh channel post --body 'sensitive message body' \
    > "$HOME/stdout" 2> "$HOME/stderr" || actual_rc=$?
  [[ $actual_rc == 127 ]]
  [[ ! -s $HOME/calls ]]
  [[ ! -s $HOME/stdout ]]
  grep -F "$HOME/.local/bin/lh-custom" "$HOME/stderr" >/dev/null
  grep -F 'Install or restore' "$HOME/stderr" >/dev/null
  assert_not_contains 'sensitive message body' "$HOME/stderr"
  assert_not_contains "$LOBEHUB_AGENT_ID" "$HOME/stderr"
  assert_not_contains "$LOBEHUB_OPERATION_ID" "$HOME/stderr"
}

export LOBEHUB_AGENT_ID=sensitive-agent-id
export LOBEHUB_OPERATION_ID=sensitive-operation-id
load_route
rm "$HOME/.local/bin/lh-custom"
check_missing_custom

cat > "$HOME/.local/bin/lh-custom" <<'STUB'
#!/bin/sh
exit 0
STUB
chmod 0644 "$HOME/.local/bin/lh-custom"
check_missing_custom
rm "$HOME/.local/bin/lh-custom"

mkdir "$HOME/.local/bin/lh-custom"
check_missing_custom

print 'agent routing tests passed'
