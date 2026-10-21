import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRolloutAction, findStagedReleases, readStagedReleases, StagedRelease, updateRollout } from '../src/publish/playRollout';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/xyz.kennbuilds.app';
const NOTES = [{ language: 'en-US', text: 'Faster startup' }];
const TRACKS = [
  { track: 'production', releases: [{ versionCodes: ['45'], status: 'completed' }, { versionCodes: ['46'], status: 'inProgress', userFraction: 0.1, name: '1.2.0', releaseNotes: NOTES }] },
  { track: 'beta', releases: [{ versionCodes: ['47'], status: 'halted', userFraction: 0.2 }] },
  { track: 'internal', releases: [{ versionCodes: ['48'], status: 'draft' }] }
];

/** Fake Android Publisher API for track reads and updates; records every call. */
function fakeGoogle(options: { production?: unknown; failPut?: unknown } = {}) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(API, '');
    calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (method === 'POST' && path === '/edits') return json(200, { id: 'e1' });
    if (method === 'GET' && path === '/edits/e1/tracks') return json(200, { tracks: TRACKS });
    if (method === 'GET' && path === '/edits/e1/tracks/production') return json(200, options.production ?? TRACKS[0]);
    if (method === 'PUT' && path === '/edits/e1/tracks/production') return options.failPut ? json(400, options.failPut) : json(200, calls.at(-1)!.body);
    if (method === 'POST' && path === '/edits/e1:commit') return json(200, {});
    if (method === 'DELETE' && path === '/edits/e1') return new Response('', { status: 204 });
    return json(404, { error: { message: `Unexpected ${method} ${path}` } });
  }) as unknown as typeof fetch;
  return { calls, impl, sequence: () => calls.map(call => `${call.method} ${call.path}`) };
}
const production: StagedRelease = { track: 'production', versionCodes: ['46'], status: 'inProgress', userFraction: 0.1, name: '1.2.0' };

test('staged releases are found on every track; completed and draft releases are ignored', () => {
  assert.deepEqual(findStagedReleases(TRACKS), [production, { track: 'beta', versionCodes: ['47'], status: 'halted', userFraction: 0.2 }]);
  assert.deepEqual(findStagedReleases([{ track: 'production', releases: [{ versionCodes: ['1'], status: 'completed' }] }, {}]), []);
});

test('rollout actions follow Google Play rules and keep the release notes and name', () => {
  const release = TRACKS[0].releases[1];
  assert.deepEqual(applyRolloutAction(release, { kind: 'increase', fraction: 0.5 }), { ...release, userFraction: 0.5 });
  assert.deepEqual(applyRolloutAction(release, { kind: 'halt' }), { ...release, status: 'halted' });
  assert.deepEqual(applyRolloutAction({ ...release, status: 'halted' }, { kind: 'resume' }), release);
  assert.deepEqual(applyRolloutAction({ ...release, status: 'halted' }, { kind: 'increase', fraction: 0.2 }), { ...release, userFraction: 0.2 });
  const completed = applyRolloutAction(release, { kind: 'complete' });
  assert.deepEqual(completed, { versionCodes: ['46'], status: 'completed', name: '1.2.0', releaseNotes: NOTES }); assert.ok(!('userFraction' in completed));
  assert.throws(() => applyRolloutAction(release, { kind: 'increase', fraction: 0.1 }), /already at 10%.*only allows increasing/);
  assert.throws(() => applyRolloutAction(release, { kind: 'increase', fraction: 1 }), /below 100%/);
  assert.throws(() => applyRolloutAction(release, { kind: 'resume' }), /Only a halted rollout/);
  assert.throws(() => applyRolloutAction({ ...release, status: 'halted' }, { kind: 'halt' }), /Only a rollout that is in progress/);
  assert.throws(() => applyRolloutAction({ versionCodes: ['45'], status: 'completed' }, { kind: 'complete' }), /Only a staged rollout/);
});

test('listing rollouts is read-only: the edit is discarded, never committed', async () => {
  const google = fakeGoogle();
  const staged = await readStagedReleases('xyz.kennbuilds.app', 'token', { fetch: google.impl });
  assert.equal(staged.length, 2);
  assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/tracks', 'DELETE /edits/e1']);
});

test('halting re-reads the track, sends only the changed release and commits', async () => {
  const google = fakeGoogle();
  const updated = await updateRollout('xyz.kennbuilds.app', production, { kind: 'halt' }, 'token', { fetch: google.impl });
  assert.equal(updated.status, 'halted');
  assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/tracks/production', 'PUT /edits/e1/tracks/production', 'POST /edits/e1:commit']);
  assert.deepEqual(google.calls[2].body, { track: 'production', releases: [{ versionCodes: ['46'], status: 'halted', userFraction: 0.1, name: '1.2.0', releaseNotes: NOTES }] });
});

test('a release that changed since it was listed is refused, and the edit is discarded', async () => {
  let google = fakeGoogle({ production: { track: 'production', releases: [{ versionCodes: ['46'], status: 'inProgress', userFraction: 0.5 }] } });
  await assert.rejects(updateRollout('xyz.kennbuilds.app', production, { kind: 'increase', fraction: 0.2 }, 'token', { fetch: google.impl }), /changed in Play Console since it was listed \(now inProgress at 50%\)/);
  assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/tracks/production', 'DELETE /edits/e1']);

  google = fakeGoogle({ production: { track: 'production', releases: [{ versionCodes: ['45'], status: 'completed' }] } });
  await assert.rejects(updateRollout('xyz.kennbuilds.app', production, { kind: 'halt' }, 'token', { fetch: google.impl }), /no longer on the production track/);
  assert.equal(google.sequence().at(-1), 'DELETE /edits/e1');

  google = fakeGoogle({ failPut: { error: { code: 400, message: 'Release fraction must be greater than the current fraction.' } } });
  await assert.rejects(updateRollout('xyz.kennbuilds.app', production, { kind: 'complete' }, 'token', { fetch: google.impl }), /Google Play: Release fraction/);
  assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/tracks/production', 'PUT /edits/e1/tracks/production', 'DELETE /edits/e1']);
});
