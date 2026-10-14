import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateWorkflow } from '../src/workflows/validation';
import { WorkflowStore, workflowFingerprint } from '../src/workflows/WorkflowStore';
import type { IosWorkflowDefinition, AndroidWorkflowDefinition } from '../src/workflows/types';
import { addStep, cloneDraft, moveStep, parseDraft, removeStep } from '../src/editor/state';
import { parseEditorRequest, EditorEvent } from '../src/editor/protocol';
import { validationIssues } from '../src/editor/validationIssues';
import { WorkflowEditorController, EditorPorts } from '../src/editor/WorkflowEditorController';
import { decodeWorkflow, encodeWorkflow, readWorkflow, writeWorkflow } from '../src/editor/workflowTransfer';
import { DraftStorage } from '../src/editor/DraftStorage';
import { WorkflowEngine } from '../src/workflows/WorkflowEngine';
import { DeviceManager } from '../src/core/DeviceManager';
import { AndroidWorkflowActions } from '../src/platforms/android/AndroidWorkflowActions';

const ios: IosWorkflowDefinition = { version: 2, platform: 'ios', id: 'ios-plan', name: 'Identity plan', steps: [{ type: 'deviceIdentity' }] };
const android: AndroidWorkflowDefinition = { version: 1, id: 'android-plan', name: 'Android plan', steps: [{ type: 'metadata' }] };
function fixture() {
  let v1: unknown; let v2: unknown; const writes: number[] = [];
  const store = new WorkflowStore({ get: () => v1, set: async value => { writes.push(1); v1 = value; } }, { get: () => v2, set: async value => { writes.push(2); v2 = value; } });
  const events: EditorEvent[] = []; let runCalls = 0;
  const ports: EditorPorts = { send: event => events.push(event), chooseApk: async () => undefined, importWorkflow: async () => ios, exportWorkflow: async () => {}, confirmDiscard: async () => true, confirmUpdate: async () => true, changed() {} };
  const controller = new WorkflowEditorController(store, { run: async () => { runCalls++; return undefined; } }, ports);
  let n = 0; const send = (type: string, extra = {}) => controller.handle({ version: 1, requestId: `ios-${++n}`, type, ...extra });
  return { store, controller, ports, events, writes, send, runCalls: () => runCalls, v1: () => v1, v2: () => v2, corrupt: (a: unknown, b: unknown) => { v1 = a; v2 = b; } };
}

