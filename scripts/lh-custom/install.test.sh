#!/bin/sh
# Exercise M3 installation and rollback using synthetic workflow artifacts and stubbed GitHub metadata.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

base_path=$PATH
gh_bin="$tmp/gh-bin"
global_bin="$tmp/global-bin"
mkdir -p "$gh_bin" "$global_bin"

fail() {
  printf '%s\n' "install test failed: $*" >&2
  exit 1
}

cat > "$global_bin/lh" <<'SH'
#!/bin/sh
printf 'official-lh\n'
SH
chmod 0755 "$global_bin/lh"
global_lh_path=$(PATH="$global_bin:$base_path" command -v lh)
global_lh_sha=$(sha256sum "$global_bin/lh" | cut -d ' ' -f 1)

cat > "$gh_bin/gh" <<'SH'
#!/bin/sh
[ "$1" = api ] || exit 64
shift
path=
for arg do path=$arg; done
case $path in
  "$GH_RUN_PATH") cat "$GH_RUN_JSON" ;;
  "$GH_ARTIFACTS_PATH") cat "$GH_ARTIFACTS_JSON" ;;
  "$GH_ZIP_PATH") cat "$GH_ARTIFACT_ZIP" ;;
  *) printf 'unexpected gh api path: %s\n' "$path" >&2; exit 65 ;;
esac
SH
chmod 0755 "$gh_bin/gh"

