import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectReleaseSetup, releaseReport, releaseSummary } from '../src/build/releaseSetup';
import type { BuildProject, ProjectKind } from '../src/build/projectBuild';

const SECRET = 'hunter2-do-not-print';
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow release setup-')));
  const put = async (file: string, value = '') => { const location = join(root, file); await mkdir(join(location, '..'), { recursive: true }); await writeFile(location, value); };
  const project = (kind: ProjectKind, extra: Partial<BuildProject> = {}): BuildProject =>
    ({ root, directory: kind === 'Native Android' || kind === 'Flutter' ? root : join(root, 'android'), kind, ...extra });
  return { root, put, project, dispose: () => rm(root, { recursive: true, force: true }) };
}
const leaks = (setup: object) => JSON.stringify(setup).includes(SECRET) || releaseReport(setup as any).join('\n').includes(SECRET);

test('Flutter default template: pubspec version and debug-signed release builds', async () => {
  const f = await fixture();
  try {
    await f.put('pubspec.yaml', 'name: app\nversion: 1.2.3+45 # build\n');
    await f.put('android/app/build.gradle', `android {
  defaultConfig { versionCode flutter.versionCode
    versionName flutter.versionName }
  buildTypes {
    release {
      // TODO: Add your own signing config for the release build.
      signingConfig signingConfigs.debug
    }
  }
}`);
    const setup = await inspectReleaseSetup(f.project('Flutter'));
    assert.equal(setup.versionName, '1.2.3'); assert.equal(setup.versionCode, 45); assert.equal(setup.versionSource, 'pubspec.yaml');
    assert.equal(setup.signing, 'debug-key'); assert.match(setup.problems.join(' '), /Google Play rejects debug-signed/);
    assert.equal(releaseSummary(setup), 'Release 1.2.3 (45) · debug key · 1 issue');
  } finally { await f.dispose(); }
});

test('Flutter key.properties setup: keystore found, passwords never read into the result', async () => {
  const f = await fixture();
  try {
    await f.put('pubspec.yaml', 'version: 2.0.0+7\n');
    await f.put('android/app/build.gradle', `def keystoreProperties = new Properties()
def keystorePropertiesFile = rootProject.file('key.properties')
android {
  signingConfigs {
    release {
      keyAlias keystoreProperties['keyAlias']
      keyPassword keystoreProperties['keyPassword']
      storeFile keystoreProperties['storeFile'] ? file(keystoreProperties['storeFile']) : null
      storePassword keystoreProperties['storePassword']
    }
  }
  buildTypes { release { signingConfig signingConfigs.release } }
}`);
    const project = f.project('Flutter');
    let setup = await inspectReleaseSetup(project);
    assert.equal(setup.signing, 'release-key'); assert.match(setup.problems.join(' '), /key\.properties, which was not found/);

    await f.put('android/key.properties', `storePassword=${SECRET}\nkeyPassword=${SECRET}\nkeyAlias=upload\nstoreFile=upload-keystore.jks\n`);
    setup = await inspectReleaseSetup(project);
    assert.match(setup.problems.join(' '), /keystore listed in key\.properties was not found: upload-keystore\.jks/);
    assert.ok(!leaks(setup));

    await f.put('android/app/upload-keystore.jks', 'binary');
    setup = await inspectReleaseSetup(project);
    assert.deepEqual(setup.problems, []); assert.equal(releaseSummary(setup), 'Release 2.0.0 (7) · release key');
    assert.ok(!leaks(setup));
  } finally { await f.dispose(); }
});

