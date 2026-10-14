import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdbClient } from '../src/platforms/android/AdbClient';
import { AndroidWorkflowActions } from '../src/platforms/android/AndroidWorkflowActions';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { createBuiltin } from '../src/workflows/builtins';
import { validateWorkflow } from '../src/workflows/validation';
import { Device } from '../src/core/Device';

const device: Device = { id: 'android:test', serial: 'test', platform: 'android', name: 'Test', type: 'emulator', state: 'online' };
test('Android workflow helpers use fixed serial arguments, validate output and bound logs', async () => {
  const calls: { args: readonly string[]; options: any }[] = [];
  let output = 'Status: ok';
  const adb = new AdbClient({ resolve: async () => 'adb' } as unknown as ToolResolver, {
    run: async (_file, args, options) => { calls.push({ args, options }); return { stdout: Buffer.from(args.includes('resolve-activity') && output === 'Status: ok' ? 'com.example.app/.MainActivity' : output), stderr: Buffer.alloc(0) }; }
  });
  const signal = new AbortController().signal;
  await adb.launch('test', 'com.example.app', signal, '.MainActivity');
  assert.deepEqual(calls[0].args, ['-s', 'test', 'shell', 'am', 'start', '-W', '-n', 'com.example.app/.MainActivity']);
  assert.equal(calls[0].options.signal, signal);
  await adb.launch('test', 'com.example.app', signal);
  assert.deepEqual(calls[1].args, ['-s', 'test', 'shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', 'com.example.app']);
  assert.deepEqual(calls[2].args, calls[0].args);
  output = 'Error: Activity not found'; await assert.rejects(adb.launch('test', 'com.example.app', undefined, '.MainActivity'), /launch failed/);
  await assert.rejects(adb.launch('test', 'com.example.app'), /No launcher/);
  output = 'package:/data/app/app.apk'; await adb.stopApp('test', 'com.example.app');
  assert.deepEqual(calls.at(-1)?.args, ['-s', 'test', 'shell', 'am', 'force-stop', 'com.example.app']);
  output = ''; await assert.rejects(adb.stopApp('test', 'com.example.app'), /not installed/);
  await adb.boundedLogs('test', 200, signal);
  assert.deepEqual(calls.at(-1)?.args, ['-s', 'test', 'logcat', '-d', '-t', '200', '-v', 'threadtime']);
  assert.equal(calls.at(-1)?.options.maxBuffer, 4 * 1024 * 1024);
  const before = calls.length;
  await assert.rejects(adb.boundedLogs('test', 1001)); await assert.rejects(adb.launch('test', 'bad;command'));
  await assert.rejects(adb.launch('test', 'com.example.app', undefined, '.Outer$Inner'));
  assert.equal(calls.length, before);
});
test('adapter preflight catches missing APKs before execution and artifacts never overwrite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mobileflow-workflow-'));
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const actions = new AndroidWorkflowActions({ screenshot: async () => png } as unknown as AdbClient, directory);
  const signal = new AbortController().signal;
  await assert.rejects(actions.preflight(createBuiltin('install-launch', 'com.example.app', join(directory, 'missing.apk')), device, signal), /Cannot read APK/);
  await writeFile(join(directory, 'fixture.apk'), 'test');
  await actions.preflight(createBuiltin('install-launch', 'com.example.app', join(directory, 'fixture.apk')), device, signal);
  const runId = randomUUID();
  const first = await actions.execute({ type: 'screenshot' }, device, runId, 0, signal);
  assert.deepEqual(await readFile(first.artifact!), png);
  await assert.rejects(actions.execute({ type: 'screenshot' }, device, runId, 0, signal), /EEXIST/);
  await assert.rejects(actions.execute({ type: 'screenshot' }, device, '../escape', 0, signal), /identity/);
  assert.deepEqual(await readFile(first.artifact!), png);
});
test('all three built-ins validate and exclude destructive or unbounded actions', () => {
  for (const id of ['install-launch', 'restart-inspect', 'debug-snapshot']) {
    const definition = createBuiltin(id, 'com.example.app', join(tmpdir(), 'fixture.apk'));
    assert.deepEqual(validateWorkflow(definition), definition);
    assert.ok(!definition.steps.some(step => (step.type as string) === 'clearData'));
  }
});
