import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { mkdtemp, realpath, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DeviceManager } from '../src/core/DeviceManager';
import { Device } from '../src/core/Device';
import { DeviceOperationCoordinator } from '../src/workflows/DeviceOperationCoordinator';

// Load only the UI adapter against a tiny VS Code mock; core behavior stays real.
const commands = new Map<string, (...args: unknown[]) => Promise<unknown>>();
let openFiles: {scheme:string;fsPath:string}[] | undefined;
let confirmation: string | undefined;
let input = 'com.example.app';
let confirmOptions: unknown;
const errors: string[] = [];
let switchSelection: (() => Promise<unknown>) | undefined;
let cancellationRequested = false;
let cancelProgress: (() => void) | undefined;
const progressMessages: string[] = [];
const notices: string[] = [];
let quickPick: ((items: any[]) => any) | undefined;
let errorNotification: Promise<undefined> | undefined;
const vscode = {
  commands: { registerCommand: (id: string, callback: (...args: unknown[]) => Promise<unknown>) => { commands.set(id, callback); return { dispose() {} }; } },
  workspace: { isTrusted: true },
  window: {
    showOpenDialog: async () => openFiles,
    showInputBox: async () => input,
    showQuickPick: async (items: any[]) => quickPick?.(items),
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

test('stop emulator confirms the exact row, preserves another selection, and verifies removal', async () => {
  const emulator: Device = { ...device('emulator-5554'), type: 'emulator' };
  const other: Device = { ...device('emulator-5556'), type: 'emulator' };
  let devices = [emulator, other, device('phone')];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => devices }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select(emulator.id);
  const calls: string[] = [], stoppedLogs: string[] = [];
  const output = { appendLine() {}, show() {} };
  const coordinator = new DeviceOperationCoordinator();
  registerDeviceCommands({ subscriptions: [] } as any, manager, { stopEmulator: async (serial: string) => { calls.push(serial); devices = devices.filter(d=>d.serial !== serial); } } as any, {} as any,
    { serial: other.serial, stop: () => stoppedLogs.push(other.serial) } as any, output as any, output as any, async () => {}, coordinator);
  const stop = commands.get('mobileflow.stopEmulator')!;
  try {
    confirmation = undefined; await stop(emulator); assert.deepEqual(calls, []);
    confirmation = 'Stop Emulator'; const release = coordinator.acquire(emulator);
    await stop(emulator); assert.match(errors.at(-1)!, /busy/); assert.deepEqual(calls, []); release();
    cancellationRequested = true; await stop(emulator); assert.deepEqual(calls, []); cancellationRequested = false;
    switchSelection = () => manager.select('android:phone');
    await stop(emulator);
    assert.deepEqual(calls, ['emulator-5554']); assert.deepEqual(stoppedLogs, []);
    assert.equal(manager.activeDevice?.serial, 'phone'); assert.ok(manager.devices.some(d=>d.id === other.id));
    assert.match(notices.at(-1)!, /stopped/);
    await stop(emulator); assert.match(errors.at(-1)!, /disconnected/); assert.equal(calls.length, 1);
  } finally { switchSelection = undefined; cancellationRequested = false; manager.dispose(); }
});

test('stop emulator rejects physical, iOS, stale and spoofed rows without shutdown', async () => {
  const emulator: Device = { ...device('emulator-5554'), type: 'emulator' };
  let devices = [emulator, device('phone')];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => devices }], { get: () => undefined, set: async () => {} });
  let calls = 0; const output = { appendLine() {}, show() {} };
  registerDeviceCommands({ subscriptions: [] } as any, manager, { stopEmulator: async () => { calls++; } } as any, {} as any, {} as any, output as any, output as any, async () => {});
  confirmation = 'Stop Emulator';
  try {
    for(const row of [device('phone'), {...emulator,platform:'ios'}, {...emulator,id:'android:phone'}, {...emulator,state:'offline'}, {...device('phone'),type:'emulator'}]) {
      await commands.get('mobileflow.stopEmulator')!(row); assert.match(errors.at(-1)!, /only for an online Android emulator/);
    }
    // Disconnection while the confirmation is open must prevent the shutdown call.
    switchSelection = async () => { devices = []; };
    await commands.get('mobileflow.stopEmulator')!(emulator); assert.match(errors.at(-1)!, /no longer online/);
    assert.equal(calls, 0);
  } finally { switchSelection = undefined; manager.dispose(); }
});

test('palette shutdown lists only running emulators and stops only their own log stream', async () => {
  const emulator: Device = { ...device('emulator-5554'), type:'emulator' };
  let devices = [device('phone'), emulator];
  const manager = new DeviceManager([{platform:'android', discover:async()=>devices}], {get:()=>undefined,set:async()=>{}});
  await manager.refresh(); await manager.select(emulator.id);
  let calls=0, logStops=0; const output={appendLine(){},show(){}};
  registerDeviceCommands({subscriptions:[]} as any,manager,{stopEmulator:async()=>{calls++;devices=[device('phone')];}} as any,{} as any,{serial:emulator.serial,stop:()=>{logStops++;}} as any,output as any,output as any,async()=>{});
  confirmation='Stop Emulator';
  try {
    quickPick=items=>{assert.equal(items.length,1);assert.equal(items[0].device.serial,emulator.serial);return undefined;};
    await commands.get('mobileflow.stopEmulator')!(); assert.equal(calls,0);
    quickPick=items=>items[0];
    await commands.get('mobileflow.stopEmulator')!(); assert.equal(calls,1);assert.equal(logStops,1);assert.equal(manager.activeDevice,undefined);
  } finally {quickPick=undefined;manager.dispose();}
});

