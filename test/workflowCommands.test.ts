import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { DeviceManager } from '../src/core/DeviceManager';
import { Device } from '../src/core/Device';
import { WorkflowEngine } from '../src/workflows/WorkflowEngine';
import { WorkflowStore } from '../src/workflows/WorkflowStore';
import { createBuiltin } from '../src/workflows/builtins';
import { DeviceOperationCoordinator } from '../src/workflows/DeviceOperationCoordinator';

const commands = new Map<string, (...args: any[]) => Promise<unknown>>();
let confirm: string | undefined = 'Run Workflow';
let duringConfirm: (() => Promise<unknown>) | undefined;
let cancelled = false;
let input: string | undefined;
let inputCount = 0;
let notices: string[] = [];
const mock = {
  commands: { registerCommand: (id: string, callback: any) => { commands.set(id, callback); return { dispose() {} }; } },
  window: {
    showWarningMessage: async (_message: string, options: any) => { assert.equal(options.modal, true); await duringConfirm?.(); return confirm; },
    showInputBox: async () => { inputCount++; return input; },
    showInformationMessage: async (text: string) => { notices.push(text); },
    showErrorMessage: async (text: string) => { notices.push(text); },
    withProgress: async (_options: unknown, action: any) => action({ report() {} }, { isCancellationRequested: cancelled, onCancellationRequested: () => ({ dispose() {} }) })
  },
  ProgressLocation: { Notification: 15 }
};
const loader = Module as unknown as { _load: (id: string, ...args: unknown[]) => unknown };
const original = loader._load;
loader._load = (id, ...args) => id === 'vscode' ? mock : original.call(Module, id, ...args);
const { registerWorkflowCommands } = require('../src/commands/workflowCommands') as typeof import('../src/commands/workflowCommands');
loader._load = original;
const first: Device = { id: 'android:first', serial: 'first', name: 'First', platform: 'android', type: 'emulator', state: 'online' };
const second = { ...first, id: 'android:second', serial: 'second' };
async function setup() {
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [first, second] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select(first.id);
  const calls: string[] = [];
  const coordinator = new DeviceOperationCoordinator();
  const engine = new WorkflowEngine(manager, { preflight: async () => {}, execute: async (_s, device) => { calls.push(device.serial); return { message: 'done' }; } }, coordinator);
  const store = new WorkflowStore({ get: () => undefined, set: async () => {} });
  const definition = createBuiltin('debug-snapshot');
  const item = { ...definition, steps: definition.steps.map(step => step.type), definition };
  const dispose = registerWorkflowCommands({ subscriptions: [] } as any, manager, engine, store, { getChildren: () => [item] } as any, { appendLine() {}, show() {} } as any);
  return { manager, calls, engine, coordinator, item, dispose };
}
test('workflow confirmation preserves its target through selection changes', async () => {
  const f = await setup();
  duringConfirm = () => f.manager.select(second.id);
  try { await commands.get('mobileflow.runWorkflow')!(f.item); assert.deepEqual(f.calls, ['first', 'first', 'first']); }
  finally { duringConfirm = undefined; f.dispose(); f.manager.dispose(); }
});
test('cancelled confirmation and pre-cancelled progress perform no actions', async () => {
  const f = await setup();
  try {
    confirm = undefined; await commands.get('mobileflow.runWorkflow')!(f.item); assert.deepEqual(f.calls, []);
    confirm = 'Run Workflow'; cancelled = true; await commands.get('mobileflow.runWorkflow')!(f.item); assert.deepEqual(f.calls, []);
  } finally { confirm = 'Run Workflow'; cancelled = false; f.dispose(); f.manager.dispose(); }
});
test('workflow commands respect an ordinary device operation lease and report recovery', async () => {
  const f = await setup(); const release = f.coordinator.acquire(first.serial);
  try { await commands.get('mobileflow.runWorkflow')!(f.item); assert.deepEqual(f.calls, []); assert.match(notices.at(-1)!, /busy/); release(); await commands.get('mobileflow.runWorkflow')!(f.item); assert.equal(f.calls.length, 3); }
  finally { release(); f.dispose(); f.manager.dispose(); }
});
test('invalid built-in inputs are rejected before device execution', async () => {
  const f = await setup(); input = 'bad;command'; inputCount = 0;
  try { await commands.get('mobileflow.runWorkflow')!({ id: 'restart-inspect', name: 'Restart', steps: ['stop', 'launch'] }); assert.deepEqual(f.calls, []); assert.match(notices.at(-1)!, /valid Android package/); assert.equal(inputCount, 1); }
  finally { input = undefined; f.dispose(); f.manager.dispose(); }
});


