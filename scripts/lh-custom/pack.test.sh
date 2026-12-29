#!/bin/sh
# Simulate an already built CLI in isolated git repositories. This does not build the real CLI.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
pack_script="$here/pack.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

fail() {
  printf '%s\n' "pack test failed: $*" >&2
  exit 1
}

make_repo() {
  repo=$1
  mkdir -p "$repo/apps/cli/dist" "$repo/apps/cli/man/man1" "$repo/scripts/lh-custom"
  cp "$pack_script" "$repo/scripts/lh-custom/pack.sh"
  cat > "$repo/package.json" <<'JSON'
{
  "name": "@lobehub/lobehub",
  "packageManager": "pnpm@12.4.1+sha512.2e81e399d73fe8390dab25e06aa788ab7a5908248d2f5a370f82b481147a6a7a367bf8048f9a6fdb6460f21a66f0542dedb8b94ca2c8723596741920b1656d4c"
}
JSON
  printf 'lockfile: false\n' > "$repo/pnpm-workspace.yaml"
  cat > "$repo/apps/cli/package.json" <<'JSON'
{
  "name": "@lobehub/cli",
  "version": "0.0.452",
  "type": "module",
  "engines": { "node": ">=22.15" },
  "dependencies": {}
}
JSON
  cat > "$repo/apps/cli/dist/index.js" <<'JS'
#!/usr/bin/env node
import fs from 'node:fs';
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === '--version') console.log(pkg.version);
else if (args[0] === 'channel' && args[2] === '--help') console.log(`lh channel ${args[1]}`);
else if (args[0] === 'man' && args[1] === 'channel') console.log(`lh channel ${args[2]}`);
JS
  printf 'worker\n' > "$repo/apps/cli/dist/maintenanceWorker.mjs"
  printf '<html></html>\n' > "$repo/apps/cli/dist/acceptance-report.html"
  for name in lh lobe lobehub; do
    printf '%s manual\n' "$name" > "$repo/apps/cli/man/man1/$name.1"
  done
  git -C "$repo" init -q
  git -C "$repo" config user.email test@example.invalid
  git -C "$repo" config user.name 'Custom CLI Test'
  git -C "$repo" add .
  git -C "$repo" commit -qm fixture
}

commit_all() {
  git -C "$1" add -A
  git -C "$1" commit -qm "$2"
}

assert_no_artifacts() {
  if [ -d "$1" ] && find "$1" -type f -print | grep -q .; then
    fail "failed pack left files in $1"
  fi
}

expect_failure() {
  name=$1
  repo=$2
  expected=$3
  out="$tmp/$name.out"
  if sh "$repo/scripts/lh-custom/pack.sh" "$out" > "$tmp/$name.stdout" 2> "$tmp/$name.stderr"; then
    fail "$name unexpectedly succeeded"
  fi
  assert_no_artifacts "$out"
  grep -F "$expected" "$tmp/$name.stderr" >/dev/null ||
    fail "$name did not report: $expected"
}

# Successful minimal package, metadata, checksum, clean install, and sole custom bin.
# Generated manuals are packed even when their changes must be restored before the clean check.
repo="$tmp/success"
out="$tmp/success.out"
make_repo "$repo"
printf 'generated lh manual\n' > "$repo/apps/cli/man/man1/lh.1"
generated_man="$tmp/generated-man"
cp -R "$repo/apps/cli/man" "$generated_man"
git -C "$repo" restore --source=HEAD -- apps/cli/man
[ -z "$(git -C "$repo" status --porcelain=v1 --untracked-files=normal)" ]
artifact=$(sh "$repo/scripts/lh-custom/pack.sh" \
  --man-dir "$generated_man" "$out" 2> "$tmp/success.stderr")
success_artifact=$artifact
success_out=$out
test -f "$artifact"
test -f "$out/SHA256SUMS"
(cd "$out" && sha256sum -c SHA256SUMS >/dev/null)

tar -tzf "$artifact" > "$tmp/success.files"
grep -Fx package/dist/index.js "$tmp/success.files" >/dev/null
grep -Fx package/dist/maintenanceWorker.mjs "$tmp/success.files" >/dev/null
grep -Fx package/dist/acceptance-report.html "$tmp/success.files" >/dev/null
grep -Fx package/man/man1/lh.1 "$tmp/success.files" >/dev/null
grep -Fx package/man/man1/lobe.1 "$tmp/success.files" >/dev/null
grep -Fx package/man/man1/lobehub.1 "$tmp/success.files" >/dev/null
tar -xOf "$artifact" package/man/man1/lh.1 > "$tmp/packed-lh.manual"
grep -Fx 'generated lh manual' "$tmp/packed-lh.manual" >/dev/null

tar -xOf "$artifact" package/package.json > "$tmp/success.package.json"
revision=$(git -C "$repo" rev-parse HEAD)
node - "$tmp/success.package.json" "$revision" <<'JS'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const pkg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const revision = process.argv[3];
assert.equal(pkg.name, 'lh-custom');
assert.equal(pkg.version, `0.0.452-fork.${revision.slice(0, 12)}`);
assert.equal(pkg.gitHead, revision);
assert.equal(pkg.type, 'module');
assert.deepEqual(pkg.engines, { node: '>=22.15' });
assert.deepEqual(pkg.dependencies, {});
assert.deepEqual(pkg.bin, { 'lh-custom': 'dist/index.js' });
assert.deepEqual(pkg.files, ['dist', 'man']);
assert.equal('scripts' in pkg, false);
JS

npm install --prefix "$tmp/smoke" --ignore-scripts --no-audit --no-fund "$artifact" \
  >/dev/null 2> "$tmp/install.stderr"
