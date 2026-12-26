#!/bin/sh
# Package an already built CLI from a clean commit. Never build, publish, or run package scripts.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
output_arg=
man_source=
work=
published_tgz=
published_sum=

while [ "$#" -gt 0 ]; do
  case $1 in
    --man-dir)
      [ "$#" -ge 2 ] || { printf '%s\n' 'lh-custom pack: --man-dir requires a directory' >&2; exit 1; }
      [ -z "$man_source" ] || { printf '%s\n' 'lh-custom pack: --man-dir may only be given once' >&2; exit 1; }
      man_source=$2
      shift 2
      ;;
    --*)
      printf '%s\n' "lh-custom pack: unknown option: $1" >&2
      exit 1
      ;;
    *)
      [ -z "$output_arg" ] || { printf '%s\n' 'lh-custom pack: only one output directory may be given' >&2; exit 1; }
      output_arg=$1
      shift
      ;;
  esac
done
[ -n "$output_arg" ] || output_arg=$PWD

cleanup() {
  set +e
  [ -z "$published_tgz" ] || rm -f -- "$published_tgz"
  [ -z "$published_sum" ] || rm -f -- "$published_sum"
  [ -z "$work" ] || rm -rf -- "$work"
}
trap cleanup 0
trap 'cleanup; exit 1' 1 2 15

die() {
  printf '%s\n' "lh-custom pack: $*" >&2
  exit 1
}

for command in env git node npm sha256sum tar; do
  command -v "$command" >/dev/null 2>&1 || die "required command is unavailable: $command"
done

git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
  die "the repository root is not a git checkout"
node - "$root/package.json" <<'JS'
const fs = require('node:fs');
const pkg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
if (
  typeof pkg.packageManager !== 'string' ||
  !/^pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]+$/.test(pkg.packageManager)
) {
  throw new Error('the repository must pin pnpm with an integrity digest');
}
JS

[ -z "$(git -C "$root" status --porcelain=v1 --untracked-files=normal)" ] ||
  die "refusing to package a dirty worktree; commit or remove all changes first"

revision=$(git -C "$root" rev-parse --verify HEAD)
printf '%s\n' "$revision" | grep -Eq '^[0-9a-f]{40}$' ||
  die "HEAD is not a full git commit id"

for resource in \
  apps/cli/dist/index.js \
  apps/cli/dist/maintenanceWorker.mjs \
  apps/cli/dist/acceptance-report.html; do
  [ -s "$root/$resource" ] || die "required build resource is missing or empty: $resource"
done

if [ -n "$man_source" ]; then
  [ -d "$man_source" ] || die "generated manual directory does not exist: $man_source"
  man_root=$(CDPATH='' cd -- "$man_source" && pwd)
else
  man_root="$root/apps/cli/man"
fi
for name in lh lobe lobehub; do
  [ -s "$man_root/man1/$name.1" ] || die "required build resource is missing or empty: manual $name.1"
done

mkdir -p -- "$output_arg"
output=$(CDPATH='' cd -- "$output_arg" && pwd)
work=$(mktemp -d "$output/.lh-custom-pack.XXXXXXXX")
stage=$work/stage
pack_dir=$work/package
mkdir -p -- "$stage/dist" "$stage/man" "$pack_dir" "$work/home" "$work/npm-cache"
touch "$work/empty-npmrc"

cp -R -- "$root/apps/cli/dist/." "$stage/dist/"
cp -R -- "$man_root/." "$stage/man/"

if find "$stage" -mindepth 1 ! -type f ! -type d -print | grep -q .; then
  die "build resources contain a symlink or special file"
fi

node - "$root/apps/cli/package.json" "$revision" > "$stage/package.json" <<'JS'
const fs = require('node:fs');
const sourcePath = process.argv[2];
const revision = process.argv[3];
const source = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));

if (source.name !== '@lobehub/cli') throw new Error(`unexpected source package: ${source.name}`);
if (source.type !== 'module') throw new Error('source CLI must be an ES module package');
if (typeof source.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(source.version)) {
  throw new Error(`invalid source package version: ${source.version}`);
}
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('invalid git revision');

const nodeEngine = source.engines?.node;
const engineMatch = /^>=\s*(\d+)\.(\d+)(?:\.(\d+))?$/.exec(nodeEngine || '');
if (!engineMatch) throw new Error(`unsupported Node engine declaration: ${nodeEngine}`);
const required = engineMatch.slice(1, 4).map((value) => Number(value || 0));
const current = process.versions.node.split('.').map(Number);
if (
  current[0] < required[0] ||
  (current[0] === required[0] && current[1] < required[1]) ||
  (current[0] === required[0] && current[1] === required[1] && current[2] < required[2])
) {
  throw new Error(`Node ${source.engines.node} is required; running ${process.versions.node}`);
}

const dependencies = source.dependencies || {};
const optionalDependencies = source.optionalDependencies || {};
for (const [name, range] of Object.entries({ ...dependencies, ...optionalDependencies })) {
  if (typeof range !== 'string' || range.startsWith('workspace:')) {
    throw new Error(`runtime dependency cannot be packed: ${name}@${range}`);
  }
}

