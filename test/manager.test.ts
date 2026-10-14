import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Device } from '../src/core/Device';
import { DeviceManager } from '../src/core/DeviceManager';

const device = (serial: string, state: Device['state'] = 'online'): Device => ({ id: `android:${serial}`, serial, name: serial, platform: 'android', type: 'physical', state });
test('multiple devices are independently selected, persisted, and restored', async () => {
  let saved: string | undefined;
  const store = { get: () => saved, set: async (id: string | undefined) => { saved = id; } };
  const provider = { platform: 'android', discover: async () => [device('a'), device('b')] };
  const manager = new DeviceManager([provider], store);
  await manager.refresh();
  assert.equal(Boolean(manager.activeDevice), false);
  await manager.select('android:b');
  assert.equal(manager.activeDevice?.serial, 'b');
  assert.equal(saved, 'android:b');
  const restored = new DeviceManager([provider], store);
  await restored.refresh();
  assert.equal(restored.activeDevice?.serial, 'b');
  await manager.select('android:a');
  assert.equal(manager.activeDevice?.serial, 'a');
  manager.dispose(); restored.dispose();
});
test('disconnected and unavailable devices clear active selection', async () => {
  let items = [device('a'), device('b', 'unauthorized')];
  let saved: string | undefined;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => items }], { get: () => saved, set: async id => { saved = id; } });
  await manager.refresh();
  await assert.rejects(manager.select('android:b'), /online device/);
  await manager.select('android:a');
  items = [device('a', 'offline')];
  await manager.refresh();
  assert.equal(manager.activeDevice, undefined);
  assert.equal(saved, undefined);
  await assert.rejects(manager.select('android:missing'));
  manager.dispose();
});
test('refresh failure removes stale devices and coalesces simultaneous refreshes', async () => {
  let fail = false;
  let calls = 0;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { calls++; if (fail) throw new Error('discovery failed'); return [device('a')]; } }], { get: () => undefined, set: async () => {} });
  await Promise.all([manager.refresh(), manager.refresh()]);
  assert.equal(calls, 1);
  fail = true;
  await assert.rejects(manager.refresh(), /discovery failed/);
  assert.equal(manager.devices.length, 0);
  manager.dispose();
});

test('temporary discovery failure preserves selection, but confirmed disconnect requires reselection', async () => {
  let fail = false; let items = [device('a')]; let saved: string | undefined;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { if (fail) throw new Error('ADB temporarily unavailable'); return items; } }], { get: () => saved, set: async id => { saved = id; } });
  await manager.refresh(); await manager.select('android:a');
  fail = true; await assert.rejects(manager.refresh());
  assert.equal(manager.activeDevice, undefined); assert.equal(saved, 'android:a');
  fail = false; await manager.refresh(); assert.equal((manager.activeDevice as Device | undefined)?.serial, 'a');
  items = []; await manager.refresh(); assert.equal(saved, undefined);
  items = [device('a')]; await manager.refresh(); assert.equal(manager.activeDevice, undefined);
  manager.dispose();
});