test -x "$tmp/smoke/node_modules/.bin/lh-custom"
test ! -e "$tmp/smoke/node_modules/.bin/lh"
test ! -e "$tmp/smoke/node_modules/.bin/lobe"
test ! -e "$tmp/smoke/node_modules/.bin/lobehub"
[ "$("$tmp/smoke/node_modules/.bin/lh-custom" --version)" = \
  "$(node -p "require('$tmp/success.package.json').version")" ]
checked=0
while IFS= read -r cmd; do
  [ "$("$tmp/smoke/node_modules/.bin/lh-custom" channel "$cmd" --help)" = "lh channel $cmd" ]
  [ "$("$tmp/smoke/node_modules/.bin/lh-custom" man channel "$cmd")" = "lh channel $cmd" ]
  checked=$((checked + 1))
done < "$here/channel-commands"
[ "$checked" -eq 7 ]

# Runtime dependencies remain declared, while development dependencies are not copied.
repo="$tmp/dependencies"
make_repo "$repo"
node - "$repo/apps/cli/package.json" <<'JS'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
pkg.dependencies = { example: '^1.2.3' };
pkg.devDependencies = { 'dev-only': '^9.9.9' };
fs.writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
JS
commit_all "$repo" dependencies
artifact=$(sh "$repo/scripts/lh-custom/pack.sh" "$tmp/dependencies.out" 2> "$tmp/dependencies.stderr")
tar -xOf "$artifact" package/package.json > "$tmp/dependencies.package.json"
node - "$tmp/dependencies.package.json" <<'JS'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const pkg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.deepEqual(pkg.dependencies, { example: '^1.2.3' });
assert.equal('devDependencies' in pkg, false);
JS

# Dirty source cannot be attributed to HEAD.
repo="$tmp/dirty"
make_repo "$repo"
printf 'changed\n' >> "$repo/apps/cli/dist/acceptance-report.html"
expect_failure dirty "$repo" 'refusing to package a dirty worktree'

# A runtime that reports a different version cannot produce an artifact.
repo="$tmp/runtime-mismatch"
make_repo "$repo"
cat > "$repo/apps/cli/dist/index.js" <<'JS'
console.log('0.0.999');
JS
commit_all "$repo" wrong-version
expect_failure runtime-mismatch "$repo" 'does not match package version'

# Required report and committed lockfile are mandatory.
repo="$tmp/missing-resource"
make_repo "$repo"
rm "$repo/apps/cli/dist/acceptance-report.html"
commit_all "$repo" missing-report
expect_failure missing-resource "$repo" 'required build resource is missing or empty'

# The repository intentionally disables lockfiles; a packageManager integrity pin is required.
repo="$tmp/unpinned-package-manager"
make_repo "$repo"
node - "$repo/package.json" <<'JS'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
pkg.packageManager = 'pnpm@12.4.1';
fs.writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
JS
commit_all "$repo" unpinned-package-manager
expect_failure unpinned-package-manager "$repo" 'must pin pnpm with an integrity digest'

# Any build output outside the exact resource allowlist is rejected before packing.
for extra in credentials.json.bak config.json token.txt credentials.json; do
  case_name=$(printf '%s' "$extra" | tr '.' '-')
  repo="$tmp/extra-$case_name"
  make_repo "$repo"
  printf '{"token":"must-not-ship"}\n' > "$repo/apps/cli/dist/$extra"
  commit_all "$repo" "extra-$case_name"
  expect_failure "extra-$case_name" "$repo" "unexpected build resource: dist/$extra"
done

# Unsupported Node requirements fail before packaging.
repo="$tmp/node-engine"
make_repo "$repo"
node - "$repo/apps/cli/package.json" <<'JS'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path, 'utf8'));
pkg.engines.node = '>=999.0';
fs.writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
JS
commit_all "$repo" node-engine
expect_failure node-engine "$repo" 'is required; running'

# A checksum detects changed bytes after packing.
tampered_name=$(basename -- "$success_artifact")
cp "$success_artifact" "$tmp/$tampered_name"
printf 'tampered\n' >> "$tmp/$tampered_name"
cp "$success_out/SHA256SUMS" "$tmp/SHA256SUMS"
if (cd "$tmp" && sha256sum -c SHA256SUMS >/dev/null 2>&1); then
  fail 'SHA256SUMS accepted a tampered archive'
fi

# Repositories that disable tracked lockfiles can still generate an external lock
# and require the installed dependency graph to match that frozen lock.
lock_repo="$tmp/lock-policy"
lock_dir="$tmp/lock-policy.lock"
mkdir -p "$lock_repo" "$lock_dir"
cat > "$lock_repo/package.json" <<'JSON'
{
  "name": "lock-policy-fixture",
  "version": "1.0.0",
  "packageManager": "pnpm@12.4.1+sha512.2e81e399d73fe8390dab25e06aa788ab7a5908248d2f5a370f82b481147a6a7a367bf8048f9a6fdb6460f21a66f0542dedb8b94ca2c8723596741920b1656d4c",
  "dependencies": {}
}
JSON
printf 'lockfile: false\n' > "$lock_repo/pnpm-workspace.yaml"
(
  cd "$lock_repo"
  pnpm --config.lockfile=true install --lockfile-only --ignore-scripts --offline \
    --lockfile-dir "$lock_dir" >/dev/null
)
test -s "$lock_dir/pnpm-lock.yaml"
test ! -e "$lock_repo/pnpm-lock.yaml"
(
  cd "$lock_repo"
  pnpm --config.lockfile=true install --frozen-lockfile --ignore-scripts --offline \
    --lockfile-dir "$lock_dir" >/dev/null
)

printf '%s\n' 'custom CLI pack tests passed (simulated build)'
