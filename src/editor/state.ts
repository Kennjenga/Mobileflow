import type { WorkflowDefinition, WorkflowStep } from '../workflows/types';
import type { ReleasePipeline, ReleaseStep } from '../workflows/releaseTypes';

export type StepType = WorkflowStep['type'] | ReleaseStep['type'];
export interface DraftStep { type: StepType; apkPath?: string; packageId?: string; activity?: string; lines?: number; bump?: string; variant?: string }
/** Version 1: Android device workflow. Version 2: iOS plan. Version 3: release pipeline run on a project folder. */
export interface WorkflowDraft { version: 1 | 2 | 3; platform?: 'ios'; kind?: 'release'; id: string; name: string; steps: DraftStep[] }
export const releaseStepCatalog: { type: StepType; label: string; description: string }[] = [
  { type: 'bumpVersion', label: 'Bump version', description: 'Raise the versionCode, and optionally the patch, minor or major version, in the project’s version file. Must come before any build.' },
  { type: 'build', label: 'Build release', description: 'Build a release APK or an AAB for Google Play, signed with the project’s release key or the MobileFlow upload key.' },
  { type: 'verifySignature', label: 'Verify signatures', description: 'Fail the pipeline unless every output so far is signed with a release key.' }
];
/** Maximum steps per draft kind: release pipelines are shorter. */
export const stepLimit = (draft: Pick<WorkflowDraft, 'version'>): number => draft.version === 3 ? 10 : 20;
export const stepCatalog: { type: StepType; label: string; description: string }[] = [
  { type: 'install', label: 'Install APK', description: 'Install or replace a local Android package.' },
  { type: 'launch', label: 'Launch app', description: 'Open a package, optionally using an explicit activity.' },
  { type: 'stop', label: 'Stop app', description: 'Stop a package. Unsaved in-memory work may be lost.' },
  { type: 'metadata', label: 'Device details', description: 'Read the model and Android version.' },
  { type: 'screenshot', label: 'Screenshot', description: 'Save a PNG in local workflow storage.' },
  { type: 'logs', label: 'Recent logs', description: 'Read bounded logs without clearing them.' }
];
export const iosStepCatalog: typeof stepCatalog = [
  { type: 'deviceIdentity', label: 'Device identity', description: 'Plan capture of the discovered name, USB identifier and transport. This does not verify trust or read the iOS version. Execution is currently unavailable.' }
];
export function catalogFor(draft: Pick<WorkflowDraft, 'version'>): typeof stepCatalog {
  return draft.version === 3 ? releaseStepCatalog : draft.version === 2 ? iosStepCatalog : stepCatalog;
}
export function defaultStep(type: StepType): DraftStep {
  switch (type) {
    case 'install': return { type, apkPath: '' };
    case 'launch': return { type, packageId: '' };
    case 'stop': return { type, packageId: '' };
    case 'logs': return { type, lines: 200 };
    case 'bumpVersion': return { type, bump: 'build' };
    case 'build': return { type, variant: 'release-aab' };
    default: return { type };
  }
}
export function cloneDraft(draft: WorkflowDraft | WorkflowDefinition | ReleasePipeline): WorkflowDraft {
  return { version: draft.version, ...(draft.version === 2 ? { platform: 'ios' as const } : draft.version === 3 ? { kind: 'release' as const } : {}),
    id: draft.id, name: draft.name, steps: (draft.steps as DraftStep[]).map(step => ({ ...step })) };
}
export function addStep(draft: WorkflowDraft, type: StepType): WorkflowDraft {
  if (draft.steps.length >= stepLimit(draft)) throw new Error(`A ${draft.version === 3 ? 'release pipeline' : 'workflow'} can contain at most ${stepLimit(draft)} steps.`);
  if (!catalogFor(draft).some(item => item.type === type)) throw new Error('Choose a step supported by this workflow platform.');
  return { ...cloneDraft(draft), steps: [...draft.steps.map(step => ({ ...step })), defaultStep(type)] };
}
export function removeStep(draft: WorkflowDraft, index: number): WorkflowDraft {
  if (!Number.isInteger(index) || index < 0 || index >= draft.steps.length) throw new Error('Choose an existing step.');
  return { ...cloneDraft(draft), steps: draft.steps.filter((_, i) => i !== index).map(step => ({ ...step })) };
}
export function moveStep(draft: WorkflowDraft, from: number, to: number): WorkflowDraft {
  if (![from, to].every(index => Number.isInteger(index) && index >= 0 && index < draft.steps.length)) throw new Error('Choose an existing step position.');
  const result = cloneDraft(draft); const [step] = result.steps.splice(from, 1); result.steps.splice(to, 0, step); return result;
}

/** Incomplete drafts are allowed, but executable content and unbounded input are not. */
export function parseDraft(input: unknown): WorkflowDraft {
  const value = record(input);
  only(value, value.version === 2 ? ['version', 'platform', 'id', 'name', 'steps'] : value.version === 3 ? ['version', 'kind', 'id', 'name', 'steps'] : ['version', 'id', 'name', 'steps']);
  if ((value.version !== 1 && value.version !== 2 && value.version !== 3) || (value.version === 2 && value.platform !== 'ios') || (value.version === 3 && value.kind !== 'release') || typeof value.id !== 'string' || value.id.length > 64 || typeof value.name !== 'string' || value.name.length > 100) throw new Error('Use version 1 for Android, version 2 with platform ios or version 3 with kind release, an id of at most 64 characters and a name of at most 100 characters.');
  const version = value.version as 1 | 2 | 3;
  if (!Array.isArray(value.steps) || value.steps.length > stepLimit({ version })) throw new Error(`Use at most ${stepLimit({ version })} approved steps.`);
  const steps = value.steps.map(raw => {
    const step = record(raw); const type = step.type as StepType;
    if (!catalogFor({ version }).some(item => item.type === type)) throw new Error('Choose an approved step for this platform. Scripts, shell commands and data clearing are unavailable.');
    const fields = type === 'install' ? ['apkPath'] : type === 'launch' ? ['packageId', 'activity'] : type === 'stop' ? ['packageId'] : type === 'logs' ? ['lines'] : type === 'bumpVersion' ? ['bump'] : type === 'build' ? ['variant'] : [];
    only(step, ['type', ...fields]);
    const result: DraftStep = { type };
    for (const field of fields) {
      const item = step[field]; if (item === undefined) continue;
      if (field === 'lines') { if (typeof item !== 'number' || !Number.isFinite(item)) throw new Error('Log lines must be a finite number.'); result.lines = item; }
      else { if (typeof item !== 'string' || item.length > (field === 'apkPath' ? 32768 : 255)) throw new Error(`Invalid ${field} value.`); (result as unknown as Record<string, unknown>)[field] = item; }
    }
    return result;
  });
  return { version, ...(version === 2 ? { platform: 'ios' as const } : version === 3 ? { kind: 'release' as const } : {}), id: value.id, name: value.name, steps };
}
export function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw new Error('Expected a plain object.');
  return input as Record<string, unknown>;
}
export function only(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error('Unknown field in editor request.');
}
