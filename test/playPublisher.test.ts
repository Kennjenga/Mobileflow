import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { highestVersionCode, playError, publishBundle, PublishRequest, validatePublishRequest } from '../src/publish/playPublisher';
import { detectApplicationId, readRepositoryReleaseNotes } from '../src/publish/playProject';
import type { BuildProject } from '../src/build/projectBuild';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/xyz.kennbuilds.app';
const UPLOAD = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/xyz.kennbuilds.app';

/** A fake Android Publisher API that records calls and answers like Google's documented responses. */
function fakeGoogle(options: { tracks?: unknown[]; uploadedVersion?: number; fail?: { method: string; path: RegExp; status: number; body: unknown } } = {}) {
  const calls: { method: string; url: string; auth?: string; contentType?: string; body?: unknown }[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', headers = (init.headers ?? {}) as Record<string, string>;
    const body = init.body instanceof Uint8Array ? Buffer.from(init.body).toString() : typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, auth: headers.Authorization, contentType: headers['Content-Type'], body });
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (options.fail && method === options.fail.method && options.fail.path.test(url)) return json(options.fail.status, options.fail.body);
    if (method === 'POST' && url === `${API}/edits`) return json(200, { id: 'edit-1', expiryTimeSeconds: '1800000000' });
    if (method === 'GET' && url === `${API}/edits/edit-1/tracks`) return json(200, { kind: 'androidpublisher#tracksListResponse', tracks: options.tracks ?? [] });
    if (method === 'POST' && url === `${UPLOAD}/edits/edit-1/bundles?uploadType=media`) return json(200, { versionCode: options.uploadedVersion ?? 46, sha256: 'abc' });
    if (method === 'PUT' && url === `${API}/edits/edit-1/tracks/internal` || method === 'PUT' && url === `${API}/edits/edit-1/tracks/production`) return json(200, body);
    if (method === 'POST' && url === `${API}/edits/edit-1:commit`) return json(200, { id: 'edit-1' });
    if (method === 'DELETE' && url === `${API}/edits/edit-1`) return new Response('', { status: 204 });
    return json(404, { error: { code: 404, message: `Unexpected ${method} ${url}` } });
  }) as unknown as typeof fetch;
  return { calls, impl };
}
async function bundle() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow play publish-')));
  const file = join(root, 'app-release.aab'); await writeFile(file, 'AAB-BYTES');
  return { root, file, dispose: () => rm(root, { recursive: true, force: true }) };
}
const base = (file: string): PublishRequest => ({ packageName: 'xyz.kennbuilds.app', file, track: 'internal', status: 'completed', releaseNotes: [{ language: 'en-US', text: 'Bug fixes' }], expectedVersionCode: 46 });

test('publishing runs one Play edit: open, check tracks, upload, release to the track, commit', async () => {
  const b = await bundle(), google = fakeGoogle({ tracks: [{ track: 'internal', releases: [{ versionCodes: ['44'], status: 'completed' }] }, { track: 'production', releases: [{ versionCodes: ['45'], status: 'completed' }] }] });
  try {
    const steps: string[] = [];
    const result = await publishBundle(base(b.file), 'ya29.token', { fetch: google.impl, onStep: step => steps.push(step) });
    assert.deepEqual(result, { versionCode: 46, track: 'internal', status: 'completed' });
    assert.deepEqual(google.calls.map(call => `${call.method} ${call.url.replace(API, '').replace(UPLOAD, 'UPLOAD')}`),
      ['POST /edits', 'GET /edits/edit-1/tracks', 'POST UPLOAD/edits/edit-1/bundles?uploadType=media', 'PUT /edits/edit-1/tracks/internal', 'POST /edits/edit-1:commit']);
    assert.ok(google.calls.every(call => call.auth === 'Bearer ya29.token'));
    assert.equal(google.calls[2].contentType, 'application/octet-stream'); assert.equal(google.calls[2].body, 'AAB-BYTES');
    assert.deepEqual(google.calls[3].body, { track: 'internal', releases: [{ versionCodes: ['46'], status: 'completed', releaseNotes: [{ language: 'en-US', text: 'Bug fixes' }] }] });
    assert.deepEqual(steps, ['Opening edit', 'Checking tracks', 'Uploading bundle', 'Updating track', 'Committing']);
  } finally { await b.dispose(); }
});

test('staged production rollouts send a user fraction', async () => {
  const b = await bundle(), google = fakeGoogle();
  try {
    await publishBundle({ ...base(b.file), track: 'production', status: 'inProgress', userFraction: 0.1 }, 'token', { fetch: google.impl });
    assert.deepEqual(google.calls.find(call => call.method === 'PUT')!.body, { track: 'production', releases: [{ versionCodes: ['46'], status: 'inProgress', userFraction: 0.1, releaseNotes: [{ language: 'en-US', text: 'Bug fixes' }] }] });
  } finally { await b.dispose(); }
});

test('a versionCode Google already has stops before uploading, and the edit is discarded', async () => {
  const b = await bundle(), google = fakeGoogle({ tracks: [{ track: 'beta', releases: [{ versionCodes: ['46'] }] }] });
  try {
    await assert.rejects(publishBundle(base(b.file), 'token', { fetch: google.impl }), /versionCode 46 is not higher than 46, which Google Play already has/);
    assert.ok(!google.calls.some(call => call.url.includes('/bundles')));
    assert.equal(google.calls.at(-1)!.method, 'DELETE');
  } finally { await b.dispose(); }
});

