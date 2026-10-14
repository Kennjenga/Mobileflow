import { requireAndroidCapability, DeviceCapability } from '../core/DeviceCapabilities';
import * as vscode from 'vscode';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Device } from '../core/Device';
import { DeviceManager } from '../core/DeviceManager';
import { AdbClient, validPackageId } from '../platforms/android/AdbClient';
import { Emulator, EmulatorManager } from '../platforms/android/EmulatorManager';
import { LogcatSession } from '../platforms/android/LogcatSession';
import { cancellableWait, checkCancelled, CommandCancelled } from '../utils/processRunner';
import { userError } from '../utils/userError';
import { DeviceOperationCoordinator } from '../workflows/DeviceOperationCoordinator';

export function registerDeviceCommands(context: vscode.ExtensionContext, manager: DeviceManager,
  adb: AdbClient, emulators: EmulatorManager, logs: LogcatSession,
  output: vscode.OutputChannel, logOutput: vscode.OutputChannel, refresh: () => Promise<void>, coordinator?: DeviceOperationCoordinator): () => void {
  const busy = new Set<string>();
  const pending = new Set<AbortController>();
  let disposed = false;
  const dispose = () => { disposed = true; for (const controller of pending) controller.abort(); };
  context.subscriptions.push({ dispose });
  const register = (id: string, action: (...args: any[]) => Promise<unknown> | void) => {
    context.subscriptions.push(vscode.commands.registerCommand(`mobileflow.${id}`, async (...args: any[]) => {
      if (disposed) return;
      if (busy.has(id)) { void vscode.window.showInformationMessage('This command is already running. Wait for it to finish or cancel it in the progress notification.'); return; }
      busy.add(id);
      try { return await action(...args); }
      catch (error) {
        if (disposed) return;
        if (error instanceof CommandCancelled) {
          output.appendLine(`${id}: cancelled. Device changes already applied cannot be undone by cancellation.`);
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        output.appendLine(message); output.show(true);
        void vscode.window.showErrorMessage(`MobileFlow: ${userError(error)}`, 'Show Output').then(choice => {
          if (!disposed && choice === 'Show Output') output.show(true);
        });
      }
      finally { busy.delete(id); }
    }));
  };
  const target = async (item?: Device, capability: DeviceCapability = 'workflows'): Promise<Device | undefined> => {
    await progress('Checking Android devices', async signal => { await cancellableWait(manager.refresh('android'), signal); checkCancelled(signal); });
    if (item) { requireAndroidCapability(item, capability); return requireAndroidCapability(await manager.select(item.id), capability); }
    if (manager.activeDevice) return requireAndroidCapability(manager.activeDevice, capability);
    const online = manager.devices.filter(d => d.platform === 'android' && d.state === 'online');
    if (!online.length) {
      if (manager.devices.some(d => d.platform === 'android' && d.state === 'unauthorized')) throw new Error('Device unauthorized.');
      if (manager.devices.some(d => d.platform === 'android' && d.state === 'offline')) throw new Error('Device offline.');
      throw new Error('No online Android devices. Connect a device, enable USB debugging, and accept its authorization prompt.');
    }
    const choice = await vscode.window.showQuickPick(online.map(device => ({ label: device.name, description: device.serial, device })), { placeHolder: 'Select the target device' });
    return choice ? requireAndroidCapability(await manager.select(choice.device.id), capability) : undefined;
  };
  const verify = async (device: Device, signal: AbortSignal) => {
    await cancellableWait(manager.refresh('android'), signal); checkCancelled(signal);
    if (!manager.devices.some(d => d.id === device.id && d.state === 'online')) throw new Error(`Device ${device.serial} disconnected or is unavailable. Select a device and retry.`);
  };
  const progress = <T>(title: string, action: (signal: AbortSignal, report: (message: string) => void) => Promise<T>, device?: Device) =>
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (indicator, token) => {
      const controller = new AbortController();
      pending.add(controller);
      const listener = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      let release: (() => void) | undefined;
      try { checkCancelled(controller.signal); if (device) release = coordinator?.acquire(device); return await action(controller.signal, message => indicator.report({ message })); }
      finally { release?.(); listener.dispose(); pending.delete(controller); }
    });

  register('screenshot', async (item?: Device) => {
    const device = await target(item, 'screenshot'); if (!device) return;
    const uri = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(join(homedir(), `mobileflow-${Date.now()}.png`)), filters: { 'PNG images': ['png'] }, title: `Save screenshot from ${device.name} (${device.serial})` });
    if (!uri) return;
    await progress(`Capturing screenshot from ${device.name}`, async (signal, report) => {
      report('Checking the device connection…'); await verify(device, signal); checkCancelled(signal);
      report('Reading the screen…');
      const png = await adb.screenshot(device.serial, signal);
      checkCancelled(signal); report('Saving the PNG…');
      await vscode.workspace.fs.writeFile(uri, png);
    }, device);
    void vscode.window.showInformationMessage('Screenshot saved.', 'Open Screenshot').then(choice => {
      if (!disposed && choice === 'Open Screenshot') return vscode.commands.executeCommand('vscode.open', uri);
    }).then(undefined, error => { if (!disposed) output.appendLine(`Unable to open screenshot: ${userError(error)}`); });
  });
  register('installApk', async (item?: Device) => {
    const device = await target(item, 'installApk'); if (!device) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { 'Android packages': ['apk'] }, title: `Install APK on ${device.name} (${device.serial})` });
    if (!files?.[0]) return;
    const file = files[0];
    if (file.scheme !== 'file' || !/\.apk$/i.test(file.fsPath)) throw new Error('Choose a local .apk file.');
    output.show(true);
    output.appendLine(`Installing ${file.fsPath} on ${device.serial}...`);
    const result = await progress(`Installing APK on ${device.name}`, async (signal, report) => {
      report('Checking the device connection…'); await verify(device, signal); checkCancelled(signal);
      report('Transferring and installing the APK. This may take up to two minutes.');
      return adb.install(device.serial, file.fsPath, signal);
    }, device);
    output.appendLine(result);
    void vscode.window.showInformationMessage(`APK installed on ${device.name} (${device.serial}).`);
  });
  register('clearAppData', async (item?: Device) => {
    const device = await target(item, 'clearAppData'); if (!device) return;
    const packageId = await vscode.window.showInputBox({ prompt: `Android package to clear on ${device.name} (${device.serial})`, placeHolder: 'com.example.app', validateInput: value => validPackageId(value) ? undefined : 'Enter a package identifier such as com.example.app.' });
    if (!packageId) return;
    if (!validPackageId(packageId)) throw new Error('Invalid Android package identifier.');
    const confirmation = await vscode.window.showWarningMessage(`Permanently clear all data for ${packageId} on ${device.name} (${device.serial})?`, { modal: true, detail: 'This deletes the application settings, accounts, databases, and local files. It cannot be undone.' }, 'Clear Data');
    if (confirmation !== 'Clear Data') return;
    const result = await progress(`Clearing ${packageId} on ${device.serial}`, async (signal, report) => {
      report('Checking the device connection…'); await verify(device, signal); checkCancelled(signal);
      report('Clearing the confirmed app. Cancellation cannot restore removed data.');
      return adb.clearData(device.serial, packageId, signal);
    }, device);
    output.appendLine(`${device.serial}: ${packageId}: ${result.trim()}`);
    void vscode.window.showInformationMessage(`Application data cleared for ${packageId} on ${device.serial}.`);
  });
  register('startLogcat', async (item?: Device) => {
    const device = await target(item, 'logs'); if (!device) return;
    logOutput.show(true);
    await progress(`Starting Logcat on ${device.name}`, async (signal, report) => {
      report('Connecting to the log stream…');
      const stop = () => logs.stop();
      signal.addEventListener('abort', stop, { once: true });
      try { checkCancelled(signal); await logs.start(device.serial); checkCancelled(signal); }
      finally { signal.removeEventListener('abort', stop); }
    }, device);
  });
  register('stopLogcat', () => logs.stop());
  register('launchEmulator', async (item?: Emulator) => {
    let avd = item;
    if (!avd) {
      const available = await emulators.list();
      if (!available.length) throw new Error('No Android Virtual Devices found. Create one in Android Studio Device Manager.');
      const choice = await vscode.window.showQuickPick(available.map(emulator => ({ label: emulator.name, emulator })), { placeHolder: 'Launch an Android Virtual Device' });
      avd = choice?.emulator;
    }
    if (!avd) return;
    output.show(true);
    await progress(`Launching ${avd.name}`, async (signal, report) => {
      report('Starting Android. It will appear in Devices when connected.');
      return emulators.launch(avd!.name, text => output.append(text), signal);
    });
    void vscode.window.showInformationMessage(`Emulator ${avd.name} is starting. Devices updates automatically while the sidebar is open.`);
    await refresh();
  });
  return dispose;
}