test('workflow UI refuses an iOS selection before confirmation and execution', async () => {
  const ios: Device = { ...first, id: 'ios:first', platform: 'ios' };
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [first] }, { platform: 'ios', discover: async () => [ios] }], { get: () => undefined, set: async () => {} });
  await manager.refresh(); await manager.select(ios.id);
  let actions = 0; let confirmations = 0;
  const engine = new WorkflowEngine(manager, { preflight: async () => { actions++; }, execute: async () => { actions++; return { message: 'unexpected' }; } });
  const { WorkflowRunService } = require('../src/workflows/WorkflowRunService') as typeof import('../src/workflows/WorkflowRunService');
  const service = new WorkflowRunService(manager, engine, { appendLine() {}, show() {} } as any);
  duringConfirm = async () => { confirmations++; };
  try { await assert.rejects(service.run(createBuiltin('debug-snapshot')), /requires an Android device/); assert.equal(confirmations, 0); assert.equal(actions, 0); }
  finally { duringConfirm = undefined; service.dispose(); engine.dispose(); manager.dispose(); }
});

test('iOS plans are rejected by the run service before discovery, selection or native confirmation', async () => {
  let scans = 0; let actions = 0; let confirmations = 0;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { scans++; return [first]; } }], { get: () => undefined, set: async () => {} });
  const engine = new WorkflowEngine(manager, { preflight: async () => { actions++; }, execute: async () => { actions++; return { message: 'unexpected' }; } });
  const { WorkflowRunService } = require('../src/workflows/WorkflowRunService') as typeof import('../src/workflows/WorkflowRunService');
  const service = new WorkflowRunService(manager, engine, { appendLine() {}, show() {} } as any);
  duringConfirm = async () => { confirmations++; };
  try {
    await assert.rejects(service.run({ version: 2, platform: 'ios', id: 'ios-plan', name: 'Identity', steps: [{ type: 'deviceIdentity' }] }), /execution is disabled/);
    assert.equal(scans + actions + confirmations, 0); assert.equal(manager.activeDevice, undefined);
    await manager.refresh(); await manager.select(first.id); await service.run(createBuiltin('debug-snapshot')); assert.equal(actions, 4); assert.equal(confirmations, 1);
  } finally { duringConfirm = undefined; service.dispose(); engine.dispose(); manager.dispose(); }
});

test('built-in Install and Launch prepares automatic APK identity without package or activity prompts',async()=>{
 const f=await setup();const prior=(mock.window as any).showOpenDialog;let captured:any;
 (mock.window as any).showOpenDialog=async()=>[{scheme:'file',fsPath:require('node:path').join(require('node:os').tmpdir(),'app.apk')}];
 const stop=registerWorkflowCommands({subscriptions:[]} as any,f.manager,f.engine,{} as any,{} as any,{appendLine(){}} as any,{run:async(value:unknown)=>{captured=value;},dispose(){}} as any);
 inputCount=0;try{await commands.get('mobileflow.runWorkflow')!({id:'install-launch',name:'Install & Launch',steps:['install','launch']});assert.equal(inputCount,0);assert.deepEqual(captured.steps[1],{type:'launch',packageId:''});}
 finally{(mock.window as any).showOpenDialog=prior;stop();f.dispose();f.manager.dispose();}
});