test('Kotlin DSL native project: versionCode, getByName signing and literal keystore path', async () => {
  const f = await fixture();
  try {
    await f.put('app/build.gradle.kts', `android {
  defaultConfig { versionCode = 12
    versionName = "3.1" }
  signingConfigs {
    create("release") {
      storeFile = file("keys/release.jks")
      storePassword = "${SECRET}"
      keyPassword = "${SECRET}"
    }
  }
  buildTypes {
    getByName("release") {
      isMinifyEnabled = true
      signingConfig = signingConfigs.getByName("release")
    }
  }
}`);
    const project = f.project('Native Android');
    let setup = await inspectReleaseSetup(project);
    assert.equal(setup.versionCode, 12); assert.equal(setup.versionName, '3.1'); assert.equal(setup.versionSource, 'app/build.gradle.kts');
    assert.equal(setup.signing, 'release-key'); assert.match(setup.problems.join(' '), /keystore file referenced by signingConfigs\.release was not found/);
    assert.ok(!leaks(setup));
    await f.put('app/keys/release.jks', 'binary');
    setup = await inspectReleaseSetup(project);
    assert.deepEqual(setup.problems, []); assert.ok(!leaks(setup));
  } finally { await f.dispose(); }
});

test('release without signingConfig is unsigned, and commented-out signing is ignored', async () => {
  const f = await fixture();
  try {
    await f.put('android/app/build.gradle', `android {
  defaultConfig { versionCode 3; versionName "1.0" }
  signingConfigs { release { storeFile file("x.jks") } }
  buildTypes {
    release {
      minifyEnabled false
      // signingConfig signingConfigs.release
      /* signingConfig signingConfigs.release */
    }
  }
}`);
    const setup = await inspectReleaseSetup(f.project('React Native'));
    assert.equal(setup.signing, 'unsigned'); assert.match(setup.problems.join(' '), /no signingConfig/);
    assert.equal(setup.versionCode, 3);
  } finally { await f.dispose(); }
});

test('environment-variable signing, undefined configs and missing versionCode are reported', async () => {
  const f = await fixture();
  try {
    await f.put('app/build.gradle', `android {
  defaultConfig { versionName "4.0" }
  signingConfigs { upload { storeFile file(System.getenv("UPLOAD_KEYSTORE")) } }
  buildTypes { release { signingConfig signingConfigs.upload } }
}`);
    let setup = await inspectReleaseSetup(f.project('Native Android'));
    assert.equal(setup.signing, 'release-key'); assert.match(setup.notes.join(' '), /environment variables/);
    assert.match(setup.problems.join(' '), /No versionCode found/);
    await f.put('app/build.gradle', 'android { buildTypes { release { signingConfig signingConfigs.missing } } }');
    setup = await inspectReleaseSetup(f.project('Native Android'));
    assert.equal(setup.signing, 'unknown'); assert.match(setup.problems.join(' '), /signingConfigs\.missing, which is not defined/);
  } finally { await f.dispose(); }
});

test('Expo reads app.json, reports EAS, and marks ungenerated Android projects', async () => {
  const f = await fixture();
  try {
    await f.put('app.json', JSON.stringify({ expo: { version: '5.2.0', android: { versionCode: 52 } } }));
    await f.put('eas.json', '{}');
    let setup = await inspectReleaseSetup(f.project('Expo', { needsAndroidSetup: true }));
    assert.equal(setup.versionName, '5.2.0'); assert.equal(setup.versionCode, 52); assert.equal(setup.signing, 'not-generated');
    assert.match(setup.notes.join(' '), /EAS Build/);
    assert.equal(releaseSummary(setup), 'Release 5.2.0 (52) · Android project not generated');

    await f.put('app.json', '{');
    setup = await inspectReleaseSetup(f.project('Expo', { needsAndroidSetup: true }));
    assert.match(setup.problems.join(' '), /app\.json is not valid JSON/);
  } finally { await f.dispose(); }
});

test('a missing app module build file is a problem, not an exception', async () => {
  const f = await fixture();
  try {
    const setup = await inspectReleaseSetup(f.project('Native Android'));
    assert.equal(setup.signing, 'unknown'); assert.match(setup.problems.join(' '), /app module build file/);
    assert.equal(releaseSummary(setup), `Release version unknown · signing not recognized · ${setup.problems.length} issues`);
  } finally { await f.dispose(); }
});
