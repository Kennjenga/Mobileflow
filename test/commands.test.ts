import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { DeviceManager } from '../src/core/DeviceManager';
import { Device } from '../src/core/Device';
import { DeviceOperationCoordinator } from '../src/workflows/DeviceOperationCoordinator';

// Load only the UI adapter against a tiny VS Code mock; core behavior stays real.
const commands = new Map<string, (...args: unknown[]) => Promise<unknown>>();
let confirmation: string | undefined;
let input = 'com.example.app';
let confirmOptions: unknown;
const errors: string[] = [];
let switchSelection: (() => Promise<unknown>) | undefined;
let cancellationRequested = false;
let cancelProgress: (() => void) | undefined;
const progressMessages: string[] = [];
const notices: string[] = [];
let errorNotification: Promise<undefined> | undefined;
const vscode = {
  commands: { registerCommand: (id: string, callback: (...args: unknown[]) => Promise<unknown>) => { commands.set(id, callback); return { dispose() {} }; } },
  window: {
    showInputBox: async () => input,
    showWarningMessage: async (_message: string, options: unknown) => { confirmOptions = options; await switchSelection?.(); return confirmation; },
    showInformationMessage: async (message: string) => { notices.push(message); return undefined; },
    showErrorMessage: async (message: string) => { errors.push(message); return errorNotification; },
    withProgress: async (options: { cancellable?: boolean }, task: (...args: any[]) => Promise<unknown>) => {
      assert.equal(options.cancellable, true);
      return task({ report: ({ message }: { message: string }) => progressMessages.push(message) }, {
        isCancellationRequested: cancellationRequested,
        onCancellationRequested: (callback: () => void) => { cancelProgress = callback; return { dispose: () => { cancelProgress = undefined; } }; }
      });
    }
  },
  ProgressLocation: { Notification: 15 }
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const original = loader._load;
loader._load = (id, ...args) => id === 'vscode' ? vscode : original.call(Module, id, ...args);
const { registerDeviceCommands } = require('../src/commands/deviceCommands') as typeof import('../src/commands/deviceCommands');
loader._load = original;
const device = (serial: string): Device => ({ id: `android:${serial}`, serial, name: serial, platform: 'android', state: 'online', type: 'physical' });

test('clear data requires explicit confirmation and never retargets after a selection change', async () => {
  let devices = [device('a'), device('b')];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => devices }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select('android:b');
  const calls: string[][] = [];
  const adb = { clearData: async (serial: string, packageId: string) => { calls.push([serial, packageId]); return 'Success'; } };
  const output = { appendLine() {}, show() {} };
  registerDeviceCommands({ subscriptions: [] } as any, manager, adb as any, {} as any, {} as any, output as any, output as any, async () => {});
  const clear = commands.get('mobileflow.clearAppData')!;
  confirmation = undefined;
  await clear(); assert.equal(calls.length, 0);
  assert.equal((confirmOptions as { modal: boolean }).modal, true);
  confirmation = 'Clear Data';
  switchSelection = () => manager.select('android:a');
  await clear(); assert.deepEqual(calls, [['b', 'com.example.app']]);
  switchSelection = undefined;
  input = 'com.app;bad';
  await clear(); assert.equal(calls.length, 1); assert.match(errors.pop()!, /Invalid Android/);
  input = 'com.example.app';
  switchSelection = async () => { devices = []; };
  await clear(); assert.equal(calls.length, 1); assert.match(errors.pop()!, /disconnected/);
  switchSelection = undefined; manager.dispose();
});

test('cancelling confirmed clear-data before execution makes no destructive call', async () => {
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [device('a')] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select('android:a');
  let calls = 0; const output = { appendLine() {}, show() {} };
  registerDeviceCommands({ subscriptions: [] } as any, manager, { clearData: async () => { calls++; } } as any, {} as any, {} as any, output as any, output as any, async () => {});
  confirmation = 'Clear Data'; cancellationRequested = true;
  const before = errors.length;
  try { await commands.get('mobileflow.clearAppData')!(); assert.equal(calls, 0); assert.equal(errors.length, before); }
  finally { cancellationRequested = false; manager.dispose(); }
});

