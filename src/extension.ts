import { ProjectBuildController } from './build/ProjectBuildController';
import { XtoolResolver } from './platforms/ios/XtoolResolver';
import { XtoolTransport } from './platforms/ios/XtoolTransport';
import { XtoolClient } from './platforms/ios/XtoolClient';
import { IosDeviceProvider } from './platforms/ios/IosDeviceProvider';
import { serializedProfileStorage } from './utils/profileStorage';
import * as vscode from 'vscode';
import { Device } from './core/Device';
import { DeviceManager } from './core/DeviceManager';
import { AdbClient } from './platforms/android/AdbClient';
import { AndroidDeviceProvider } from './platforms/android/AndroidDeviceProvider';
import { ToolResolver } from './platforms/android/toolResolver';
import { ProcessRunner } from './utils/processRunner';
import { DeviceTreeProvider } from './views/DeviceTreeProvider';
import { EmulatorTreeProvider } from './views/EmulatorTreeProvider';
import { EmulatorManager } from './platforms/android/EmulatorManager';
import { LogcatSession } from './platforms/android/LogcatSession';
import { registerDeviceCommands } from './commands/deviceCommands';
import { ConnectionMonitor } from './core/ConnectionMonitor';
import { userError } from './utils/userError';
import { join } from 'node:path';
import { AndroidWorkflowActions } from './platforms/android/AndroidWorkflowActions';
import { DeviceOperationCoordinator } from './workflows/DeviceOperationCoordinator';
import { WorkflowEngine } from './workflows/WorkflowEngine';
import { WorkflowStore } from './workflows/WorkflowStore';
import { WorkflowItem, WorkflowTreeProvider } from './views/WorkflowTreeProvider';
import { ReleasePipelineStore } from './workflows/releasePipeline';
import { builtinWorkflows } from './workflows/builtins';
import { registerWorkflowCommands } from './commands/workflowCommands';
import { WorkflowRunService } from './workflows/WorkflowRunService';
import { WorkflowEditorPanel } from './editor/WorkflowEditorPanel';

