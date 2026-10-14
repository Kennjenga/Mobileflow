import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
test('extension entrypoint and refresh command are contributed', () => {
  assert.ok(existsSync(join(root, manifest.main)));
  assert.ok(manifest.contributes.commands.some((c: { command: string }) => c.command === 'mobileflow.refreshDevices'));
  const launch = JSON.parse(readFileSync(join(root, '.vscode/launch.json'), 'utf8'));
  assert.equal(launch.configurations[0].type, 'extensionHost');
});
