import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ProcessRunner } from '../src/utils/processRunner';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { AdbClient, deviceArgs } from '../src/platforms/android/AdbClient';

export async function run(): Promise<void> {
  console.log('MobileFlow native dialog tests starting');
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension); await extension.activate();
  const root = process.env.MOBILEFLOW_HARDWARE_ROOT || extension.extensionPath;
  const directory = join(root, 'artifacts', 'hardware');
  const result: { passed: boolean; started: string; checks: string[]; error?: string } = { passed: false, started: new Date().toISOString(), checks: [] };
  await writeFile(join(directory, 'native-dialog-results.json'), JSON.stringify(result, null, 2));
  const runner = new ProcessRunner();
  const adb = new AdbClient(new ToolResolver(() => ({})), runner);
  const packageId = 'com.mobileflow.hardwaretest';
  let stageId = 0;
  const stage = async (action: string, extra = {}) => {
    const id = ++stageId;
    await writeFile(join(directory, 'native-dialog-stage.json'), JSON.stringify({ id, action, ...extra }));
    return id;
  };
  const response = async (id: number) => {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      try {
        const data = JSON.parse(await readFile(join(directory, 'native-dialog-response.json'), 'utf8'));
        if (data.id === id) { assert.equal(data.passed, true, data.error); return; }
      } catch (error) { if (error instanceof assert.AssertionError) throw error; }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`Native dialog driver timed out at stage ${id}`);
  };
  // Notifications without choices wait for dismissal. Close only this isolated
  // host's non-modal notifications; native picker/modal actions use UIAutomation.
  const dismissCommand = 'notifications.clearAll';
  let allowDismiss = false;
  const dismiss = setInterval(() => { if (allowDismiss) void vscode.commands.executeCommand(dismissCommand).then(undefined, () => {}); }, 1500);
  try {
    const phone = (await adb.discover()).find(d => d.type === (process.env.MOBILEFLOW_NATIVE_TARGET_TYPE || 'physical') && d.state === 'online');
    assert.ok(phone); await vscode.commands.executeCommand('mobileflow.selectDevice', phone);
    await vscode.commands.executeCommand('mobileflow.devices.focus');
    const shell = async (args: string[]) => (await adb.run(deviceArgs(phone.serial, ['shell', ...args]))).stdout.toString();
    const marker = (await shell(['run-as', packageId, 'cat', 'files/marker.txt'])).trim();
    assert.ok(marker.startsWith('MobileFlow-'), 'Previously verified fixture data exists');
    const screenshot = join(directory, `native-dialog-${phone.type}-${Date.now()}.png`);
    let id = await stage('save-screenshot', { path: screenshot });
    let pending = vscode.commands.executeCommand('mobileflow.screenshot', phone);
    await response(id); allowDismiss = true; await pending; allowDismiss = false;
    const bytes = await readFile(screenshot);
    assert.ok(bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
    result.checks.push(`Native Windows Save dialog saves a real ${phone.type} PNG through the registered command`);
    const before = (await shell(['dumpsys', 'package', packageId])).match(/lastUpdateTime=([^\r\n]+)/)?.[1];
    id = await stage('open-apk', { path: join(directory, 'mobileflow-hardware-fixture.apk') });
    pending = vscode.commands.executeCommand('mobileflow.installApk', phone);
    await response(id); allowDismiss = true; await pending; allowDismiss = false;
    const after = (await shell(['dumpsys', 'package', packageId])).match(/lastUpdateTime=([^\r\n]+)/)?.[1];
    assert.ok(after && before !== after, 'Native picker installation updates the package timestamp');
    result.checks.push('Native Windows Open dialog installs the chosen test APK through the registered command');
    for (const confirmed of [false, true]) {
      id = await stage('package-input', { packageId });
      pending = vscode.commands.executeCommand('mobileflow.clearAppData', phone);
      await response(id);
      const confirmationId = await stage(confirmed ? 'confirm-clear' : 'cancel-clear');
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      await response(confirmationId); allowDismiss = true; await pending; allowDismiss = false;
      if (!confirmed) {
        assert.equal((await shell(['run-as', packageId, 'cat', 'files/marker.txt'])).trim(), marker);
        result.checks.push('Native package input and Cancel button preserve test data');
      } else {
        const files = await shell(['run-as', packageId, 'ls', '-R', '.']);
        assert.ok(!files.includes('marker.txt'));
        result.checks.push('Native package input and approved Clear Data button delete only the disposable fixture marker');
        await shell(['am', 'start', '-W', '-n', `${packageId}/.MainActivity`, '--es', 'marker', marker]);
      }
    }
    result.passed = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    clearInterval(dismiss); runner.dispose();
    await stage('finished');
    await writeFile(join(directory, 'native-dialog-results.json'), JSON.stringify(result, null, 2));
  }
}