seal_fixture() {
  fixture=$1
  set -- "$fixture"/*.tgz
  [ "$#" -eq 1 ] || fail "fixture has no unique tgz: $fixture"
  tgz_name=$(basename -- "$1")
  (
    cd "$fixture"
    python3 -m zipfile -c artifact.zip \
      "$tgz_name" SHA256SUMS BUILD-INFO pnpm-lock-root.yaml pnpm-lock-cli.yaml
  )
  zip_digest=$(sha256sum "$fixture/artifact.zip" | cut -d ' ' -f 1)
  commit=$(cat "$fixture/commit")
  node - "$fixture/run.json" "$commit" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const commit = process.argv[3];
fs.writeFileSync(
  file,
  `${JSON.stringify(
    {
      id: 100,
      repository: { full_name: 'test/repo' },
      head_repository: { full_name: 'test/repo' },
      head_sha: commit,
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'success',
      path: '.github/workflows/build-custom-cli.yml',
    },
    null,
    2,
  )}\n`,
);
JS
  node - "$fixture/artifacts.json" "$commit" "$zip_digest" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const commit = process.argv[3];
const digest = process.argv[4];
fs.writeFileSync(
  file,
  `${JSON.stringify(
    {
      total_count: 1,
      artifacts: [
        {
          id: 777,
          name: `lh-custom-${commit}`,
          expired: false,
          digest: `sha256:${digest}`,
          workflow_run: { id: 100, head_sha: commit },
        },
      ],
    },
    null,
    2,
  )}\n`,
);
JS
}

make_fixture() {
  name=$1
  base_version=$2
  commit=$3
  engine=${4:-'>=22.15'}
  fixture="$tmp/fixtures/$name"
  stage="$fixture/stage/package"
  mkdir -p "$stage/dist" "$stage/man/man1"
  node - "$stage/package.json" "$base_version" "$commit" "$engine" <<'JS'
const fs = require('node:fs');
const [file, base, commit, engine] = process.argv.slice(2);
const version = `${base}-fork.${commit.slice(0, 12)}`;
fs.writeFileSync(
  file,
  `${JSON.stringify(
    {
      name: 'lh-custom',
      version,
      private: true,
      type: 'module',
      engines: { node: engine },
      dependencies: {},
      gitHead: commit,
      bin: { 'lh-custom': 'dist/index.js' },
      files: ['dist', 'man'],
    },
    null,
    2,
  )}\n`,
);
JS
  cat > "$stage/dist/index.js" <<'JS'
#!/usr/bin/env node
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--version') console.log(pkg.version);
else if (args[0] === 'channel' && args[2] === '--help') console.log(`lh channel ${args[1]}`);
else if (args[0] === 'man' && args[1] === 'channel') console.log(`lh channel ${args[2]}`);
JS
  printf 'worker\n' > "$stage/dist/maintenanceWorker.mjs"
  printf '<html></html>\n' > "$stage/dist/acceptance-report.html"
  for name in lh lobe lobehub; do
    printf '%s manual\n' "$name" > "$stage/man/man1/$name.1"
  done
  (
    cd "$stage"
    HOME="$tmp/npm-home" npm_config_userconfig="$tmp/empty-npmrc" \
    npm_config_cache="$tmp/npm-cache" npm pack --ignore-scripts \
      --pack-destination "$fixture" >/dev/null
  )
  set -- "$fixture"/*.tgz
  tgz=$1
  tgz_name=$(basename -- "$tgz")
  hash=$(sha256sum "$tgz" | cut -d ' ' -f 1)
  printf '%s\n' "$commit" > "$fixture/commit"
  printf '%s\n' "$tgz_name" > "$fixture/tgz-name"
  printf '%s  %s\n' "$hash" "$tgz_name" > "$fixture/SHA256SUMS"
  printf 'root-lock:%s\n' "$commit" > "$fixture/pnpm-lock-root.yaml"
  printf 'cli-lock:%s\n' "$commit" > "$fixture/pnpm-lock-cli.yaml"
  version=$(node -p "require('$stage/package.json').version")
  {
    printf 'commit=%s\n' "$commit"
    printf 'package_version=%s\n' "$version"
    printf '%s  %s\n' "$hash" "$tgz_name"
    printf '%s  pnpm-lock-root.yaml\n' \
      "$(sha256sum "$fixture/pnpm-lock-root.yaml" | cut -d ' ' -f 1)"
    printf '%s  pnpm-lock-cli.yaml\n' \
      "$(sha256sum "$fixture/pnpm-lock-cli.yaml" | cut -d ' ' -f 1)"
    printf 'node=%s\n' "$(node --version)"
    printf 'runtime_version=%s\n' "$version"
    while IFS= read -r command; do
      printf 'checked=channel %s help+man\n' "$command"
    done < "$here/channel-commands"
    printf 'status=passed\n'
  } > "$fixture/BUILD-INFO"
  seal_fixture "$fixture"
}

set_gh_env() {
  fixture=$1
  export GH_RUN_PATH='repos/test/repo/actions/runs/100'
  export GH_ARTIFACTS_PATH='repos/test/repo/actions/runs/100/artifacts?per_page=100'
  export GH_ZIP_PATH='repos/test/repo/actions/artifacts/777/zip'
  export GH_RUN_JSON="$fixture/run.json"
  export GH_ARTIFACTS_JSON="$fixture/artifacts.json"
  export GH_ARTIFACT_ZIP="$fixture/artifact.zip"
}

install_fixture() {
  test_home=$1
  fixture=$2
  provided_zip=${3:-}
  commit_override=${4:-}
  [ -n "$commit_override" ] || commit_override=$(cat "$fixture/commit")
  set_gh_env "$fixture"
  if [ -n "$provided_zip" ]; then
    HOME="$test_home" PATH="$gh_bin:$global_bin:$base_path" \
      sh "$here/install.sh" --repository test/repo --run-id 100 \
        --commit "$commit_override" --artifact-zip "$provided_zip"
  else
    HOME="$test_home" PATH="$gh_bin:$global_bin:$base_path" \
      sh "$here/install.sh" --repository test/repo --run-id 100 \
        --commit "$commit_override"
  fi
}

rollback_fixture() {
  test_home=$1
  shift
  HOME="$test_home" PATH="$gh_bin:$global_bin:$base_path" \
    sh "$here/rollback.sh" "$@"
}

entry_version() {
  test_home=$1
  HOME="$test_home" "$test_home/.local/bin/lh-custom" --version
}

release_from_entry() {
  link=$(readlink -- "$1/.local/bin/lh-custom")
  printf '%s\n' "${link%/node_modules/.bin/lh-custom}"
}

commit_a=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
commit_b=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
make_fixture a 1.0.0 "$commit_a"
make_fixture b 2.0.0 "$commit_b"

# A -> B -> A, first-install removal, retained releases, and an untouched global lh.
home_ab="$tmp/home-ab"
install_fixture "$home_ab" "$tmp/fixtures/a"
entry="$home_ab/.local/bin/lh-custom"
[ -L "$entry" ]
[ "$(entry_version "$home_ab")" = '1.0.0-fork.aaaaaaaaaaaa' ]
release_a=$(release_from_entry "$home_ab")
[ "$(cat "$release_a/state/previous-kind")" = none ]

install_fixture "$home_ab" "$tmp/fixtures/b" "$tmp/fixtures/b/artifact.zip"
[ "$(entry_version "$home_ab")" = '2.0.0-fork.bbbbbbbbbbbb' ]
release_b=$(release_from_entry "$home_ab")
[ "$(cat "$release_b/state/previous-kind")" = symlink ]
[ "$(cat "$release_b/state/previous-record")" = "$release_a" ]

rollback_fixture "$home_ab"
[ "$(entry_version "$home_ab")" = '1.0.0-fork.aaaaaaaaaaaa' ]
[ "$(readlink -- "$entry")" = "$release_a/node_modules/.bin/lh-custom" ]
[ -d "$release_a" ] && [ -d "$release_b" ]

# A damaged active B release does not prevent restoration of the intact A entry.
home_damaged_b="$tmp/home-damaged-b"
install_fixture "$home_damaged_b" "$tmp/fixtures/a"
install_fixture "$home_damaged_b" "$tmp/fixtures/b"
release_b_damaged=$(release_from_entry "$home_damaged_b")
chmod 0644 "$(readlink -f -- "$(cat "$release_b_damaged/state/cli-path")")"
rollback_fixture "$home_damaged_b"
[ "$(entry_version "$home_damaged_b")" = '1.0.0-fork.aaaaaaaaaaaa' ]

if rollback_fixture "$home_ab" > "$tmp/no-flag.out" 2> "$tmp/no-flag.err"; then
  fail 'first-install rollback removed the entry without disabling routing first'
fi
[ -L "$entry" ]
grep -F 'disable routing' "$tmp/no-flag.err" >/dev/null
rollback_fixture "$home_ab" --routing-disabled
[ ! -e "$entry" ] && [ ! -L "$entry" ]
if find "$home_ab/.local/bin" -name '.lh-custom-*' -print | grep -q .; then
  fail 'rollback left a temporary entry in the bin directory'
fi

# A regular file previous entry is restored byte-for-byte with its mode.
home_file="$tmp/home-file"
mkdir -p "$home_file/.local/bin"
cat > "$home_file/.local/bin/lh-custom" <<'SH'
#!/bin/sh
case $1 in --version) printf 'legacy-file-1.0\n' ;; esac
SH
chmod 0751 "$home_file/.local/bin/lh-custom"
cp "$home_file/.local/bin/lh-custom" "$tmp/original-file"
original_mode=$(stat -c '%a' "$home_file/.local/bin/lh-custom")
install_fixture "$home_file" "$tmp/fixtures/b"
[ "$(entry_version "$home_file")" = '2.0.0-fork.bbbbbbbbbbbb' ]
rollback_fixture "$home_file"
[ -f "$home_file/.local/bin/lh-custom" ] && [ ! -L "$home_file/.local/bin/lh-custom" ]
cmp -s "$home_file/.local/bin/lh-custom" "$tmp/original-file"
[ "$(stat -c '%a' "$home_file/.local/bin/lh-custom")" = "$original_mode" ]
[ "$(entry_version "$home_file")" = legacy-file-1.0 ]

# A damaged rollback backup fails before switching and leaves the active release intact.
home_rollback_fail="$tmp/home-rollback-fail"
mkdir -p "$home_rollback_fail/.local/bin"
cp "$tmp/original-file" "$home_rollback_fail/.local/bin/lh-custom"
chmod 0751 "$home_rollback_fail/.local/bin/lh-custom"
install_fixture "$home_rollback_fail" "$tmp/fixtures/b"
rollback_release=$(release_from_entry "$home_rollback_fail")
printf 'corrupted backup\n' > "$rollback_release/previous-entry"
if rollback_fixture "$home_rollback_fail" \
  > "$tmp/bad-backup.out" 2> "$tmp/bad-backup.err"; then
  fail 'rollback accepted a damaged backup'
fi
grep -F 'backup SHA does not match' "$tmp/bad-backup.err" >/dev/null
[ "$(entry_version "$home_rollback_fail")" = '2.0.0-fork.bbbbbbbbbbbb' ]
[ "$(readlink -- "$home_rollback_fail/.local/bin/lh-custom")" = \
  "$rollback_release/node_modules/.bin/lh-custom" ]

# A changed managed target is rejected by SHA before the target can execute.
home_zero_exec="$tmp/home-zero-exec"
zero_marker="$tmp/zero-execution-marker"
install_fixture "$home_zero_exec" "$tmp/fixtures/a"
zero_release_a=$(release_from_entry "$home_zero_exec")
install_fixture "$home_zero_exec" "$tmp/fixtures/b"
zero_release_b=$(release_from_entry "$home_zero_exec")
zero_target=$(readlink -f -- "$(cat "$zero_release_a/state/cli-path")")
cat > "$zero_target" <<SH
#!/bin/sh
touch '$zero_marker'
printf '1.0.0-fork.aaaaaaaaaaaa\n'
SH
chmod 0755 "$zero_target"
if rollback_fixture "$home_zero_exec" \
  > "$tmp/zero-exec.out" 2> "$tmp/zero-exec.err"; then
  fail 'rollback accepted a changed managed target'
fi
[ ! -e "$zero_marker" ]
grep -F 'before execution' "$tmp/zero-exec.err" >/dev/null
[ "$(entry_version "$home_zero_exec")" = '2.0.0-fork.bbbbbbbbbbbb' ]
[ "$(readlink -- "$home_zero_exec/.local/bin/lh-custom")" = \
  "$zero_release_b/node_modules/.bin/lh-custom" ]

# A managed previous target with no recorded SHA cannot be replaced by a new impostor and executed.
home_missing_sha="$tmp/home-missing-sha"
missing_sha_marker="$tmp/missing-sha-marker"
install_fixture "$home_missing_sha" "$tmp/fixtures/a"
missing_sha_release_a=$(release_from_entry "$home_missing_sha")
missing_sha_target=$(readlink -f -- "$(cat "$missing_sha_release_a/state/cli-path")")
rm "$missing_sha_target"
install_fixture "$home_missing_sha" "$tmp/fixtures/b"
missing_sha_release_b=$(release_from_entry "$home_missing_sha")
[ "$(cat "$missing_sha_release_b/state/previous-record")" = "$missing_sha_release_a" ]
[ -z "$(cat "$missing_sha_release_b/state/previous-sha256")" ]
[ "$(cat "$missing_sha_release_b/state/previous-mutable")" = false ]
cat > "$missing_sha_target" <<SH
#!/bin/sh
touch '$missing_sha_marker'
printf '1.0.0-fork.aaaaaaaaaaaa\n'
SH
chmod 0755 "$missing_sha_target"
if rollback_fixture "$home_missing_sha" \
  > "$tmp/missing-sha.out" 2> "$tmp/missing-sha.err"; then
  fail 'rollback accepted a managed target without a recorded SHA'
fi
[ ! -e "$missing_sha_marker" ]
grep -F 'no valid recorded SHA' "$tmp/missing-sha.err" >/dev/null
[ "$(entry_version "$home_missing_sha")" = '2.0.0-fork.bbbbbbbbbbbb' ]
[ "$(readlink -- "$home_missing_sha/.local/bin/lh-custom")" = \
  "$missing_sha_release_b/node_modules/.bin/lh-custom" ]

# A completely removed managed release is still owned by its original link path,
# including records written before previous-managed was persisted.
home_whole_missing="$tmp/home-whole-missing"
whole_missing_marker="$tmp/whole-missing-marker"
install_fixture "$home_whole_missing" "$tmp/fixtures/a"
whole_missing_release_a=$(release_from_entry "$home_whole_missing")
whole_missing_raw=$(cat "$whole_missing_release_a/state/cli-path")
mv "$whole_missing_release_a" "$tmp/moved-release-a"
install_fixture "$home_whole_missing" "$tmp/fixtures/b"
whole_missing_release_b=$(release_from_entry "$home_whole_missing")
[ "$(cat "$whole_missing_release_b/state/previous-managed")" = true ]
[ -z "$(cat "$whole_missing_release_b/state/previous-record")" ]
[ "$(cat "$whole_missing_release_b/state/previous-mutable")" = false ]
# Simulate an older record that omitted the managed flag and mislabeled it mutable.
rm "$whole_missing_release_b/state/previous-managed"
printf 'true\n' > "$whole_missing_release_b/state/previous-mutable"
mkdir -p "$(dirname -- "$whole_missing_raw")"
cat > "$whole_missing_raw" <<SH
#!/bin/sh
touch '$whole_missing_marker'
printf '1.0.0-fork.aaaaaaaaaaaa\n'
SH
chmod 0755 "$whole_missing_raw"
if rollback_fixture "$home_whole_missing" \
  > "$tmp/whole-missing.out" 2> "$tmp/whole-missing.err"; then
  fail 'rollback accepted a rebuilt target for a removed managed release'
fi
[ ! -e "$whole_missing_marker" ]
grep -F 'managed release record is missing' "$tmp/whole-missing.err" >/dev/null
[ "$(entry_version "$home_whole_missing")" = '2.0.0-fork.bbbbbbbbbbbb' ]
[ "$(readlink -- "$home_whole_missing/.local/bin/lh-custom")" = \
  "$whole_missing_release_b/node_modules/.bin/lh-custom" ]

# A source-linked previous entry is restored with an explicit warning if its target changed.
home_source="$tmp/home-source"
mkdir -p "$home_source/.local/bin" "$home_source/src"
cat > "$home_source/src/source-launcher" <<'SH'
#!/bin/sh
if [ "${1:-}" = --version ]; then printf 'source-v1\n'; fi
SH
chmod 0755 "$home_source/src/source-launcher"
ln -s ../../src/source-launcher "$home_source/.local/bin/lh-custom"
install_fixture "$home_source" "$tmp/fixtures/b"
rollback_release=$(release_from_entry "$home_source")
[ "$(cat "$rollback_release/state/previous-mutable")" = true ]
sed -i 's/source-v1/source-v2/' "$home_source/src/source-launcher"
rollback_fixture "$home_source" > "$tmp/source.out" 2> "$tmp/source.err"
[ -L "$home_source/.local/bin/lh-custom" ]
[ "$(readlink -- "$home_source/.local/bin/lh-custom")" = ../../src/source-launcher ]
grep -F 'source-linked entry changed' "$tmp/source.err" >/dev/null
[ "$(entry_version "$home_source")" = source-v2 ]

# A regular-file source launcher is also mutable; workspace version drift is warned, not rejected.
home_source_file="$tmp/home-source-file"
source_state="$home_source_file/workspace-version"
mkdir -p "$home_source_file/.local/bin"
printf 'source-v1\n' > "$source_state"
cat > "$home_source_file/.local/bin/lh-custom" <<SH
#!/bin/sh
if [ "\${1:-}" = --version ]; then cat '$source_state'; exit 0; fi
: bun --no-env-file /workspace/apps/cli/src/index.ts
SH
chmod 0755 "$home_source_file/.local/bin/lh-custom"
install_fixture "$home_source_file" "$tmp/fixtures/b"
source_file_release=$(release_from_entry "$home_source_file")
[ "$(cat "$source_file_release/state/previous-mutable")" = true ]
printf 'source-v2\n' > "$source_state"
rollback_fixture "$home_source_file" > "$tmp/source-file.out" 2> "$tmp/source-file.err"
[ -f "$home_source_file/.local/bin/lh-custom" ] &&
  [ ! -L "$home_source_file/.local/bin/lh-custom" ]
grep -F 'source launcher changed from source-v1 to source-v2' "$tmp/source-file.err" >/dev/null
[ "$(entry_version "$home_source_file")" = source-v2 ]

# Provenance and archive failures happen before any entry or release is created.
home_bad="$tmp/home-bad"
if install_fixture "$home_bad" "$tmp/fixtures/a" '' "$commit_b" \
  > "$tmp/bad-provenance.out" 2> "$tmp/bad-provenance.err"; then
  fail 'wrong target commit was accepted'
fi
[ ! -e "$home_bad/.local/bin/lh-custom" ] && [ ! -L "$home_bad/.local/bin/lh-custom" ]
[ ! -d "$home_bad/.local/share/lh-custom/releases" ]

bad_run="$tmp/fixtures/bad-run"
cp -R "$tmp/fixtures/a" "$bad_run"
node - "$bad_run/run.json" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const run = JSON.parse(fs.readFileSync(file, 'utf8'));
run.event = 'push';
fs.writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);
JS
if install_fixture "$home_bad" "$bad_run" \
  > "$tmp/bad-run.out" 2> "$tmp/bad-run.err"; then
  fail 'artifact from a non-manual workflow run was accepted'
fi
[ ! -e "$home_bad/.local/bin/lh-custom" ] && [ ! -L "$home_bad/.local/bin/lh-custom" ]
[ ! -d "$home_bad/.local/share/lh-custom/releases" ]

if install_fixture "$home_bad" "$tmp/fixtures/a" "$tmp/fixtures/b/artifact.zip" \
  > "$tmp/bad-digest.out" 2> "$tmp/bad-digest.err"; then
  fail 'artifact zip with the wrong GitHub digest was accepted'
fi
grep -F 'digest reported by GitHub' "$tmp/bad-digest.err" >/dev/null

damaged="$tmp/fixtures/damaged"
cp -R "$tmp/fixtures/a" "$damaged"
rm "$damaged/artifact.zip"
tgz_name=$(cat "$damaged/tgz-name")
printf 'not a package archive\n' > "$damaged/$tgz_name"
damaged_hash=$(sha256sum "$damaged/$tgz_name" | cut -d ' ' -f 1)
printf '%s  %s\n' "$damaged_hash" "$tgz_name" > "$damaged/SHA256SUMS"
node - "$damaged/BUILD-INFO" "$tgz_name" "$damaged_hash" <<'JS'
const fs = require('node:fs');
const [file, tgz, digest] = process.argv.slice(2);
const lines = fs.readFileSync(file, 'utf8').split('\n');
const next = lines.map((line) => (line.endsWith(`  ${tgz}`) ? `${digest}  ${tgz}` : line));
fs.writeFileSync(file, next.join('\n'));
JS
seal_fixture "$damaged"
if install_fixture "$home_bad" "$damaged" \
  > "$tmp/damaged.out" 2> "$tmp/damaged.err"; then
  fail 'damaged package archive was accepted'
fi
grep -F 'could not inspect the package archive' "$tmp/damaged.err" >/dev/null
[ ! -e "$home_bad/.local/bin/lh-custom" ] && [ ! -L "$home_bad/.local/bin/lh-custom" ]
[ ! -d "$home_bad/.local/share/lh-custom/releases" ]

# Pagination must cover the complete total_count; an incomplete first page cannot pass.
paginated="$tmp/fixtures/paginated"
cp -R "$tmp/fixtures/a" "$paginated"
node - "$paginated/artifacts.json" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const first = JSON.parse(fs.readFileSync(file, 'utf8')).artifacts[0];
const fillers = Array.from({ length: 100 }, (_, index) => ({
  id: 1000 + index,
  name: `filler-${index}`,
  expired: true,
  digest: `sha256:${'0'.repeat(64)}`,
  workflow_run: { id: 100, head_sha: first.workflow_run.head_sha },
}));
fs.writeFileSync(
  file,
  `${JSON.stringify([
    { total_count: 101, artifacts: [first] },
    { total_count: 101, artifacts: fillers },
  ])}\n`,
);
JS
home_paginated="$tmp/home-paginated"
install_fixture "$home_paginated" "$paginated"
[ "$(entry_version "$home_paginated")" = '1.0.0-fork.aaaaaaaaaaaa' ]

incomplete="$tmp/fixtures/incomplete"
cp -R "$tmp/fixtures/a" "$incomplete"
node - "$incomplete/artifacts.json" <<'JS'
const fs = require('node:fs');
const file = process.argv[2];
const first = JSON.parse(fs.readFileSync(file, 'utf8')).artifacts[0];
fs.writeFileSync(
  file,
  `${JSON.stringify([{ total_count: 101, artifacts: [first] }])}\n`,
);
JS
home_incomplete="$tmp/home-incomplete"
if install_fixture "$home_incomplete" "$incomplete" \
  > "$tmp/incomplete.out" 2> "$tmp/incomplete.err"; then
  fail 'incomplete artifact pagination was accepted'
fi
[ ! -e "$home_incomplete/.local/bin/lh-custom" ] &&
  [ ! -L "$home_incomplete/.local/bin/lh-custom" ]

corrupt="$tmp/fixtures/corrupt"
cp -R "$tmp/fixtures/a" "$corrupt"
rm "$corrupt/artifact.zip"
tgz_name=$(cat "$corrupt/tgz-name")
printf '%064d  %s\n' 0 "$tgz_name" > "$corrupt/SHA256SUMS"
seal_fixture "$corrupt"
if install_fixture "$home_bad" "$corrupt" \
  > "$tmp/bad-sha.out" 2> "$tmp/bad-sha.err"; then
  fail 'package with a mismatched SHA256SUMS entry was accepted'
fi
grep -F 'SHA256SUMS does not match' "$tmp/bad-sha.err" >/dev/null
[ ! -e "$home_bad/.local/bin/lh-custom" ] && [ ! -L "$home_bad/.local/bin/lh-custom" ]
[ ! -d "$home_bad/.local/share/lh-custom/releases" ]

make_fixture unsupported 3.0.0 cccccccccccccccccccccccccccccccccccccccc '>=999.0'
if install_fixture "$home_bad" "$tmp/fixtures/unsupported" \
  > "$tmp/bad-node.out" 2> "$tmp/bad-node.err"; then
  fail 'package requiring an unavailable Node version was accepted'
fi
grep -F 'is required; running' "$tmp/bad-node.err" >/dev/null
[ ! -e "$home_bad/.local/bin/lh-custom" ] && [ ! -L "$home_bad/.local/bin/lh-custom" ]

# A failed upgrade preserves the active A release and entry.
home_upgrade="$tmp/home-upgrade"
install_fixture "$home_upgrade" "$tmp/fixtures/a"
entry_before=$(readlink -- "$home_upgrade/.local/bin/lh-custom")
if install_fixture "$home_upgrade" "$tmp/fixtures/unsupported" \
  > "$tmp/failed-upgrade.out" 2> "$tmp/failed-upgrade.err"; then
  fail 'unsupported upgrade unexpectedly succeeded'
fi
[ "$(readlink -- "$home_upgrade/.local/bin/lh-custom")" = "$entry_before" ]
[ "$(entry_version "$home_upgrade")" = '1.0.0-fork.aaaaaaaaaaaa' ]

[ "$(PATH="$global_bin:$base_path" command -v lh)" = "$global_lh_path" ]
[ "$(sha256sum "$global_bin/lh" | cut -d ' ' -f 1)" = "$global_lh_sha" ]

printf '%s\n' 'custom CLI install and rollback tests passed (simulated artifacts)'
