import { DraftStorage } from '../src/editor/DraftStorage';
import { serializedProfileStorage } from '../src/utils/profileStorage';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addStep, cloneDraft, moveStep, parseDraft, removeStep, WorkflowDraft } from '../src/editor/state';
import { parseEditorRequest, EditorEvent } from '../src/editor/protocol';
import { validationIssues } from '../src/editor/validationIssues';
import { decodeWorkflow, encodeWorkflow, readWorkflow, writeWorkflow } from '../src/editor/workflowTransfer';
import { WorkflowStore, workflowFingerprint } from '../src/workflows/WorkflowStore';
import { WorkflowEditorController, EditorPorts } from '../src/editor/WorkflowEditorController';
import { WorkflowDefinition } from '../src/workflows/types';
import { DeviceManager } from '../src/core/DeviceManager';
import { WorkflowEngine } from '../src/workflows/WorkflowEngine';
import { Device } from '../src/core/Device';
const definition: WorkflowDefinition = { version: 1, id: 'sample', name: 'Sample', steps: [{ type: 'metadata' }, { type: 'logs', lines: 200 }] };
function setup(run?: any) {
  let saved: unknown; const store = new WorkflowStore({ get: () => saved, set: async value => { saved = value; } });
  const events: EditorEvent[] = []; let calls = 0;
  const ports: EditorPorts = { send: event => events.push(event), chooseApk: async () => 'C:\\test.apk', importWorkflow: async () => definition,
    exportWorkflow: async () => {}, confirmUpdate: async () => true, confirmDiscard: async () => true, changed() {} };
  const controller = new WorkflowEditorController(store, { run: run ?? (async () => { calls++; return undefined; }) }, ports);
  let n = 0; const send = (type: string, extra = {}) => controller.handle({ version: 1, requestId: `test-${++n}`, type, ...extra });
  return { controller, store, ports, events, send, calls: () => calls };
}
test('editor state operations preserve input and enforce step boundaries', () => {
  const draft: WorkflowDraft = { ...definition, steps: definition.steps.map(step => ({ ...step })) };
  const added = addStep(draft, 'launch'); assert.equal(added.steps.length, 3); assert.equal(draft.steps.length, 2);
  assert.deepEqual(moveStep(added, 2, 0).steps[0], { type: 'launch', packageId: '' }); assert.equal(removeStep(added, 1).steps.length, 2);
  assert.throws(() => moveStep(draft, -1, 0)); assert.throws(() => removeStep(draft, 9)); assert.throws(() => addStep({ ...draft, steps: Array(20).fill({ type: 'metadata' }) }, 'logs'));
  const copy = cloneDraft(draft); copy.steps[1].lines = 99; assert.equal(draft.steps[1].lines, 200);
});
test('draft validation permits incomplete forms while executable validation gives field and step errors', () => {
  const draft = parseDraft({ version: 1, id: '', name: '', steps: [{ type: 'install', apkPath: '' }, { type: 'logs', lines: 1001 }] });
  assert.deepEqual(validationIssues(draft).map(issue => issue.field), ['id', 'name', 'steps.0', 'steps.1']);
  assert.equal(validationIssues(definition).length, 0); assert.equal(validationIssues({ ...definition, steps: [] })[0].field, 'steps');
});
test('webview protocol rejects unsupported actions, executable fields, oversized payloads and forged shapes', () => {
  assert.equal(parseEditorRequest({ version: 1, requestId: 'ok', type: 'edit', draft: definition }).type, 'edit');
  for (const input of [null, [], { version: 2, requestId: 'ok', type: 'run' }, { version: 1, requestId: 'ok', type: 'shell' },
    { version: 1, requestId: 'ok', type: 'run', command: 'reboot' }, { version: 1, requestId: 'ok', type: 'pickApk', index: -1 },
    { version: 1, requestId: 'ok', type: 'edit', draft: { ...definition, steps: [{ type: 'script', source: 'alert(1)' }] } },
    { version: 1, requestId: 'ok', type: 'edit', draft: { ...definition, steps: [{ type: 'metadata', command: 'reboot' }] } },
    JSON.parse('{"version":1,"requestId":"ok","type":"run","__proto__":{}}'),
    { version: 1, requestId: 'ok', type: 'open', id: 'x'.repeat(70000) }]) assert.throws(() => parseEditorRequest(input));
  assert.throws(() => parseDraft(Object.create({ steps: [] })));
});
test('storage updates are explicit, conflict checked, serialized and backward compatible', async () => {
  const f = setup(); await f.store.save(definition); const fingerprint = workflowFingerprint(definition);
  await assert.rejects(f.store.save(definition), /already exists/);
  await f.store.update('sample', { ...definition, name: 'Changed' }, fingerprint); assert.equal(f.store.list()[0].name, 'Changed');
  await assert.rejects(f.store.update('sample', definition, fingerprint), /changed since/);
  await assert.rejects(f.store.update('sample', { ...definition, id: 'renamed' }, fingerprint), /ids are fixed/);
  const current = f.store.list()[0]; const results = await Promise.allSettled([f.store.update('sample', { ...current, name: 'First' }, workflowFingerprint(current)), f.store.update('sample', { ...current, name: 'Second' }, workflowFingerprint(current))]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
});
test('duplication creates independent validated saved workflows without changing originals', async () => {
  const f = setup(); await f.store.save(definition); const copy = await f.store.duplicate(definition);
  assert.notEqual(copy.id, definition.id); assert.equal(copy.name, 'Sample copy'); assert.equal(f.store.list()[0].name, 'Sample');
  copy.steps[1] = { type: 'metadata' }; assert.deepEqual(f.store.list()[1].steps, definition.steps);
});
test('controller edits, saves, reopens, updates and duplicates in existing storage', async () => {
  const f = setup(); await f.send('edit', { draft: definition }); await f.send('save'); assert.equal(f.controller.state().openedId, 'sample');
  await f.send('edit', { draft: { ...definition, name: 'Edited' } }); assert.equal(f.controller.state().dirty, true);
  await f.send('save'); assert.equal(f.store.list()[0].name, 'Edited'); await f.send('duplicate'); assert.equal(f.store.list().length, 2);
  await f.send('open', { id: 'sample' }); assert.equal(f.controller.state().draft.name, 'Edited');
  await f.send('edit', { draft: { ...definition, id: 'changed-id' } }); assert.equal(f.controller.state().draft.id, 'sample');
  assert.ok(f.events.some(event => event.type === 'error' && /cannot change/.test(event.message)));
});
test('controller templates and JSON import never execute or silently save workflows', async () => {
  const f = setup(); await f.send('new', { templateId: 'install-launch' }); assert.equal(f.controller.state().draft.steps.length, 2); assert.ok(f.controller.state().issues.length);
  await f.send('pickApk', { index: 0 }); assert.equal(f.controller.state().draft.steps[0].apkPath, 'C:\\test.apk');
  await f.send('import'); assert.deepEqual(f.controller.state().draft, definition); assert.equal(f.store.list().length, 0); assert.equal(f.calls(), 0);
  await f.send('new', { templateId: 'unknown' }); assert.ok(f.events.some(event => event.type === 'error' && /template/.test(event.message)));
});
test('recovered drafts preserve save conflicts without executing or modifying stored workflows', async () => {
  const f = setup(); await f.store.save(definition); f.controller.restore({ draft: { ...definition, name: 'Recovered edit' }, openedId: definition.id, baseFingerprint: workflowFingerprint(definition) });
  await f.store.update('sample', { ...definition, name: 'Other change' }, workflowFingerprint(definition)); await f.send('save');
  assert.equal(f.store.list()[0].name, 'Other change'); assert.ok(f.events.some(event => event.type === 'error' && /changed since/.test(event.message))); assert.equal(f.calls(), 0);
  assert.throws(() => f.controller.restore({ draft: definition, openedId: 'other', baseFingerprint: 'bad' }));
});
test('controller cancellation bypasses the running request and preserves step events', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  const f = setup(async (d: WorkflowDefinition, observer: any) => { observer.started({ serial: 'fixed' }); observer.step({ index: 0, type: 'metadata', state: 'running' }); entered(); await new Promise(resolve => observer.signal.addEventListener('abort', resolve, { once: true })); return { runId: 'run', workflowId: d.id, serial: 'fixed', state: 'cancelled', steps: [] }; });
  await f.send('edit', { draft: definition }); const run = f.send('run'); await ready; await f.send('edit', { draft: { ...definition, name: 'Unsafe edit' } }); await f.send('cancel'); await run;
  assert.equal(f.controller.state().draft.name, 'Sample'); assert.equal(f.controller.state().busy, false);
  assert.ok(f.events.some(event => event.type === 'execution' && event.result?.state === 'cancelled')); assert.ok(f.events.some(event => event.type === 'execution' && event.step?.state === 'running'));
});
test('duplicate Run requests are rejected immediately and ready restores live progress', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; }); let runs = 0;
  const f = setup(async (_d: unknown, observer: any) => { runs++; observer.started({ serial: 'fixed' }); observer.step({ index: 0, type: 'metadata', state: 'running' }); entered(); await new Promise(resolve => observer.signal.addEventListener('abort', resolve, { once: true })); return undefined; });
  await f.send('edit', { draft: definition }); const run = f.send('run'); const duplicate = f.send('run'); await duplicate; await ready; await f.send('ready');
  assert.ok(f.events.some(event => event.type === 'error' && /finish this run/.test(event.message))); assert.equal(f.controller.state().execution?.steps[0].state, 'running');
  await f.send('cancel'); await run; assert.equal(runs, 1); assert.equal(f.controller.state().busy, false);
});
test('closing during saved-workflow confirmation prevents a late write', async () => {
  const f = setup(); await f.store.save(definition); await f.send('open', { id: definition.id }); await f.send('edit', { draft: { ...definition, name: 'Late write' } });
  let entered!: () => void, release!: (value: boolean) => void; const ready = new Promise<void>(resolve => { entered = resolve; }); f.ports.confirmUpdate = () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const save = f.send('save'); await ready; f.controller.dispose(); release(true); await save; assert.equal(f.store.list()[0].name, 'Sample');
});
test('closing the controller aborts its owned run and rejects subsequent messages', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; }); let aborted = false;
  const f = setup(async (_d: unknown, observer: any) => { entered(); await new Promise(resolve => observer.signal.addEventListener('abort', () => { aborted = true; resolve(undefined); }, { once: true })); return undefined; });
  await f.send('edit', { draft: definition }); const run = f.send('run'); await ready; f.controller.dispose(); await run; assert.ok(aborted);
  await f.send('save'); assert.equal(f.store.list().length, 0);
});
test('builder uses the original engine to stop on disconnect without switching targets', async () => {
  const device: Device = { id: 'android:first', serial: 'first', name: 'First', platform: 'android', type: 'emulator', state: 'online' }; let devices = [device];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => devices }], { get: () => undefined, set: async () => {} }); await manager.refresh();
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  const engine = new WorkflowEngine(manager, { preflight: async () => {}, execute: async (_step, _device, _run, _index, signal) => { entered(); await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })); return { message: 'stopped' }; } });
  const f = setup((d: WorkflowDefinition, observer: any) => engine.run(d, device, observer.signal, observer.step)); await f.send('edit', { draft: definition }); const run = f.send('run'); await ready;
  devices = [{ ...device, id: 'android:second', serial: 'second' }]; await manager.refresh(); await run;
  const final = f.events.find(event => event.type === 'execution' && event.result) as Extract<EditorEvent, { type: 'execution' }>;
  assert.equal(final.result?.state, 'failed'); assert.equal(final.result?.serial, 'first'); assert.equal(final.result?.steps.length, 1); assert.equal(engine.activeCount, 0); engine.dispose(); manager.dispose();
});
test('JSON transfer round trips validated definitions and rejects executable or excessive input', () => {
  assert.deepEqual(decodeWorkflow(encodeWorkflow(definition)), definition);
  for (const text of ['{', ' '.repeat(65537), JSON.stringify({ ...definition, steps: [{ type: 'shell', command: 'reboot' }] })]) assert.throws(() => decodeWorkflow(text));
  assert.throws(() => encodeWorkflow({ ...definition, steps: [{ type: 'clearData' }] }));
});
test('JSON file transfer limits imports and never overwrites exports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mobileflow-editor-transfer-')); const file = join(dir, 'workflow.json');
  await writeWorkflow(file, definition); assert.deepEqual(await readWorkflow(file), definition); const original = await readFile(file, 'utf8');
  await assert.rejects(writeWorkflow(file, { ...definition, name: 'Replace' }), /already exists/); assert.equal(await readFile(file, 'utf8'), original);
  const large = join(dir, 'large.json'); await writeFile(large, ' '.repeat(65537)); await assert.rejects(readWorkflow(large), /64 KiB/);
});

