import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { XtoolTransport } from '../src/platforms/ios/XtoolTransport';
import { XtoolRuntime } from '../src/platforms/ios/XtoolResolver';
import { CommandCancelled } from '../src/utils/processRunner';
async function fixture(mode: string): Promise<XtoolRuntime> {
  const root = await mkdtemp(join(tmpdir(), 'mobileflow-ios-transport-'));
  const agent = join(root, 'supervisor fixture.cjs');
  await writeFile(agent, `const mode=${JSON.stringify(mode)};const reply=status=>JSON.stringify({version:1,status,stdout:'Phone caf?',code:0});
if(mode==='success'){const data=Buffer.from(reply('ok'));const index=data.indexOf(Buffer.from('?'));process.stdout.write(data.subarray(0,index+1));setTimeout(()=>process.stdout.end(data.subarray(index+1)),20);}
else if(mode==='invalid'){console.log('not JSON');}
else if(mode==='overflow'){process.stdout.write('x'.repeat(300000));process.stdin.resume();process.stdin.on('end',()=>{console.log(reply('overflow'));});}
else if(mode==='forced'){setInterval(()=>{},1000);process.stdin.resume();}
else {process.stdin.resume();process.stdin.on('end',()=>{console.log(reply('cancelled'));});}`);
  return { kind: 'local', python: process.execPath, agent, tool: '/unused-read-only-fixture' };
}
test('transport preserves split UTF-8 and reports real supervisor startup/protocol failures', async () => {
  const transport = new XtoolTransport();
  try {
    const reply = await transport.run(await fixture('success'), 'devices'); assert.equal(reply.stdout, 'Phone caf?');
    await assert.rejects(transport.run(await fixture('invalid'), 'devices'), /invalid response/);
    const runtime = await fixture('success'); runtime.python = join(tmpdir(), 'mobileflow-absent-python-executable');
    await assert.rejects(transport.run(runtime, 'version'), /Cannot start/);
  } finally { transport.dispose(); }
});
test('transport cancellation waits for EOF cleanup acknowledgement and allows retry', async () => {
  const transport = new XtoolTransport(); const controller = new AbortController();
  try {
    const pending = transport.run(await fixture('hang'), 'devices', controller.signal);
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(pending, CommandCancelled);
    assert.equal((await transport.run(await fixture('success'), 'version')).stdout, 'Phone caf?');
    await assert.rejects(transport.run(await fixture('success'), 'devices', AbortSignal.abort()), CommandCancelled);
  } finally { transport.dispose(); }
});
test('transport timeout, output limits and disposal stop only owned supervisor sessions', async () => {
  const transport = new XtoolTransport(undefined, 300, 1000);
  try {
    await assert.rejects(transport.run(await fixture('hang'), 'devices'), error => error instanceof Error && /time|cancelled/.test(error.message));
    await assert.rejects(transport.run(await fixture('overflow'), 'devices'));
  } finally { transport.dispose(); }
  const disposable = new XtoolTransport(); const pending = disposable.run(await fixture('hang'), 'devices');
  disposable.dispose(); await assert.rejects(pending, CommandCancelled);
  await assert.rejects(disposable.run(await fixture('success'), 'version'), CommandCancelled);
});
test('missing cleanup acknowledgement reports cleanup unverified instead of successful cancellation', async () => {
  const transport = new XtoolTransport(undefined, 100, 150);
  try { await assert.rejects(transport.run(await fixture('forced'), 'devices'), /cleanup is unverified/); }
  finally { transport.dispose(); }
});
