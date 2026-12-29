#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [command, ...args] = process.argv.slice(2);
const fail = (message) => {
  throw new Error(message);
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const lines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);

switch (command) {
  case 'provenance': {
    const [runFile, artifactsFile, repository, runId, commit] = args;
    assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
    assert.match(runId, /^\d+$/);
    assert.match(commit, /^[0-9a-f]{40}$/);

    const run = readJson(runFile);
    assert.equal(String(run.id), runId, 'workflow run id does not match');
    assert.equal(run.repository?.full_name, repository, 'workflow repository does not match');
    assert.equal(run.head_repository?.full_name, repository, 'head repository does not match');
    assert.equal(run.head_sha, commit, 'workflow head does not match the requested commit');
    assert.equal(run.event, 'workflow_dispatch', 'workflow run was not manually dispatched');
    assert.equal(run.status, 'completed', 'workflow run is not complete');
    assert.equal(run.conclusion, 'success', 'workflow run did not succeed');
    assert.equal(
      String(run.path || '').split('@')[0],
      '.github/workflows/build-custom-cli.yml',
      'workflow path is not the trusted custom CLI workflow',
    );

    const artifactResponse = readJson(artifactsFile);
    const pages = Array.isArray(artifactResponse) ? artifactResponse : [artifactResponse];
    assert.ok(pages.length > 0, 'artifact pagination returned no pages');
    const totals = new Set();
    const artifacts = [];
    for (const page of pages) {
      assert.ok(Array.isArray(page.artifacts), 'artifact response has no artifact list');
      assert.equal(typeof page.total_count, 'number', 'artifact response has no total_count');
      totals.add(page.total_count);
      artifacts.push(...page.artifacts);
    }
    assert.equal(totals.size, 1, 'artifact pagination reported inconsistent total_count values');
    const [totalCount] = totals;
    assert.equal(
      artifacts.length,
      totalCount,
      `artifact pagination is incomplete: received ${artifacts.length} of ${totalCount}`,
    );
    const expectedName = `lh-custom-${commit}`;
    const matches = artifacts.filter(
      (artifact) =>
        artifact.name === expectedName &&
        artifact.expired === false &&
        String(artifact.workflow_run?.id) === runId &&
        artifact.workflow_run?.head_sha === commit,
    );
    assert.equal(matches.length, 1, `expected exactly one ${expectedName} artifact`);
    const artifact = matches[0];
    assert.match(String(artifact.id), /^\d+$/);
    assert.match(String(artifact.digest), /^sha256:[0-9a-f]{64}$/);
    process.stdout.write(`${artifact.id} ${artifact.digest}\n`);
    break;
  }

  case 'zip-list': {
    const entries = lines(args[0]);
    const unique = new Set(entries);
    assert.equal(unique.size, entries.length, 'artifact zip contains duplicate paths');
    const tgz = entries.filter((entry) => /^lh-custom-[0-9A-Za-z._+-]+\.tgz$/.test(entry));
    assert.equal(tgz.length, 1, 'artifact zip must contain exactly one lh-custom tgz');
    const expected = new Set([
      'SHA256SUMS',
      'BUILD-INFO',
      'pnpm-lock-root.yaml',
      'pnpm-lock-cli.yaml',
      tgz[0],
    ]);
    assert.equal(unique.size, expected.size, 'artifact zip contains unexpected files');
    for (const entry of unique) {
      if (!expected.has(entry)) fail(`unexpected artifact zip entry: ${entry}`);
    }
    process.stdout.write(`${tgz[0]}\n`);
    break;
  }

  case 'tar-list': {
    const expected = new Set([
      'package/package.json',
      'package/dist/index.js',
      'package/dist/maintenanceWorker.mjs',
      'package/dist/acceptance-report.html',
      'package/man/man1/lh.1',
      'package/man/man1/lobe.1',
      'package/man/man1/lobehub.1',
    ]);
    const entries = lines(args[0]);
    assert.equal(new Set(entries).size, entries.length, 'package archive contains duplicate paths');
    assert.deepEqual(new Set(entries), expected, 'package archive contains unexpected or missing files');
    break;
  }

  case 'package': {
    const [packageFile, buildInfoFile, artifactDir, tgzName, commit, manifestFile] = args;
    assert.match(commit, /^[0-9a-f]{40}$/);
    const pkg = readJson(packageFile);
    const tgzFile = path.join(artifactDir, tgzName);
    const tgzDigest = sha256(tgzFile);
    const expectedVersion = new RegExp(
      `^(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?)-fork\\.${commit.slice(0, 12)}$`,
    );
    const versionMatch = expectedVersion.exec(pkg.version || '');
    assert.ok(versionMatch, 'package version does not carry the target commit suffix');
    assert.equal(pkg.name, 'lh-custom');
    assert.equal(pkg.private, true);
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.gitHead, commit);
    assert.deepEqual(pkg.bin, { 'lh-custom': 'dist/index.js' });
    assert.deepEqual(pkg.files, ['dist', 'man']);
    assert.equal('scripts' in pkg, false, 'package unexpectedly contains lifecycle scripts');
    assert.ok(pkg.engines && typeof pkg.engines.node === 'string', 'package has no Node engine');
    assert.equal(
      fs.readFileSync(path.join(artifactDir, 'SHA256SUMS'), 'utf8'),
      `${tgzDigest}  ${tgzName}\n`,
      'SHA256SUMS does not match the package archive',
    );

    const engine = /^>=\s*(\d+)\.(\d+)(?:\.(\d+))?$/.exec(pkg.engines.node);
    assert.ok(engine, `unsupported Node engine declaration: ${pkg.engines.node}`);
    const required = engine.slice(1, 4).map((value) => Number(value || 0));
    const current = process.versions.node.split('.').map(Number);
    assert.ok(
      current[0] > required[0] ||
        (current[0] === required[0] && current[1] > required[1]) ||
        (current[0] === required[0] &&
          current[1] === required[1] &&
          current[2] >= required[2]),
      `Node ${pkg.engines.node} is required; running ${process.versions.node}`,
    );

    for (const dependencies of [pkg.dependencies || {}, pkg.optionalDependencies || {}]) {
      assert.equal(typeof dependencies, 'object');
      for (const [name, range] of Object.entries(dependencies)) {
        assert.equal(typeof range, 'string');
        assert.ok(
          !/^(?:file|link|workspace):/.test(range),
          `unshippable dependency range for ${name}: ${range}`,
        );
      }
    }

    const buildInfo = lines(buildInfoFile);
    const value = (prefix) => {
      const matches = buildInfo.filter((line) => line.startsWith(prefix));
      assert.equal(matches.length, 1, `BUILD-INFO must contain one ${prefix.trim()} entry`);
      return matches[0].slice(prefix.length);
    };
    assert.equal(value('commit='), commit);
    assert.equal(value('package_version='), pkg.version);
    assert.equal(value('runtime_version='), pkg.version);
    assert.equal(value('status='), 'passed');
    assert.ok(value('node=').startsWith('v'));

    for (const [name, expected] of [
      [tgzName, tgzDigest],
      ['pnpm-lock-root.yaml', sha256(path.join(artifactDir, 'pnpm-lock-root.yaml'))],
      ['pnpm-lock-cli.yaml', sha256(path.join(artifactDir, 'pnpm-lock-cli.yaml'))],
    ]) {
      assert.equal(value(`${expected}  ${name}`), '', `${name} digest is not recorded in BUILD-INFO`);
    }

    const expectedChecks = new Set(
      lines(manifestFile).map((name) => `checked=channel ${name} help+man`),
    );
    const actualChecks = new Set(buildInfo.filter((line) => line.startsWith('checked=')));
    assert.deepEqual(actualChecks, expectedChecks, 'BUILD-INFO command checks are incomplete');
    assert.equal(versionMatch[1], pkg.version.slice(0, pkg.version.lastIndexOf('-fork.')), 'base version mismatch');
    process.stdout.write(`${pkg.version}\n`);
    break;
  }

  default:
    fail(`unknown verification command: ${command || '(missing)'}`);
}
