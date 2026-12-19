#!/bin/sh
# Restore the entry captured before the active managed install. Never touch global lh.
set -eu

die() {
  printf '%s\n' "lh-custom rollback: $*" >&2
  exit 1
}

routing_disabled=false
candidate=
rollback_home=
case $# in
  0) ;;
  1)
    [ "$1" = --routing-disabled ] || die "unknown argument: $1"
    routing_disabled=true
    ;;
  *) die 'usage: rollback.sh [--routing-disabled]' ;;
esac

[ -n "${HOME:-}" ] || die 'HOME must be set'
for command in node sha256sum mktemp readlink stat cut cp cmp chmod mv ln rm grep; do
  command -v "$command" >/dev/null 2>&1 || die "required command is unavailable: $command"
done

cleanup() {
  [ -z "$candidate" ] || rm -f -- "$candidate"
  [ -z "$rollback_home" ] || rm -rf -- "$rollback_home"
}
trap cleanup 0
trap 'cleanup; exit 1' 1 2 15

base="$HOME/.local/share/lh-custom"
releases="$base/releases"
bin="$HOME/.local/bin"
[ -d "$releases" ] && [ -d "$bin" ] || die 'managed lh-custom directories do not exist'
base=$(CDPATH='' cd -- "$base" && pwd -P)
releases="$base/releases"
bin=$(CDPATH='' cd -- "$bin" && pwd -P)
entry="$bin/lh-custom"
rollback_home=$(mktemp -d "${TMPDIR:-/tmp}/lh-custom-rollback.XXXXXXXX")

