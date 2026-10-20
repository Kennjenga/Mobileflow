import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const { metadataChecks } = require(resolve(__dirname, '../../scripts/check-marketplace.cjs'));
const manifest = { version: '0.4.0', publisher: 'kennbuilds', preview: true };
const plan = { proposedPublisher: 'kennbuilds', publisherOwnershipVerified: true, channel: 'pre-release' };
const readme = 'UI walkthrough. Known usbmuxd failure; execution disabled.';
test('Marketplace metadata distinguishes numeric versions from local prerelease labels', () => {
  assert.equal(metadataChecks(manifest, plan, readme).find((c: any) => c.id === 'numeric-version').status, 'PASS');
  for (const version of ['0.4.0-preview.1', '01.4.0', '0.4', '0.4.0+build']) {
    assert.equal(metadataChecks({ ...manifest, version }, plan, readme).find((c: any) => c.id === 'numeric-version').status, 'BLOCKED');
  }
});
test('proposed publisher never establishes ownership and must match the manifest', () => {
  const checks = metadataChecks({ ...manifest, publisher: 'mobileflow-local' }, { ...plan, publisherOwnershipVerified: false }, readme);
  assert.equal(checks.find((c: any) => c.id === 'publisher-ownership').status, 'BLOCKED');
  assert.equal(checks.find((c: any) => c.id === 'publisher-identity').status, 'BLOCKED');
});
test('Marketplace listing check rejects a clickable localhost guide and missing preview channel', () => {
  const checks = metadataChecks(manifest, { ...plan, channel: 'release' }, readme + ' [Guide](http://127.0.0.1:4173/#docs/ui-guide)');
  assert.equal(checks.find((c: any) => c.id === 'listing-docs').status, 'BLOCKED');
  assert.equal(checks.find((c: any) => c.id === 'preview-channel').status, 'BLOCKED');
});
test('packaging refuses an existing VSIX before build, dependency access or staging', t => {
  const root = mkdtempSync(join(tmpdir(), 'mobileflow package preservation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(resolve(__dirname, '../../scripts/package.cjs'), join(root, 'scripts/package.cjs'));
  const baseline = join(root, 'baseline.vsix'); writeFileSync(baseline, 'preserve fixture bytes');
  const result = spawnSync(process.execPath, [join(root, 'scripts/package.cjs'), '--marketplace', 'baseline.vsix'], { encoding: 'utf8', cwd: tmpdir() });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /Refusing to overwrite/);
  assert.equal(readFileSync(baseline, 'utf8'), 'preserve fixture bytes');
  assert.equal(existsSync(join(root, 'artifacts')), false);
});

test('local pre-release packaging rejects a nonnumeric version before building or staging', t => {
  const root = mkdtempSync(join(tmpdir(), 'mobileflow prerelease guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(resolve(__dirname, '../../scripts/package.cjs'), join(root, 'scripts/package.cjs'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.4.0-preview.1' }));
  const result = spawnSync(process.execPath, [join(root, 'scripts/package.cjs'), 'new.vsix', '--pre-release'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /requires a numeric/);
  assert.equal(existsSync(join(root, 'artifacts')), false);
  assert.equal(existsSync(join(root, 'new.vsix')), false);
});
