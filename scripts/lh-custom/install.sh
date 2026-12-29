#!/bin/sh
# Install a verified custom CLI into the user's home. Never touch the global lh.
set -eu

script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
repository=
run_id=
commit=
artifact_zip=
work=
release=
next_link=
installed=0

usage() {
  cat >&2 <<'EOF'
Usage: install.sh --repository <owner/repo> --run-id <id> --commit <40-hex>
                  [--artifact-zip <downloaded-actions-artifact.zip>]
EOF
}

die() {
  printf '%s\n' "lh-custom install: $*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case $1 in
    --repository|--run-id|--commit|--artifact-zip)
      [ "$#" -ge 2 ] || { usage; die "$1 requires a value"; }
      case $1 in
        --repository) [ -z "$repository" ] || die '--repository may only be given once'; repository=$2 ;;
        --run-id) [ -z "$run_id" ] || die '--run-id may only be given once'; run_id=$2 ;;
        --commit) [ -z "$commit" ] || die '--commit may only be given once'; commit=$2 ;;
        --artifact-zip) [ -z "$artifact_zip" ] || die '--artifact-zip may only be given once'; artifact_zip=$2 ;;
      esac
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage
      die "unknown argument: $1"
      ;;
  esac
done

[ -n "${HOME:-}" ] || die 'HOME must be set'
[ -n "$repository" ] && [ -n "$run_id" ] && [ -n "$commit" ] || { usage; die 'missing required source arguments'; }
printf '%s\n' "$repository" | grep -Eq '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' ||
  die 'repository must be an owner/name pair'
printf '%s\n' "$run_id" | grep -Eq '^[0-9]+$' || die 'run id must be numeric'
printf '%s\n' "$commit" | grep -Eq '^[0-9a-f]{40}$' || die 'commit must be a full lowercase git commit id'

cleanup() {
  set +e
  [ -z "$next_link" ] || rm -f -- "$next_link"
  if [ "$installed" -eq 0 ] && [ -n "$release" ]; then
    rm -rf -- "$release"
  fi
  [ -z "$work" ] || rm -rf -- "$work"
}
trap cleanup 0
trap 'cleanup; exit 1' 1 2 15

for command in gh node npm tar unzip sha256sum mktemp readlink stat cut cp cmp mv ln grep; do
  command -v "$command" >/dev/null 2>&1 || die "required command is unavailable: $command"
done

commands=$(/bin/sh "$script_dir/validate-command-list.sh" "$script_dir/channel-commands")
[ -n "$commands" ] || die 'command list validator returned no commands'

work=$(mktemp -d "${TMPDIR:-/tmp}/lh-custom-install.XXXXXXXX")
mkdir -p "$work/home" "$work/npm-home" "$work/npm-cache" "$work/run-home"
touch "$work/empty-user-npmrc" "$work/empty-global-npmrc"

gh api "repos/$repository/actions/runs/$run_id" > "$work/run.json" 2>/dev/null ||
  die 'could not read the trusted workflow run'
gh api --paginate --slurp "repos/$repository/actions/runs/$run_id/artifacts?per_page=100" \
  > "$work/artifacts.json" 2>/dev/null ||
  die 'could not read artifacts for the trusted workflow run'

artifact_info=$(node "$script_dir/verify-artifact.mjs" provenance \
  "$work/run.json" "$work/artifacts.json" "$repository" "$run_id" "$commit") ||
  die 'workflow, artifact, or target commit provenance is invalid'
set -- $artifact_info
[ "$#" -eq 2 ] || die 'provenance verification returned an invalid result'
artifact_id=$1
artifact_digest=$2

zip_file=$artifact_zip
if [ -z "$zip_file" ]; then
  zip_file="$work/artifact.zip"
  gh api "repos/$repository/actions/artifacts/$artifact_id/zip" > "$zip_file" 2>/dev/null ||
    die 'could not download the verified workflow artifact'
fi
[ -f "$zip_file" ] || die "artifact zip is not a regular file: $zip_file"

zip_hash_line=$(sha256sum "$zip_file")
zip_hash=${zip_hash_line%% *}
[ "sha256:$zip_hash" = "$artifact_digest" ] ||
  die 'downloaded artifact zip does not match the digest reported by GitHub'

unzip -Z1 "$zip_file" > "$work/zip-files" || die 'could not list the artifact zip'
tgz_name=$(node "$script_dir/verify-artifact.mjs" zip-list "$work/zip-files")
mkdir -p "$work/artifact"
unzip -q "$zip_file" -d "$work/artifact" || die 'could not extract the artifact zip'
if find "$work/artifact" -mindepth 1 ! -type f -print | grep -q .; then
  die 'artifact zip contains a non-file entry'
fi

tgz="$work/artifact/$tgz_name"
tar -tzf "$tgz" > "$work/tar-files" || die 'could not inspect the package archive'
node "$script_dir/verify-artifact.mjs" tar-list "$work/tar-files" ||
  die 'package archive contents are invalid'
