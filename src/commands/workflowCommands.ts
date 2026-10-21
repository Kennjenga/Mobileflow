import * as vscode from 'vscode';
import { open } from 'node:fs/promises';
import { DeviceManager } from '../core/DeviceManager';
import { validActivityClass, validPackageId } from '../platforms/android/AdbClient';
import { userError } from '../utils/userError';
import { WorkflowItem, WorkflowTreeProvider } from '../views/WorkflowTreeProvider';
import { createBuiltin } from '../workflows/builtins';
import { WorkflowEngine } from '../workflows/WorkflowEngine';
import { WorkflowStore } from '../workflows/WorkflowStore';
import { validateWorkflow } from '../workflows/validation';
import { WorkflowResult } from '../workflows/types';
import { WorkflowRunService } from '../workflows/WorkflowRunService';
import { describeReleaseStep, isReleasePipelineInput, ReleasePipelineStore, validateReleasePipeline } from '../workflows/releasePipeline';

export function registerWorkflowCommands(context: vscode.ExtensionContext, manager: DeviceManager, engine: WorkflowEngine,
  store: WorkflowStore, tree: WorkflowTreeProvider, output: vscode.OutputChannel, runService = new WorkflowRunService(manager, engine, output),
  pipelines?: ReleasePipelineStore): () => void {
  let disposed = false;
  let preparing = false;
  const register = (id: string, action: (...args: any[]) => Promise<unknown> | void) => {
    context.subscriptions.push(vscode.commands.registerCommand(`mobileflow.${id}`, async (...args: any[]) => {
      if (disposed) return;
      try { return await action(...args); }
      catch (error) {
        if (!disposed) { output.appendLine(error instanceof Error ? error.stack ?? error.message : String(error)); void vscode.window.showErrorMessage(`MobileFlow: ${userError(error)}`); }
      }
    }));
  };
  register('runWorkflow', async (selected?: WorkflowItem): Promise<WorkflowResult | undefined> => {
    if (preparing) { void vscode.window.showInformationMessage('Finish or cancel the current workflow setup first.'); return; }
    preparing = true;
    let ownsPreparation = true;
    try {
      let item = selected;
      if (!item) {
        // Release pipelines run on a project, not a device; they have their own command.
        const choices = tree.getChildren().filter((value): value is WorkflowItem => 'steps' in value && !(value as WorkflowItem).pipeline);
        item = (await vscode.window.showQuickPick(choices.map(workflow => ({ label: workflow.name, description: workflow.steps.join(' → '), workflow })), { placeHolder: 'Choose a workflow and preview its steps' }))?.workflow;
      }
      if (!item || !('steps' in item) || disposed) return;
      if (item.pipeline) throw new Error('This is a release pipeline. Use Run Release Pipeline; it runs on a project folder, not a device.');
      let definition = item.definition;
      if (!definition) {
        let packageId = ''; let apkPath = ''; let activity: string | undefined;
        if (item.steps.includes('install')) {
          const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { APK: ['apk'] }, title: 'Choose the APK to install' });
          if (!files?.[0]) return;
          if (files[0].scheme !== 'file') throw new Error('Choose a local APK.');
          apkPath = files[0].fsPath;
        }
        if (!apkPath && (item.steps.includes('launch') || item.steps.includes('stop'))) {
          const value = await vscode.window.showInputBox({ prompt: 'Android package to launch or restart', placeHolder: 'com.example.app', validateInput: value => validPackageId(value) ? undefined : 'Enter a package identifier such as com.example.app.' });
          if (!value) return; packageId = value;
          if (!validPackageId(value)) throw new Error('Enter a valid Android package identifier such as com.example.app.');
          const className = await vscode.window.showInputBox({ prompt: 'Activity class (optional). Leave blank to use the app launcher.', placeHolder: '.MainActivity or leave blank', validateInput: value => !value || validActivityClass(value) ? undefined : 'Enter an activity class such as .MainActivity.' });
          if (className === undefined) return;
          activity = className || undefined;
        }
        definition = createBuiltin(item.id, packageId, apkPath, activity);
      }
      definition = validateWorkflow(definition);
      if (disposed) return;
      preparing = false;
      ownsPreparation = false;
      return await runService.run(definition);
    } finally { if (ownsPreparation) preparing = false; }
  });
  register('cancelWorkflow', async () => {
    // This is intentionally an explicit "cancel all" control, including disconnected targets.
    engine.cancel();
    if (!disposed) output.appendLine('Cancellation requested for active workflows. Waiting for owned operations to stop.');
  });
  register('saveWorkflow', async () => {
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, canSelectFolders: false, filters: { 'Workflow JSON': ['json'] }, title: 'Import and save a workflow (does not run it)' });
    if (!files?.[0] || disposed) return;
    if (files[0].scheme !== 'file') throw new Error('Choose a local workflow JSON file.');
    const file = await open(files[0].fsPath, 'r').catch(() => { throw new Error('Cannot open workflow JSON. Choose an existing local file you can read.'); });
    let buffer: Buffer;
    try {
      const metadata = await file.stat();
      if (!metadata.isFile() || metadata.size > 64 * 1024) throw new Error('Choose a workflow JSON file of at most 64 KiB.');
      const data = Buffer.alloc(64 * 1024 + 1);
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await file.read(data, length, data.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > 64 * 1024) throw new Error('Workflow JSON must be at most 64 KiB.');
      buffer = data.subarray(0, length);
    } finally { await file.close(); }
    const parsed: unknown = JSON.parse(buffer.toString('utf8'));
    if (isReleasePipelineInput(parsed)) {
      if (!pipelines) throw new Error('Release pipeline storage is unavailable.');
      const pipeline = validateReleasePipeline(parsed);
      const confirm = await vscode.window.showInformationMessage(`Save release pipeline ${pipeline.name} (${pipeline.steps.length} steps)?`, { modal: true,
        detail: `${pipeline.steps.map((step, index) => `${index + 1}. ${describeReleaseStep(step)}`).join('\n')}\n\nThe pipeline is stored in this VS Code profile. Saving does not run it. An existing id is never overwritten.` }, 'Save Pipeline');
      if (confirm !== 'Save Pipeline' || disposed) return;
      await pipelines.save(pipeline);
      if (!disposed) { tree.refresh(); void vscode.window.showInformationMessage(`Saved ${pipeline.name}.`); }
      return;
    }
    const definition = validateWorkflow(parsed);
    const choice = await vscode.window.showInformationMessage(`Save ${definition.name} (${definition.steps.length} steps)?`, { modal: true, detail: 'The workflow is stored in this VS Code profile. Saving does not execute it. An existing workflow is never overwritten.' }, 'Save Workflow');
    if (choice !== 'Save Workflow' || disposed) return;
    await store.save(definition);
    if (!disposed) { tree.refresh(); void vscode.window.showInformationMessage(`Saved ${definition.name}.`); }
  });
  const dispose = () => { disposed = true; runService.dispose(); engine.dispose(); };
  context.subscriptions.push({ dispose });
  return dispose;
}
