import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DeviceManager } from '../src/core/DeviceManager';
import { AndroidDeviceProvider } from '../src/platforms/android/AndroidDeviceProvider';
import { AdbClient } from '../src/platforms/android/AdbClient';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { ProcessRunner } from '../src/utils/processRunner';

/** The original brief's Phase 3 acceptance checks, using a real editor host. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension); await extension.activate();
  const root = process.env.MOBILEFLOW_HARDWARE_ROOT || extension.extensionPath;
  const result: { passed: boolean; checks: string[]; checked: string; error?: string } = { passed: false, checks: [], checked: new Date().toISOString() };
  const runner = new ProcessRunner();
  let saved: string | undefined;
  const store = { get: () => saved, set: async (id: string | undefined) => { saved = id; } };
  const manager = new DeviceManager([new AndroidDeviceProvider(new AdbClient(new ToolResolver(() => ({})),runner))],store);
  const { DeviceTreeProvider } = require(join(extension.extensionPath,'out/src/views/DeviceTreeProvider')) as typeof import('../src/views/DeviceTreeProvider');
  const tree = new DeviceTreeProvider(manager);
  try {
    await vscode.commands.executeCommand('mobileflow.refreshDevices');
    await vscode.commands.executeCommand('mobileflow.devices.focus');
    await vscode.commands.executeCommand('mobileflow.emulators.focus');
    result.checks.push('Both contributed MobileFlow sidebar views open and refresh in a real VS Code host');
    await manager.refresh();
    const device = manager.devices.find(item => item.state === 'online');
    assert.ok(device,'A connected emulator is required');
    await manager.select(device.id);
    const item = tree.getTreeItem(device);
    assert.equal(item.id,device.id);
    assert.ok(String(item.description).includes('Active'));
    assert.ok(String(item.description).includes(device.serial));
    assert.ok(String(item.tooltip).includes('Platform: android'));
    assert.ok(String(item.tooltip).includes('Status: online'));
    assert.equal(item.contextValue,device.type === 'emulator' ? 'mobileflow.onlineEmulator' : 'mobileflow.onlineDevice');
    assert.equal(item.command?.command,'mobileflow.selectDevice');
    assert.equal((item.iconPath as vscode.ThemeIcon).id,'check');
    result.checks.push('Packaged tree provider builds native device rows with serial, platform, status, context actions, and active check mark');
    const restored = new DeviceManager([new AndroidDeviceProvider(new AdbClient(new ToolResolver(() => ({})),runner))],store);
    try { await restored.refresh(); assert.equal(restored.activeDevice?.id,device.id); }
    finally { restored.dispose(); }
    result.checks.push('Active selection persists and restores through the device manager');
    await vscode.commands.executeCommand('mobileflow.selectDevice',device);
    await vscode.commands.executeCommand('mobileflow.startLogcat',device);
    await vscode.commands.executeCommand('mobileflow.stopLogcat');
    result.checks.push('Registered selection and start/stop logging commands execute against the connected emulator');
    result.passed=true;
  } catch(error) { result.error=error instanceof Error ? error.message : String(error); throw error; }
  finally { tree.dispose();manager.dispose();runner.dispose();await writeFile(join(root,'artifacts/hardware/sidebar-results.json'),JSON.stringify(result,null,2)); }
}