let cleanup: (() => void) | undefined;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand('mobileflow.showSidebar', () => vscode.commands.executeCommand('workbench.view.extension.mobileflow')));
  let stopped = false;
  const profileStorage = serializedProfileStorage(context.globalState);
  const output = vscode.window.createOutputChannel('MobileFlow');
  const logOutput = vscode.window.createOutputChannel('MobileFlow Logcat');
  const buildOutput = vscode.window.createOutputChannel('MobileFlow Build');
  const projectBuild = new ProjectBuildController(buildOutput, { get: () => profileStorage.get('mobileflow.projectFolders.v1'), set: folders => profileStorage.update('mobileflow.projectFolders.v1', folders) },
    { history: { get: () => profileStorage.get('mobileflow.releaseHistory.v1'), set: history => profileStorage.update('mobileflow.releaseHistory.v1', history) }, secrets: context.secrets });
  const projectBuildView = vscode.window.createTreeView('mobileflow.projectBuild', { treeDataProvider: projectBuild });
  context.subscriptions.push(buildOutput, projectBuild, projectBuildView,
    vscode.commands.registerCommand('mobileflow.selectBuildProject', () => projectBuild.select()),
    vscode.commands.registerCommand('mobileflow.addBuildProjects', () => projectBuild.select()),
    vscode.commands.registerCommand('mobileflow.removeBuildProject', (folder) => projectBuild.remove(folder)),
    vscode.commands.registerCommand('mobileflow.prepareAndroidProject', (folder) => projectBuild.prepareAndroid(folder)),
    vscode.commands.registerCommand('mobileflow.buildReleaseApk', (folder) => projectBuild.build(folder, 'release-apk')),
    vscode.commands.registerCommand('mobileflow.buildReleaseAab', (folder) => projectBuild.build(folder, 'release-aab')),
    vscode.commands.registerCommand('mobileflow.buildIosSimulator', (folder) => projectBuild.buildIos(folder, 'ios-simulator')),
    vscode.commands.registerCommand('mobileflow.buildIosArchive', (folder) => projectBuild.buildIos(folder, 'ios-archive')),
    vscode.commands.registerCommand('mobileflow.buildProject', (folder) => projectBuild.build(folder)),
    vscode.commands.registerCommand('mobileflow.buildEasProfile', (folder) => projectBuild.buildEasProfile(folder)),
    vscode.commands.registerCommand('mobileflow.setUpEasProfiles', (folder) => projectBuild.setUpEasProfiles(folder)),
    vscode.commands.registerCommand('mobileflow.showReleaseSetup', (folder) => projectBuild.showReleaseSetup(folder)),
    vscode.commands.registerCommand('mobileflow.verifyArtifactSignature', () => projectBuild.verifySignature()),
    vscode.commands.registerCommand('mobileflow.bumpVersion', (folder) => projectBuild.bumpVersion(folder)),
    vscode.commands.registerCommand('mobileflow.setUpSigning', (folder) => projectBuild.setUpSigning(folder)),
    vscode.commands.registerCommand('mobileflow.publishToPlay', (folder) => projectBuild.publishToPlay(folder)),
    vscode.commands.registerCommand('mobileflow.managePlayAccess', () => projectBuild.managePlayAccess()),
    vscode.commands.registerCommand('mobileflow.manageAppStoreAccess', () => projectBuild.manageAppStoreAccess()),
    vscode.commands.registerCommand('mobileflow.checkIosSigning', (folder) => projectBuild.checkIosSigning(folder)),
    vscode.commands.registerCommand('mobileflow.bumpIosVersion', (folder) => projectBuild.bumpIosVersion(folder)),
    vscode.commands.registerCommand('mobileflow.managePlayRollout', (folder) => projectBuild.managePlayRollout(folder)),
    vscode.commands.registerCommand('mobileflow.syncPlayListing', (folder) => projectBuild.syncPlayListing(folder)),
    vscode.commands.registerCommand('mobileflow.cancelProjectBuild', () => projectBuild.cancel()),
    vscode.commands.registerCommand('mobileflow.showBuildOutput', () => projectBuild.showOutput()),
    vscode.commands.registerCommand('mobileflow.revealBuildArtifact', (file: unknown) => projectBuild.reveal(file)));
  void projectBuild.restore();
  const runner = new ProcessRunner();
  const resolver = new ToolResolver(() => {
    const config = vscode.workspace.getConfiguration('mobileflow');
    return { sdkPath: config.get<string>('sdkPath'), adbPath: config.get<string>('adbPath'), emulatorPath: config.get<string>('emulatorPath') };
  });
  const adb = new AdbClient(resolver, runner);
  const xtoolTransport = new XtoolTransport();
  const xtoolResolver = new XtoolResolver(() => {
    const config = vscode.workspace.getConfiguration('mobileflow');
    return { enabled: vscode.workspace.isTrusted && config.get<boolean>('ios.enabled'), path: config.get<string>('ios.xtoolPath'),
      distribution: config.get<string>('ios.wslDistribution'), pythonPath: config.get<string>('ios.pythonPath') };
  }, runner, join(context.extensionPath, 'resources', 'ios', 'xtool-agent.py'));
  const manager = new DeviceManager([new AndroidDeviceProvider(adb), new IosDeviceProvider(new XtoolClient(xtoolResolver, xtoolTransport))], {
    get: () => profileStorage.get<string>('mobileflow.activeDevice'),
    set: id => profileStorage.update('mobileflow.activeDevice', id)
  });
  const tree = new DeviceTreeProvider(manager);
  const view = vscode.window.createTreeView('mobileflow.devices', { treeDataProvider: tree });
  const emulators = new EmulatorManager(resolver, runner, (file, args) => runner.stream(file, args, { killProcessTree: true, windowsHide: false }), child => runner.stop(child));
  const emulatorTree = new EmulatorTreeProvider(emulators);
  const emulatorView = vscode.window.createTreeView('mobileflow.emulators', { treeDataProvider: emulatorTree });
  const logs = new LogcatSession(adb, (file, args) => runner.stream(file, args), text => logOutput.append(text));
  const coordinator = new DeviceOperationCoordinator();
  const workflows = new WorkflowEngine(manager, new AndroidWorkflowActions(adb, join(context.globalStorageUri.fsPath, 'workflow-runs')), coordinator);
  const workflowStore = new WorkflowStore(
    { get: () => profileStorage.get('mobileflow.workflows.v1'), set: value => profileStorage.update('mobileflow.workflows.v1', value) },
    { get: () => profileStorage.get('mobileflow.workflows.v2'), set: value => profileStorage.update('mobileflow.workflows.v2', value) });
  // Release pipelines act on project folders and are stored apart from device workflows.
  const pipelineStore = new ReleasePipelineStore(
    { get: () => profileStorage.get('mobileflow.releasePipelines.v1'), set: value => profileStorage.update('mobileflow.releasePipelines.v1', value) },
    () => { try { return [...builtinWorkflows.map(item => item.id), ...workflowStore.list().map(item => item.id)]; } catch { return builtinWorkflows.map(item => item.id); } });
  const workflowTree = new WorkflowTreeProvider(workflowStore, pipelineStore);
  const workflowView = vscode.window.createTreeView('mobileflow.workflows', { treeDataProvider: workflowTree });
  const workflowRuns = new WorkflowRunService(manager, workflows, output);
  const editor = new WorkflowEditorPanel(context, workflowStore, workflowRuns, workflowTree,
    { store: pipelineStore, run: (pipeline, onStep) => projectBuild.runReleasePipeline(pipeline, undefined, onStep) });
  context.subscriptions.push(editor,
    vscode.commands.registerCommand('mobileflow.newWorkflow', () => editor.open(undefined, true)),
    vscode.commands.registerCommand('mobileflow.editWorkflow', (item?: { id: string }) => editor.open(item?.id)),
    vscode.commands.registerCommand('mobileflow.duplicateWorkflow', (item?: { id: string }) => editor.duplicate(item?.id)),
    vscode.window.registerWebviewPanelSerializer(WorkflowEditorPanel.viewType, { deserializeWebviewPanel: async (panel, state) => editor.restore(panel, state) })
  );
  const report = (error: unknown) => {
    if (stopped) return;
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(message);
    void vscode.window.showErrorMessage(`MobileFlow: ${userError(error)}`, 'Show Output').then(choice => { if (!stopped && choice === 'Show Output') output.show(true); });
  };
  let lastDiscoveryError: string | undefined;
  const refreshDevices = async (notify: boolean) => {
    if (stopped) return;
    if (notify) view.message = 'Checking device connections…';
    try {
      await manager.refresh();
      if (stopped) return;
      const warnings = [...manager.providerErrors.values()].join('\n');
      if (warnings && warnings !== lastDiscoveryError) output.appendLine(warnings);
      lastDiscoveryError = warnings || undefined;
      view.message = warnings || (manager.devices.length ? undefined : 'No devices. Connect an Android device or configure optional iOS discovery.');
      view.description = `${manager.devices.filter(device => device.state === 'online').length} online`;
    } catch (error) {
      if (stopped) return;
      const message = userError(error);
      view.message = message;
      view.description = 'Connection check failed';
      if (notify) await report(error);
      else if (message !== lastDiscoveryError) output.appendLine(error instanceof Error ? error.message : String(error));
      lastDiscoveryError = message;
    }
  };
  const refresh = async (notify: boolean) => {
    await refreshDevices(notify);
    if (stopped) return;
    emulatorView.message = 'Looking for available emulators…';
    try { await emulatorTree.refresh(); if (!stopped) emulatorView.message = emulatorTree.getChildren().length ? undefined : 'No AVDs. Create one in Android Studio Device Manager.'; }
    catch (error) { if (!stopped) { emulatorView.message = userError(error); output.appendLine(error instanceof Error ? error.message : String(error)); } }
  };
  const monitor = new ConnectionMonitor(() => view.visible || emulatorView.visible || workflowView.visible || !!logs.serial || workflows.activeCount > 0, () => refreshDevices(false));
  context.subscriptions.push(output, logOutput, xtoolTransport, runner, manager, tree, view, emulatorTree, emulatorView, logs, monitor,
    manager.onChange(() => { if (logs.serial && logs.serial !== manager.activeDevice?.serial) logs.stop(); }),
    vscode.commands.registerCommand('mobileflow.registerIosDevice', () => projectBuild.registerIosDevice(manager.devices.filter(device => device.platform === 'ios' && device.type === 'physical').map(device => ({ name: device.name, udid: device.serial })))),
    vscode.commands.registerCommand('mobileflow.refreshDevices', () => vscode.window.withProgress({ location: { viewId: 'mobileflow.devices' }, title: 'Refreshing devices' }, () => refresh(true))),
    vscode.commands.registerCommand('mobileflow.selectDevice', async (device?: Device) => {
      try {
        await manager.refresh();
        if (!device) {
          const choice = await vscode.window.showQuickPick(manager.devices.map(d => ({ label: d.name, description: `${d.serial} · ${d.state}`, device: d })), { placeHolder: 'Select an online device' });
          device = choice?.device;
        }
        if (device) await manager.select(device.id);
      } catch (error) { await report(error); }
    }),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('mobileflow')) void refresh(false); }),
    view.onDidChangeVisibility(event => { if (event.visible) void refreshDevices(false); })
  );
  const stopCommands = registerDeviceCommands(context, manager, adb, emulators, logs, output, logOutput, () => refresh(false), coordinator);
  const stopWorkflows = registerWorkflowCommands(context, manager, workflows, workflowStore, workflowTree, output, workflowRuns, pipelineStore);
  context.subscriptions.push(vscode.commands.registerCommand('mobileflow.runReleasePipeline', async (item?: WorkflowItem) => {
    let pipeline = item?.pipeline;
    if (!pipeline) {
      const choice = await vscode.window.showQuickPick(workflowTree.pipelineItems().map(entry => ({ label: entry.name, description: entry.steps.join(' → '), entry })), { placeHolder: 'Choose a release pipeline' });
      pipeline = choice?.entry.pipeline; if (!pipeline) return;
    }
    await projectBuild.runReleasePipeline(pipeline);
  }), vscode.commands.registerCommand('mobileflow.exportReleasePipelineToActions', async (item?: WorkflowItem) => {
    let pipeline = item?.pipeline;
    if (!pipeline) {
      const choice = await vscode.window.showQuickPick(workflowTree.pipelineItems().map(entry => ({ label: entry.name, description: entry.steps.join(' → '), entry })), { placeHolder: 'Choose the release pipeline to export to GitHub Actions' });
      pipeline = choice?.entry.pipeline; if (!pipeline) return;
    }
    await projectBuild.exportPipelineToActions(pipeline);
  }));
  cleanup = () => { if (stopped) return; stopped = true; projectBuild.dispose(); editor.dispose(); stopWorkflows(); stopCommands(); monitor.dispose(); logs.dispose(); manager.dispose(); xtoolTransport.dispose(); runner.dispose(); };
  context.subscriptions.unshift({ dispose: () => cleanup?.() });
  context.subscriptions.push(workflows, workflowTree, workflowView, workflowView.onDidChangeVisibility(event => { if (event.visible) void refreshDevices(false); }));
  monitor.start();
  void refresh(false);
}

export function deactivate(): void { cleanup?.(); cleanup = undefined; }
