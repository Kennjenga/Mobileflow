import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXtoolDevices } from '../src/platforms/ios/XtoolDiscovery';
import { XtoolClient } from '../src/platforms/ios/XtoolClient';
import { XtoolResolver } from '../src/platforms/ios/XtoolResolver';
import { XtoolExecutor } from '../src/platforms/ios/XtoolTransport';
const udid = '00008110-001234567890ABCD';
const executor = { run: async () => { throw new Error('Unexpected runtime invocation'); } };
test('discovery parses USB identity, deduplicates and keeps authorization unknown', () => {
  const text = `Phone [usb]: ${udid}\nPhone [network]: ${udid}\nPhone [USB]: ${udid.toLowerCase()}\n`;
  const devices = parseXtoolDevices(text); assert.equal(devices.length, 1);
  assert.equal(devices[0].id, `ios:${udid}`); assert.equal(devices[0].state, 'unknown');
  assert.equal(devices[0].authorization, 'unknown'); assert.equal(devices[0].capabilities?.workflows, false);
  assert.deepEqual(parseXtoolDevices(`Phone [network]: ${udid}`), []); assert.deepEqual(parseXtoolDevices('\r\n'), []);
});
test('malformed, conflicting, oversized and control-character discovery output fails closed', () => {
  for (const text of ['Waiting for devices to be connected...', 'Phone [usb]: --help', `Phone\x1b [usb]: ${udid}`, `Phone [usb]: ${udid}\nOther [usb]: ${udid}`, 'x'.repeat(65537), '{"devices":[]}'])
    assert.throws(() => parseXtoolDevices(text));
});
test('disabled provider invokes no process; unsupported version invokes no discovery', async () => {
  const disabled = new XtoolClient(new XtoolResolver(() => ({}), executor, '/agent.py', 'linux'), { run: async () => { throw new Error('Must not run'); } });
  assert.deepEqual(await disabled.discover(), []);
  const calls: string[] = [];
  const enabled = new XtoolClient(new XtoolResolver(() => ({ enabled: true, path: '/xtool' }), executor, '/agent.py', 'linux'), { run: async (_runtime, operation) => { calls.push(operation); return { stdout: 'xtool 9.0.0' }; } });
  await assert.rejects(enabled.discover(), /Only xtool 1.21.0/); assert.deepEqual(calls, ['version']);
});
test('qualified version routes only read-only USB discovery and respects cancellation', async () => {
  const calls: string[] = [];
  const fake: XtoolExecutor = { run: async (_runtime, op) => { calls.push(op); return { stdout: op === 'version' ? 'xtool 1.21.0\n' : `Phone [usb]: ${udid}` }; } };
  const client = new XtoolClient(new XtoolResolver(() => ({ enabled: true, path: '/xtool' }), executor, '/agent.py', 'linux'), fake);
  assert.equal((await client.discover()).length, 1); assert.deepEqual(calls, ['version', 'devices']);
  const signal = AbortSignal.abort(); await assert.rejects(client.discover(signal), /cancelled/); assert.equal(calls.length, 2);
});
