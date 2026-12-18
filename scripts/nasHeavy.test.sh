#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
HOME=$(mktemp -d)
export HOME
trap 'rm -rf "$HOME"' EXIT
mkdir -p "$HOME/.config/lobehub"
touch "$HOME/.config/lobehub/serialize-heavy"
for name in dev lint type-check type-check:tsc build dev:next dev:bun build:docker build:raw; do
  node -e 'if (!require("./package.json").scripts[process.argv[1]].startsWith("sh scripts/nasHeavy.sh ")) process.exit(1)' "$name" || { echo "unguarded $name"; exit 1; }
done
run_guard() { sh scripts/nasHeavy.sh "$@"; }
npm_lifecycle_event=lint run_guard --preflight
touch "$HOME/.config/lobehub/no-type-check"
for name in lint type-check type-check:tsc; do
  npm_lifecycle_event=$name run_guard true && exit 1 || [[ $? == 78 ]]
done
[[ ! -e $HOME/.config/lobehub/heavy.lock ]]
run_guard bash -c 'touch "$HOME/ready"; sleep 1; touch "$HOME/done"' &
first=$!
for i in {1..100}; do [[ -f $HOME/ready ]] && break; sleep .02; done
[[ -f $HOME/ready && ! -f $HOME/done ]]
NAS_HEAVY_WAIT=0 run_guard false && exit 1 || [[ $? == 75 ]]
run_guard test -f "$HOME/done"
wait "$first"
run_guard bash -c 'exit 42' && exit 1 || [[ $? == 42 ]]
NAS_HEAVY_WAIT=0 run_guard true
touch "$HOME/.config/lobehub/no-next"
for name in dev dev:next dev:bun build build:docker build:raw build:next build:next:raw; do
  npm_lifecycle_event=$name run_guard true && exit 1 || [[ $? == 78 ]]
done
touch "$HOME/.config/lobehub/memory-guard"
mkdir -p "$HOME/bin"
cat > "$HOME/bin/awk" <<'SH'
#!/bin/sh
echo "$TEST_AVAILABLE_KIB"
SH
cat > "$HOME/bin/systemd-run" <<'SH'
#!/bin/sh
touch "$HOME/launched"
SH
chmod +x "$HOME/bin/awk" "$HOME/bin/systemd-run"
export PATH="$HOME/bin:$PATH"
TEST_AVAILABLE_KIB=2097151 run_guard true 2>"$HOME/error" && exit 1 || [[ $? == 75 ]]
[[ ! -f $HOME/launched ]]
TEST_AVAILABLE_KIB=2097152 run_guard true
[[ -f $HOME/launched ]]
grep -q 'Less than 2 GiB available' "$HOME/error"
printf 'NAS heavy task checks passed\n'
