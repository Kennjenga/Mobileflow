import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capabilitiesFor, requireAndroidCapability } from '../src/core/DeviceCapabilities';
import { Device } from '../src/core/Device';
import { DeviceOperationCoordinator } from '../src/workflows/DeviceOperationCoordinator';
import { DeviceError } from '../src/utils/deviceError';
import { userError } from '../src/utils/userError';
const android: Device = { id: 'android:same', serial: 'same', name: 'Android', platform: 'android', type: 'physical', state: 'online' };
const ios: Device = { ...android, id: 'ios:same', platform: 'ios' };
test('capability gates fail closed for iOS, unknown platforms and forged capabilities', () => {
  assert.equal(capabilitiesFor(android).installApk, true);
  for (const target of [ios, { ...ios, platform: 'other' }, { ...ios, capabilities: capabilitiesFor(android) }]) {
    assert.equal(capabilitiesFor(target).installApk, false);
    for (const operation of ['screenshot', 'installApk', 'clearAppData', 'logs', 'workflows'] as const)
      assert.throws(() => requireAndroidCapability(target, operation), DeviceError);
  }
});
test('physical leases span backend and transport, without cross-platform serial collisions', () => {
  const coordinator = new DeviceOperationCoordinator();
  const legacy = coordinator.acquire('same');
  assert.throws(() => coordinator.acquire(android), /busy/);
  const releaseIos = coordinator.acquire(ios);
  assert.throws(() => coordinator.acquire({ ...ios, backend: { id: 'future', transport: 'network' } }), /busy/);
  releaseIos(); legacy(); legacy();
  coordinator.acquire(android)();
});
test('typed iOS errors bypass Android error guessing and never expose raw diagnostics', () => {
  const error = new DeviceError('runtimeUnavailable', 'iOS runtime unavailable. Configure WSL and Python.');
  assert.equal(userError(error), error.message);
});
