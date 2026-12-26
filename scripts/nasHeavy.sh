#!/bin/sh
# Opt in per Linux account. Keep the lock outside all worktrees.
set -eu
dir=${HOME:-}/.config/lobehub
# Reject before queuing, even when memory is currently available.
if [ -n "${HOME:-}" ] && [ -f "$dir/no-type-check" ]; then
  case ${npm_lifecycle_event:-} in
    type-check|type-check:tsc|lint)
      echo '[NAS] Full type-check disabled. Use CI or a separate builder. Run bun run check --lint --test on changed files locally.' >&2
      exit 78 ;;
  esac
fi
# The aggregate lint command later acquires the lock through type-check.
if [ "${1:-}" = --preflight ]; then exit 0; fi
if [ -n "${HOME:-}" ] && [ -f "$dir/serialize-heavy" ]; then
  if [ -f "$dir/no-next" ]; then
    case ${npm_lifecycle_event:-} in
      dev|dev:next|dev:bun|build|build:docker|build:raw|build:next|build:next:raw)
        echo '[NAS] Next.js compilation disabled. Use a separate builder or CI.' >&2
        exit 78 ;;
    esac
  fi
  wait_seconds=${NAS_HEAVY_WAIT:-600}
  exec 9>>"$dir/heavy.lock"
  if ! flock -n 9; then
    echo "[NAS] ${npm_lifecycle_event:-$1} waiting up to ${wait_seconds}s for $(cat "$dir/heavy.lock")" >&2
    flock -E 75 -w "$wait_seconds" 9 || {
      status=$?
      echo "[NAS] Lock unavailable. Check the running dev server or build before retrying." >&2
      exit "$status"
    }
  fi
  printf '%s pid=%s cwd=%s\n' "${npm_lifecycle_event:-$1}" "$$" "$PWD" >"$dir/heavy.lock"
  if [ -f "$dir/memory-guard" ]; then
    available=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
    if ! [ "${available:-0}" -ge 2097152 ]; then
      echo '[NAS] Less than 2 GiB available. Retry later or use CI.' >&2
      exit 75
    fi
    exec systemd-run --user --scope --quiet -p MemoryHigh=3584M -p MemoryMax=4G \
      -p MemorySwapMax=128M -p OOMPolicy=kill -- "$@"
  fi
fi
# Keep the descriptor open across exec, including for foreground dev servers.
exec "$@"
