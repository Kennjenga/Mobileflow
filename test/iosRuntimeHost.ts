import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { join, posix } from 'node:path';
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
  assert.ok(root, 'Set MOBILEFLOW_BUILDER_EVIDENCE to the isolated fixture evidence directory');
  const extension = vscode.extensions.getExtension(extensionId); assert.ok(extension);
  const config = vscode.workspace.getConfiguration('mobileflow');
  assert.equal(config.get('ios.enabled'), true); assert.equal(vscode.workspace.isTrusted, true);
  await extension.activate(); assert.ok(extension.isActive); checks.push('Real VS Code extension activates with configured iOS discovery enabled in its isolated trusted profile');
  const runner = new ProcessRunner(), transport = new XtoolTransport();
  const resolver = new XtoolResolver(() => ({ enabled: true, path: config.get<string>('ios.xtoolPath'), distribution: config.get<string>('ios.wslDistribution'), pythonPath: config.get<string>('ios.pythonPath') }), runner, join(extension.extensionPath, 'resources/ios/xtool-agent.py'));
  const manager = new DeviceManager([new IosDeviceProvider(new XtoolClient(resolver, transport))], { get: () => undefined, set: async () => {} });
  const tree = new DeviceTreeProvider(manager);
  try {
    const runtime = await resolver.resolve();
    const bundledAgent = join(extension.extensionPath, 'resources', 'ios', 'xtool-agent.py');
    if (process.platform === 'win32') {
      assert.equal(runtime.kind, 'wsl');
      assert.equal(runtime.distribution, config.get<string>('ios.wslDistribution'));
      const mapped = await runner.run('wsl.exe', ['--distribution', runtime.distribution!, '--exec', '/usr/bin/wslpath', '-a', '-u', bundledAgent], { timeoutMs: 30000, maxBuffer: 8192 });
      assert.equal(runtime.agent, mapped.stdout.toString().trim());
      assert.ok(posix.isAbsolute(runtime.agent));
    } else {
      assert.equal(runtime.kind, 'local'); assert.equal(runtime.agent, bundledAgent);
    }
    checks.push('Actual host resolver locates the supervisor from this extension installation');
    assert.equal((await transport.run(runtime, 'version')).stdout.trim(), 'xtool 1.21.0'); checks.push('Actual xtool version executes from the VS Code extension host');
    await manager.refresh(); assert.equal(tree.getChildren().length, 0); assert.equal(manager.providerErrors.size, 0); checks.push('Actual iOS provider and tree return an empty healthy discovery result; no iPhone connected');
    await vscode.commands.executeCommand('mobileflow.refreshDevices'); await vscode.commands.executeCommand('mobileflow.selectDevice', { id: 'android:builder-two' }); checks.push('Real extension refresh and explicit Android selection work while the real iOS provider is enabled');
    await vscode.commands.executeCommand('mobileflow.editWorkflow');
    const deadline = Date.now() + 10000;
    while (!vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputWebview)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.input instanceof vscode.TabInputWebview))); checks.push('Existing workflow builder opens with actual iOS discovery enabled');
    const commands = await vscode.commands.getCommands(true); for (const command of ['screenshot', 'installApk', 'clearAppData', 'startLogcat', 'runWorkflow']) assert.ok(commands.includes(`mobileflow.${command}`)); checks.push('Existing Android actions and workflow commands remain registered');
    const audit = await readFile(join(root, 'adb-audit.txt'), 'utf8'); assert.doesNotMatch(audit, /shell|exec-out|logcat|install|clear/); checks.push('Read-only ADB fixture audit contains discovery only; no phone-changing operations');
    const reports = join(root, 'artifacts', 'ios');
    await mkdir(reports, { recursive: true });
    const report = join(await mkdtemp(join(reports, 'runtime-host-')), 'results.json');
    await writeFile(report, JSON.stringify({ passed: true, checks, hostPlatform: process.platform, actualWsl: runtime.kind === 'wsl', phoneAvailable: false, androidSimulation: true, timestamp: new Date().toISOString() }, null, 2), { flag: 'wx' });
  } finally { tree.dispose(); manager.dispose(); transport.dispose(); runner.dispose(); }
}
