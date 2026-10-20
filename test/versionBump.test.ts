import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bumpVersionName, planVersionBump, reuseWarning } from '../src/build/versionBump';
import type { BuildProject, ProjectKind } from '../src/build/projectBuild';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow version bump-')));
  const put = async (file: string, value = '') => { const location = join(root, file); await mkdir(join(location, '..'), { recursive: true }); await writeFile(location, value); };
  const project = (kind: ProjectKind, extra: Partial<BuildProject> = {}): BuildProject =>
    ({ root, directory: kind === 'Native Android' || kind === 'Flutter' ? root : join(root, 'android'), kind, ...extra });
  return { root, put, project, dispose: () => rm(root, { recursive: true, force: true }) };
}

test('versionName bumps follow semantic versioning and drop pre-release suffixes', () => {
  assert.equal(bumpVersionName('1.2.3', 'patch'), '1.2.4'); assert.equal(bumpVersionName('1.2.3', 'minor'), '1.3.0');
  assert.equal(bumpVersionName('1.2.3', 'major'), '2.0.0'); assert.equal(bumpVersionName('1.0', 'patch'), '1.0.1');
  assert.equal(bumpVersionName('2.0.0-beta.1', 'patch'), '2.0.1'); assert.equal(bumpVersionName('7', 'minor'), '7.1.0');
  assert.equal(bumpVersionName('release-candidate', 'build'), 'release-candidate');
  assert.throws(() => bumpVersionName('release-candidate', 'patch'), /not numeric/);
  assert.throws(() => bumpVersionName(undefined, 'build'), /No versionName/);
});

test('Flutter edits only the pubspec version line and skips past the recorded release versionCode', async () => {
  const f = await fixture();
  try {
    const pubspec = 'name: app\ndescription: keep me\nversion: 1.2.3+45 # managed\n\ndependencies:\n  flutter:\n    sdk: flutter\n';
    await f.put('pubspec.yaml', pubspec);
    let plan = await planVersionBump(f.project('Flutter'), 'patch');
    assert.deepEqual(plan.from, { name: '1.2.3', code: 45 }); assert.deepEqual(plan.to, { name: '1.2.4', code: 46 });
    assert.equal(plan.edits.length, 1); assert.equal(plan.edits[0].after, pubspec.replace('1.2.3+45', '1.2.4+46'));
    plan = await planVersionBump(f.project('Flutter'), 'build', { versionCode: 50, builtAt: '2026-10-20T10:00:00Z' });
    assert.deepEqual(plan.to, { name: '1.2.3', code: 51 });
    await f.put('pubspec.yaml', 'name: app\n');
    await assert.rejects(planVersionBump(f.project('Flutter'), 'patch'), /no version line/);
  } finally { await f.dispose(); }
});

test('Gradle edits change only the literal versionCode and versionName, keeping quotes and everything else', async () => {
  const f = await fixture();
  try {
    const groovy = "android {\n  defaultConfig {\n    // versionCode 1 and versionName '0.1' were the first release\n    applicationId 'xyz.app'\n    versionCode 9\n    versionName '1.4'\n  }\n}\n// versionCode 1 in a comment stays\n";
    await f.put('android/app/build.gradle', groovy);
    let plan = await planVersionBump(f.project('React Native'), 'minor');
    assert.deepEqual(plan.to, { name: '1.5.0', code: 10 });
    assert.equal(plan.edits[0].after, groovy.replace('versionCode 9', 'versionCode 10').replace("versionName '1.4'", "versionName '1.5.0'"));

    const kts = 'android {\n  defaultConfig {\n    versionCode = 3\n    versionName = "0.9.0"\n  }\n}\n';
    await f.put('app/build.gradle.kts', kts);
    plan = await planVersionBump(f.project('Native Android'), 'major');
    assert.equal(plan.edits[0].after, kts.replace('versionCode = 3', 'versionCode = 4').replace('"0.9.0"', '"1.0.0"'));

    await f.put('app/build.gradle.kts', 'android { defaultConfig { versionCode = computeCode(); versionName = "1.0" } }');
    await assert.rejects(planVersionBump(f.project('Native Android'), 'patch'), /does not set versionCode as a plain number/);
  } finally { await f.dispose(); }
});

test('Expo updates app.json with its indentation and keeps a generated Android project in step', async () => {
  const f = await fixture();
  try {
    await f.put('app.json', JSON.stringify({ expo: { name: 'App', version: '5.2.0', android: { package: 'xyz.app', versionCode: 52 } } }, null, 4) + '\n');
    await f.put('android/app/build.gradle', 'android { defaultConfig { versionCode 52\n versionName "5.2.0" } }');
    let plan = await planVersionBump(f.project('Expo'), 'patch');
    assert.deepEqual(plan.to, { name: '5.2.1', code: 53 }); assert.equal(plan.edits.length, 2);
    assert.equal(plan.edits[0].after, JSON.stringify({ expo: { name: 'App', version: '5.2.1', android: { package: 'xyz.app', versionCode: 53 } } }, null, 4) + '\n');
    assert.match(plan.edits[1].after, /versionCode 53\n versionName "5\.2\.1"/);

    await f.put('app.json', '{\n  "expo": { "version": "1.0.0" }\n}');
    plan = await planVersionBump(f.project('Expo', { needsAndroidSetup: true }), 'build');
    assert.equal(plan.edits.length, 1); assert.deepEqual(JSON.parse(plan.edits[0].after).expo.android, { versionCode: 1 });
    assert.ok(!plan.edits[0].after.endsWith('\n'));

    await rm(join(f.root, 'app.json')); await f.put('app.config.ts', 'export default {}');
    await assert.rejects(planVersionBump(f.project('Expo'), 'patch'), /static app\.json/);
  } finally { await f.dispose(); }
});

test('reuse warnings and the Google Play versionCode limit', async () => {
  const record = { versionCode: 45, builtAt: '2026-10-20T10:00:00Z' };
  assert.match(reuseWarning(45, record)!, /versionCode 45 is not higher than 45, which a release build already used on 2026-10-20/);
  assert.match(reuseWarning(12, record)!, /not higher than 45/);
  assert.equal(reuseWarning(46, record), undefined); assert.equal(reuseWarning(undefined, record), undefined); assert.equal(reuseWarning(45, undefined), undefined);
  const f = await fixture();
  try {
    await f.put('pubspec.yaml', 'version: 1.0.0+2100000000\n');
    await assert.rejects(planVersionBump(f.project('Flutter'), 'build'), /exceeds Google Play's limit/);
  } finally { await f.dispose(); }
});