test('iOS schema is explicit and preserves the exact Android v1 shape', () => {
  assert.deepEqual(validateWorkflow(ios), ios); assert.deepEqual(validateWorkflow(android), android);
  for (const bad of [{ ...ios, platform: 'android' }, { ...ios, platform: undefined }, { ...android, platform: 'android' }, { ...android, steps: ios.steps }, { ...ios, steps: android.steps }, { ...ios, steps: [] }, { ...ios, steps: Array(21).fill({ type: 'deviceIdentity' }) }]) assert.throws(() => validateWorkflow(bad));
});
test('iOS validation rejects unqualified operations, credentials, scripts and forged objects', () => {
  for (const type of ['install', 'launch', 'stop', 'logs', 'screenshot', 'shell', 'javascript', 'sign', 'uninstall']) assert.throws(() => validateWorkflow({ ...ios, steps: [{ type }] }));
  for (const bad of [{ ...ios, token: 'secret' }, { ...ios, steps: [{ type: 'deviceIdentity', command: 'reboot' }] }, JSON.parse('{"version":2,"platform":"ios","id":"ios-plan","name":"Plan","steps":[{"type":"deviceIdentity","__proto__":{}}]}'), Object.create(ios)]) assert.throws(() => validateWorkflow(bad));
  assert.throws(() => validateWorkflow({ ...ios, name: 'Plan\u0000secret' }));
});
test('platform-aware draft operations cannot mix steps and preserve platform through editing', () => {
  const incomplete = parseDraft({ ...ios, name: '', steps: [] }); assert.deepEqual(validationIssues(incomplete).map(item => item.field), ['name', 'steps']);
  const added = addStep(ios, 'deviceIdentity'); assert.equal(ios.steps.length, 1); assert.equal(cloneDraft(added).platform, 'ios');
  assert.equal(removeStep(moveStep(added, 1, 0), 1).version, 2); assert.throws(() => addStep(ios, 'install')); assert.throws(() => addStep(android, 'deviceIdentity'));
  assert.throws(() => parseDraft({ ...ios, steps: [{ type: 'deviceIdentity', apkPath: 'C:\\secret.apk' }] }));
});
test('editor protocol permits iOS planning without permitting runtime or executable payloads', () => {
  assert.equal(parseEditorRequest({ version: 1, requestId: 'a', type: 'new', platform: 'ios' }).type, 'new');
  assert.equal(parseEditorRequest({ version: 1, requestId: 'a', type: 'edit', draft: ios }).type, 'edit');
  for (const bad of [{ version: 1, requestId: 'a', type: 'new', platform: 'macos' }, { version: 1, requestId: 'a', type: 'run', authorization: 'authorized' }, { version: 1, requestId: 'a', type: 'edit', draft: { ...ios, steps: [{ type: 'launch', bundleId: 'com.example.app' }] } }, { version: 1, requestId: 'a', type: 'edit', draft: { ...ios, name: 'x'.repeat(70000) } }]) assert.throws(() => parseEditorRequest(bad));
});
test('separate stores preserve Android bytes when iOS plans are saved, updated and duplicated', async () => {
  const f = fixture(); await f.store.save(android); const original = JSON.stringify(f.v1()); f.writes.length = 0;
  await f.store.save(ios); await f.store.update(ios.id, { ...ios, name: 'Updated' }, workflowFingerprint(ios)); const copy = await f.store.duplicate(f.store.list()[1]);
  assert.deepEqual(f.writes, [2, 2, 2]); assert.equal(JSON.stringify(f.v1()), original); assert.notEqual(copy.id, ios.id); assert.equal(copy.version, 2);
  assert.deepEqual(f.store.list()[0], android); assert.equal((f.v2() as unknown[]).length, 2);
  await assert.rejects(f.store.update(ios.id, { ...android, id: ios.id }, workflowFingerprint(f.store.list()[1])), /platform cannot change/);
  await assert.rejects(f.store.update(ios.id, ios, workflowFingerprint(ios)), /changed since/);
});
test('cross-platform identity collisions, corrupt partitions and unavailable iOS storage fail without writes', async () => {
  const f = fixture(); await f.store.save(android); await assert.rejects(f.store.save({ ...ios, id: android.id }), /already exists/); assert.deepEqual(f.writes, [1]);
  f.corrupt([ios], []); assert.throws(() => f.store.list(), /wrong platform/);
  f.corrupt([android], [{ ...ios, id: android.id }]); assert.throws(() => f.store.list(), /ids conflict/);
  let writes = 0; const legacy = new WorkflowStore({ get: () => [], set: async () => { writes++; } }); await assert.rejects(legacy.save(ios), /storage is unavailable/); assert.equal(writes, 0);
});
test('concurrent cross-platform saves enforce one shared identity namespace', async () => {
  const f = fixture(); const results = await Promise.allSettled([f.store.save(android), f.store.save({ ...ios, id: android.id })]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1); assert.equal(f.store.list().length, 1);
});
test('builder creates, saves, reopens and duplicates iOS templates without invoking execution', async () => {
  const f = fixture(); await f.send('new', { platform: 'ios', templateId: 'ios-device-identity' }); assert.equal(f.controller.state().draft.version, 2);
  assert.equal(f.controller.state().issues.length, 0); assert.match(f.controller.state().executionUnavailable!, /execution is disabled/);
  await f.send('save'); const id = f.controller.state().openedId!; await f.send('duplicate'); await f.send('open', { id });
  assert.equal(f.controller.state().draft.name, 'iOS Device Identity'); await f.send('run'); assert.equal(f.runCalls(), 0); assert.equal(f.controller.state().busy, false);
  assert.ok(f.events.some(item => item.type === 'error' && /No device operation was started/.test(item.message)));
  await f.send('edit', { draft: { ...android, id } }); assert.equal(f.controller.state().draft.version, 2);
  await f.send('new', { platform: 'android', templateId: 'ios-device-identity' }); assert.equal(f.controller.state().draft.version, 2);
  await f.send('new', { platform: 'android' }); assert.equal(f.controller.state().draft.version, 1); assert.equal(f.controller.state().executionUnavailable, undefined);
});
test('cancelled platform changes preserve dirty drafts and iOS imports do not silently save', async () => {
  const f = fixture(); await f.send('edit', { draft: android }); f.ports.confirmDiscard = async () => false;
  await f.send('new', { platform: 'ios' }); assert.deepEqual(f.controller.state().draft, android);
  f.ports.confirmDiscard = async () => true; await f.send('import'); assert.deepEqual(f.controller.state().draft, ios); assert.equal(f.store.list().length, 0); assert.equal(f.runCalls(), 0);
});
test('iOS JSON round trips safely and exports refuse to overwrite existing files', async () => {
  assert.deepEqual(decodeWorkflow(encodeWorkflow(ios)), ios); const root = await mkdtemp(join(tmpdir(), 'mobileflow-ios-transfer-')); const file = join(root, 'plan.json');
  await writeWorkflow(file, ios); const original = await readFile(file, 'utf8'); assert.deepEqual(await readWorkflow(file), ios);
  await assert.rejects(writeWorkflow(file, { ...ios, name: 'Overwrite' }), /already exists/); assert.equal(await readFile(file, 'utf8'), original);
  assert.throws(() => decodeWorkflow(JSON.stringify({ ...ios, credentials: { token: 'secret' } }))); assert.throws(() => decodeWorkflow(' '.repeat(65537)));
});
test('iOS draft recovery preserves fingerprints and rejects stale saves without running', async () => {
  const f = fixture(); await f.store.save(ios); const root = await mkdtemp(join(tmpdir(), 'mobileflow-ios-draft-')); const disk = new DraftStorage(join(root, 'draft.json'));
  await disk.set({ draft: { ...ios, name: 'Recovered edit' }, openedId: ios.id, baseFingerprint: workflowFingerprint(ios) });
  f.controller.restore(await disk.get()); await f.store.update(ios.id, { ...ios, name: 'Other edit' }, workflowFingerprint(ios)); await f.send('save');
  assert.equal(f.store.list()[0].name, 'Other edit'); assert.equal(f.runCalls(), 0); assert.ok(f.events.some(item => item.type === 'error' && /changed since/.test(item.message)));
});
test('engine and Android actions reject iOS plans before discovery, leases, filesystem or ADB', async () => {
  let discovery = 0; let actions = 0; let leases = 0;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { discovery++; return []; } }], { get: () => undefined, set: async () => {} });
  const engine = new WorkflowEngine(manager, { preflight: async () => { actions++; }, execute: async () => { actions++; return { message: 'unexpected' }; } }, { acquire: () => { leases++; return () => {}; } } as any);
  const target = { id: 'android:fixture', serial: 'fixture', name: 'Fixture', platform: 'android', type: 'physical' as const, state: 'online' as const };
  try {
    await assert.rejects(engine.run(ios, target), /execution is disabled/); assert.equal(discovery + actions + leases, 0); assert.equal(engine.activeCount, 0);
    const androidActions = new AndroidWorkflowActions(new Proxy({}, { get: () => { throw new Error('Unexpected ADB'); } }) as any, 'Z:\\must-not-create');
    await assert.rejects(androidActions.preflight(ios, target, new AbortController().signal), /Android only/);
    await assert.rejects(androidActions.execute({ type: 'deviceIdentity' }, target, 'unused', 0, new AbortController().signal), /requires Android/);
  } finally { engine.dispose(); manager.dispose(); }
});
