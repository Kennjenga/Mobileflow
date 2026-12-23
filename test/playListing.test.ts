import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describeListing, readRepositoryListing, syncListing, validateListings } from '../src/publish/playListing';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/xyz.kennbuilds.app';
const UPLOAD = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/xyz.kennbuilds.app';

async function project(files: Record<string, string>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow play listing-')));
  for (const [name, value] of Object.entries(files)) {
    const file = join(root, 'fastlane', 'metadata', 'android', name);
    await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, value);
  }
  return { root, dispose: () => rm(root, { recursive: true, force: true }) };
}

/** Fake Android Publisher API for listings and images; records every call. */
function fakeGoogle(current: unknown[] = [], fail?: RegExp) {
  const calls: { method: string; path: string; contentType?: string; body?: any }[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(UPLOAD, 'UPLOAD').replace(API, ''), headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method, path, contentType: headers['Content-Type'], body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body instanceof Uint8Array ? Buffer.from(init.body).toString() : undefined });
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (fail?.test(`${method} ${path}`)) return json(400, { error: { message: 'Image dimensions are invalid.' } });
    if (method === 'POST' && path === '/edits') return json(200, { id: 'e1' });
    if (method === 'GET' && path === '/edits/e1/listings') return json(200, { listings: current });
    if (method === 'DELETE' && path === '/edits/e1') return new Response('', { status: 204 });
    if (method === 'DELETE') return json(200, { deleted: [] });
    return json(200, {});
  }) as unknown as typeof fetch;
  return { calls, impl, sequence: () => calls.map(call => `${call.method} ${call.path}`) };
}

test('the fastlane supply layout is read per language; empty files, odd folders and other files are ignored', async () => {
  const p = await project({
    'en-US/title.txt': ' MobileFlow Demo \n', 'en-US/short_description.txt': 'Ship faster', 'en-US/full_description.txt': '',
    'en-US/images/icon.png': 'ICON', 'en-US/images/notes.txt': 'x',
    'en-US/images/phoneScreenshots/2.png': 'P2', 'en-US/images/phoneScreenshots/1.jpg': 'P1',
    'de-DE/full_description.txt': 'Schneller liefern', 'not a language/title.txt': 'x', 'fr-FR/changelogs/default.txt': 'only notes'
  });
  try {
    const listings = await readRepositoryListing(p.root);
    assert.deepEqual(listings.map(listing => listing.language), ['de-DE', 'en-US']);
    const en = listings[1];
    assert.deepEqual(en.text, { title: 'MobileFlow Demo', shortDescription: 'Ship faster' });
    assert.deepEqual(Object.keys(en.images).sort(), ['icon', 'phoneScreenshots']);
    assert.deepEqual(en.images.phoneScreenshots!.map(file => file.slice(-5)), ['1.jpg', '2.png']);
    assert.equal(describeListing(en), 'en-US: title, short description; icon, 2 phoneScreenshots');
    assert.equal(describeListing(listings[0]), 'de-DE: full description');
  } finally { await p.dispose(); }
});

test('Google Play limits are enforced before anything is sent', async () => {
  await assert.rejects(validateListings([{ language: 'en-US', text: { title: 'x'.repeat(31) }, images: {} }]), /title\.txt has 31 characters; Google Play allows 30/);
  await assert.rejects(validateListings([{ language: 'en-US', text: { shortDescription: 'x'.repeat(81) }, images: {} }]), /allows 80/);
  await assert.rejects(validateListings([{ language: 'en-US', text: { video: 'https://example.com/v' }, images: {} }]), /YouTube URL/);
  await assert.rejects(validateListings([{ language: 'en-US', text: {}, images: { phoneScreenshots: Array(9).fill('a.png') } }]), /9 phoneScreenshots; Google Play allows 8/);
  await validateListings([{ language: 'en-US', text: { title: 'x'.repeat(30), video: 'https://youtu.be/abc' }, images: {} }]);
  const google = fakeGoogle();
  await assert.rejects(syncListing('xyz.kennbuilds.app', [{ language: 'en-US', text: { title: 'x'.repeat(31) }, images: {} }], 'token', { fetch: google.impl }), /allows 30/);
  assert.deepEqual(google.calls, []);
});

test('sync keeps fields missing locally, replaces only the image types present, and commits one edit', async () => {
  const p = await project({ 'en-US/short_description.txt': 'New short', 'en-US/images/featureGraphic.png': 'FG', 'en-US/images/phoneScreenshots/1.png': 'S1', 'en-US/images/phoneScreenshots/2.jpeg': 'S2' });
  const google = fakeGoogle([{ language: 'en-US', title: 'Live title', shortDescription: 'Old short', fullDescription: 'Live full' }]);
  try {
    const steps: string[] = [];
    const result = await syncListing('xyz.kennbuilds.app', await readRepositoryListing(p.root), 'token', { fetch: google.impl, onStep: step => steps.push(step) });
    assert.deepEqual(result, { languages: ['en-US'], textUpdates: 1, imagesUploaded: 3 });
    assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/listings', 'PUT /edits/e1/listings/en-US',
      'DELETE /edits/e1/listings/en-US/featureGraphic', 'POST UPLOAD/edits/e1/listings/en-US/featureGraphic?uploadType=media',
      'DELETE /edits/e1/listings/en-US/phoneScreenshots', 'POST UPLOAD/edits/e1/listings/en-US/phoneScreenshots?uploadType=media', 'POST UPLOAD/edits/e1/listings/en-US/phoneScreenshots?uploadType=media',
      'POST /edits/e1:commit']);
    assert.deepEqual(google.calls[2].body, { language: 'en-US', title: 'Live title', shortDescription: 'New short', fullDescription: 'Live full' });
    const uploads = google.calls.filter(call => call.path.startsWith('UPLOAD'));
    assert.deepEqual(uploads.map(call => [call.body, call.contentType]), [['FG', 'image/png'], ['S1', 'image/png'], ['S2', 'image/jpeg']]);
    assert.deepEqual(steps, ['Opening edit', 'Updating en-US text', 'Replacing en-US featureGraphic', 'Replacing en-US phoneScreenshots', 'Committing']);
  } finally { await p.dispose(); }
});

test('a new language without a title, or a rejected image, discards the edit instead of committing', async () => {
  let google = fakeGoogle();
  await assert.rejects(syncListing('xyz.kennbuilds.app', [{ language: 'de-DE', text: { fullDescription: 'Neu' }, images: {} }], 'token', { fetch: google.impl }), /de-DE is not on the Play listing yet, so it needs a title\.txt/);
  assert.deepEqual(google.sequence(), ['POST /edits', 'GET /edits/e1/listings', 'DELETE /edits/e1']);

  const p = await project({ 'en-US/images/icon.png': 'ICON' });
  try {
    google = fakeGoogle([], /^POST UPLOAD/);
    await assert.rejects(syncListing('xyz.kennbuilds.app', await readRepositoryListing(p.root), 'token', { fetch: google.impl }), /Google Play: Image dimensions are invalid/);
    assert.equal(google.sequence().at(-1), 'DELETE /edits/e1');
    assert.ok(!google.sequence().includes('POST /edits/e1:commit'));
  } finally { await p.dispose(); }
});
