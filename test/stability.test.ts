import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectionMonitor } from '../src/core/ConnectionMonitor';
import { cancellableWait, CommandCancelled, ProcessFailure } from '../src/utils/processRunner';
import { userError } from '../src/utils/userError';

test('connection monitor avoids overlap, recovers from failure, and stops after disposal', async () => {
  let enabled = false; let calls = 0; let running = 0; let overlap = false;
  const monitor = new ConnectionMonitor(() => enabled, async () => {
    calls++; running++; if (running > 1) overlap = true;
    await new Promise(resolve => setTimeout(resolve, 20)); running--;
    if (calls === 1) throw new Error('temporary failure');
  }, 5);
  try {
    monitor.start(); monitor.start();
    await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(calls, 0);
    enabled = true;
    await new Promise(resolve => setTimeout(resolve, 110));
    assert.ok(calls >= 2); assert.equal(overlap, false);
    monitor.dispose(); const stoppedAt = calls;
    await new Promise(resolve => setTimeout(resolve, 40)); assert.equal(calls, stoppedAt);
  } finally { monitor.dispose(); }
});

test('errors give actionable recovery guidance while retaining full diagnostics separately', () => {
  assert.match(userError(new ProcessFailure('timeout', undefined, true)), /too long.*retry/);
  assert.match(userError(new Error('device unauthorized')), /Unlock.*USB debugging/);
  assert.match(userError(new Error('device offline')), /reconnect/);
  assert.match(userError(new Error("device 'abc' not found")), /select it again/);
  assert.match(userError(new Error('INSTALL_FAILED_UPDATE_INCOMPATIBLE')), /same key/);
  assert.match(userError(new Error('INSTALL_FAILED_VERSION_DOWNGRADE')), /version code/);
  assert.match(userError(new Error('INSTALL_FAILED_INSUFFICIENT_STORAGE')), /Free some storage/);
  assert.match(userError(new Error('INSTALL_PARSE_FAILED_NOT_APK')), /valid built Android APK/);
  assert.match(userError(new Error('Broken AVD system path')), /matching image/);
  assert.ok(userError(new Error('x'.repeat(1000))).length < 450);
});

test('cancelling discovery releases one waiter while another still receives its result', async () => {
  let complete!: (value: string) => void;
  const shared = new Promise<string>(resolve => { complete = resolve; });
  const cancelled = new AbortController();
  const first = cancellableWait(shared, cancelled.signal);
  const second = cancellableWait(shared, new AbortController().signal);
  cancelled.abort(); await assert.rejects(first, CommandCancelled);
  complete('connected'); assert.equal(await second, 'connected');
  const alreadyCancelled = new AbortController(); alreadyCancelled.abort();
  await assert.rejects(cancellableWait(Promise.reject(new Error('late discovery failure')), alreadyCancelled.signal), CommandCancelled);
});