tar -xOf "$tgz" package/package.json > "$work/package.json" ||
  die 'package archive has no package.json'
package_version=$(node "$script_dir/verify-artifact.mjs" package \
  "$work/package.json" "$work/artifact/BUILD-INFO" "$work/artifact" "$tgz_name" \
  "$commit" "$script_dir/channel-commands") ||
  die 'package metadata or recorded build evidence is invalid'

base="$HOME/.local/share/lh-custom"
releases="$base/releases"
mkdir -p "$base" "$releases" "$HOME/.local/bin"
base=$(CDPATH='' cd -- "$base" && pwd -P)
releases="$base/releases"
bin=$(CDPATH='' cd -- "$HOME/.local/bin" && pwd -P)
entry="$bin/lh-custom"

release=$(mktemp -d "$releases/release.XXXXXXXX")
mkdir -p "$release/provenance" "$release/state"
cp "$work/package.json" "$release/provenance/package.json"
cp "$work/artifact/BUILD-INFO" "$release/provenance/BUILD-INFO"
cp "$work/artifact/SHA256SUMS" "$release/provenance/SHA256SUMS"
cp "$work/artifact/pnpm-lock-root.yaml" "$release/provenance/pnpm-lock-root.yaml"
cp "$work/artifact/pnpm-lock-cli.yaml" "$release/provenance/pnpm-lock-cli.yaml"

HOME="$work/npm-home" \
npm_config_userconfig="$work/empty-user-npmrc" \
npm_config_globalconfig="$work/empty-global-npmrc" \
npm_config_cache="$work/npm-cache" \
npm_config_update_notifier=false \
npm_config_loglevel=error \
  npm install --prefix "$release" --ignore-scripts --no-audit --no-fund "$tgz" ||
  die 'isolated npm install failed'

installed_package="$release/node_modules/lh-custom/package.json"
cli="$release/node_modules/.bin/lh-custom"
test -f "$installed_package" || die 'installed package metadata is missing'
test -x "$cli" || die 'installed lh-custom executable is missing'
test ! -e "$release/node_modules/.bin/lh" || die 'package unexpectedly installed a global lh alias'
test ! -e "$release/node_modules/.bin/lobe" || die 'package unexpectedly installed lobe'
test ! -e "$release/node_modules/.bin/lobehub" || die 'package unexpectedly installed lobehub'

node - "$work/package.json" "$installed_package" <<'JS' ||
const assert = require('node:assert/strict');
const fs = require('node:fs');
assert.deepStrictEqual(
  JSON.parse(fs.readFileSync(process.argv[3], 'utf8')),
  JSON.parse(fs.readFileSync(process.argv[2], 'utf8')),
  'installed package metadata differs from the verified package',
);
JS
  die 'installed package metadata differs from the verified package'

real_cli=$(node -e \
  'const fs = require("node:fs"); process.stdout.write(fs.realpathSync(process.argv[1]))' \
  "$cli") || die 'could not resolve the installed executable'
