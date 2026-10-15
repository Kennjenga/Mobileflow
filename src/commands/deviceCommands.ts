import { requireAndroidCapability, DeviceCapability } from '../core/DeviceCapabilities';
import * as vscode from 'vscode';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { ApkFile, findFolderApks, inspectApk } from '../platforms/android/apkFiles';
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
  const installFile = async (device: Device, file: string, expected?: ApkFile) => {
    output.show(true);
    output.appendLine(`Installing ${file} on ${device.serial}...`);
    const result = await progress(`Installing APK on ${device.name}`, async (signal, report) => {
      report('Checking the device connection…'); await verify(device, signal); checkCancelled(signal);
      if (expected && (await inspectApk(file)).fingerprint !== expected.fingerprint) throw new Error('The APK changed after it was selected. Find it again and review the new file before installing.');
      checkCancelled(signal); report('Transferring and installing the APK. This may take up to two minutes.');
      return adb.install(device.serial, file, signal);
    }, device);
    output.appendLine(result);
    void vscode.window.showInformationMessage(`APK installed on ${device.name} (${device.serial}).`);
  };
  register('installApk', async (item?: Device) => {
    const device = await target(item, 'installApk'); if (!device) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { 'Android packages': ['apk'] }, title: `Install APK on ${device.name} (${device.serial})` });
    if (!files?.[0]) return;
    const file = files[0];
    if (file.scheme !== 'file' || !/\.apk$/i.test(file.fsPath)) throw new Error('Choose a local .apk file.');
    await installFile(device, file.fsPath);
  });
  register('installApkFromFolder', async (itemOrFolder?: Device | vscode.Uri) => {
    if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before selecting an app package to install.');
    let item: Device | undefined, folder: vscode.Uri | undefined;
    if (itemOrFolder && 'scheme' in itemOrFolder) folder = itemOrFolder;
    else item = itemOrFolder;
    // Supplied device rows are checked before browsing; the live device is bound after file selection.
    if (item) requireAndroidCapability(item, 'installApk');
    if (!folder) {
      const folders = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFiles: false, canSelectFolders: true,
        title: 'Find an APK in a project or build folder', openLabel: 'Find APKs' });
      folder = folders?.[0];
    }
    if (!folder) return;
    if (folder.scheme !== 'file') throw new Error('Choose a local project or build folder available on this machine.');
    const found = await progress('Finding Android APKs', signal => findFolderApks(folder!.fsPath, signal));
    if (found.truncated) { output.appendLine('APK search skipped folders deeper than 10 levels. Choose a narrower output folder to inspect those.'); void vscode.window.showInformationMessage('APK search skipped deeply nested folders. You can select an APK directly using MobileFlow: Install APK.'); }
    if (!found.files.length) throw new Error('No non-empty app APK found. Build the app first, or choose the folder containing its APK output. AAB and APKS bundles are not APK files.');
    let file: ApkFile | undefined = found.files[0];
    if (found.files.length > 1) {
      const choice = await vscode.window.showQuickPick(found.files.map(apk => ({ label: basename(apk.path), description: relative(found.root, apk.path),
        detail: `${(apk.size / 1024 / 1024).toFixed(1)} MB · modified ${new Date(apk.modified).toLocaleString()}`, apk })),
        { placeHolder: 'Choose the APK variant to install — check debug/release, flavor and architecture', matchOnDescription: true, matchOnDetail: true });
      file = choice?.apk;
    }
    if (!file || disposed) return;
    const selected = file;
    const device = await target(item, 'installApk'); if (!device || disposed) return;
    const answer = await vscode.window.showWarningMessage(`Install ${basename(selected.path)} on ${device.name} (${device.serial})?`, { modal: true,
      detail: `APK: ${selected.path}\nSize: ${(selected.size / 1024 / 1024).toFixed(1)} MB\nModified: ${new Date(selected.modified).toLocaleString()}\n\nThis may replace an installed app. No app data will be cleared. Only install an APK whose source you trust.` }, 'Install APK');
    if (answer !== 'Install APK' || disposed) return;
    if (!vscode.workspace.isTrusted) throw new Error('Workspace trust changed. Review the APK again in a trusted workspace.');
    await installFile(device, selected.path, selected);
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
  register('stopEmulator', async (item?: Device) => {
    const isEmulator = (device: Device) => device.platform === 'android' && device.type === 'emulator'
      && device.state === 'online' && /^emulator-[0-9]+$/.test(device.serial) && device.id === `android:${device.serial}`;
    await progress('Checking running emulators', signal => cancellableWait(manager.refresh('android'), signal));
    let device: Device | undefined;
    if (item) {
      if (!isEmulator(item)) throw new Error('Stop Emulator is available only for an online Android emulator.');
      device = manager.devices.find(current => current.id === item.id && current.serial === item.serial && isEmulator(current));
      if (!device) throw new Error('This emulator disconnected or is unavailable. Refresh Devices and retry.');
    } else {
      const available = manager.devices.filter(isEmulator);
      if (!available.length) throw new Error('No online Android emulators to stop.');
      const choice = await vscode.window.showQuickPick(available.map(device => ({ label: device.name, description: device.serial, device })), { placeHolder: 'Choose the running emulator to stop' });
      device = choice?.device;
    }
    if (!device) return;
    const confirmed = device;
    const answer = await vscode.window.showWarningMessage(`Stop emulator ${confirmed.name} (${confirmed.serial})?`, {
      modal: true, detail: 'This closes the virtual device. Unsaved work in running apps may be lost. No app data or virtual devices will be erased. Finish or cancel any active workflow first.'
    }, 'Stop Emulator');
    if (answer !== 'Stop Emulator') return;
    await progress(`Stopping ${confirmed.name}`, async (signal, report) => {
      await cancellableWait(manager.refresh('android'), signal); checkCancelled(signal);
      if (!manager.devices.some(current => current.id === confirmed.id && current.serial === confirmed.serial && isEmulator(current))) throw new Error('The confirmed emulator is no longer online. Refresh Devices and retry.');
      report('Sending shutdown to the confirmed emulator…');
      await adb.stopEmulator(confirmed.serial, signal);
      if (logs.serial === confirmed.serial) logs.stop();
      report('Waiting for the emulator to disconnect…');
      for (let attempt = 0; attempt < 10; attempt++) {
        await cancellableWait(manager.refresh('android'), signal); checkCancelled(signal);
        if (manager.providerErrors.has('android')) throw new Error('Shutdown was requested, but Android discovery failed. Refresh Devices to verify the emulator stopped.');
        if (!manager.devices.some(current => current.id === confirmed.id)) return;
        await cancellableWait(new Promise<void>(resolve => setTimeout(resolve, 500)), signal);
      }
      throw new Error('Shutdown was requested, but the emulator is still listed. Refresh Devices and check its window before retrying.');
    }, confirmed);
    output.appendLine(`Emulator ${confirmed.name} (${confirmed.serial}) stopped; removal from Android discovery confirmed.`);
    void vscode.window.showInformationMessage(`Emulator ${confirmed.name} (${confirmed.serial}) stopped.`);
  });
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