test('a bundle whose versionCode differs from the project is not released', async () => {
  const b = await bundle(), google = fakeGoogle({ uploadedVersion: 45 });
  try {
    await assert.rejects(publishBundle(base(b.file), 'token', { fetch: google.impl }), /bundle contains versionCode 45, but the project says 46/);
    assert.ok(!google.calls.some(call => call.method === 'PUT' || call.url.endsWith(':commit')));
    assert.equal(google.calls.at(-1)!.method, 'DELETE');
  } finally { await b.dispose(); }
});

test('Google errors become actionable messages and always discard the edit', async () => {
  const cases: [number, unknown, RegExp][] = [
    [403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } }, /mobileflow@x\.iam\.gserviceaccount\.com cannot manage xyz\.kennbuilds\.app.*Users and permissions/],
    [400, { error: { code: 400, message: 'APK specifies a version code that has already been used.' } }, /already received this versionCode/],
    [403, { error: { code: 403, message: 'The Android App Bundle was signed with the wrong key.' } }, /cannot manage|registered upload key/],
    [400, { error: { code: 400, message: 'The Android App Bundle was signed with the wrong key.' } }, /not signed with this app's registered upload key/],
    [400, { error: { code: 400, message: 'Only releases with status draft may be created on draft app.' } }, /only accepts draft releases/]
  ];
  for (const [status, body, expected] of cases) {
    const b = await bundle(), google = fakeGoogle({ fail: { method: 'POST', path: /\/bundles/, status, body } });
    try {
      await assert.rejects(publishBundle(base(b.file), 'token', { fetch: google.impl, serviceAccount: 'mobileflow@x.iam.gserviceaccount.com' }), expected);
      assert.equal(google.calls.at(-1)!.method, 'DELETE');
    } finally { await b.dispose(); }
  }
  const missing = playError(404, { error: { code: 404, message: 'Package not found: xyz.kennbuilds.app.' } }, { packageName: 'xyz.kennbuilds.app' });
  assert.match(missing.message, /Create the app in Play Console and upload its first release there by hand/);
  assert.match(playError(401, {}, { packageName: 'a.b' }).message, /access token/);
});

test('requests are validated before anything is sent', () => {
  const ok = base('/out/app-release.aab');
  assert.doesNotThrow(() => validatePublishRequest(ok));
  assert.throws(() => validatePublishRequest({ ...ok, file: '/out/app-release.apk' }), /needs an Android App Bundle/);
  assert.throws(() => validatePublishRequest({ ...ok, packageName: 'notapackage' }), /not a valid Android package name/);
  assert.throws(() => validatePublishRequest({ ...ok, status: 'inProgress' }), /needs a rollout percentage/);
  assert.throws(() => validatePublishRequest({ ...ok, userFraction: 0.5 }), /needs the "inProgress"/);
  assert.throws(() => validatePublishRequest({ ...ok, status: 'inProgress', userFraction: 1 }), /between 0 and 1/);
  assert.throws(() => validatePublishRequest({ ...ok, releaseNotes: [{ language: 'english', text: 'x' }] }), /not a Play language code/);
  assert.throws(() => validatePublishRequest({ ...ok, releaseNotes: [{ language: 'en-US', text: 'x'.repeat(501) }] }), /500-character limit/);
  assert.equal(highestVersionCode([{ releases: [{ versionCodes: ['3', '12'] }] }, { releases: [] }, {}]), 12);
  assert.equal(highestVersionCode([]), 0);
});

test('package names and repository release notes are read from the project', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow play project-')));
  const put = async (file: string, value: string) => { const location = join(root, file); await mkdir(join(location, '..'), { recursive: true }); await writeFile(location, value); };
  const project = (kind: BuildProject['kind']): BuildProject => ({ root, directory: kind === 'Native Android' || kind === 'Flutter' ? root : join(root, 'android'), kind });
  try {
    await put('android/app/build.gradle.kts', 'android {\n  // applicationId = "old.id"\n  defaultConfig { applicationId = "xyz.kennbuilds.app" }\n}');
    assert.equal(await detectApplicationId(project('Flutter')), 'xyz.kennbuilds.app');
    await put('app.json', JSON.stringify({ expo: { android: { package: 'xyz.kennbuilds.expo' } } }));
    assert.equal(await detectApplicationId(project('Expo')), 'xyz.kennbuilds.expo');
    assert.equal(await detectApplicationId(project('Native Android')), undefined);

    await put('fastlane/metadata/android/en-US/changelogs/46.txt', 'Version 46 notes\n');
    await put('fastlane/metadata/android/en-US/changelogs/default.txt', 'Default notes');
    await put('fastlane/metadata/android/sw-KE/changelogs/default.txt', 'Marekebisho');
    await put('fastlane/metadata/android/not a language/changelogs/default.txt', 'ignored');
    assert.deepEqual(await readRepositoryReleaseNotes(root, 46), [{ language: 'en-US', text: 'Version 46 notes' }, { language: 'sw-KE', text: 'Marekebisho' }]);
    assert.deepEqual((await readRepositoryReleaseNotes(root, 47))[0], { language: 'en-US', text: 'Default notes' });
    assert.deepEqual(await readRepositoryReleaseNotes(join(root, 'missing'), 1), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});
