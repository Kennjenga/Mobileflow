import { createHash } from 'node:crypto';
import { BumpKind } from '../build/versionBump';
import { checkCancelled } from '../utils/processRunner';

import type { ReleasePipeline, ReleaseStep } from './releaseTypes';
export type { ReleasePipeline, ReleaseStep } from './releaseTypes';

/**
 * Release pipelines act on a project folder, not a device, so they use their own schema (version 3)
 * and storage. Device workflows (version 1 Android, version 2 iOS plans) are unaffected.
 */

const BUMPS: BumpKind[] = ['build', 'patch', 'minor', 'major'];
export const RELEASE_STEP_LABELS: Record<ReleaseStep['type'], string> = { bumpVersion: 'Bump version', build: 'Build', verifySignature: 'Verify signature' };
export function describeReleaseStep(step: ReleaseStep): string {
  if (step.type === 'bumpVersion') return step.bump === 'build' ? 'Bump versionCode' : `Bump ${step.bump} version`;
  if (step.type === 'build') return step.variant === 'release-aab' ? 'Build release AAB' : 'Build release APK';
  return 'Verify signatures';
}

function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('Expected a plain release pipeline object.');
  return value as Record<string, unknown>;
}
function only(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unknown release pipeline field. Only approved release steps are allowed; scripts and shell commands are not.');
}
export function isReleasePipelineInput(input: unknown): boolean {
  return !!input && typeof input === 'object' && (input as Record<string, unknown>).version === 3;
}

/** Strict validation: approved steps only, in an order that produces a correct release. */
export function validateReleasePipeline(input: unknown): ReleasePipeline {
  const value = plain(input);
  only(value, ['version', 'kind', 'id', 'name', 'steps']);
  if (value.version !== 3 || value.kind !== 'release') throw new Error('Release pipelines use version 3 with kind "release".');
  if (typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.id)) throw new Error('Pipeline id must use 1–64 lowercase letters, numbers or hyphens, starting with a letter.');
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100 || /[\x00-\x1f]/.test(value.name)) throw new Error('Pipeline name must contain 1–100 printable characters.');
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > 10) throw new Error('Use between 1 and 10 release steps.');
  let built = false, bumped = false; const variants = new Set<string>();
  const steps = value.steps.map((raw): ReleaseStep => {
    const step = plain(raw);
    switch (step.type) {
      case 'bumpVersion':
        only(step, ['type', 'bump']);
        if (!BUMPS.includes(step.bump as BumpKind)) throw new Error('Bump version needs "build", "patch", "minor" or "major".');
        if (bumped) throw new Error('Use at most one Bump version step.');
        if (built) throw new Error('Bump the version before building, so the outputs carry the new version.');
        bumped = true; return { type: 'bumpVersion', bump: step.bump as BumpKind };
      case 'build':
        only(step, ['type', 'variant']);
        if (step.variant !== 'release-apk' && step.variant !== 'release-aab') throw new Error('Build needs "release-apk" or "release-aab".');
        if (variants.has(step.variant)) throw new Error(`The ${step.variant} output is already built earlier in this pipeline.`);
        variants.add(step.variant); built = true; return { type: 'build', variant: step.variant };
      case 'verifySignature':
        only(step, ['type']);
        if (!built) throw new Error('Verify signature needs a Build step before it.');
        return { type: 'verifySignature' };
      default: throw new Error('Unapproved release step. Use bumpVersion, build or verifySignature.');
    }
  });
  return { version: 3, kind: 'release', id: value.id, name: value.name.trim(), steps };
}

export const builtinReleasePipelines: ReleasePipeline[] = [
  { version: 3, kind: 'release', id: 'release-aab-play', name: 'Release AAB for Google Play', steps: [{ type: 'bumpVersion', bump: 'build' }, { type: 'build', variant: 'release-aab' }, { type: 'verifySignature' }] },
  { version: 3, kind: 'release', id: 'release-apk', name: 'Release APK', steps: [{ type: 'build', variant: 'release-apk' }, { type: 'verifySignature' }] },
  { version: 3, kind: 'release', id: 'release-patch-both', name: 'Patch release (APK + AAB)', steps: [{ type: 'bumpVersion', bump: 'patch' }, { type: 'build', variant: 'release-apk' }, { type: 'build', variant: 'release-aab' }, { type: 'verifySignature' }] }
];

