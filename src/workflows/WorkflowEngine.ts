import { randomUUID } from 'node:crypto';
import { Device } from '../core/Device';
import { DeviceManager } from '../core/DeviceManager';
import { cancellableWait, checkCancelled } from '../utils/processRunner';
import { DeviceOperationCoordinator } from './DeviceOperationCoordinator';
import { StepResult, WorkflowActions, WorkflowResult } from './types';
import { validateWorkflow } from './validation';
import { requireExecutableWorkflow } from './compatibility';

export class WorkflowEngine {
  private readonly active = new Map<string, AbortController>();
  private disposed = false;
  constructor(private readonly manager: DeviceManager, private readonly actions: WorkflowActions,
    private readonly coordinator = new DeviceOperationCoordinator()) {}
  get activeCount(): number { return this.active.size; }
  cancel(serial?: string): void {
    for (const [target, controller] of this.active) if (!serial || serial === target) controller.abort();
  }
  dispose(): void { this.disposed = true; this.cancel(); }
  async run(input: unknown, target: Device, signal?: AbortSignal, progress: (step: StepResult) => void = () => {}): Promise<WorkflowResult> {
    if (this.disposed) throw new Error('MobileFlow workflows have stopped.');
    const definition = validateWorkflow(input); // Copies approved fields so edits cannot affect an active run.
    requireExecutableWorkflow(definition);
    const device = { ...target };
    if (device.platform !== 'android' || device.state !== 'online') throw new Error('Choose an online Android device.');
    const release = this.coordinator.acquire(device);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    this.active.set(device.serial, controller);
    let disconnected: string | undefined;
    const subscription = this.manager.onChange(() => {
      const current = this.manager.devices.find(item => item.id === device.id && item.serial === device.serial);
      if (!current || current.state !== 'online') {
        disconnected = `Device ${device.serial} disconnected or became ${current?.state ?? 'unavailable'}. Reconnect, select it and start a new run.`;
        controller.abort();
      }
    });
    const result: WorkflowResult = { runId: randomUUID(), workflowId: definition.id, serial: device.serial, state: 'running', steps: [] };
    const verify = async () => {
      checkCancelled(controller.signal);
      await cancellableWait(this.manager.refresh(device.platform), controller.signal);
      checkCancelled(controller.signal);
      if (!this.manager.devices.some(item => item.id === device.id && item.serial === device.serial && item.state === 'online')) throw new Error(`Device ${device.serial} is unavailable.`);
    };
    try {
      await verify();
      await this.actions.preflight(definition, device, controller.signal);
      for (const [index, step] of definition.steps.entries()) {
        const item: StepResult = { index, type: step.type, state: 'running' };
        result.steps.push(item);
        try {
          await verify();
          progress({ ...item });
          item.output = await this.actions.execute(step, device, result.runId, index, controller.signal);
          checkCancelled(controller.signal);
          item.state = 'succeeded';
          progress({ ...item });
        } catch (error) {
          // ADB can fail before the five-second monitor observes a removed cable.
          // Confirm availability so the summary offers reconnect guidance rather
          // than an opaque process exit. Cancellation never waits for discovery.
          if (!controller.signal.aborted) await cancellableWait(this.manager.refresh(device.platform), controller.signal).catch(() => {});
          item.state = controller.signal.aborted && !disconnected ? 'cancelled' : 'failed';
          item.error = disconnected ?? (error instanceof Error ? error.message : String(error));
          progress({ ...item });
          throw error;
        }
      }
      result.state = 'succeeded';
    } catch (error) {
      result.state = controller.signal.aborted && !disconnected ? 'cancelled' : 'failed';
      result.error = disconnected ?? (error instanceof Error ? error.message : String(error));
    } finally {
      subscription.dispose();
      signal?.removeEventListener('abort', abort);
      this.active.delete(device.serial);
      release();
    }
    return result;
  }
}
