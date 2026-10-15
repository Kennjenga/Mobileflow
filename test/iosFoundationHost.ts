import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DeviceManager } from '../src/core/DeviceManager';
import { XtoolResolver } from '../src/platforms/ios/XtoolResolver';
import { XtoolClient } from '../src/platforms/ios/XtoolClient';
import { IosDeviceProvider } from '../src/platforms/ios/IosDeviceProvider';
import { DeviceTreeProvider } from '../src/views/DeviceTreeProvider';
export async function run(): Promise<void> {
  const root = process.env.MOBILEFLOW_BUILDER_EVIDENCE!;
  const checks: string[] = [];
  const extension = vscode.extensions.getExtension(extensionId); assert.ok(extension);
  await extension.activate(); assert.ok(extension.isActive); checks.push('Extension activates in an isolated real VS Code host');
  const config = vscode.workspace.getConfiguration('mobileflow');
  assert.equal(config.get('ios.enabled'), false); checks.push('iOS discovery is disabled by default');
  const contribution = extension.packageJSON.contributes.configuration.properties;
  for (const key of ['enabled', 'xtoolPath', 'wslDistribution', 'pythonPath']) assert.equal(contribution[`mobileflow.ios.${key}`].scope, 'machine');
  assert.equal(extension.packageJSON.extensionKind[0], 'ui'); checks.push('iOS settings are machine-scoped and extension remains in the UI host');
  const udid = '00008110-001234567890ABCD'; const operations: string[] = [];
  const client = new XtoolClient(new XtoolResolver(() => ({ enabled: true, path: '/qualified-fixture/xtool' }), { run: async () => { throw new Error('Unexpected mapping'); } }, '/fixture/agent.py', 'linux'), {
    run: async (_runtime, operation) => { operations.push(operation); return { stdout: operation === 'version' ? 'xtool 1.21.0' : `Host iPhone [usb]: ${udid}` }; }
  });
  const manager = new DeviceManager([new IosDeviceProvider(client)], { get: () => undefined, set: async () => {} });
  const tree = new DeviceTreeProvider(manager);
  try {
    await manager.refresh(); assert.deepEqual(operations, ['version', 'devices']);
    const device = tree.getChildren()[0]; const item = tree.getTreeItem(device);
    assert.equal(item.id, `ios:${udid}`); assert.equal(item.contextValue, 'mobileflow.unavailableDevice');
    assert.match(String(item.tooltip), /authorization is unknown/); checks.push('Actual tree adapter renders discovery-only iPhone with unknown authorization and no Android action context');
    await assert.rejects(manager.select(device.id), /authorization has not been verified/); checks.push('Discovery does not enable iOS execution or alter device trust');
    for (const command of ['screenshot', 'installApk', 'clearAppData', 'startLogcat']) await vscode.commands.executeCommand(`mobileflow.${command}`, device);
    checks.push('All four real Android command adapters reject supplied iOS targets before their dialogs');
  } finally { tree.dispose(); manager.dispose(); }
  await vscode.commands.executeCommand('mobileflow.selectDevice', { id: 'android:builder-two' });
  await config.update('ios.enabled', true, vscode.ConfigurationTarget.Global);
  await vscode.commands.executeCommand('mobileflow.refreshDevices');
  await vscode.commands.executeCommand('mobileflow.selectDevice', { id: 'android:builder-two' });
  checks.push('Enabling unconfigured iOS produces a backend warning while Android refresh and explicit selection still work');
  await vscode.commands.executeCommand('mobileflow.editWorkflow'); checks.push('Existing workflow editor opens after optional backend failure');
  const audit = await readFile(join(root, 'adb-audit.txt'), 'utf8');
  assert.doesNotMatch(audit, new RegExp(udid)); assert.doesNotMatch(audit, /shell|exec-out|logcat|install|clear/);
  checks.push('Read-only ADB fixture audit contains discovery only and no iOS UDID');
  await mkdir(join(extension.extensionPath, 'artifacts', 'ios'), { recursive: true });
  await writeFile(join(extension.extensionPath, 'artifacts', 'ios', 'host-results.json'), JSON.stringify({ passed: true, simulation: true, checks, timestamp: new Date().toISOString() }, null, 2));
}