export interface PipelinePersistence { get(): unknown; set(value: ReleasePipeline[]): PromiseLike<void> }
/** Saved release pipelines, kept apart from device workflows. Saving never overwrites an existing id. */
export class ReleasePipelineStore {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly persistence: PipelinePersistence, private readonly reservedIds: () => string[] = () => []) {}
  list(): ReleasePipeline[] {
    const saved = this.persistence.get(); if (saved === undefined) return [];
    if (!Array.isArray(saved) || saved.length > 50) throw new Error('Saved release pipelines are invalid. Restore a valid store before saving more.');
    return saved.map(validateReleasePipeline);
  }
  save(input: unknown): Promise<void> {
    const pipeline = validateReleasePipeline(input);
    const operation = this.pending.then(async () => {
      const items = this.list();
      if ([...builtinReleasePipelines.map(item => item.id), ...this.reservedIds(), ...items.map(item => item.id)].includes(pipeline.id)) throw new Error('This id is already used by a workflow or pipeline. Choose a new id; nothing is overwritten.');
      if (items.length >= 50) throw new Error('Up to 50 saved release pipelines are supported.');
      await this.persistence.set([...items, pipeline]);
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
  /** Replaces a saved pipeline only if it still matches the version the editor opened. */
  update(id: string, input: unknown, expectedFingerprint: string): Promise<void> {
    const pipeline = validateReleasePipeline(input);
    if (pipeline.id !== id || builtinReleasePipelines.some(item => item.id === id)) throw new Error('Saved pipeline ids are fixed. Duplicate the pipeline to use a new id.');
    const operation = this.pending.then(async () => {
      const items = this.list(), index = items.findIndex(item => item.id === id);
      if (index < 0) throw new Error('The saved pipeline is unavailable. Reopen it or save a duplicate.');
      if (pipelineFingerprint(items[index]) !== expectedFingerprint) throw new Error('This pipeline changed since it was opened. Reopen it or save a duplicate to keep your edits.');
      items[index] = pipeline; await this.persistence.set(items);
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
  async duplicate(input: unknown, newId: string): Promise<ReleasePipeline> {
    const original = validateReleasePipeline(input);
    const copy = { ...original, id: newId, name: `${original.name.slice(0, 95)} copy` };
    await this.save(copy); return copy;
  }
}
export function pipelineFingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(validateReleasePipeline(input))).digest('hex');
}

export interface ReleaseStepResult { index: number; step: ReleaseStep; state: 'running' | 'succeeded' | 'failed' | 'cancelled'; message?: string }
export interface ReleaseActions {
  bumpVersion(bump: BumpKind): Promise<string>;
  build(variant: 'release-apk' | 'release-aab'): Promise<string>;
  verifySignature(): Promise<string>;
}
/** Runs steps in order and stops at the first failure or cancellation. */
export async function runReleasePipeline(pipeline: ReleasePipeline, actions: ReleaseActions, signal?: AbortSignal, progress: (result: ReleaseStepResult) => void = () => {}): Promise<{ state: 'succeeded' | 'failed' | 'cancelled'; steps: ReleaseStepResult[]; error?: string }> {
  const steps: ReleaseStepResult[] = [];
  for (const [index, step] of pipeline.steps.entries()) {
    const result: ReleaseStepResult = { index, step, state: 'running' };
    steps.push(result); progress({ ...result });
    try {
      checkCancelled(signal);
      result.message = step.type === 'bumpVersion' ? await actions.bumpVersion(step.bump) : step.type === 'build' ? await actions.build(step.variant) : await actions.verifySignature();
      checkCancelled(signal);
      result.state = 'succeeded'; progress({ ...result });
    } catch (error) {
      result.state = signal?.aborted ? 'cancelled' : 'failed';
      result.message = error instanceof Error ? error.message : String(error);
      progress({ ...result });
      return { state: result.state, steps, error: result.message };
    }
  }
  return { state: 'succeeded', steps };
}
