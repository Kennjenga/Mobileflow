import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { AdbClient } from '../src/platforms/android/AdbClient';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { EmulatorManager } from '../src/platforms/android/EmulatorManager';
import { LogcatSession } from '../src/platforms/android/LogcatSession';
import { CommandCancelled } from '../src/utils/processRunner';

const resolver = () => new ToolResolver(() => ({ adbPath: process.execPath, emulatorPath: process.execPath }), {}, process.platform, async () => true);
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255, 13, 10]);
test('screenshot preserves binary bytes and rejects invalid output', async () => {
  const adb = new AdbClient(resolver(), { run: async (_file, args) => {
    assert.deepEqual(args, ['-s', 'phone-b', 'exec-out', 'screencap', '-p']);
    return { stdout: png, stderr: Buffer.alloc(0) };
  } });
  assert.deepEqual(await adb.screenshot('phone-b'), png);
  const bad = new AdbClient(resolver(), { run: async () => ({ stdout: Buffer.from('error'), stderr: Buffer.alloc(0) }) });
  await assert.rejects(bad.screenshot('phone-b'), /invalid PNG/);
});
test('APK installs and data clearing explicitly target their serial', async () => {
  const calls: readonly string[][] = [];
  const mutable = calls as string[][];
  const adb = new AdbClient(resolver(), { run: async (_file, args, options) => {
    mutable.push([...args]);
    if (args.includes('install')) assert.equal(options?.timeoutMs, 120_000);
    return { stdout: Buffer.from('Success\n'), stderr: Buffer.alloc(0) };
  } });
  await adb.install('phone-b', 'C:\\my apps\\app.apk');
  await adb.clearData('phone-b', 'com.example.app');
  await assert.rejects(adb.clearData('phone-b', 'com.app;reboot'), /Invalid/);
  assert.deepEqual(calls, [
    ['-s', 'phone-b', 'install', '-r', 'C:\\my apps\\app.apk'],
    ['-s', 'phone-b', 'shell', 'pm', 'clear', 'com.example.app']
  ]);
});
test('ADB success exit codes still require operation success output', async () => {
  const adb = new AdbClient(resolver(), { run: async () => ({ stdout: Buffer.from('Failure [INSTALL_FAILED_INVALID_APK]'), stderr: Buffer.alloc(0) }) });
  await assert.rejects(adb.install('phone', 'app.apk'), /INSTALL_FAILED_INVALID_APK/);
  await assert.rejects(adb.clearData('phone', 'com.example.app'), /Clear application data failed/);
});

function fakeChild() {
  const child = new EventEmitter() as ChildProcess;
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let killed = false;
  child.kill = () => { killed = true; child.emit('close', null, 'SIGTERM'); return true; };
  return { child, killed: () => killed };
}
test('Logcat streams asynchronously, targets its serial, stops and handles errors', async () => {
  const first = fakeChild(); let text = ''; let argsSeen: readonly string[] = [];
  const logs = new LogcatSession(new AdbClient(resolver(), { run: async () => { throw new Error('unused'); } }), (_file, args) => { argsSeen = args; return first.child; }, data => { text += data; });
  await logs.start('phone-b');
  assert.deepEqual(argsSeen, ['-s', 'phone-b', 'logcat', '-v', 'threadtime']);
  (first.child.stdout as PassThrough).write('hello\n');
  assert.match(text, /hello/);
  logs.stop(); assert.ok(first.killed()); assert.equal(logs.serial, undefined);
  logs.dispose(); await assert.rejects(logs.start('phone-b'), /stopped/);
  const failed = fakeChild();
  const session = new LogcatSession(new AdbClient(resolver(), { run: async () => { throw new Error('unused'); } }), () => failed.child, data => { text += data; });
  await session.start('phone'); failed.child.emit('error', new Error('spawn failed'));
  assert.match(text, /spawn failed/); assert.equal(session.serial, undefined); session.dispose();
});
test('stopping Logcat during executable resolution cancels pending startup', async () => {
  const child = fakeChild();
  const logs = new LogcatSession(new AdbClient(resolver(), { run: async () => { throw new Error('unused'); } }), () => child.child, () => {});
  const pending = logs.start('phone'); logs.stop(); await pending;
  assert.ok(child.killed()); assert.equal(logs.serial, undefined); logs.dispose();
});
test('emulator listing filters diagnostics and launch failures are reported', async () => {
  const child = fakeChild();
  const emulators = new EmulatorManager(resolver(), { run: async (_file, args) => {
    assert.deepEqual(args, ['-list-avds']);
    return { stdout: Buffer.from('Pixel_9\r\nINFO | diagnostic\r\nTablet\r\n'), stderr: Buffer.alloc(0) };
  } }, (_file, args) => {
    assert.deepEqual(args, ['-avd', 'Pixel_9']);
    setImmediate(() => child.child.emit('error', new Error('GPU unavailable')));
    return child.child;
  });
  assert.deepEqual(await emulators.list(), [{ name: 'Pixel_9' }, { name: 'Tablet' }]);
  await assert.rejects(emulators.launch('Pixel_9', () => {}), /GPU unavailable/);
  await assert.rejects(emulators.launch('Pixel_9;reboot', () => {}), /Invalid emulator/);
  await assert.rejects(emulators.launch('Missing', () => {}), /no longer available/);
});

test('APK cancellation reaches the process executor without changing the selected serial', async () => {
  const controller = new AbortController();
  const adb = new AdbClient(resolver(), { run: async (_file, args, options) => {
    assert.equal(args[1], 'phone-b'); assert.equal(options?.signal, controller.signal);
    return { stdout: Buffer.from('Success\n'), stderr: Buffer.alloc(0) };
  } });
  await adb.install('phone-b', 'app.apk', controller.signal);
  controller.abort(); await assert.rejects(adb.install('phone-b', 'app.apk', controller.signal), CommandCancelled);
});

test('cancelling emulator startup stops only its owned child', async () => {
  const fake = fakeChild(); const controller = new AbortController(); let stopped: ChildProcess | undefined;
  const emulator = new EmulatorManager(resolver(), { run: async () => ({ stdout: Buffer.from('Test_AVD'), stderr: Buffer.alloc(0) }) }, () => {
    setImmediate(() => controller.abort()); return fake.child;
  }, child => { stopped = child; child.kill(); });
  await assert.rejects(emulator.launch('Test_AVD', () => {}, controller.signal), CommandCancelled);
  assert.equal(stopped, fake.child); assert.ok(fake.killed());
});

test('emulator shutdown targets one emulator and rejects physical or malformed serials', async () => {
  const calls: string[][] = [];
  const controller = new AbortController();
  const adb = new AdbClient(resolver(), { run: async (_file, args, options) => {
    calls.push([...args]); assert.equal(options?.signal, controller.signal); assert.equal(options?.timeoutMs, 10_000);
    return { stdout: Buffer.from('OK\n'), stderr: Buffer.alloc(0) };
  } });
  await adb.stopEmulator('emulator-5554', controller.signal);
  assert.deepEqual(calls, [['-s', 'emulator-5554', 'emu', 'kill']]);
  for (const serial of ['phone', '-e', 'emulator-5554;reboot', 'emulator-', 'emulator-5554\n']) await assert.rejects(adb.stopEmulator(serial), /emulator serial/);
  assert.equal(calls.length, 1);
  controller.abort(); await assert.rejects(adb.stopEmulator('emulator-5554', controller.signal), CommandCancelled);
  assert.equal(calls.length, 1);
});