[ -L "$entry" ] || die 'lh-custom is not a managed symlink; refusing to overwrite it'
active_target=$(readlink -- "$entry")
case $active_target in
  "$releases"/*/node_modules/.bin/lh-custom) ;;
  *) die 'lh-custom points outside the managed release directory' ;;
esac
release=${active_target%/node_modules/.bin/lh-custom}
[ "$active_target" = "$release/node_modules/.bin/lh-custom" ] ||
  die 'lh-custom does not point to a managed executable'
[ -d "$release/state" ] && [ -d "$release/provenance" ] ||
  die 'active release has no retained installation metadata'
release_real=$(readlink -f -- "$release" 2>/dev/null || true)
[ "$release_real" = "$release" ] || die 'active release path is not canonical'

read_value() {
  cat -- "$release/state/$1"
}

package_version=$(read_value package-version)
record_cli=$(read_value cli-path)
previous_kind=$(read_value previous-kind)
previous_raw=$(read_value previous-raw-target)
previous_sha=$(read_value previous-sha256)
previous_mode=$(read_value previous-mode)
previous_version=$(read_value previous-version)
previous_record=$(read_value previous-record)
previous_managed=$(cat -- "$release/state/previous-managed" 2>/dev/null || true)
previous_mutable=$(read_value previous-mutable)

derived_managed=$(node -e \
  'const path = require("node:path"); const value = path.resolve(process.argv[2], process.argv[1]); const suffix = `${path.sep}node_modules${path.sep}.bin${path.sep}lh-custom`; if (!value.endsWith(suffix)) process.exit(1); process.stdout.write(value.slice(0, -suffix.length))' \
  "$previous_raw" "$bin" 2>/dev/null || true)
case $derived_managed in
  "$releases"/*) previous_managed=true ;;
esac
if [ -n "$previous_record" ]; then
  previous_managed=true
fi
if [ "$previous_managed" = true ]; then
  previous_mutable=false
fi

[ -n "$package_version" ] || die 'active release record has no package version'
[ "$record_cli" = "$active_target" ] || die 'active entry does not match its installation record'

run_version() {
  version_path=$1
  env -i \
    PATH="$PATH" \
    HOME="$rollback_home" \
    LOBEHUB_CLI_HOME="$rollback_home/.lobehub" \
    "$version_path" --version 2>/dev/null
}

entry_still_active() {
  [ -L "$entry" ] && [ "$(readlink -- "$entry")" = "$active_target" ]
}

validate_restored_target() {
  restored_path=$1
  restored_sha=$2
  restored_mutable=$3
  restored_label=$4
  restored_target=$(readlink -f -- "$restored_path" 2>/dev/null || true)
  [ -n "$restored_target" ] && [ -f "$restored_target" ] && [ -x "$restored_target" ] ||
    die 'the previous entry target is missing or not executable; active entry was preserved'
  if [ -n "$restored_sha" ]; then
    restored_actual_sha=$(sha256sum "$restored_target" | cut -d ' ' -f 1)
    if [ "$restored_actual_sha" != "$restored_sha" ]; then
      if [ "$restored_mutable" = true ]; then
        printf '%s\n' \
          "Warning: previous $restored_label target changed since installation." >&2
      else
        die 'previous managed target SHA changed; active entry was preserved before execution'
      fi
    fi
  fi
}

check_restored_version() {
  restored_path=$1
  restored_expected=$2
  restored_mutable=$3
  restored_label=$4
  restored_version=$(run_version "$restored_path") ||
    die 'the previous entry failed its version check; active entry was preserved'
  printf '%s\n' "$restored_version" | grep -Eq '^[0-9A-Za-z][0-9A-Za-z._+-]*$' ||
    die 'the previous entry returned an invalid version; active entry was preserved'
  if [ -n "$restored_expected" ] && [ "$restored_version" != "$restored_expected" ]; then
    if [ "$restored_mutable" = true ]; then
      printf '%s\n' \
        "Warning: previous $restored_label changed from $restored_expected to $restored_version." >&2
    else
      die "previous entry reports '$restored_version' instead of recorded '$restored_expected'; active entry was preserved"
    fi
  fi
}

case $previous_kind in
  none)
    if [ "$routing_disabled" != true ]; then
      die 'this was the first install and had no previous entry; disable routing, then rerun with --routing-disabled'
    fi
    entry_still_active || die 'active entry changed during rollback'
    rm -f -- "$entry"
    printf '%s\n' "Removed the first managed lh-custom entry. Release retained: $release"
    ;;

  file)
    backup="$release/previous-entry"
    [ -f "$backup" ] && [ ! -L "$backup" ] || die 'backup for the previous regular-file entry is missing'
    backup_sha=$(sha256sum "$backup" | cut -d ' ' -f 1)
    [ "$backup_sha" = "$previous_sha" ] ||
      die 'backup SHA does not match the recorded previous entry; active entry was preserved'
    candidate=$(mktemp "$bin/.lh-custom-rollback.XXXXXX")
    cp -- "$backup" "$candidate"
    [ -z "$previous_mode" ] || chmod "$previous_mode" "$candidate"
    validate_restored_target "$candidate" "$previous_sha" "$previous_mutable" 'source launcher'
    check_restored_version "$candidate" "$previous_version" "$previous_mutable" 'source launcher'
    entry_still_active || die 'active entry changed during rollback'
    mv -Tf -- "$candidate" "$entry"
    candidate=
    printf '%s\n' "Restored the previous lh-custom file. Release retained: $release"
    ;;

  symlink)
    [ -n "$previous_raw" ] || die 'previous symlink target is missing from metadata'
    if [ "$previous_managed" = true ] && [ -z "$previous_record" ]; then
      die 'previous managed release record is missing; active entry was preserved before execution'
    fi
    if [ -n "$previous_record" ]; then
      printf '%s\n' "$previous_sha" | grep -Eq '^[0-9a-f]{64}$' ||
        die 'previous managed target has no valid recorded SHA; active entry was preserved before execution'
      previous_mutable=false
      [ -d "$previous_record/state" ] ||
        die 'previous managed release record is missing; active entry was preserved'
      previous_record_real=$(readlink -f -- "$previous_record" 2>/dev/null || true)
      [ "$previous_record_real" = "$previous_record" ] ||
        die 'previous managed release path is not canonical; active entry was preserved'
      [ "$previous_raw" = "$previous_record/node_modules/.bin/lh-custom" ] ||
        die 'previous managed record does not match the saved symlink; active entry was preserved'
    elif [ "$previous_mutable" != true ]; then
      printf '%s\n' "$previous_sha" | grep -Eq '^[0-9a-f]{64}$' ||
        die 'previous non-mutable symlink has no valid recorded SHA; active entry was preserved before execution'
    fi
    candidate=$(mktemp "$bin/.lh-custom-rollback.XXXXXX")
    rm -f -- "$candidate"
    ln -s -- "$previous_raw" "$candidate"
    validate_restored_target "$candidate" "$previous_sha" "$previous_mutable" 'source-linked entry'
    if [ -n "$previous_record" ]; then
      candidate_target=$(readlink -f -- "$candidate" 2>/dev/null || true)
      case $candidate_target in
        "$previous_record"/*) ;;
        *) die 'previous managed target resolves outside its recorded release; active entry was preserved' ;;
      esac
    fi
    check_restored_version "$candidate" "$previous_version" "$previous_mutable" 'source-linked entry'
    entry_still_active || die 'active entry changed during rollback'
    mv -Tf -- "$candidate" "$entry"
    candidate=
    printf '%s\n' "Restored the previous lh-custom symlink. Release retained: $release"
    ;;

  *)
    die "unknown previous-entry kind in installation metadata: $previous_kind"
    ;;
esac
