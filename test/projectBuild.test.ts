import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp as createTempDirectory, realpath, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectBuildProject, findBuildApks, planBuild, planExpoAndroidSetup, planFlutterGradleRelease } from '../src/build/projectBuild';
// Production inspection canonicalizes project and SDK paths. Keep fixture
// expectations identical across macOS aliases and Windows short-name paths.
async function mkdtemp(prefix: string): Promise<string> { return realpath(await createTempDirectory(prefix)); }
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'MobileFlow androidTest debug app with spaces-'));
  const put = async (file: string, value = '') => { const location = join(root, file); await mkdir(join(location, '..'), { recursive: true }); await writeFile(location, value); };
  const gradle = async (prefix = '') => {
    await put(`${prefix}settings.gradle.kts`, 'rootProject.name="Fixture"');
    await put(`${prefix}gradlew`, '#!/bin/sh\nexit 0\n'); await chmod(join(root, `${prefix}gradlew`), 0o755);
    await put(`${prefix}gradlew.bat`, '@exit /b 0');
    await put(`${prefix}app/build.gradle.kts`, 'plugins { id("com.android.application") }');
  };
  return { root, put, gradle, dispose: () => rm(root, { recursive: true, force: true }) };
}
test('Flutter detection is passive and plans a debug APK without dependency installation', async () => {
  const f = await fixture();
  try {
    await f.gradle('android/'); await f.put('pubspec.yaml', 'name: fixture\ndependencies:\n  flutter:\n    sdk: flutter\n');
    const project = await detectBuildProject(f.root); assert.equal(project.kind, 'Flutter'); assert.equal(project.directory, f.root);
    await assert.rejects(planBuild(project), /flutter pub get/);
    await f.put('.dart_tool/package_config.json', '{}'); await f.put('sdk/bin/flutter', '#!/bin/sh\nexit 99'); await chmod(join(f.root, 'sdk/bin/flutter'), 0o755);
    const plan = await planBuild(project, 'linux', { PATH: join(f.root, 'sdk/bin') });
    assert.equal(plan.command, join(f.root, 'sdk/bin/flutter')); assert.deepEqual(plan.args, ['build', 'apk', '--debug', '--no-pub']); assert.equal(plan.shell, false);
    await assert.rejects(planBuild(project, 'linux', { PATH: '' }), /Flutter SDK was not found/);
    await f.put('sdk/bin/flutter.bat', '@exit /b 99');
    await f.put('android-sdk/marker', 'synthetic SDK directory');
    const androidSdk=join(f.root,'android-sdk');
    const sdkPlan=await planBuild(project,'linux',{PATH:join(f.root,'sdk/bin')},androidSdk);assert.equal(sdkPlan.env?.ANDROID_HOME,androidSdk);
    const windowsSdk=await planBuild(project,'win32',{PATH:join(f.root,'sdk/bin')},androidSdk);assert.equal(windowsSdk.env?.ANDROID_HOME,androidSdk);assert.ok(windowsSdk.env?.PATH.startsWith(join(f.root,'sdk/bin')));
    const windows = await planBuild(project, 'win32', { PATH: join(f.root, 'sdk/bin') });
    assert.equal(windows.command, 'flutter.bat'); assert.equal(windows.shell, true); assert.ok(windows.env?.PATH.startsWith(join(f.root, 'sdk/bin')));
  } finally { await f.dispose(); }
});
test('React Native builds use its Android wrapper, not npm scripts or npx', async () => {
  const f = await fixture();
  try {
    await f.gradle('android/'); await f.put('package.json', JSON.stringify({ dependencies: { 'react-native': 'test' }, scripts: { android: 'echo DO_NOT_EXECUTE' } }));
    const project = await detectBuildProject(f.root); assert.equal(project.kind, 'React Native'); assert.equal(project.directory, join(f.root, 'android'));
    await assert.rejects(planBuild(project), /dependencies are not prepared/);
    await f.put('node_modules/react-native/package.json', '{}');
    const plan = await planBuild(project); assert.deepEqual(plan.args, ['assembleDebug', '--console=plain', '--no-daemon']);
    const windows = await planBuild(project, 'win32'); assert.equal(windows.command, '.\\gradlew.bat'); assert.equal(windows.shell, true);
  } finally { await f.dispose(); }
});
test('native Android detects root and nested Android projects including Kotlin Gradle scripts', async () => {
  for (const prefix of ['', 'android/']) {
    const f = await fixture();
    try { await f.gradle(prefix); const project = await detectBuildProject(f.root); assert.equal(project.kind, 'Native Android'); assert.equal(project.directory, join(f.root, prefix.replace(/\/$/, ''))); assert.deepEqual((await planBuild(project)).args, ['assembleDebug', '--console=plain', '--no-daemon']); }
    finally { await f.dispose(); }
  }
});
test('unsupported, ambiguous, malformed, oversized and Expo-only projects explain prerequisites', async () => {
  const f = await fixture();
  try {
    await assert.rejects(detectBuildProject('relative'), /absolute local/);
    await assert.rejects(detectBuildProject(f.root), /No buildable Android app/);
    await f.put('package.json', '{'); await assert.rejects(detectBuildProject(f.root), /invalid package.json/);
    await f.put('package.json', JSON.stringify({ dependencies: { 'react-native': '*' } })); await assert.rejects(detectBuildProject(f.root), /without Expo/);
    await f.put('pubspec.yaml', 'dependencies:\n  flutter:\n    sdk: flutter\n'); await assert.rejects(detectBuildProject(f.root), /both Flutter and React Native/);
    await f.put('package.json', '{}'); await assert.rejects(detectBuildProject(f.root), /Android support/);
    await f.put('pubspec.yaml', 'x'.repeat(262145)); await assert.rejects(detectBuildProject(f.root), /too large/);
  } finally { await f.dispose(); }
});
test('Gradle prerequisites require the host-specific wrapper and never chmod or install tools', async () => {
  const f = await fixture();
  try {
    await f.gradle(); const project = await detectBuildProject(f.root);
    await rm(join(f.root, 'gradlew.bat')); await assert.rejects(planBuild(project, 'win32'), /gradlew.bat/);
    if (process.platform !== 'win32') { await chmod(join(f.root, 'gradlew'), 0o644); await assert.rejects(planBuild(project, 'linux'), /executable permission/); }
  } finally { await f.dispose(); }
});
test('artifact discovery lists debug APKs without confusing release and test APKs', async () => {
  const f = await fixture();
  try {
    await f.gradle(); const project = await detectBuildProject(f.root);
    await f.put('app/build/outputs/apk/debug/app-debug.apk', 'fixture output, not a real APK');
    await f.put('app/build/outputs/apk/release/app-release.apk', 'old release');
    await f.put('app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk', 'test');
    assert.deepEqual(await findBuildApks(project), [join(f.root, 'app/build/outputs/apk/debug/app-debug.apk')]);
    await f.put('build/app/outputs/flutter-apk/app-debug.apk', 'fixture');
    assert.deepEqual(await findBuildApks({ ...project, kind: 'Flutter' }), [join(f.root, 'build/app/outputs/flutter-apk/app-debug.apk')]);
  } finally { await f.dispose(); }
});