test('shutdown failure and unconfirmed removal never report success', async () => {
  const emulator: Device = {...device('emulator-5554'),type:'emulator'};
  const manager=new DeviceManager([{platform:'android',discover:async()=>[emulator]}],{get:()=>undefined,set:async()=>{}});
  let fail=true;const output={appendLine(){},show(){}};
  registerDeviceCommands({subscriptions:[]} as any,manager,{stopEmulator:async()=>{if(fail)throw Error('Emulator console refused shutdown');}} as any,{} as any,{} as any,output as any,output as any,async()=>{});
  confirmation='Stop Emulator';const before=notices.length;
  try {
    await commands.get('mobileflow.stopEmulator')!(emulator);assert.match(errors.at(-1)!,/refused shutdown/);
    fail=false;await commands.get('mobileflow.stopEmulator')!(emulator);assert.match(errors.at(-1)!,/still listed/);
    assert.equal(notices.length,before);
  } finally {manager.dispose();}
});

async function folderInstallFixture() {
  const root=await realpath(await mkdtemp(join(tmpdir(),'MobileFlow APK folder with spaces-')));await writeFile(join(root,'app-debug.apk'),'synthetic APK fixture');
  let devices=[device('a'),device('b')];
  const manager=new DeviceManager([{platform:'android',discover:async()=>devices}],{get:()=>undefined,set:async()=>{}});await manager.refresh();await manager.select('android:a');
  const calls:string[][]=[];const output={appendLine(){},show(){}};const coordinator=new DeviceOperationCoordinator();
  registerDeviceCommands({subscriptions:[]} as any,manager,{install:async(serial:string,file:string)=>{calls.push([serial,file]);return 'Success';}} as any,{} as any,{} as any,output as any,output as any,async()=>{},coordinator);
  openFiles=[{scheme:'file',fsPath:root}];confirmation='Install APK';
  return {root,manager,calls,coordinator,disconnect:()=>{devices=[];},run:commands.get('mobileflow.installApkFromFolder')!,dispose:async()=>{openFiles=undefined;confirmation=undefined;quickPick=undefined;switchSelection=undefined;cancellationRequested=false;vscode.workspace.isTrusted=true;manager.dispose();await rm(root,{recursive:true,force:true});}};
}
test('a single folder APK is selected automatically but requires confirmation of the bound device',async()=>{
  const f=await folderInstallFixture();try{
    confirmation=undefined;await f.run();assert.equal(f.calls.length,0);assert.ok((confirmOptions as {detail:string}).detail.includes(join(f.root,'app-debug.apk')));
    confirmation='Install APK';switchSelection=()=>f.manager.select('android:b');await f.run();assert.deepEqual(f.calls,[['a',join(f.root,'app-debug.apk')]]);
  }finally{await f.dispose();}
});
test('multiple APKs require variant selection and chooser cancellation never installs',async()=>{
  const f=await folderInstallFixture();try{
    await writeFile(join(f.root,'app-release.apk'),'release fixture');quickPick=()=>undefined;await f.run();assert.equal(f.calls.length,0);
    quickPick=items=>{assert.equal(items.length,2);assert.ok(items.every(item=>item.description&&item.detail));return items.find(item=>item.label==='app-release.apk');};
    await f.run({scheme:'file',fsPath:f.root});assert.deepEqual(f.calls,[['a',join(f.root,'app-release.apk')]]);
  }finally{await f.dispose();}
});
test('folder installation rejects trust loss, changed APKs, disconnects and busy devices',async()=>{
  const f=await folderInstallFixture();try{
    vscode.workspace.isTrusted=false;await f.run();assert.match(errors.at(-1)!,/Trust the workspace/);vscode.workspace.isTrusted=true;
    switchSelection=async()=>{await writeFile(join(f.root,'app-debug.apk'),'changed contents and different size');};await f.run();assert.match(errors.at(-1)!,/APK changed/);
    switchSelection=async()=>{vscode.workspace.isTrusted=false;};await f.run();assert.match(errors.at(-1)!,/trust changed/);vscode.workspace.isTrusted=true;switchSelection=undefined;
    const release=f.coordinator.acquire('a');await f.run();assert.match(errors.at(-1)!,/busy/);release();
    switchSelection=async()=>f.disconnect();await f.run();assert.match(errors.at(-1)!,/disconnected/);assert.equal(f.calls.length,0);
  }finally{await f.dispose();}
});
test('folder picker cancellation, no matches, non-local paths and iOS rows never install',async()=>{
  const f=await folderInstallFixture();try{
    openFiles=undefined;await f.run();assert.equal(f.calls.length,0);
    await f.run({...device('ios'),platform:'ios'});assert.match(errors.at(-1)!,/requires an Android device/);
    await f.run({scheme:'vscode-remote',fsPath:f.root});assert.match(errors.at(-1)!,/local project or build folder/);
    await rm(join(f.root,'app-debug.apk'));openFiles=[{scheme:'file',fsPath:f.root}];await f.run();assert.match(errors.at(-1)!,/No non-empty app APK/);assert.equal(f.calls.length,0);
  }finally{await f.dispose();}
});
