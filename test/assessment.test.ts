import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
const script = resolve(__dirname, '../../scripts/assess.cjs');
const { assess } = require(script);

test('passive assessment works from another cwd and preserves evidence and packages', t => {
  const root = mkdtempSync(join(tmpdir(), 'mobileflow assessment-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'mobileflow', version: '0.4.0-preview.1' }));
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'docs', 'release-validation.html'), '<p>Incomplete test; no PASS</p>');
  writeFileSync(join(root, 'saved.vsix'), 'preserved package fixture');
  const before = readdirSync(root).sort();
  const result = spawnSync(process.execPath, [script, '--root', root], { cwd: tmpdir(), encoding: 'utf8', env: { ...process.env, PATH: '' } });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.version, '0.4.0-preview.1');
  assert.equal(report.mode, 'read-only');
  assert.equal(report.releaseStatusChanged, false);
  assert.equal(report.packagePreservation.found, 1);
  assert.equal(report.packagePreservation.status, 'PENDING');
  assert.equal(report.environment.tools.adb.status, 'MISSING');
  assert.equal(report.environment.deviceConnections, 'NOT_ASSESSED');
  assert.equal(report.evidence.find((e: any) => e.path === 'docs/release-validation.html').status, 'PENDING');
  assert.equal(report.evidence.find((e: any) => e.path.endsWith('preview-summary-20261011.json')).status, 'BLOCKED');
  assert.ok(report.gates.every((gate: any) => gate.status !== 'PASS'));
  assert.equal(readFileSync(join(root, 'saved.vsix'), 'utf8'), 'preserved package fixture');
  assert.deepEqual(readdirSync(root).sort(), before);
  const windowsReport = assess(root, 'win32', { PATH: '' });
  assert.equal(windowsReport.environment.tools.wsl.status, 'MISSING');
  assert.equal(windowsReport.environment.wslForwarding, 'NOT_ASSESSED');
  assert.equal(assess(root, 'darwin', { PATH: '' }).environment.wslForwarding, 'NOT_APPLICABLE_TO_NATIVE_HOST');
});

test('assessment rejects unrelated workspaces and never follows linked evidence', t => {
  const root = mkdtempSync(join(tmpdir(), 'mobileflow-assessment-'));
  const outside = mkdtempSync(join(tmpdir(), 'mobileflow-outside-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'unrelated' }));
  assert.throws(() => assess(root), /not a MobileFlow workspace/);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'mobileflow', version: '0.4.0-preview.1' }));
  symlinkSync(outside, join(root, 'artifacts'), process.platform === 'win32' ? 'junction' : 'dir');
  const report = assess(root, process.platform, { PATH: '' });
  assert.ok(report.evidence.filter((e: any) => e.path.startsWith('artifacts/')).every((e: any) => e.status === 'BLOCKED' && /Symlink/.test(e.reason)));
  assert.deepEqual(readdirSync(outside), []);
});

test('excluded workspace is rejected before accessing its contents', () => {
  assert.throws(() => assess(join(tmpdir(), 'fleetpro', 'missing-workspace')), /Excluded workspace/);
});
