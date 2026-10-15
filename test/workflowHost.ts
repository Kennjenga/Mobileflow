import { extensionId } from './extensionIdentity';
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WorkflowResult } from '../src/workflows/types';
import { createBuiltin } from '../src/workflows/builtins';
import { WorkflowStore } from '../src/workflows/WorkflowStore';
import { WorkflowTreeProvider } from '../src/views/WorkflowTreeProvider';

/** Runs in a normal isolated Extension Development Host; UIA answers explicit test dialogs. */
export async function run(context: vscode.ExtensionContext): Promise<void> {
  const root = process.env.MOBILEFLOW_WORKFLOW_ROOT!;
  const directory = process.env.MOBILEFLOW_WORKFLOW_EVIDENCE!;
  const serial = process.env.MOBILEFLOW_WORKFLOW_SERIAL!;
  const report: { passed: boolean; checks: string[]; runtime?: string; error?: string; finished?: string } = { passed: false, checks: [] };
  let stageId = 0;
  const stage = async (action: string, extra = {}) => { await writeFile(join(directory, 'native-dialog-stage.json'), JSON.stringify({ id: ++stageId, action, ...extra })); };
  try {
    const extension = vscode.extensions.getExtension(extensionId);
    assert.ok(extension); await extension.activate(); report.runtime = extension.extensionPath;
    const manifest = extension.packageJSON;
    assert.equal(manifest.version, '0.2.0');
    for (const id of ['mobileflow.devices', 'mobileflow.emulators', 'mobileflow.workflows']) await vscode.commands.executeCommand(`${id}.focus`);
    report.checks.push('v0.2 activates and all three sidebar views focus in a real VS Code host');
    const device = { id: `android:${serial}`, serial, platform: 'android', state: 'online', type: 'emulator', name: 'MobileFlow test emulator' };
    await vscode.commands.executeCommand('mobileflow.selectDevice', device);
    await vscode.commands.executeCommand('mobileflow.startLogcat', device);
    for (const id of ['install-launch', 'restart-inspect', 'debug-snapshot']) {
      const definition = createBuiltin(id, 'com.mobileflow.hardwaretest', join(root, 'artifacts/hardware/mobileflow-hardware-fixture.apk'), '.MainActivity');
      await stage('confirm-workflow');
      const result = await vscode.commands.executeCommand<WorkflowResult>('mobileflow.runWorkflow', { id, name: definition.name, steps: definition.steps.map(step => step.type), definition });
      assert.ok(result, `${id} returned no result`); assert.equal(result.state, 'succeeded', JSON.stringify(result));
      assert.equal(result.serial, serial); assert.equal(result.steps.length, definition.steps.length);
      for (const step of result.steps) {
        assert.equal(step.state, 'succeeded');
        if (step.output?.artifact) {
          const data = await readFile(step.output.artifact); assert.ok(data.length > 0);
          if (step.type === 'screenshot') assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        }
      }
      report.checks.push(`${definition.name}: native confirmation, registered command, serial binding, step results and readable artifacts`);
    }
    await vscode.commands.executeCommand('mobileflow.stopLogcat');
    await stage('cancel-workflow');
    const snapshot = createBuiltin('debug-snapshot');
    const cancelled = await vscode.commands.executeCommand('mobileflow.runWorkflow', { ...snapshot, steps: snapshot.steps.map(step => step.type), definition: snapshot });
    assert.equal(cancelled, undefined);
    report.checks.push('Cancelling native confirmation produces no workflow result or device action');
    const saved = { ...snapshot, id: 'saved-snapshot', name: 'Saved test snapshot' };
    const json = join(directory, 'saved-workflow.json'); await writeFile(json, JSON.stringify(saved, null, 2));
    await stage('open-workflow', { path: json });
    const importing = vscode.commands.executeCommand('mobileflow.saveWorkflow');
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      try { if (JSON.parse(await readFile(join(directory, 'native-dialog-response.json'), 'utf8')).id === stageId) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    await stage('confirm-save'); await importing;
    await stage('choose-saved');
    const rerun = vscode.commands.executeCommand<WorkflowResult>('mobileflow.runWorkflow');
    const end = Date.now() + 30_000;
    while (Date.now() < end) {
      try { if (JSON.parse(await readFile(join(directory, 'native-dialog-response.json'), 'utf8')).id === stageId) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    await stage('confirm-workflow');
    const imported = await rerun; assert.equal(imported?.workflowId, saved.id); assert.equal(imported?.state, 'succeeded');
    report.checks.push('Native JSON import saves without executing; saved workflow appears in selection and subsequently runs');
    const persistence = { get: () => context.globalState.get('host-workflow-test'), set: (value: unknown) => context.globalState.update('host-workflow-test', value) };
    const store = new WorkflowStore(persistence); await store.save({ ...snapshot, id: `persist-${Date.now()}` });
    const restored = new WorkflowStore(persistence); assert.equal(restored.list().length, 1);
    const tree = new WorkflowTreeProvider(restored);
    try { assert.equal(tree.getChildren().length, 4); assert.equal(tree.getChildren(tree.getChildren()[0]).length, 2); }
    finally { tree.dispose(); }
    report.checks.push('Real VS Code globalState persistence restores saved definitions; native tree includes step previews');
    await vscode.commands.executeCommand('mobileflow.cancelWorkflow');
    report.passed = true;
  } catch (error) { report.error = error instanceof Error ? error.stack ?? error.message : String(error); throw error; }
  finally { report.finished = new Date().toISOString(); await writeFile(join(directory, 'host-results.json'), JSON.stringify(report, null, 2)); await stage('finished'); }
}
