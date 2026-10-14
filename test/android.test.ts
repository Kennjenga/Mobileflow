import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AdbClient, deviceArgs, parseAdbDevices, validPackageId } from '../src/platforms/android/AdbClient';
import { ToolResolver } from '../src/platforms/android/toolResolver';
import { CommandCancelled, ProcessRunner, ProcessFailure } from '../src/utils/processRunner';
import { once } from 'node:events';

test('parses multiple devices and connection states', () => {
  const devices = parseAdbDevices('List of devices attached\r\nphone1 device product:p model:Pixel_9 transport_id:1\r\nemulator-5554 offline\r\nphone2 unauthorized\r\nphone3 recovery\r\n');
  assert.deepEqual(devices.map(d => d.state), ['online', 'offline', 'unauthorized', 'unknown']);
  assert.equal(devices[0].name, 'Pixel 9');
  assert.equal(devices[1].type, 'emulator');
  assert.equal(devices[0].type, 'physical');
  assert.equal(parseAdbDevices('List of devices attached\n\n').length, 0);
});
test('serial targeting and package validation prevent command injection', () => {
  assert.deepEqual(deviceArgs('192.168.1.2:5555', ['install', 'C:\\my apps\\a.apk']), ['-s', '192.168.1.2:5555', 'install', 'C:\\my apps\\a.apk']);
  assert.throws(() => deviceArgs('-d', []));
  assert.throws(() => deviceArgs('one two', []));
  assert.equal(validPackageId('com.example_app.Main'), true);
  for (const value of ['com.app;reboot', 'com app', 'com', 'com..app', 'com.app\n']) assert.equal(validPackageId(value), false);
});
test('missing tools produce actionable errors', async () => {
  const resolver = new ToolResolver(() => ({}), {}, process.platform, async () => false);
  await assert.rejects(resolver.resolve('adb'), /mobileflow.sdkPath/);
  await assert.rejects(resolver.resolve('emulator'), /mobileflow.emulatorPath/);
});
test('configured executable takes priority and invalid explicit path fails', async () => {
  const resolver = new ToolResolver(() => ({ adbPath: process.execPath }), {}, process.platform, async p => p === process.execPath);
  assert.equal(await resolver.resolve('adb'), process.execPath);
  const missing = new ToolResolver(() => ({ adbPath: 'relative' }), {}, process.platform, async () => true);
  await assert.rejects(missing.resolve('adb'), /absolute path/);
});
test('ADB discovery uses argument arrays and propagates failures', async () => {
  const resolver = new ToolResolver(() => ({ adbPath: process.execPath }), {}, process.platform, async () => true);
  const adb = new AdbClient(resolver, { run: async (file, args) => {
    assert.equal(file, process.execPath); assert.deepEqual(args, ['devices', '-l']);
    return { stdout: Buffer.from('List of devices attached\none device'), stderr: Buffer.alloc(0) };
  } });
  assert.equal((await adb.discover())[0].serial, 'one');
  const failed = new AdbClient(resolver, { run: async () => { throw new Error('failed'); } });
  await assert.rejects(failed.discover(), /failed/);
});
test('process runner preserves literal arguments and binary output', async () => {
  const runner = new ProcessRunner();
  try {
    const literal = 'space ; & $(anything)';
    const result = await runner.run(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', literal]);
    assert.equal(result.stdout.toString(), literal);
  } finally { runner.dispose(); }
});
test('process runner handles missing executable, failure, timeout, and disposal', async () => {
  const runner = new ProcessRunner();
  await assert.rejects(runner.run('mobileflow-tool-that-does-not-exist', []), (e: ProcessFailure) => e.code === 'ENOENT');
  await assert.rejects(runner.run(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(7)']), /bad/);
  await assert.rejects(runner.run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 100 }), (e: ProcessFailure) => e.timedOut);
  runner.dispose();
  await assert.rejects(runner.run(process.execPath, []), /stopped/);
});

test('cancellation prevents startup and terminates a running owned command', async () => {
  const runner = new ProcessRunner();
  try {
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(runner.run('must-not-start', [], { signal: cancelled.signal }), CommandCancelled);
    const controller = new AbortController();
    const pending = runner.run(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, CommandCancelled);
    const result = await runner.run(process.execPath, ['-e', 'process.stdout.write("still usable")']);
    assert.equal(result.stdout.toString(), 'still usable');
  } finally { runner.dispose(); }
});

test('Windows disposal terminates an opted-in owned child process tree', { skip: process.platform !== 'win32' }, async () => {
  const runner = new ProcessRunner();
  const parent = runner.stream(process.execPath, ['-e', 'const c=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); console.log(c.pid); setInterval(()=>{},1000);'], { killProcessTree: true });
  let descendant: number | undefined;
  try {
    const [chunk] = await once(parent.stdout!, 'data');
    descendant = Number(String(chunk).trim());
    assert.ok(Number.isInteger(descendant) && descendant > 0);
    const closed = once(parent, 'close');
    runner.dispose(); await closed;
    let alive = true;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { process.kill(descendant, 0); } catch { alive = false; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(alive, false, 'Owned descendant must terminate with its launcher');
  } finally {
    runner.dispose();
    if (descendant) { try { process.kill(descendant); } catch {} }
  }
});
