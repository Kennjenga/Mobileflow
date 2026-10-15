import { readApkIdentity, resolveWorkflowApks } from '../platforms/android/apkIdentity';
import { ProcessRunner } from '../utils/processRunner';
import { requireAndroidCapability } from '../core/DeviceCapabilities';
import * as vscode from 'vscode';
import { DeviceManager } from '../core/DeviceManager';
import { Device } from '../core/Device';
import { WorkflowEngine } from './WorkflowEngine';
import { validateWorkflow } from './validation';
import { StepResult, WorkflowResult } from './types';
import { userError } from '../utils/userError';
import { checkCancelled } from '../utils/processRunner';
import { requireExecutableWorkflow } from './compatibility';

export interface RunObserver { signal?: AbortSignal; started?(device: Device): void; step?(step: StepResult): void }
export class WorkflowRunService {
  private preparing = false;
  private disposed = false;
  private readonly running = new Set<AbortController>();
  constructor(private readonly manager: DeviceManager, private readonly engine: WorkflowEngine, private readonly output: vscode.OutputChannel) {}
  async run(input: unknown, observer: RunObserver = {}): Promise<WorkflowResult | undefined> {
    if (this.disposed) throw new Error('MobileFlow workflow execution has stopped.');
    if (this.preparing) throw new Error('Finish or cancel the current workflow confirmation first.');
    this.preparing = true; let ownsPreparation = true;
    try {
      let definition = validateWorkflow(input); requireExecutableWorkflow(definition); checkCancelled(observer.signal);
      if (definition.version === 1 && definition.steps.some(s => (s.type === 'launch' || s.type === 'stop') && !s.packageId)) {
        if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before inspecting an APK.');
        const runner = new ProcessRunner();
        try { definition = await resolveWorkflowApks(definition, file => readApkIdentity(file, vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath'), runner)); }
        finally { runner.dispose(); }
        checkCancelled(observer.signal);
      }
      await this.manager.refresh('android'); checkCancelled(observer.signal);
      let device = this.manager.activeDevice;
      if (!device) {
        const online = this.manager.devices.filter(value => value.state === 'online' && value.platform === 'android');
        if (!online.length) throw new Error(this.manager.devices.some(value => value.platform === 'android' && value.state === 'unauthorized') ? 'Device unauthorized. Unlock it and accept USB debugging, then retry.' : 'No online Android device. Connect one or launch an emulator.');
        const choice = await vscode.window.showQuickPick(online.map(device => ({ label: device.name, description: device.serial, device })), { placeHolder: 'Select the fixed target for this run' });
        checkCancelled(observer.signal); if (!choice) return; device = await this.manager.select(choice.device.id);
      }
      requireAndroidCapability(device, 'workflows');
      const bound = { ...device };
      const detail = definition.steps.map((step, index) => `${index + 1}. ${step.type}${'packageId' in step ? ` ${step.packageId}${step.type === 'launch' && step.activity ? `/${step.activity}` : ''}` : 'apkPath' in step ? ` ${step.apkPath}` : step.type === 'logs' ? ` (up to ${step.lines} entries)` : ''}`).join('\n') + '\n\nArtifacts are saved locally in MobileFlow storage. Screenshots and logs may contain private information. Cancellation stops remaining steps but cannot undo completed device changes.' + (definition.steps.some(step => step.type === 'stop') ? '\nStopping an app can lose unsaved in-memory work.' : '');
      const confirmation = await vscode.window.showWarningMessage(`Run ${definition.name} on ${bound.name} (${bound.serial})?`, { modal: true, detail }, 'Run Workflow');
      checkCancelled(observer.signal); if (confirmation !== 'Run Workflow' || this.disposed) return;
      this.preparing = false; ownsPreparation = false; observer.started?.(bound);
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `${definition.name} • ${bound.serial}`, cancellable: true }, async (progress, token) => {
        const controller = new AbortController(); const abort = () => controller.abort();
        this.running.add(controller);
        const listener = token.onCancellationRequested(abort); observer.signal?.addEventListener('abort', abort, { once: true });
        if (token.isCancellationRequested || observer.signal?.aborted) controller.abort();
        try {
          return await this.engine.run(definition, bound, controller.signal, step => {
            progress.report({ message: `${step.index + 1}/${definition.steps.length} ${step.type}: ${step.state}`, increment: step.state === 'succeeded' ? 100 / definition.steps.length : 0 });
            this.output.appendLine(`${bound.serial}: step ${step.index + 1} ${step.type}: ${step.state}${step.output?.artifact ? ` → ${step.output.artifact}` : ''}${step.error ? `: ${step.error}` : ''}`); observer.step?.(step);
          });
        } finally { this.running.delete(controller); listener.dispose(); observer.signal?.removeEventListener('abort', abort); }
      });
      if (this.disposed) return result;
      this.output.appendLine(JSON.stringify(result, null, 2)); this.output.show(true);
      const message = `${definition.name}: ${result.state} on ${result.serial}. ${result.steps.filter(step => step.state === 'succeeded').length}/${definition.steps.length} steps completed.${result.error ? ` ${userError(new Error(result.error))}` : ''}`;
      if (result.state === 'failed') void vscode.window.showErrorMessage(message); else void vscode.window.showInformationMessage(message);
      return result;
    } finally { if (ownsPreparation) this.preparing = false; }
  }
  dispose(): void { this.disposed = true; for (const controller of this.running) controller.abort(); }
}