test('Expo without native files is detected passively and offers preparation rather than a generic React Native failure',async()=>{
  const f=await fixture();try{
    await f.put('package.json',JSON.stringify({dependencies:{expo:'fixture','react-native':'fixture'}}));
    let project=await detectBuildProject(f.root);assert.equal(project.kind,'Expo');assert.equal(project.needsAndroidSetup,true);
    await assert.rejects(planBuild(project),/Prepare the Expo Android project/);
    await assert.rejects(planExpoAndroidSetup(project),/dependencies/);
    await f.gradle('android/');project=await detectBuildProject(f.root);assert.equal(project.kind,'Expo');assert.equal(project.needsAndroidSetup,undefined);
  }finally{await f.dispose();}
});
test('Expo generation plans only the installed CLI, Android only, without install or clean flags',async()=>{
  const f=await fixture();try{
    await f.put('package.json',JSON.stringify({dependencies:{expo:'fixture','react-native':'fixture'}}));
    await f.put('node_modules/react-native/package.json','{}');await f.put('node_modules/expo/package.json',JSON.stringify({bin:{expo:'bin/cli'}}));await f.put('node_modules/expo/bin/cli','fixture CLI');
    await f.put('tools/node','#!/bin/sh\nexit 99');await chmod(join(f.root,'tools/node'),0o755);await f.put('tools/node.exe','fixture executable');
    const project=await detectBuildProject(f.root),env={PATH:join(f.root,'tools')};
    const plan=await planExpoAndroidSetup(project,'linux',env);assert.equal(plan.command,join(f.root,'tools/node'));assert.equal(plan.directory,f.root);assert.equal(plan.shell,false);
    assert.deepEqual(plan.args,[join(f.root,'node_modules/expo/bin/cli'),'prebuild','--platform','android','--no-install']);assert.ok(!plan.args.includes('--clean'));assert.ok(!plan.args.includes('npx'));
    const windows=await planExpoAndroidSetup(project,'win32',env);assert.equal(windows.command,join(f.root,'tools/node.exe'));assert.equal(windows.shell,false);
    await assert.rejects(planExpoAndroidSetup(project,'linux',{PATH:''}),/Node.js was not found/);
    await f.put('node_modules/expo/package.json',JSON.stringify({bin:{expo:'../outside-cli'}}));await assert.rejects(planExpoAndroidSetup(project,'linux',env),/missing or outside/);
  }finally{await f.dispose();}
});
test('Expo setup never regenerates an existing incomplete native folder',async()=>{
  const f=await fixture();try{
    await f.put('package.json',JSON.stringify({dependencies:{expo:'fixture','react-native':'fixture'}}));await f.put('android/custom-native-code.txt','preserve custom work');
    const project=await detectBuildProject(f.root);assert.equal(project.needsAndroidSetup,true);await assert.rejects(planExpoAndroidSetup(project),/will not regenerate over existing native files/);
    const {readFile}=await import('node:fs/promises');assert.equal(await readFile(join(f.root,'android/custom-native-code.txt'),'utf8'),'preserve custom work');
  }finally{await f.dispose();}
});