test('profile writes across workflows and drafts share one queue and recover after a failed write', async () => {
  let value: Record<string, unknown> = {}; let active = 0; let maximum = 0;
  const storage = { get: <T>(key: string) => value[key] as T | undefined, update: async (key: string, input: unknown) => {
    active++; maximum = Math.max(maximum, active); const snapshot = { ...value, [key]: input };
    await new Promise(resolve => setTimeout(resolve, 5)); active--;
    if (key === 'fail') throw new Error('storage unavailable'); value = snapshot;
  } };
  const first = serializedProfileStorage(storage), second = serializedProfileStorage(storage);
  assert.equal(first, second);
  await Promise.all([first.update('workflows', [1]), second.update('draft', { name: 'draft' })]);
  assert.equal(maximum, 1); assert.deepEqual(first.get('workflows'), [1]); assert.deepEqual(first.get('draft'), { name: 'draft' });
  await assert.rejects(Promise.resolve(first.update('fail', true)), /unavailable/); await second.update('draft', { name: 'new' });
  assert.deepEqual(first.get('workflows'), [1]); assert.deepEqual(first.get('draft'), { name: 'new' });
});

test('draft file persistence is isolated, bounded and supports ordered recovery without executing', async () => {
 const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mobileflow-draft-')); const file = path.join(root, 'draft.json'); const drafts = new DraftStorage(file);
 assert.equal(await drafts.get(), undefined);
 await Promise.all([drafts.set({ name: 'first' }), drafts.set({ name: 'second' })]); assert.deepEqual(await new DraftStorage(file).get(), { name: 'second' });
 await assert.rejects(drafts.set({ name: 'x'.repeat(128 * 1024) }), /128 KiB/); assert.deepEqual(await drafts.get(), { name: 'second' });
 await fs.writeFile(file, 'bad json'); await assert.rejects(drafts.get(), SyntaxError);
 await fs.writeFile(file, 'x'.repeat(128 * 1024 + 1)); await assert.rejects(drafts.get(), /128 KiB/);
});
