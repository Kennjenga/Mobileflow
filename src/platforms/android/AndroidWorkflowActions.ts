import { access, mkdir, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { Device } from '../../core/Device';
import { checkCancelled } from '../../utils/processRunner';
import { StepOutput, WorkflowActions, WorkflowDefinition, WorkflowStep } from '../../workflows/types';
import { AdbClient } from './AdbClient';

export class AndroidWorkflowActions implements WorkflowActions {
  constructor(private readonly adb: AdbClient, private readonly artifactRoot: string) {}
  async preflight(definition: WorkflowDefinition, device: Device, signal: AbortSignal): Promise<void> {
    checkCancelled(signal);
    if (device.platform !== 'android' || definition.version !== 1) throw new Error('Workflows currently support Android only.');
    let priorInstall = false;
    for (const step of definition.steps) {
      if (step.type === 'install') {
        const file = await stat(step.apkPath).catch(() => { throw new Error(`Cannot read APK file ${step.apkPath}. Choose an existing local APK you can access.`); });
        if (!file.isFile()) throw new Error('APK path must refer to a local file.');
        priorInstall = true;
      }
      if ((step.type === 'launch' || step.type === 'stop') && !step.packageId) throw new Error('Resolve the app identity from the APK before running this workflow.');
      if ((step.type === 'launch' || step.type === 'stop') && !priorInstall) await this.adb.checkPackage(device.serial, step.packageId, signal);
      checkCancelled(signal);
    }
    // Detect permissions/storage errors before applying Android changes.
    await mkdir(this.artifactRoot, { recursive: true });
    await access(this.artifactRoot, constants.W_OK);
    checkCancelled(signal);
  }
  async execute(step: WorkflowStep, device: Device, runId: string, index: number, signal: AbortSignal): Promise<StepOutput> {
    checkCancelled(signal);
    if (device.platform !== 'android' || step.type === 'deviceIdentity') throw new Error('This workflow step requires Android.');
    const serial = device.serial;
    switch (step.type) {
      case 'install': return { message: await this.adb.install(serial, step.apkPath, signal) };
      case 'launch': return { message: await this.adb.launch(serial, step.packageId, signal, step.activity) };
      case 'stop': await this.adb.stopApp(serial, step.packageId, signal); return { message: `Stopped ${step.packageId}.` };
      case 'metadata': {
        const data = await this.adb.metadata(serial, signal);
        return { message: 'Device metadata captured.', data, artifact: await this.save(runId, index, 'metadata.json', JSON.stringify(data, null, 2), signal) };
      }
      case 'screenshot': {
        const data = await this.adb.screenshot(serial, signal);
        return { message: 'Screenshot captured.', artifact: await this.save(runId, index, 'screen.png', data, signal) };
      }
      case 'logs': {
        const text = await this.adb.boundedLogs(serial, step.lines, signal);
        return { message: `Captured up to ${step.lines} recent log entries (4 MiB limit).`, artifact: await this.save(runId, index, 'logs.txt', text, signal) };
      }
    }
  }
  private async save(runId: string, index: number, name: string, data: Buffer | string, signal: AbortSignal): Promise<string> {
    checkCancelled(signal);
    if (!/^[a-f0-9-]{36}$/.test(runId) || !Number.isInteger(index) || index < 0) throw new Error('Invalid workflow artifact identity.');
    const directory = join(this.artifactRoot, runId);
    await mkdir(directory, { recursive: true });
    checkCancelled(signal);
    const path = join(directory, `${index + 1}-${name}`);
    await writeFile(path, data, { flag: 'wx', signal });
    return path;
  }
}