const manifest = {
  name: 'lh-custom',
  version: `${source.version}-fork.${revision.slice(0, 12)}`,
  private: true,
  type: source.type,
  engines: source.engines,
  dependencies,
  ...(Object.keys(optionalDependencies).length > 0 ? { optionalDependencies } : {}),
  gitHead: revision,
  bin: { 'lh-custom': 'dist/index.js' },
  files: ['dist', 'man'],
};

process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
JS

package_version=$(node -e \
  'const value = require(process.argv[1]).version; if (typeof value !== "string" || !value) process.exit(1); process.stdout.write(value)' \
  "$stage/package.json") ||
  die "could not read the generated package version"

node - "$stage" <<'JS'
const fs = require('node:fs');
const path = require('node:path');

const root = process.argv[2];
const allowedFiles = new Set([
  'package.json',
  'dist/index.js',
  'dist/maintenanceWorker.mjs',
  'dist/acceptance-report.html',
  'man/man1/lh.1',
  'man/man1/lobe.1',
  'man/man1/lobehub.1',
]);
const allowedDirectories = new Set(['dist', 'man', 'man/man1']);

function visit(relative) {
  const absolute = relative ? path.join(root, relative) : root;
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const child = relative ? path.join(relative, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!allowedDirectories.has(child)) throw new Error(`unexpected build resource directory: ${child}`);
      visit(child);
    } else if (!entry.isFile() || !allowedFiles.has(child)) {
      throw new Error(`unexpected build resource: ${child}`);
    }
  }
}

visit('');
for (const file of allowedFiles) {
  if (!fs.existsSync(path.join(root, file))) throw new Error(`required build resource is missing: ${file}`);
}
JS

runtime_version=$(
  env -i \
    PATH="$PATH" \
    HOME="$work/home" \
    LOBEHUB_CLI_HOME="$work/home/.lobehub" \
    npm_config_cache="$work/npm-cache" \
    npm_config_userconfig="$work/empty-npmrc" \
    node "$stage/dist/index.js" --version 2>/dev/null
) || die "the staged CLI failed its isolated --version check"
[ "$runtime_version" = "$package_version" ] ||
  die "runtime version '$runtime_version' does not match package version '$package_version'"

(
  cd "$stage"
  env -i \
    PATH="$PATH" \
    HOME="$work/home" \
    npm_config_cache="$work/npm-cache" \
    npm_config_userconfig="$work/empty-npmrc" \
    npm pack --ignore-scripts --pack-destination "$pack_dir" >/dev/null
) || die "npm pack failed"

set -- "$pack_dir"/*.tgz
[ "$#" -eq 1 ] && [ -f "$1" ] || die "npm pack did not produce exactly one archive"
tgz=$1
archive_name=$(basename -- "$tgz")
expected_name="lh-custom-$package_version.tgz"
[ "$archive_name" = "$expected_name" ] ||
  die "unexpected archive name '$archive_name'; expected '$expected_name'"

tar -tzf "$tgz" > "$work/archive-files" || die "could not list the package archive"
tar -xOf "$tgz" package/package.json > "$work/archived-package.json" ||
  die "package archive does not contain package/package.json"

node - "$work/archive-files" "$work/archived-package.json" "$stage/package.json" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const entries = fs
  .readFileSync(process.argv[2], 'utf8')
  .split(/\r?\n/)
  .filter(Boolean);
const archived = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const expected = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));
assert.deepStrictEqual(archived, expected, 'archived package metadata differs from the staged metadata');

const allowed = new Set([
  'package/package.json',
  'package/dist/index.js',
  'package/dist/maintenanceWorker.mjs',
  'package/dist/acceptance-report.html',
  'package/man/man1/lh.1',
  'package/man/man1/lobe.1',
  'package/man/man1/lobehub.1',
]);

for (const entry of entries) {
  if (
    entry.includes('\0') ||
    entry.includes('\\') ||
    path.posix.isAbsolute(entry) ||
    entry.split('/').includes('..')
  ) {
    throw new Error(`unsafe archive path: ${entry}`);
  }

  if (!allowed.has(entry)) throw new Error(`unexpected archive path: ${entry}`);
}

for (const entry of allowed) {
  if (!entries.includes(entry)) throw new Error(`required archive path is missing: ${entry}`);
}
JS

(
  cd "$pack_dir"
  sha256sum "$archive_name" > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
) || die "could not create and verify SHA256SUMS"

final_tgz="$output/$archive_name"
final_sum="$output/SHA256SUMS"
[ ! -e "$final_tgz" ] || die "refusing to overwrite existing artifact: $final_tgz"
[ ! -e "$final_sum" ] || die "refusing to overwrite existing checksum file: $final_sum"

mv -- "$tgz" "$final_tgz"
published_tgz=$final_tgz
mv -- "$pack_dir/SHA256SUMS" "$final_sum"
published_sum=$final_sum
published_tgz=
published_sum=

printf '%s\n' "$final_tgz"
