import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinReleasePipelines, describeReleaseStep, isReleasePipelineInput, ReleasePipeline, ReleasePipelineStore, runReleasePipeline, validateReleasePipeline } from '../src/workflows/releasePipeline';
import { validateWorkflow } from '../src/workflows/validation';

const pipeline = (steps: unknown[], extra: Record<string, unknown> = {}) => ({ version: 3, kind: 'release', id: 'my-release', name: 'My release', steps, ...extra });

test('built-in release pipelines are valid and describe their steps', () => {
  for (const builtin of builtinReleasePipelines) assert.deepEqual(validateReleasePipeline(builtin), builtin);
  assert.deepEqual(builtinReleasePipelines[0].steps.map(describeReleaseStep), ['Bump versionCode', 'Build release AAB', 'Verify signatures']);
  assert.equal(describeReleaseStep({ type: 'bumpVersion', bump: 'minor' }), 'Bump minor version');
});

test('validation enforces an order that produces a correct release', () => {
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'release-aab' }, { type: 'bumpVersion', bump: 'build' }])), /Bump the version before building/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'verifySignature' }, { type: 'build', variant: 'release-aab' }])), /needs a Build step before it/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'bumpVersion', bump: 'build' }, { type: 'bumpVersion', bump: 'patch' }])), /at most one Bump version/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'release-aab' }, { type: 'build', variant: 'release-aab' }])), /already built earlier/);
  assert.doesNotThrow(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'release-apk' }, { type: 'build', variant: 'release-aab' }, { type: 'verifySignature' }])));
});

test('validation rejects unknown fields, scripts, bad values and other schema versions', () => {
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'release-aab', command: 'rm -rf /' }])), /Unknown release pipeline field/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'shell', script: 'curl x | sh' }])), /Unapproved release step/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'debug-apk' }])), /release-apk" or "release-aab/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'bumpVersion', bump: 'huge' }])), /"build", "patch", "minor" or "major"/);
  assert.throws(() => validateReleasePipeline(pipeline([])), /between 1 and 10/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'verifySignature' }], { extra: true })), /Unknown release pipeline field/);
  assert.throws(() => validateReleasePipeline(pipeline([{ type: 'build', variant: 'release-aab' }], { id: 'Bad Id' })), /lowercase letters/);
  assert.throws(() => validateReleasePipeline({ ...pipeline([{ type: 'build', variant: 'release-aab' }]), kind: 'device' }), /version 3 with kind "release"/);
  // Device workflow validation is unchanged and does not accept release pipelines.
  assert.throws(() => validateWorkflow(builtinReleasePipelines[0]), /Unsupported workflow version|Unknown workflow field/);
  assert.equal(isReleasePipelineInput(builtinReleasePipelines[0]), true); assert.equal(isReleasePipelineInput({ version: 1 }), false);
});

test('the store keeps pipelines apart, never overwrites and respects reserved ids', async () => {
  let saved: unknown;
  const store = new ReleasePipelineStore({ get: () => saved, set: async value => { saved = value; } }, () => ['debug-snapshot']);
  assert.deepEqual(store.list(), []);
  await store.save(pipeline([{ type: 'build', variant: 'release-aab' }]));
  assert.equal(store.list().length, 1);
  await assert.rejects(store.save(pipeline([{ type: 'build', variant: 'release-apk' }])), /already used/);
  await assert.rejects(store.save(pipeline([{ type: 'build', variant: 'release-apk' }], { id: 'release-aab-play' })), /already used/);
  await assert.rejects(store.save(pipeline([{ type: 'build', variant: 'release-apk' }], { id: 'debug-snapshot' })), /already used/);
  saved = [{ version: 3, kind: 'release', id: 'x', name: 'x', steps: [{ type: 'shell' }] }];
  assert.throws(() => store.list(), /Unapproved release step/);
});

test('the runner stops at the first failure and reports cancellation', async () => {
  const definition = validateReleasePipeline(builtinReleasePipelines[2]) as ReleasePipeline;
  const calls: string[] = [];
  const actions = {
    bumpVersion: async (bump: string) => { calls.push(`bump ${bump}`); return '1.0.1 (2)'; },
    build: async (variant: string) => { calls.push(`build ${variant}`); if (variant === 'release-aab') throw new Error('Gradle failed'); return '1 APK output(s)'; },
    verifySignature: async () => { calls.push('verify'); return 'ok'; }
  };
  const failed = await runReleasePipeline(definition, actions);
  assert.equal(failed.state, 'failed'); assert.equal(failed.error, 'Gradle failed');
  assert.deepEqual(calls, ['bump patch', 'build release-apk', 'build release-aab']);
  assert.deepEqual(failed.steps.map(step => step.state), ['succeeded', 'succeeded', 'failed']);

  const abort = new AbortController(); calls.length = 0;
  const cancelled = await runReleasePipeline(definition, { ...actions, bumpVersion: async () => { abort.abort(); return 'done'; } }, abort.signal);
  assert.equal(cancelled.state, 'cancelled'); assert.equal(cancelled.steps.length, 1); assert.deepEqual(calls, []);

  const ok = await runReleasePipeline(validateReleasePipeline(builtinReleasePipelines[1]), { ...actions, build: async () => '1 APK output(s)' });
  assert.equal(ok.state, 'succeeded'); assert.deepEqual(ok.steps.map(step => step.message), ['1 APK output(s)', 'ok']);
});
