import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DeviceManager } from '../src/core/DeviceManager';
import { Device } from '../src/core/Device';
const android: Device = { id: 'android:a', serial: 'a', name: 'Android', platform: 'android', type: 'physical', state: 'online' };
const ios: Device = { ...android, id: 'ios:a', platform: 'ios', state: 'unknown', authorization: 'unknown' };
const store = () => ({ get: () => undefined, set: async () => {} });
test('optional iOS discovery failure does not interrupt selected Android or hide its health', async () => {
  const manager = new DeviceManager([{ platform: 'android', discover: async () => [android] }, { platform: 'ios', discover: async () => { throw new Error('iOS runtime unavailable'); } }], store());
  await manager.refresh(); await manager.select(android.id); await manager.refresh();
  assert.equal(manager.activeDevice?.id, android.id); assert.equal(manager.providerErrors.get('ios'), 'iOS runtime unavailable');
  const health = manager.providerErrors as Map<string, string>; health.clear(); assert.equal(manager.providerErrors.size, 1);
  manager.dispose();
});
test('selected provider failure remains fatal, removes stale rows and preserves saved selection', async () => {
  let fail = false; let saved: string | undefined;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { if (fail) throw new Error('ADB failed'); return [android]; } }, { platform: 'ios', discover: async () => [ios] }], { get: () => saved, set: async id => { saved = id; } });
  await manager.refresh(); await manager.select(android.id); fail = true;
  await assert.rejects(manager.refresh(), /ADB failed/); assert.equal(saved, android.id); assert.equal(manager.activeDevice, undefined);
  fail = false; await manager.refresh(); assert.equal((manager.activeDevice as Device | undefined)?.id, android.id); manager.dispose();
});
test('discovery-only iPhone cannot be selected as an authorized execution target', async () => {
  const manager = new DeviceManager([{ platform: 'ios', discover: async () => [ios] }], store());
  await manager.refresh(); await assert.rejects(manager.select(ios.id), /authorization has not been verified/);
  assert.equal(manager.activeDevice, undefined); manager.dispose();
});


test('targeted refresh is independent of slow iOS and older full results cannot overwrite newer Android discovery', async () => {
  let finishIos!: (devices: Device[]) => void; let androidCalls = 0;
  const manager = new DeviceManager([{ platform: 'android', discover: async () => { androidCalls++; return [{ ...android, name: `generation-${androidCalls}` }]; } },
    { platform: 'ios', discover: () => new Promise<Device[]>(resolve => { finishIos = resolve; }) }], store());
  const full = manager.refresh(); await new Promise(resolve => setImmediate(resolve));
  await manager.refresh('android'); assert.equal(androidCalls, 2); assert.equal(manager.devices[0].name, 'generation-2');
  finishIos([ios]); await full;
  assert.equal(manager.devices.find(device => device.platform === 'android')?.name, 'generation-2');
  assert.equal(manager.devices.filter(device => device.platform === 'ios').length, 1); manager.dispose();
});
test('targeted Android disconnect does not clear or replace unrelated provider rows', async () => {
  let items = [android];
  const manager = new DeviceManager([{ platform: 'android', discover: async () => items }, { platform: 'ios', discover: async () => [ios] }], store());
  await manager.refresh(); await manager.select(android.id); items = [];
  await manager.refresh('android'); assert.equal(manager.activeDevice, undefined); assert.deepEqual(manager.devices, [ios]);
  await assert.rejects(manager.refresh('unknown'), /No discovery provider/); manager.dispose();
});
