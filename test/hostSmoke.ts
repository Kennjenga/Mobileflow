import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Invoked by VS Code's --extensionTestsPath, not the Node unit test runner.
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, 'MobileFlow is discoverable in the extension host');
  await extension.activate();
  assert.ok(extension.isActive, 'MobileFlow activates');
  const commands = await vscode.commands.getCommands(true);
  const expected = ['refreshDevices', 'selectDevice', 'screenshot', 'installApk', 'installApkFromFolder', 'clearAppData', 'startLogcat', 'stopLogcat', 'launchEmulator', 'stopEmulator', 'showSidebar', 'selectBuildProject', 'addBuildProjects', 'removeBuildProject', 'prepareAndroidProject', 'buildProject', 'cancelProjectBuild', 'showBuildOutput'];
  for (const name of expected) assert.ok(commands.includes(`mobileflow.${name}`), `${name} is registered`);
  await vscode.commands.executeCommand('mobileflow.refreshDevices');
  await vscode.commands.executeCommand('mobileflow.stopLogcat');
  const directory = join(extension.extensionPath, 'artifacts');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'host-smoke.json'), JSON.stringify({ passed: true, commands: expected, checks: ['extension discovery', 'activation', 'command registration', 'device and emulator refresh', 'Logcat stop without a stream'], timestamp: new Date().toISOString() }, null, 2));
}
