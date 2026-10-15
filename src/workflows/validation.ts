import { isAbsolute } from 'node:path';
import { validActivityClass, validPackageId } from '../platforms/android/AdbClient';
import { AndroidWorkflowStep, WorkflowDefinition } from './types';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('Expected a plain workflow object.');
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unknown workflow field. Shell commands, scripts and data clearing are not allowed.');
}
export function validateWorkflow(input: unknown): WorkflowDefinition {
  const value = object(input);
  keys(value, value.version === 2 ? ['version', 'platform', 'id', 'name', 'steps'] : ['version', 'id', 'name', 'steps']);
  if (value.version !== 1 && value.version !== 2) throw new Error('Unsupported workflow version. Use version 1 for Android or version 2 for iOS.');
  if (value.version === 2 && value.platform !== 'ios') throw new Error('Version 2 workflows require platform ios. Android workflows remain version 1.');
  if (typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.id)) throw new Error('Workflow id must use 1–64 lowercase letters, numbers or hyphens, starting with a letter.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100 || /[\x00-\x1f]/.test(value.name)) throw new Error('Workflow name must contain 1–100 printable characters.');
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 20) throw new Error('Use between 1 and 20 workflow steps.');
  if (value.version === 2) {
    const steps = value.steps.map(raw => {
      const step = object(raw); keys(step, ['type']);
      if (step.type !== 'deviceIdentity') throw new Error('iOS planning supports only Device identity. Installation, launch, signing, screenshots, logs and termination are unavailable.');
      return { type: 'deviceIdentity' as const };
    });
    return { version: 2, platform: 'ios', id: value.id, name: value.name.trim(), steps };
  }
  let priorInstall = false;
  const steps: AndroidWorkflowStep[] = value.steps.map(raw => {
    const step = object(raw);
    switch (step.type) {
      case 'install':
        keys(step, ['type', 'apkPath']);
        if (typeof step.apkPath !== 'string' || !isAbsolute(step.apkPath) || !/\.apk$/i.test(step.apkPath) || /[\x00-\x1f]/.test(step.apkPath)) throw new Error('Install requires an absolute local .apk path.');
        priorInstall = true;
        return { type: 'install', apkPath: step.apkPath };
      case 'launch': case 'stop':
        keys(step, step.type === 'launch' ? ['type', 'packageId', 'activity'] : ['type', 'packageId']);
        if (typeof step.packageId !== 'string' || step.packageId.length > 255 || !(validPackageId(step.packageId) || (step.packageId === '' && priorInstall))) throw new Error('Enter a valid Android package identifier such as com.example.app.');
        if (step.type === 'launch' && step.activity !== undefined) {
          if (typeof step.activity !== 'string' || !validActivityClass(step.activity)) throw new Error('Activity must be a class name such as .MainActivity or com.example.app.MainActivity.');
          return { type: 'launch', packageId: step.packageId, activity: step.activity };
        }
        return { type: step.type, packageId: step.packageId };
      case 'screenshot': case 'metadata':
        keys(step, ['type']); return { type: step.type };
      case 'logs':
        keys(step, ['type', 'lines']);
        if (!Number.isInteger(step.lines) || (step.lines as number) < 1 || (step.lines as number) > 1000) throw new Error('Log capture requires 1–1000 lines.');
        return { type: 'logs', lines: step.lines as number };
      default: throw new Error('Unapproved workflow step. Only install, launch, stop, screenshot, metadata and logs are allowed. Data clearing is excluded.');
    }
  });
  return { version: 1, id: value.id, name: value.name.trim(), steps };
}
