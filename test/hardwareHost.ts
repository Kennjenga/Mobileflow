import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AdbClient } from '../src/platforms/android/AdbClient';
import { AndroidDeviceProvider } from '../src/platforms/android/AndroidDeviceProvider';
import { DeviceManager } from '../src/core/DeviceManager';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { ProcessRunner } from '../src/utils/processRunner';
import { DeviceTreeProvider } from '../src/views/DeviceTreeProvider';

export async function run(): Promise<void> {
  const started = new Date().toISOString();
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension); await extension.activate();
  const projectRoot = process.env.MOBILEFLOW_HARDWARE_ROOT || extension.extensionPath;
  const checks: string[] = [];
  const runner = new ProcessRunner();
  let selected: string | undefined;
  const manager = new DeviceManager([new AndroidDeviceProvider(new AdbClient(new ToolResolver(() => ({})), runner))], { get: () => selected, set: async id => { selected = id; } });
  const tree = new DeviceTreeProvider(manager);
  try {
    await manager.refresh();
    assert.ok(manager.devices.some(d => d.type === 'emulator' && d.state === 'online'));
    assert.ok(manager.devices.some(d => d.type === 'physical' && d.state === 'online'));
    checks.push('Real VS Code host discovers both connected targets');
    await vscode.commands.executeCommand('mobileflow.refreshDevices');
    await vscode.commands.executeCommand('mobileflow.devices.focus');
    checks.push('Contributed Devices view focuses successfully');
    for (const device of manager.devices.filter(d => d.state === 'online')) {
      await manager.select(device.id);
      const item = tree.getTreeItem(device);
      assert.equal(item.label, device.name);
      assert.match(String(item.description), /Active/);
      assert.ok(String(item.description).includes(device.serial));
      assert.ok(String(item.tooltip).includes(device.type));
      assert.equal(item.contextValue, device.type === 'emulator' ? 'mobileflow.onlineEmulator' : 'mobileflow.onlineDevice');
      assert.equal(item.command?.command, 'mobileflow.selectDevice');
      await vscode.commands.executeCommand('mobileflow.selectDevice', device);
      await vscode.commands.executeCommand('mobileflow.startLogcat', device);
      await new Promise(resolve => setTimeout(resolve, 1000));
      await vscode.commands.executeCommand('mobileflow.stopLogcat');
      const screenshot = join(projectRoot, 'artifacts', 'hardware', `${device.type === 'emulator' ? 'emulator' : 'phone'}-screenshot.png`);
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(screenshot));
      assert.ok(vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.label === `${device.type === 'emulator' ? 'emulator' : 'phone'}-screenshot.png`)));
      checks.push(`${device.name}: native TreeItem metadata, registered selection/Logcat commands, and PNG editor open`);
    }
    const result = { passed: true, started, finished: new Date().toISOString(), runtimeExtensionPath: extension.extensionPath, checks };
    const directory = join(projectRoot, 'artifacts', 'hardware');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'extension-host-results.json'), JSON.stringify(result, null, 2));
  } finally {
    await vscode.commands.executeCommand('mobileflow.stopLogcat');
    tree.dispose(); manager.dispose(); runner.dispose();
  }
}