test('configured SDK is forwarded as task-local Android environment without editing project files',async()=>{
  const f=await fixture();try{
    await f.gradle();await mkdir(join(f.root,'SDK with spaces'));
    const project=await detectBuildProject(f.root),sdk=join(f.root,'SDK with spaces');
    const plan=await planBuild(project,'linux',{ANDROID_HOME:'different inherited SDK'},sdk);
    assert.deepEqual(plan.env,{ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk});
    const windows=await planBuild(project,'win32',{},sdk);assert.deepEqual(windows.env,plan.env);
    assert.equal((await planBuild(project)).env,undefined);
    await assert.rejects(planBuild(project,'linux',{},'relative-sdk'),/absolute Android SDK/);
    await assert.rejects(planBuild(project,'linux',{},join(f.root,'missing-sdk')),/unavailable/);
    const {access}=await import('node:fs/promises');await assert.rejects(access(join(f.root,'local.properties')));
  }finally{await f.dispose();}
});

test('release APK and AAB plans are distinct and only matching format/variant outputs are returned',async()=>{
 const f=await fixture();try{
  await f.gradle();const project=await detectBuildProject(f.root);
  const apk=await planBuild(project,process.platform,process.env,undefined,'release-apk');assert.equal(apk.args[0],'assembleRelease');
  const aab=await planBuild(project,process.platform,process.env,undefined,'release-aab');assert.equal(aab.args[0],'bundleRelease');assert.match(aab.label!,/release AAB/);
  await f.put('app/build/outputs/apk/debug/app-debug.apk');await f.put('app/build/outputs/apk/release/app-release-unsigned.apk');await f.put('app/build/outputs/bundle/release/app-release.aab');
  assert.deepEqual(await findBuildApks(project,'release-aab'),[join(f.root,'app/build/outputs/bundle/release/app-release.aab')]);
  assert.deepEqual(await findBuildApks(project,'release-apk'),[join(f.root,'app/build/outputs/apk/release/app-release-unsigned.apk')]);
  await f.put('pubspec.yaml','dependencies:\n  flutter:\n    sdk: flutter\n');await f.gradle('android/');await f.put('.dart_tool/package_config.json','{}');
  await f.put('bin/flutter','fixture');await chmod(join(f.root,'bin/flutter'),0o755);
  const flutter=await detectBuildProject(f.root),plan=await planBuild(flutter,'linux',{PATH:join(f.root,'bin')},undefined,'release-aab');
  assert.deepEqual(plan.args,['build','appbundle','--release','--no-pub']);
  await f.put('build/app/outputs/bundle/release/app-release.aab');assert.equal((await findBuildApks(flutter,'release-aab')).length,1);
 }finally{await f.dispose();}
});
test('keyed Flutter releases plan the Android Gradle wrapper and find outputs in Gradle folders', async () => {
  const f = await fixture();
  try {
    await f.gradle('android/'); await f.put('pubspec.yaml', 'name: app\nversion: 1.0.0+1\ndependencies:\n  flutter:\n    sdk: flutter\n');
    const flutter = await detectBuildProject(f.root);
    await assert.rejects(planFlutterGradleRelease(flutter, 'release-apk', 'linux'), /flutter pub get/);
    await f.put('.dart_tool/package_config.json', '{}');
    await assert.rejects(planFlutterGradleRelease(flutter, 'release-apk', 'linux'), /local\.properties does not record the Flutter SDK/);
    await f.put('android/local.properties', 'sdk.dir=/sdk\nflutter.sdk=/flutter\n');
    const apk = await planFlutterGradleRelease(flutter, 'release-apk', 'linux');
    assert.equal(apk.directory, join(f.root, 'android')); assert.equal(apk.command, join(f.root, 'android', 'gradlew'));
    assert.deepEqual(apk.args, ['assembleRelease', '--console=plain', '--no-daemon']); assert.equal(apk.shell, false);
    const aab = await planFlutterGradleRelease(flutter, 'release-aab', 'win32');
    assert.equal(aab.command, '.\\gradlew.bat'); assert.equal(aab.shell, true); assert.deepEqual(aab.args, ['bundleRelease', '--console=plain', '--no-daemon']);
    await assert.rejects(planFlutterGradleRelease(flutter, 'debug-apk', 'linux'), /only used for release/);
    await f.put('build/app/outputs/apk/release/app-release.apk', 'gradle output');
    await f.put('build/app/outputs/flutter-apk/app-release.apk', 'flutter copy');
    assert.deepEqual(await findBuildApks(flutter, 'release-apk', true), [join(f.root, 'build/app/outputs/apk/release/app-release.apk')]);
    assert.deepEqual(await findBuildApks(flutter, 'release-apk'), [join(f.root, 'build/app/outputs/flutter-apk/app-release.apk')]);
  } finally { await f.dispose(); }
});
