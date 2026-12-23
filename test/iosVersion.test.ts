import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, realpath, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectIosTarget } from '../src/build/iosBuild';
import { iosReuseWarning, planIosVersionBump, readIosVersion } from '../src/build/iosVersion';
import { highestUploadedBuild, parseAscKey } from '../src/publish/appStoreConnect';

async function fixture(files: Record<string, string>, folders: string[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow ios version-')));
  for (const folder of folders) await mkdir(join(root, folder), { recursive: true });
  for (const [name, value] of Object.entries(files)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), value); }
  return { root, dispose: () => rm(root, { recursive: true, force: true }) };
}
const PBX = (version = '1.2', build = '7') => `/* Debug */ { buildSettings = { MARKETING_VERSION = ${version}; CURRENT_PROJECT_VERSION = ${build}; PRODUCT_BUNDLE_IDENTIFIER = xyz.kennbuilds.app; }; };
/* Release */ { buildSettings = { MARKETING_VERSION = "${version}"; CURRENT_PROJECT_VERSION = ${build}; }; };
/* Widget */ { buildSettings = { MARKETING_VERSION = "$(MARKETING_VERSION)"; }; };\n`;

test('Xcode projects bump every literal MARKETING_VERSION and CURRENT_PROJECT_VERSION past the highest used build', async () => {
  const f = await fixture({ 'Demo.xcodeproj/project.pbxproj': PBX(), 'Demo/Info.plist': '<key>CFBundleVersion</key>\n<string>$(CURRENT_PROJECT_VERSION)</string>' });
  try {
    const target = (await detectIosTarget(f.root))!;
    assert.deepEqual(await readIosVersion(target), { name: '1.2', build: 7, source: join(f.root, 'Demo.xcodeproj', 'project.pbxproj') });
    const plan = await planIosVersionBump(target, 'patch', 9);
    assert.deepEqual([plan.from, plan.to], [{ name: '1.2', code: 7 }, { name: '1.2.1', code: 10 }]);
    assert.equal(plan.edits[0].after, PBX('1.2.1', '10'), 'every literal value changes, quoting is kept');
    assert.match(plan.edits[0].after, /MARKETING_VERSION = "\$\(MARKETING_VERSION\)"/, 'build-setting references are left alone');
    assert.equal((await planIosVersionBump(target, 'build')).to.code, 8);
  } finally { await f.dispose(); }
});

test('mismatched targets, hard-coded Info.plist versions and non-numeric build numbers are refused', async () => {
  const mixed = await fixture({ 'Demo.xcodeproj/project.pbxproj': PBX() + 'MARKETING_VERSION = 1.0;' });
  const plist = await fixture({ 'Demo.xcodeproj/project.pbxproj': PBX(), 'Demo/Info.plist': '<key>CFBundleShortVersionString</key>\n\t<string>1.2</string>' });
  const dotted = await fixture({ 'Demo.xcodeproj/project.pbxproj': PBX('1.2', '1.2.3') });
  const none = await fixture({ 'Demo.xcodeproj/project.pbxproj': 'PRODUCT_NAME = Demo;' });
  try {
    await assert.rejects(planIosVersionBump((await detectIosTarget(mixed.root))!, 'patch'), /MARKETING_VERSION to different values \(1\.2, 1\.0\)/);
    await assert.rejects(planIosVersionBump((await detectIosTarget(plist.root))!, 'patch'), /Info\.plist sets CFBundleShortVersionString to "1\.2"\. Change it to \$\(MARKETING_VERSION\)/);
    await assert.rejects(planIosVersionBump((await detectIosTarget(dotted.root))!, 'patch'), /"1\.2\.3" .* is not a whole number/);
    await assert.rejects(readIosVersion((await detectIosTarget(none.root))!), /does not set MARKETING_VERSION or CURRENT_PROJECT_VERSION/);
  } finally { for (const f of [mixed, plist, dotted, none]) await f.dispose(); }
});