case $real_cli in
  "$release"/*) ;;
  *) die 'installed executable resolves outside its release directory' ;;
esac
[ -f "$real_cli" ] && [ -x "$real_cli" ] || die 'installed executable is not a regular executable file'

run_cli() {
  run_path=$1
  shift
  env -i \
    PATH="$PATH" \
    HOME="$work/run-home" \
    LOBEHUB_CLI_HOME="$work/run-home/.lobehub" \
    "$run_path" "$@"
}

installed_version=$(run_cli "$cli" --version 2>/dev/null) ||
  die 'installed CLI failed its isolated --version check'
[ "$installed_version" = "$package_version" ] ||
  die "installed runtime version '$installed_version' does not match package '$package_version'"

while IFS= read -r command; do
  [ -n "$command" ] || continue
  run_cli "$cli" channel "$command" --help > "$work/help.txt" ||
    die "installed CLI failed channel $command --help"
  grep -F "lh channel $command" "$work/help.txt" >/dev/null ||
    die "channel $command help did not show the expected command"
  run_cli "$cli" man channel "$command" > "$work/help.txt" ||
    die "installed CLI failed man channel $command"
  grep -F "lh channel $command" "$work/help.txt" >/dev/null ||
    die "channel $command manual did not show the expected command"
done <<EOF
$commands
EOF

previous_kind=none
previous_raw=
previous_resolved=
previous_sha=
previous_mode=
previous_version=
previous_record=
previous_managed=false
previous_mutable=false

is_source_launcher() {
  grep -Fq 'apps/cli/src/index.ts' "$1" &&
    grep -Eq 'bun[[:space:]]+--no-env-file' "$1"
}

if [ -L "$entry" ]; then
  previous_kind=symlink
  previous_raw=$(readlink -- "$entry")
  previous_resolved=$(readlink -f -- "$entry" 2>/dev/null || true)
  previous_mode=$(stat -c '%a' -L -- "$entry" 2>/dev/null || true)
  if [ -n "$previous_resolved" ] && [ -f "$previous_resolved" ]; then
    previous_sha=$(sha256sum "$previous_resolved" | cut -d ' ' -f 1)
  fi
  cp -P -- "$entry" "$release/previous-entry"
  managed_candidate=$(node -e \
    'const path = require("node:path"); const value = path.resolve(process.argv[2], process.argv[1]); const suffix = `${path.sep}node_modules${path.sep}.bin${path.sep}lh-custom`; if (!value.endsWith(suffix)) process.exit(1); process.stdout.write(value.slice(0, -suffix.length))' \
    "$previous_raw" "$bin" 2>/dev/null || true)
  case $managed_candidate in
    "$releases"/*)
      previous_managed=true
      previous_mutable=false
      if [ -d "$managed_candidate/state" ]; then
        managed_real=$(readlink -f -- "$managed_candidate" 2>/dev/null || true)
        [ "$managed_real" = "$managed_candidate" ] && previous_record=$managed_candidate
      fi
      ;;
  esac
  case $previous_resolved in
    "$releases"/*) ;;
    *) previous_mutable=true ;;
  esac
  if [ "$previous_managed" = true ]; then
    previous_mutable=false
  fi
elif [ -e "$entry" ]; then
  [ -f "$entry" ] || die 'existing lh-custom entry is neither a regular file nor a symlink'
  previous_kind=file
  previous_sha=$(sha256sum "$entry" | cut -d ' ' -f 1)
  previous_mode=$(stat -c '%a' -- "$entry")
  cp -p -- "$entry" "$release/previous-entry"
  if is_source_launcher "$entry"; then
    previous_mutable=true
  fi
fi

if [ -n "$previous_resolved" ] && [ -x "$previous_resolved" ]; then
  previous_version=$(env -i \
    PATH="$PATH" \
    HOME="$work/run-home" \
    LOBEHUB_CLI_HOME="$work/run-home/.lobehub" \
    "$entry" --version 2>/dev/null) || previous_version=
  printf '%s\n' "$previous_version" | grep -Eq '^[0-9A-Za-z][0-9A-Za-z._+-]*$' ||
    previous_version=
elif [ "$previous_kind" = file ] && [ -x "$entry" ]; then
  previous_version=$(env -i \
    PATH="$PATH" \
    HOME="$work/run-home" \
    LOBEHUB_CLI_HOME="$work/run-home/.lobehub" \
    "$entry" --version 2>/dev/null) || previous_version=
  printf '%s\n' "$previous_version" | grep -Eq '^[0-9A-Za-z][0-9A-Za-z._+-]*$' ||
    previous_version=
fi

printf '%s\n' "$package_version" > "$release/state/package-version"
printf '%s\n' "$commit" > "$release/state/git-head"
printf '%s\n' "$cli" > "$release/state/cli-path"
printf '%s\n' "$repository" > "$release/state/source-repository"
printf '%s\n' "$run_id" > "$release/state/source-run-id"
printf '%s\n' "$artifact_id" > "$release/state/source-artifact-id"
printf '%s\n' "$artifact_digest" > "$release/state/artifact-digest"
printf '%s\n' "$previous_kind" > "$release/state/previous-kind"
printf '%s\n' "$previous_raw" > "$release/state/previous-raw-target"
printf '%s\n' "$previous_resolved" > "$release/state/previous-resolved-target"
printf '%s\n' "$previous_sha" > "$release/state/previous-sha256"
printf '%s\n' "$previous_mode" > "$release/state/previous-mode"
printf '%s\n' "$previous_version" > "$release/state/previous-version"
printf '%s\n' "$previous_record" > "$release/state/previous-record"
printf '%s\n' "$previous_managed" > "$release/state/previous-managed"
printf '%s\n' "$previous_mutable" > "$release/state/previous-mutable"

entry_unchanged() {
  case $previous_kind in
    none) [ ! -e "$entry" ] && [ ! -L "$entry" ] ;;
    file) [ -f "$entry" ] && [ ! -L "$entry" ] && cmp -s "$entry" "$release/previous-entry" ;;
    symlink) [ -L "$entry" ] && [ "$(readlink -- "$entry")" = "$previous_raw" ] ;;
  esac
}

next_link=$(mktemp "$bin/.lh-custom-next.XXXXXX")
rm -f -- "$next_link"
ln -s -- "$cli" "$next_link"
next_version=$(env -i \
  PATH="$PATH" \
  HOME="$work/run-home" \
  LOBEHUB_CLI_HOME="$work/run-home/.lobehub" \
  "$next_link" --version 2>/dev/null) || die 'staged entry failed its --version check'
[ "$next_version" = "$package_version" ] || die 'staged entry reports the wrong version'
entry_unchanged || die 'lh-custom entry changed while installation was in progress'

installed=1
if ! mv -Tf -- "$next_link" "$entry"; then
  installed=0
  die 'atomic entry switch failed; previous entry was preserved'
fi
next_link=

printf '%s\n' "Installed lh-custom $package_version at $entry"
printf '%s\n' "Release: $release"
