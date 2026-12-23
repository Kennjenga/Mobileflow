import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ascError, ascToken, bundleMatches, enableDevice, findDevice, keyIdFromFileName, parseAscKey, readSigningData, registerDevice, SigningData, signingReport, validDeviceName, validUdid } from '../src/publish/appStoreConnect';
import { detectIosBundleIds, detectIosTarget } from '../src/build/iosBuild';

const API = 'https://api.appstoreconnect.apple.com/v1';
const ISSUER = '57246542-96fe-1a63-e053-0824d011072a', KEY_ID = '2X9R4HXF34';
const pem = (curve: string) => generateKeyPairSync('ec', { namedCurve: curve, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;

test('API keys must be P-256 keys with a valid issuer ID and key ID', () => {
  const key = parseAscKey(` ${ISSUER} `, KEY_ID, pem('prime256v1'));
  assert.deepEqual([key.issuerId, key.keyId], [ISSUER, KEY_ID]);
  assert.throws(() => parseAscKey(ISSUER, KEY_ID, pem('secp384r1')), /P-256/);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
  assert.throws(() => parseAscKey(ISSUER, KEY_ID, rsa), /P-256/);
  assert.throws(() => parseAscKey(ISSUER, KEY_ID, 'not a key'), /not a readable private key/);
  assert.throws(() => parseAscKey('issuer', KEY_ID, pem('prime256v1')), /issuer ID is a UUID/);
  assert.throws(() => parseAscKey(ISSUER, 'abc', pem('prime256v1')), /10 capital letters/);
  assert.equal(keyIdFromFileName('AuthKey_2X9R4HXF34.p8'), KEY_ID); assert.equal(keyIdFromFileName('key.p8'), undefined);
});

test('tokens are ES256 JWTs for appstoreconnect-v1 that expire after 20 minutes and verify with the public key', () => {
  const privateKey = pem('prime256v1'), key = parseAscKey(ISSUER, KEY_ID, privateKey);
  const token = ascToken(key, 1_800_000_000), [header, claims, signature] = token.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'ES256', kid: KEY_ID, typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), { iss: ISSUER, iat: 1_800_000_000, exp: 1_800_001_200, aud: 'appstoreconnect-v1' });
  assert.equal(Buffer.from(signature, 'base64url').length, 64, 'JWS ES256 signatures are raw r||s, not DER');
  assert.ok(createVerify('SHA256').update(`${header}.${claims}`).verify({ key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
});

/** Fake App Store Connect API: answers GETs by path and records every request. */
function fakeApple(pages: Record<string, unknown>, status = 200) {
  const calls: { method: string; url: string; auth?: string }[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? 'GET', url, auth: (init.headers as Record<string, string>)?.Authorization });
    const path = url.replace(`${API}/`, '').split('?')[0], next = url.includes('cursor=2') ? `${path}#2` : path;
    if (status !== 200) return new Response(JSON.stringify({ errors: [{ status: String(status), detail: 'Provide a properly configured and signed bearer token.' }] }), { status });
    return new Response(JSON.stringify(pages[next] ?? { data: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

test('reading signing data sends only authenticated GETs, follows next pages and maps relationships', async () => {
  const key = parseAscKey(ISSUER, KEY_ID, pem('prime256v1'));
  const apple = fakeApple({
    certificates: { data: [{ id: 'C1', type: 'certificates', attributes: { displayName: 'Ken Dev', certificateType: 'IOS_DEVELOPMENT', expirationDate: '2027-06-01T00:00:00.000+0000' } }], links: { next: `${API}/certificates?limit=200&cursor=2` } },
    'certificates#2': { data: [{ id: 'C2', type: 'certificates', attributes: { name: 'Distribution', certificateType: 'DISTRIBUTION' } }] },
    bundleIds: { data: [{ id: 'B1', type: 'bundleIds', attributes: { identifier: 'xyz.kennbuilds.app', name: 'App', platform: 'IOS' } }] },
    devices: { data: [{ id: 'D1', type: 'devices', attributes: { name: 'Test iPhone', udid: '00008110-0001', status: 'ENABLED', deviceClass: 'IPHONE' } }] },
    profiles: { data: [{ id: 'P1', type: 'profiles', attributes: { name: 'App Dev', profileType: 'IOS_APP_DEVELOPMENT', profileState: 'ACTIVE', uuid: 'u-1' },
      relationships: { bundleId: { data: { id: 'B1', type: 'bundleIds' } }, certificates: { data: [{ id: 'C1', type: 'certificates' }] }, devices: { data: [{ id: 'D1', type: 'devices' }] } } }] }
  });
  const data = await readSigningData(key, { fetch: apple.impl });
  assert.deepEqual(data.certificates.map(cert => [cert.id, cert.name, cert.type]), [['C1', 'Ken Dev', 'IOS_DEVELOPMENT'], ['C2', 'Distribution', 'DISTRIBUTION']]);
  assert.deepEqual(data.profiles, [{ id: 'P1', name: 'App Dev', type: 'IOS_APP_DEVELOPMENT', state: 'ACTIVE', uuid: 'u-1', bundleId: 'B1', certificates: ['C1'], devices: ['D1'] }]);
  assert.deepEqual(data.devices[0], { id: 'D1', name: 'Test iPhone', udid: '00008110-0001', status: 'ENABLED', deviceClass: 'IPHONE' });
  assert.deepEqual(data.truncated, []);
  assert.ok(apple.calls.every(call => call.method === 'GET' && /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(call.auth ?? '')));
  assert.deepEqual(apple.calls.map(call => call.url.replace(`${API}/`, '').split('?')[0]), ['certificates', 'certificates', 'bundleIds', 'devices', 'profiles']);
});

test('next links off Apple\'s API host are refused, long lists are reported as truncated, and errors say what to change', async () => {
  const key = parseAscKey(ISSUER, KEY_ID, pem('prime256v1'));
  const foreign = fakeApple({ certificates: { data: [], links: { next: 'https://attacker.example/v1/certificates' } } });
  await assert.rejects(readSigningData(key, { fetch: foreign.impl }), /unexpected next-page link/);
  assert.equal(foreign.calls.length, 1);
  const endless = fakeApple({ certificates: { data: [], links: { next: `${API}/certificates?limit=200` } } });
  assert.deepEqual((await readSigningData(key, { fetch: endless.impl })).truncated, ['certificates']);
  await assert.rejects(readSigningData(key, { fetch: fakeApple({}, 401).impl }), /rejected the API key\. Check the issuer ID and key ID/);
  assert.match(ascError(403, {}).message, /role cannot read signing data/);
  assert.match(ascError(429, {}).message, /rate limit/);
});

const NOW = Date.parse('2027-01-01T00:00:00Z');
const data = (overrides: Partial<SigningData> = {}): SigningData => ({
  certificates: [{ id: 'C1', name: 'Dev', type: 'IOS_DEVELOPMENT', expires: '2027-12-01T00:00:00Z' }, { id: 'C2', name: 'Old', type: 'DISTRIBUTION', expires: '2026-06-01T00:00:00Z' }],
  bundleIds: [{ id: 'B1', identifier: 'xyz.kennbuilds.*', name: 'Wildcard' }],
  devices: [{ id: 'D1', name: 'iPhone', udid: 'u', status: 'ENABLED' }, { id: 'D2', name: 'Old iPad', udid: 'v', status: 'DISABLED' }],
  profiles: [
    { id: 'P1', name: 'Dev profile', type: 'IOS_APP_DEVELOPMENT', state: 'ACTIVE', expires: '2027-01-20T00:00:00Z', bundleId: 'B1', certificates: ['C1'], devices: ['D1'] },
    { id: 'P2', name: 'Store profile', type: 'IOS_APP_STORE', state: 'ACTIVE', expires: '2027-10-01T00:00:00Z', bundleId: 'B1', certificates: ['C2'], devices: [] }
  ],
  truncated: [], ...overrides
});

test('the signing report flags expiry, dead certificates and missing profiles for the app bundle ID', () => {
  const report = signingReport(data(), 'xyz.kennbuilds.app', NOW);
  const messages = report.issues.map(issue => `${issue.severity}: ${issue.message}`);
  assert.ok(messages.includes('warning: Certificate "Old" (DISTRIBUTION) has expired.'));
  assert.ok(messages.includes('warning: Profile "Dev profile" expires in 19 days.'));
  assert.ok(messages.includes('error: Profile "Store profile" only contains expired or revoked certificates, so builds signed with it will fail.'));
  assert.ok(messages.some(message => /No active ad hoc profile/.test(message)));
  assert.ok(messages.some(message => /No active App Store profile/.test(message)), 'a profile whose only certificate expired is not usable');
  assert.ok(!messages.some(message => /No active development profile/.test(message)), 'the wildcard development profile covers the app');
  assert.ok(!messages.some(message => /is not registered/.test(message)));
  assert.ok(report.lines.includes('Devices: 1 enabled, 1 disabled'));
  assert.ok(report.lines.includes('  development: "Dev profile"'));

  const unregistered = signingReport(data(), 'com.other.app', NOW).issues;
  assert.ok(unregistered.some(issue => issue.severity === 'error' && /com\.other\.app is not registered/.test(issue.message)));
  const accountOnly = signingReport(data({ truncated: ['devices'] }), undefined, NOW);
  assert.ok(!accountOnly.issues.some(issue => /No active/.test(issue.message)));
  assert.ok(accountOnly.issues.some(issue => issue.message === 'Only the first 2000 devices were read.'));
  assert.ok(signingReport(data({ profiles: [{ ...data().profiles[0], state: 'INVALID' }] }), undefined, NOW).issues.some(issue => /"Dev profile" is INVALID/.test(issue.message)));
});

test('wildcard bundle IDs match by prefix only', () => {
  assert.ok(bundleMatches('xyz.kennbuilds.*', 'xyz.kennbuilds.app'));
  assert.ok(!bundleMatches('xyz.kennbuilds.*', 'xyz.kennbuildsx.app'));
  assert.ok(bundleMatches('*', 'any.app')); assert.ok(bundleMatches('a.b', 'a.b')); assert.ok(!bundleMatches('a.b', 'a.bc'));
});

test('bundle IDs come from the Xcode project or Expo app.json, without test bundles or build-setting variables', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow bundle ids-')));
  try {
    await mkdir(join(root, 'Demo.xcodeproj'), { recursive: true });
    await writeFile(join(root, 'Demo.xcodeproj', 'project.pbxproj'), 'PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;\nPRODUCT_BUNDLE_IDENTIFIER = "xyz.kennbuilds.app.widget";\nPRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.appTests;\nPRODUCT_BUNDLE_IDENTIFIER = "org.example.$(PRODUCT_NAME:rfc1034identifier)";\nPRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app;');
    assert.deepEqual(await detectIosBundleIds((await detectIosTarget(root))!), ['xyz.kennbuilds.app', 'xyz.kennbuilds.app.widget']);
    const expo = join(root, 'expo'); await mkdir(join(expo, 'ios', 'App.xcodeproj'), { recursive: true });
    await writeFile(join(expo, 'package.json'), JSON.stringify({ dependencies: { expo: '52.0.0' } }));
    await writeFile(join(expo, 'app.json'), JSON.stringify({ expo: { ios: { bundleIdentifier: 'xyz.kennbuilds.expo' } } }));
    assert.deepEqual(await detectIosBundleIds((await detectIosTarget(expo))!), ['xyz.kennbuilds.expo']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('device UDIDs and names are validated before anything is sent', () => {
  assert.equal(validUdid('ABCDEF01-0123456789ABCDEF'), undefined);
  assert.equal(validUdid('a'.repeat(40)), undefined);
  assert.match(validUdid('00008110-001A')!, /device UDID/); assert.match(validUdid('g'.repeat(40))!, /device UDID/);
  assert.equal(validDeviceName('Test iPhone'), undefined); assert.match(validDeviceName(' ')!, /1 to 50/); assert.match(validDeviceName('x'.repeat(51))!, /1 to 50/);
});

test('device lookup, registration and re-enabling send exactly the documented requests', async () => {
  const key = parseAscKey(ISSUER, KEY_ID, pem('prime256v1')), calls: { method: string; url: string; body?: any }[] = [];
  let status = 201;
  const impl = (async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined; calls.push({ method: init.method ?? 'GET', url: url.replace(`${API}/`, ''), body });
    if (status === 409) return new Response(JSON.stringify({ errors: [{ status: '409', detail: 'A device with number ABCDEF01-0123456789ABCDEF already exists on this team.' }] }), { status });
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ data: [{ id: 'D9', type: 'devices', attributes: { name: 'Old', udid: 'abcdef01-0123456789abcdef', status: 'DISABLED' } }, { id: 'D8', type: 'devices', attributes: { udid: 'ABCDEF02-0000000000000000' } }] }), { status: 200 });
    return new Response(JSON.stringify({ data: { id: body.data.id ?? 'D10', type: 'devices', attributes: { name: body.data.attributes.name ?? 'Old', udid: 'ABCDEF01-0123456789ABCDEF', status: 'ENABLED' } } }), { status });
  }) as unknown as typeof fetch;
  assert.deepEqual(await findDevice(key, ' ABCDEF01-0123456789ABCDEF ', { fetch: impl }), { id: 'D9', name: 'Old', udid: 'abcdef01-0123456789abcdef', status: 'DISABLED' }, 'UDIDs match case-insensitively');
  assert.equal(calls[0].url, 'devices?filter[udid]=ABCDEF01-0123456789ABCDEF&limit=10');
  assert.equal((await registerDevice(key, { name: ' Test iPhone ', udid: 'ABCDEF01-0123456789ABCDEF' }, { fetch: impl })).status, 'ENABLED');
  assert.deepEqual(calls[1], { method: 'POST', url: 'devices', body: { data: { type: 'devices', attributes: { name: 'Test iPhone', platform: 'IOS', udid: 'ABCDEF01-0123456789ABCDEF' } } } });
  status = 200; await enableDevice(key, 'D9', { fetch: impl });
  assert.deepEqual(calls[2], { method: 'PATCH', url: 'devices/D9', body: { data: { type: 'devices', id: 'D9', attributes: { status: 'ENABLED' } } } });
  status = 409;
  await assert.rejects(registerDevice(key, { name: 'x', udid: 'ABCDEF01-0123456789ABCDEF' }, { fetch: impl }), /refused the device: A device with number .* already exists.*yearly device limit/);
});
