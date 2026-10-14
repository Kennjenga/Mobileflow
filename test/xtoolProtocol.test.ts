import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XtoolResolver } from '../src/platforms/ios/XtoolResolver';
import { parseSupervisorReply, supervisorCommand } from '../src/platforms/ios/XtoolTransport';
import { DeviceError } from '../src/utils/deviceError';
const runtime = { kind: 'wsl' as const, tool: '/tools/xtool', python: '/usr/bin/python3', agent: '/mnt/d/project/agent.py', distribution: 'Ubuntu' };
test('WSL command uses argv without shell and rejects arbitrary operations', () => {
  const command = supervisorCommand(runtime, 'devices');
  assert.equal(command.file, 'wsl.exe'); assert.deepEqual(command.args, ['--distribution', 'Ubuntu', '--exec', '/usr/bin/python3', '/mnt/d/project/agent.py', '--tool', '/tools/xtool', '--operation', 'devices', '--require-usbmuxd']);
  assert.throws(() => supervisorCommand(runtime, 'install' as any), DeviceError);
});
test('supervisor replies reject false success, invalid schema, cancellation and output overflow', () => {
  const reply = { version: 1, status: 'ok', stdout: 'xtool 1.21.0', code: 0 };
  assert.equal(parseSupervisorReply(JSON.stringify(reply)).stdout, reply.stdout);
  for (const value of [null, [], { ...reply, code: 1 }, { ...reply, status: 'failed' }, { ...reply, extra: true }, { ...reply, stdout: 'x'.repeat(65537) }, { ...reply, version: 2 }, { ...reply, code: '0' }])
    assert.throws(() => parseSupervisorReply(JSON.stringify(value)));
  assert.throws(() => parseSupervisorReply(JSON.stringify({ ...reply, status: 'cancelled' })), /cancelled/);
  assert.throws(() => parseSupervisorReply(JSON.stringify({ ...reply, status: 'timeout' })), /timed out/);
});
test('resolver validates configuration before spawning and rejects Docker internal distributions', async () => {
  let calls = 0; const executor = { run: async () => { calls++; return { stdout: Buffer.from('/mapped/agent.py\n'), stderr: Buffer.alloc(0) }; } };
  for (const config of [{ enabled: true }, { enabled: true, path: 'relative' }, { enabled: true, path: '/xtool', distribution: '--exec' }, { enabled: true, path: '/xtool', distribution: 'docker-desktop' }, { enabled: true, path: '/xtool', distribution: 'Ubuntu', pythonPath: 'relative' }])
    await assert.rejects(new XtoolResolver(() => config, executor, 'D:\\mobileflow\\resources\\ios\\xtool-agent.py', 'win32').resolve());
  assert.equal(calls, 0);
  const resolver = new XtoolResolver(() => ({ enabled: true, path: '/xtool', distribution: 'Ubuntu' }), executor, 'D:\\mobileflow\\resources\\ios\\xtool-agent.py', 'win32');
  assert.equal((await resolver.resolve()).agent, '/mapped/agent.py'); await resolver.resolve(); assert.equal(calls, 1);
});
test('resolver maps Windows paths with fixed wslpath argv and masks external failures', async () => {
  const calls: unknown[] = [];
  const resolver = new XtoolResolver(() => ({ enabled: true, path: '/xtool', distribution: 'Ubuntu' }), { run: async (file, args) => { calls.push([file, args]); throw new Error('secret-token ENOENT'); } }, 'D:\\mobileflow\\resources\\ios\\xtool-agent.py', 'win32');
  await assert.rejects(resolver.resolve(), error => error instanceof DeviceError && !error.message.includes('secret-token'));
  assert.deepEqual((calls[0] as any)[1].slice(0, 6), ['--distribution', 'Ubuntu', '--exec', '/usr/bin/wslpath', '-a', '-u']);
});


test('missing USB service is reported as unavailable rather than successful empty discovery', () => {
  assert.throws(() => parseSupervisorReply(JSON.stringify({ version: 1, status: 'unavailable', stdout: '', code: 1 })), error => error instanceof DeviceError && error.code === 'runtimeUnavailable' && /Start usbmuxd/.test(error.message));
});
