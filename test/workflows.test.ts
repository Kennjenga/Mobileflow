import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Device } from '../src/core/Device';
import { DeviceManager } from '../src/core/DeviceManager';
import { WorkflowEngine } from '../src/workflows/WorkflowEngine';
import { DeviceOperationCoordinator } from '../src/workflows/DeviceOperationCoordinator';
import { validateWorkflow } from '../src/workflows/validation';
import { WorkflowStore } from '../src/workflows/WorkflowStore';
import { WorkflowActions, WorkflowDefinition } from '../src/workflows/types';

const device: Device = { id: 'android:test', serial: 'test', platform: 'android', name: 'Test', type: 'emulator', state: 'online' };
const definition: WorkflowDefinition = { version: 1, id: 'test', name: 'Test', steps: [{ type: 'metadata' }, { type: 'screenshot' }, { type: 'logs', lines: 10 }] };
function fixture(actions?: Partial<WorkflowActions>) {
  let devices = [device];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => devices }], { get: () => undefined, set: async () => {} });
  const coordinator = new DeviceOperationCoordinator();
  const calls: string[] = [];
  const engine = new WorkflowEngine(manager, { preflight: async () => {}, execute: async (step, bound) => { calls.push(`${bound.serial}:${step.type}`); return { message: step.type }; }, ...actions }, coordinator);
  return { manager, engine, coordinator, calls, setDevices: (value: Device[]) => { devices = value; } };
}
test('workflow schema rejects unsupported, destructive and executable definitions', () => {
  assert.deepEqual(validateWorkflow(definition), definition);
  for (const input of [null, { ...definition, version: 2 }, { ...definition, shell: 'echo' }, { ...definition, steps: [] }, { ...definition, steps: Array(21).fill({ type: 'metadata' }) },
    ...['clearData', 'reset', 'shell', 'script'].map(type => ({ ...definition, steps: [{ type }] })),
    { ...definition, steps: [{ type: 'metadata', command: 'rm' }] }, { ...definition, steps: [{ type: 'logs', lines: 1001 }] },
    { ...definition, steps: [{ type: 'launch', packageId: 'com.app;reboot' }] }, { ...definition, steps: [{ type: 'install', apkPath: 'relative.apk' }] },
    ...['.Main;reboot', '$(reboot)', '.Outer$Inner', '-n com.other/.Main', '../Main'].map(activity => ({ ...definition, steps: [{ type: 'launch', packageId: 'com.app', activity }] }))]) {
    assert.throws(() => validateWorkflow(input));
  }
});
test('workflow steps run sequentially with fixed target and progress', async () => {
  const f = fixture(); const states: string[] = [];
  const result = await f.engine.run(definition, device, undefined, step => states.push(step.state));
  assert.equal(result.state, 'succeeded');
  assert.deepEqual(f.calls, ['test:metadata', 'test:screenshot', 'test:logs']);
  assert.deepEqual(states, ['running', 'succeeded', 'running', 'succeeded', 'running', 'succeeded']);
  assert.equal(f.engine.activeCount, 0); f.manager.dispose();
});
test('failure stops subsequent steps and releases the device lease', async () => {
  const f = fixture({ execute: async () => { throw new Error('capture failed'); } });
  const result = await f.engine.run(definition, device);
  assert.equal(result.state, 'failed'); assert.equal(result.steps.length, 1);
  assert.match(result.error!, /capture failed/);
  f.coordinator.acquire(device.serial)(); f.manager.dispose();
});
test('pre-cancelled workflows never execute an action', async () => {
  const f = fixture(); const controller = new AbortController(); controller.abort();
  assert.equal((await f.engine.run(definition, device, controller.signal)).state, 'cancelled');
  assert.deepEqual(f.calls, []); f.manager.dispose();
});
test('cancellation reaches the action, awaits cleanup and allows retry', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  let cleaned = false;
  const f = fixture({ execute: async (_step, _device, _run, _index, signal) => {
    entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => { cleaned = true; resolve(); }, { once: true }));
    return { message: 'ended' };
  } });
  const running = f.engine.run(definition, device); await ready;
  f.engine.cancel(device.serial);
  assert.equal((await running).state, 'cancelled'); assert.ok(cleaned);
  f.coordinator.acquire(device.serial)(); f.manager.dispose();
});
test('disconnect aborts the bound run without moving to another device', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  const f = fixture({ execute: async (_step, _device, _run, _index, signal) => {
    entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return { message: 'stopped' };
  } });
  const run = f.engine.run(definition, device); await ready;
  f.setDevices([{ ...device, id: 'android:other', serial: 'other' }]); await f.manager.refresh();
  const result = await run; assert.equal(result.state, 'failed'); assert.equal(result.serial, 'test'); assert.match(result.error!, /disconnected/);
  assert.equal(result.steps.length, 1); f.manager.dispose();
});
test('unauthorized targets fail preflight with no actions', async () => {
  const f = fixture(); f.setDevices([{ ...device, state: 'unauthorized' }]);
  const result = await f.engine.run(definition, device);
  assert.equal(result.state, 'failed'); assert.match(result.error!, /unauthorized/); assert.deepEqual(f.calls, []); f.manager.dispose();
});
test('an ADB exit before periodic discovery still reports the lost fixed device', async () => {
  const f = fixture({ execute: async () => { f.setDevices([]); throw new Error('ADB process exit'); } });
  const result = await f.engine.run(definition, device);
  assert.equal(result.state, 'failed'); assert.match(result.error!, /disconnected/); assert.equal(result.steps.length, 1); f.manager.dispose();
});
test('duplicate runs and ordinary operations are excluded on the same serial', async () => {
  let finish!: () => void; let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const f = fixture({ execute: async () => { entered(); await wait; return { message: 'done' }; } });
  const running = f.engine.run(definition, device); await ready;
  await assert.rejects(f.engine.run(definition, device), /busy/);
  assert.throws(() => f.coordinator.acquire(device.serial), /busy/);
  f.coordinator.acquire('other')(); finish(); await running;
  const release = f.coordinator.acquire(device.serial);
  await assert.rejects(f.engine.run(definition, device), /busy/); release(); f.manager.dispose();
});
test('disposal cancels active runs, releases resources and prevents new runs', async () => {
  let entered!: () => void; const ready = new Promise<void>(resolve => { entered = resolve; });
  const f = fixture({ execute: async (_s, _d, _r, _i, signal) => {
    entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); return { message: 'done' };
  } });
  const running = f.engine.run(definition, device); await ready; f.engine.dispose();
  assert.equal((await running).state, 'cancelled'); assert.equal(f.engine.activeCount, 0);
  f.coordinator.acquire(device.serial)(); await assert.rejects(f.engine.run(definition, device), /stopped/); f.manager.dispose();
});
test('persistence validates and serializes writes without overwriting', async () => {
  let saved: unknown; const store = new WorkflowStore({ get: () => saved, set: async value => { saved = value; } });
  await Promise.all([store.save(definition), store.save({ ...definition, id: 'second' })]);
  assert.equal(store.list().length, 2);
  await assert.rejects(store.save(definition), /already exists/);
  assert.throws(() => store.save({ ...definition, id: 'debug-snapshot' }), /built-in/);
  saved = [{ ...definition, steps: [{ type: 'clearData' }] }]; assert.throws(() => store.list(), /Unapproved/);
});