test('duplicate commands are blocked and cancellation frees the command for a retry', async () => {
  const { CommandCancelled } = await import('../src/utils/processRunner');
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [device('a')] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select('android:a');
  let calls = 0; let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const output = { appendLine() {}, show() {} };
  const adb = { clearData: async (_serial: string, _package: string, signal: AbortSignal) => {
    calls++; if (calls > 1) return 'Success';
    started(); return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new CommandCancelled()), { once: true }));
  } };
  registerDeviceCommands({ subscriptions: [] } as any, manager, adb as any, {} as any, {} as any, output as any, output as any, async () => {});
  confirmation = 'Clear Data';
  const command = commands.get('mobileflow.clearAppData')!;
  try {
    const pending = command(); await ready;
    await command(); assert.equal(calls, 1); assert.match(notices.at(-1)!, /already running/);
    cancelProgress!(); await pending;
    await command(); assert.equal(calls, 2);
    assert.ok(progressMessages.some(message => /Checking the device/.test(message)));
    assert.equal(cancelProgress, undefined);
  } finally { manager.dispose(); }
});

test('an undismissed error notification does not block retrying a completed command', async () => {
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [device('a')] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select('android:a');
  let dismiss!: (value: undefined) => void; let calls = 0;
  errorNotification = new Promise(resolve => { dismiss = resolve; });
  const output = { appendLine() {}, show() {} };
  registerDeviceCommands({ subscriptions: [] } as any, manager, { clearData: async () => { calls++; throw new Error('Device disconnected'); } } as any, {} as any, {} as any, output as any, output as any, async () => {});
  confirmation = 'Clear Data';
  try { await commands.get('mobileflow.clearAppData')!(); await commands.get('mobileflow.clearAppData')!(); assert.equal(calls,2); }
  finally { dismiss(undefined);errorNotification=undefined;manager.dispose(); }
});

test('ordinary device commands cannot execute while a workflow holds the device', async () => {
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [device('a')] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select('android:a');
  const coordinator = new DeviceOperationCoordinator(); const release = coordinator.acquire('a');
  let calls = 0; const output = { appendLine() {}, show() {} };
  registerDeviceCommands({ subscriptions: [] } as any, manager, { clearData: async () => { calls++; return 'Success'; } } as any, {} as any, {} as any, output as any, output as any, async () => {}, coordinator);
  confirmation = 'Clear Data';
  try { await commands.get('mobileflow.clearAppData')!(); assert.equal(calls,0); assert.match(errors.at(-1)!, /busy/); release(); await commands.get('mobileflow.clearAppData')!(); assert.equal(calls,1); }
  finally { release(); manager.dispose(); }
});


test('all Android device commands reject a selected or supplied iOS target before dialogs and ADB', async () => {
  const ios: Device = { id: 'ios:a', serial: 'a', name: 'iPhone', platform: 'ios', state: 'online', type: 'physical' };
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [device('a')] }, { platform: 'ios', discover: async () => [ios] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select(ios.id);
  let calls = 0; const output = { appendLine() {}, show() {} };
  const adb = new Proxy({}, { get: () => () => { calls++; throw new Error('ADB must not run'); } });
  registerDeviceCommands({ subscriptions: [] } as any, manager, adb as any, {} as any, { start: () => { calls++; } } as any, output as any, output as any, async () => {});
  for (const command of ['screenshot', 'installApk', 'clearAppData', 'startLogcat']) {
    await commands.get(`mobileflow.${command}`)!(); assert.match(errors.at(-1)!, /requires an Android device/);
    await commands.get(`mobileflow.${command}`)!(ios); assert.match(errors.at(-1)!, /requires an Android device/);
    await commands.get(`mobileflow.${command}`)!({ ...ios, platform: 'android' }); assert.match(errors.at(-1)!, /requires an Android device/);
  }
  assert.equal(calls, 0); manager.dispose();
});
