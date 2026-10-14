import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProcessRunner } from '../src/utils/processRunner';
import { XtoolResolver } from '../src/platforms/ios/XtoolResolver';
import { XtoolTransport } from '../src/platforms/ios/XtoolTransport';
import { XtoolClient } from '../src/platforms/ios/XtoolClient';
import { IosDeviceProvider } from '../src/platforms/ios/IosDeviceProvider';
import { DeviceManager } from '../src/core/DeviceManager';
import { DeviceTreeProvider } from '../src/views/DeviceTreeProvider';
export async function run(): Promise<void> {
  const checks: string[] = [];
  const root = process.env.MOBILEFLOW_BUILDER_EVIDENCE!;
  const extension = vscode.extensions.getExtension('mobileflow-local.mobileflow'); assert.ok(extension);
  const config = vscode.workspace.getConfiguration('mobileflow');
  assert.equal(config.get('ios.enabled'), true); assert.equal(config.get('ios.wslDistribution'), 'MobileFlow_iOS_Test'); assert.equal(vscode.workspace.isTrusted, true);
  await extension.activate(); assert.ok(extension.isActive); checks.push('Real VS Code extension activates with actual WSL iOS discovery enabled in its isolated trusted profile');
  const runner = new ProcessRunner(), transport = new XtoolTransport();
  const resolver = new XtoolResolver(() => ({ enabled: true, path: config.get<string>('ios.xtoolPath'), distribution: config.get<string>('ios.wslDistribution'), pythonPath: config.get<string>('ios.pythonPath') }), runner, join(extension.extensionPath, 'resources/ios/xtool-agent.py'));
  const manager = new DeviceManager([new IosDeviceProvider(new XtoolClient(resolver, transport))], { get: () => undefined, set: async () => {} });
  const tree = new DeviceTreeProvider(manager);
  try {
    assert.equal((await resolver.resolve()).agent, '/mnt/d/mobileflow/resources/ios/xtool-agent.py'); checks.push('Actual host resolver maps the bundled supervisor into the configured WSL distribution');
    assert.equal((await transport.run(await resolver.resolve(), 'version')).stdout.trim(), 'xtool 1.21.0'); checks.push('Actual xtool version executes from the VS Code extension host');
    await manager.refresh(); assert.equal(tree.getChildren().length, 0); assert.equal(manager.providerErrors.size, 0); checks.push('Actual iOS provider and tree return an empty healthy discovery result; no iPhone connected');
    await vscode.commands.executeCommand('mobileflow.refreshDevices'); await vscode.commands.executeCommand('mobileflow.selectDevice', { id: 'android:builder-two' }); checks.push('Real extension refresh and explicit Android selection work while the real iOS provider is enabled');
    await vscode.commands.executeCommand('mobileflow.editWorkflow');
    const deadline = Date.now() + 10000;
    while (!vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputWebview)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputWebview))); checks.push('Existing workflow builder opens with actual iOS discovery enabled');
    const commands = await vscode.commands.getCommands(true); for (const command of ['screenshot', 'installApk', 'clearAppData', 'startLogcat', 'runWorkflow']) assert.ok(commands.includes(`mobileflow.${command}`)); checks.push('Existing Android actions and workflow commands remain registered');
    const audit = await readFile(join(root, 'adb-audit.txt'), 'utf8'); assert.doesNotMatch(audit, /shell|exec-out|logcat|install|clear/); checks.push('Read-only ADB fixture audit contains discovery only; no phone-changing operations');
    await writeFile(join(extension.extensionPath, 'artifacts/ios/runtime-host-results.json'), JSON.stringify({ passed: true, checks, actualWsl: true, phoneAvailable: false, androidSimulation: true, timestamp: new Date().toISOString() }, null, 2));
  } finally { tree.dispose(); manager.dispose(); transport.dispose(); runner.dispose(); }
}