test('Flutter bumps pubspec.yaml; Expo bumps app.json and keeps a generated ios/ project in step', async () => {
  const flutter = await fixture({ 'pubspec.yaml': 'name: demo\nversion: 2.0.0+4 # release\ndependencies:\n  flutter:\n    sdk: flutter\n' }, ['ios/Runner.xcodeproj']);
  const expo = await fixture({ 'package.json': JSON.stringify({ dependencies: { expo: '52.0.0' } }), 'app.json': '{\n    "expo": {\n        "version": "1.0.0",\n        "ios": { "buildNumber": "3", "bundleIdentifier": "xyz.kennbuilds.expo" }\n    }\n}\n', 'ios/App.xcodeproj/project.pbxproj': PBX('1.0.0', '3') });
  try {
    const flutterPlan = await planIosVersionBump((await detectIosTarget(flutter.root))!, 'minor', 6);
    assert.deepEqual(flutterPlan.to, { name: '2.1.0', code: 7 });
    assert.match(flutterPlan.edits[0].after, /^version: 2\.1\.0\+7 # release$/m);
    const expoPlan = await planIosVersionBump((await detectIosTarget(expo.root))!, 'patch');
    assert.deepEqual(expoPlan.to, { name: '1.0.1', code: 4 });
    assert.equal(expoPlan.edits.length, 2);
    assert.deepEqual(JSON.parse(expoPlan.edits[0].after).expo, { version: '1.0.1', ios: { buildNumber: '4', bundleIdentifier: 'xyz.kennbuilds.expo' } });
    assert.match(expoPlan.edits[0].after, /^ {8}"version"/m, 'the file keeps its indentation');
    assert.match(expoPlan.edits[1].after, /MARKETING_VERSION = 1\.0\.1; CURRENT_PROJECT_VERSION = 4;/);
    assert.equal(await readFile(join(expo.root, 'app.json'), 'utf8').then(text => text.includes('"3"')), true, 'planning writes nothing');
  } finally { await flutter.dispose(); await expo.dispose(); }
});

test('the highest uploaded build is read for the exact bundle ID, ignoring non-numeric build strings', async () => {
  const key = parseAscKey('57246542-96fe-1a63-e053-0824d011072a', '2X9R4HXF34', generateKeyPairSync('ec', { namedCurve: 'prime256v1', privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey);
  const calls: string[] = [];
  const apple = (apps: unknown[]) => (async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url.replace('https://api.appstoreconnect.apple.com/v1/', '')}`);
    if (url.includes('/apps?')) return new Response(JSON.stringify({ data: apps }), { status: 200 });
    return new Response(JSON.stringify({ data: [{ id: 'b1', type: 'builds', attributes: { version: '12' } }, { id: 'b2', type: 'builds', attributes: { version: '1.2.3' } }, { id: 'b3', type: 'builds', attributes: { version: '9' } }] }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await highestUploadedBuild(key, 'xyz.kennbuilds.app', { fetch: apple([{ id: 'A1', type: 'apps', attributes: { bundleId: 'xyz.kennbuilds.app.other' } }]) }), { app: false });
  assert.deepEqual(await highestUploadedBuild(key, 'xyz.kennbuilds.app', { fetch: apple([{ id: 'A1', type: 'apps', attributes: { bundleId: 'xyz.kennbuilds.app' } }]) }), { app: true, build: 12 });
  assert.deepEqual(calls.slice(-2), ['GET apps?filter[bundleId]=xyz.kennbuilds.app&limit=10', 'GET builds?filter[app]=A1&sort=-uploadedDate&limit=200']);
  assert.ok(calls.every(call => call.startsWith('GET ')));
});

test('a build number is flagged when it is not above the highest used one', () => {
  assert.match(iosReuseWarning(7, { build: 7, where: 'an archive on 2027-01-02' })!, /Build number 7 is not higher than 7, which an archive on 2027-01-02 already used/);
  assert.equal(iosReuseWarning(8, { build: 7, where: 'x' }), undefined);
  assert.equal(iosReuseWarning(undefined, { build: 7, where: 'x' }), undefined);
});
