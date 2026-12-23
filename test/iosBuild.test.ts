import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { derivedData, detectIosTarget, findIosOutputs, IosTarget, listSchemes, parseSchemes, planIosBuild, planPodInstall, renderExportOptions, XCODEBUILD } from '../src/build/iosBuild';

async function fixture(files: Record<string, string>, folders: string[] = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow ios build-')));
  for (const folder of folders) await mkdir(join(root, folder), { recursive: true });
  for (const [name, value] of Object.entries(files)) { await mkdir(join(root, name, '..'), { recursive: true }); await writeFile(join(root, name), value); }
  return { root, dispose: () => rm(root, { recursive: true, force: true }) };
}
/** A folder holding a fake executable, used as the whole PATH. */
async function tool(root: string, name: string) {
  const bin = join(root, 'bin'); await mkdir(bin, { recursive: true });
  await writeFile(join(bin, name), '#!/bin/sh\nexit 0'); await chmod(join(bin, name), 0o755);
  return { PATH: bin, file: join(bin, name) };
}

test('detection finds Xcode workspaces before projects, cross-platform ios/ folders and Swift packages', async () => {
  const xcode = await fixture({}, ['Demo.xcodeproj', 'Demo.xcworkspace']);
  const rn = await fixture({ 'package.json': JSON.stringify({ dependencies: { 'react-native': '0.76.0' } }), 'ios/Podfile': "target 'App'", 'ios/Podfile.lock': 'PODS: []' }, ['ios/App.xcodeproj']);
  const expo = await fixture({ 'package.json': JSON.stringify({ dependencies: { expo: '52.0.0' } }) }, ['android']);
  const flutter = await fixture({ 'pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter\n' }, ['ios/Runner.xcworkspace', 'ios/Runner.xcodeproj']);
  const swift = await fixture({ 'Package.swift': '// swift-tools-version:5.9' });
  const twice = await fixture({}, ['A.xcodeproj', 'B.xcodeproj']);
  try {
    assert.deepEqual(await detectIosTarget(xcode.root), { root: xcode.root, directory: xcode.root, kind: 'Xcode', container: { type: 'workspace', path: join(xcode.root, 'Demo.xcworkspace') }, podfile: false, podsReady: true });
    const native = await detectIosTarget(rn.root);
    assert.equal(native?.kind, 'React Native'); assert.equal(native?.directory, join(rn.root, 'ios')); assert.equal(native?.container.type, 'project');
    assert.deepEqual([native?.podfile, native?.podsReady], [true, false], 'Pods/Manifest.lock is missing, so pods are not ready');
    await mkdir(join(rn.root, 'ios', 'Pods')); await writeFile(join(rn.root, 'ios', 'Pods', 'Manifest.lock'), 'PODS: []');
    assert.equal((await detectIosTarget(rn.root))?.podsReady, true);
    await writeFile(join(rn.root, 'ios', 'Pods', 'Manifest.lock'), 'PODS: [old]');
    assert.equal((await detectIosTarget(rn.root))?.podsReady, false, 'a stale Manifest.lock means pod install is needed');
    assert.equal(await detectIosTarget(expo.root), undefined, 'Expo without ios/ has no native iOS target');
    assert.equal((await detectIosTarget(flutter.root))?.container.path, join(flutter.root, 'ios', 'Runner.xcworkspace'));
    assert.deepEqual((await detectIosTarget(swift.root))?.container, { type: 'package', path: join(swift.root, 'Package.swift') });
    await assert.rejects(detectIosTarget(twice.root), /several \.xcodeproj bundles \(A\.xcodeproj, B\.xcodeproj\)/);
  } finally { for (const f of [xcode, rn, expo, flutter, swift, twice]) await f.dispose(); }
});

test('scheme lists from xcodebuild are parsed for projects and workspaces, including leading log lines', async () => {
  assert.deepEqual(parseSchemes('{"project":{"configurations":["Debug","Release","Staging"],"name":"Demo","schemes":["Demo","DemoTests"]}}'),
    { schemes: ['Demo', 'DemoTests'], configurations: ['Debug', 'Release', 'Staging'] });
  assert.deepEqual(parseSchemes('Resolving package graph\n{"workspace":{"name":"Demo","schemes":["Demo"]}}'), { schemes: ['Demo'], configurations: ['Debug', 'Release'] });
  assert.throws(() => parseSchemes('{"project":{"schemes":[]}}'), /no shared schemes/);
  assert.throws(() => parseSchemes('xcode-select: error: tool requires Xcode'), /did not list any schemes/);
  const calls: { file: string; args: readonly string[]; cwd?: string }[] = [];
  const processes = { run: async (file: string, args: readonly string[], options: { cwd?: string } = {}) => { calls.push({ file, args, cwd: options.cwd }); return { stdout: Buffer.from('{"workspace":{"schemes":["App"]}}'), stderr: Buffer.alloc(0) }; } };
  const target: IosTarget = { root: '/p', directory: '/p/ios', kind: 'React Native', container: { type: 'workspace', path: '/p/ios/App.xcworkspace' }, podfile: true, podsReady: true };
  assert.deepEqual((await listSchemes(target, processes)).schemes, ['App']);
  assert.deepEqual(calls, [{ file: XCODEBUILD, args: ['-list', '-json', '-workspace', '/p/ios/App.xcworkspace'], cwd: '/p/ios' }]);
  assert.deepEqual(await listSchemes({ ...target, kind: 'Flutter' }, processes), { schemes: ['Runner'], configurations: ['Debug', 'Release'] });
  assert.equal(calls.length, 1, 'Flutter does not run xcodebuild to list schemes');
});

test('native iOS builds are refused outside macOS with a pointer to EAS', async () => {
  const target: IosTarget = { root: '/p', directory: '/p', kind: 'Xcode', container: { type: 'project', path: '/p/Demo.xcodeproj' }, podfile: false, podsReady: true };
  for (const platform of ['win32', 'linux'] as const) {
    await assert.rejects(planIosBuild(target, { variant: 'ios-simulator', scheme: 'Demo' }, platform), /need macOS with Xcode.*Build with EAS profile/);
    await assert.rejects(planPodInstall({ ...target, podfile: true }, platform), /need macOS/);
  }
});

test('Xcode plans: Simulator build, then archive and export with a generated ExportOptions.plist or the project one', async () => {
  const f = await fixture({}, ['Demo.xcworkspace']);
  try {
    const target = (await detectIosTarget(f.root))!, derived = derivedData(target);
    const sim = await planIosBuild(target, { variant: 'ios-simulator', scheme: 'Demo' }, 'darwin');
    assert.equal(sim.steps.length, 1); assert.equal(sim.choice.configuration, 'Debug');
    assert.deepEqual(sim.steps[0].args, ['-workspace', join(f.root, 'Demo.xcworkspace'), '-scheme', 'Demo', '-configuration', 'Debug', '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived, 'build']);
    assert.equal(sim.steps[0].command, XCODEBUILD); assert.equal(sim.steps[0].shell, false);

    await assert.rejects(planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo' }, 'darwin'), /Choose how to export/);
    const archive = await planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo', method: 'ad-hoc' }, 'darwin');
    const xcarchive = join(derived, 'Archives', 'Demo.xcarchive');
    assert.deepEqual(archive.steps.map(step => step.args.at(-1) === 'archive' ? 'archive' : step.args[0]), ['archive', '-exportArchive']);
    assert.deepEqual(archive.steps[0].args.slice(0, 6), ['-workspace', join(f.root, 'Demo.xcworkspace'), '-scheme', 'Demo', '-configuration', 'Release']);
    assert.ok(archive.steps[0].args.includes('generic/platform=iOS'));
    assert.deepEqual(archive.steps[1].args, ['-exportArchive', '-archivePath', xcarchive, '-exportPath', join(derived, 'Export', 'ad-hoc'), '-exportOptionsPlist', join(derived, 'ExportOptions-ad-hoc.plist')]);
    assert.equal(archive.exportOptions?.contents, renderExportOptions('ad-hoc'));
    assert.match(renderExportOptions('app-store'), /<key>method<\/key>\n  <string>app-store<\/string>/);
    assert.ok(!archive.steps.flat().some(step => step.args.includes('-allowProvisioningUpdates')), 'MobileFlow never lets Xcode create profiles or certificates');

    await writeFile(join(f.root, 'ExportOptions.plist'), '<plist/>');
    const own = await planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo', configuration: 'Staging', method: 'app-store' }, 'darwin');
    assert.equal(own.exportOptions, undefined); assert.equal(own.projectExportOptions, join(f.root, 'ExportOptions.plist'));
    assert.equal(own.steps[1].args.at(-1), join(f.root, 'ExportOptions.plist')); assert.ok(own.steps[0].args.includes('Staging'));
  } finally { await f.dispose(); }
});

test('Swift packages build for the Simulator only, and unprepared CocoaPods block the build', async () => {
  const swift: IosTarget = { root: '/p', directory: '/p', kind: 'Swift package', container: { type: 'package', path: '/p/Package.swift' }, podfile: false, podsReady: true };
  const plan = await planIosBuild(swift, { variant: 'ios-simulator', scheme: 'Demo' }, 'darwin');
  assert.ok(!plan.steps[0].args.includes('-workspace') && !plan.steps[0].args.includes('-sdk'));
  await assert.rejects(planIosBuild(swift, { variant: 'ios-archive', scheme: 'Demo', method: 'development' }, 'darwin'), /Simulator here/);
  const pods: IosTarget = { root: '/p', directory: '/p/ios', kind: 'React Native', container: { type: 'project', path: '/p/ios/App.xcodeproj' }, podfile: true, podsReady: false };
  await assert.rejects(planIosBuild(pods, { variant: 'ios-simulator', scheme: 'App' }, 'darwin'), /Run pod install first/);
});

test('pod install needs React Native dependencies and pod on PATH, and is never planned for Flutter', async () => {
  const f = await fixture({ 'package.json': JSON.stringify({ dependencies: { 'react-native': '0.76.0' } }), 'ios/Podfile': "target 'App'" }, ['ios/App.xcodeproj']);
  try {
    const target = (await detectIosTarget(f.root))!;
    await assert.rejects(planPodInstall(target, 'darwin', { PATH: '' }), /dependencies are not prepared/);
    await mkdir(join(f.root, 'node_modules', 'react-native'), { recursive: true }); await writeFile(join(f.root, 'node_modules', 'react-native', 'package.json'), '{}');
    await assert.rejects(planPodInstall(target, 'darwin', { PATH: '' }), /CocoaPods \(pod\) was not found/);
    const pod = await tool(f.root, 'pod');
    assert.deepEqual(await planPodInstall(target, 'darwin', { PATH: pod.PATH }), { directory: join(f.root, 'ios'), command: pod.file, args: ['install'], shell: false, label: 'React Native: pod install', kind: 'React Native' });
    await assert.rejects(planPodInstall({ ...target, kind: 'Flutter' }, 'darwin', { PATH: pod.PATH }), /does not need pod install/);
  } finally { await f.dispose(); }
});

test('Flutter plans use flutter build ios and flutter build ipa with the chosen export method', async () => {
  const f = await fixture({ 'pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter\n', 'ios/Podfile': '' }, ['ios/Runner.xcworkspace']);
  try {
    const target = (await detectIosTarget(f.root))!;
    await assert.rejects(planIosBuild(target, { variant: 'ios-simulator' }, 'darwin', { PATH: '' }), /flutter pub get/);
    await mkdir(join(f.root, '.dart_tool'), { recursive: true }); await writeFile(join(f.root, '.dart_tool', 'package_config.json'), '{}');
    await assert.rejects(planIosBuild(target, { variant: 'ios-simulator' }, 'darwin', { PATH: '' }), /Flutter SDK was not found/);
    const flutter = await tool(f.root, 'flutter');
    const sim = await planIosBuild(target, { variant: 'ios-simulator' }, 'darwin', { PATH: flutter.PATH });
    assert.deepEqual([sim.steps[0].command, sim.steps[0].directory, sim.steps[0].args], [flutter.file, f.root, ['build', 'ios', '--simulator', '--debug', '--no-pub']]);
    const ipa = await planIosBuild(target, { variant: 'ios-archive', method: 'app-store' }, 'darwin', { PATH: flutter.PATH });
    assert.deepEqual(ipa.steps[0].args, ['build', 'ipa', '--release', '--no-pub', '--export-method', 'app-store']);
    await writeFile(join(f.root, 'ios', 'ExportOptions.plist'), '<plist/>');
    const own = await planIosBuild(target, { variant: 'ios-archive', method: 'app-store' }, 'darwin', { PATH: flutter.PATH });
    assert.deepEqual(own.steps[0].args.slice(-2), ['--export-options-plist', join(f.root, 'ios', 'ExportOptions.plist')]);
  } finally { await f.dispose(); }
});

test('outputs are found only in the conventional folders: .app bundles, archives and IPAs', async () => {
  const f = await fixture({
    'build/mobileflow-ios/Export/ad-hoc/Demo.ipa': 'IPA', 'build/mobileflow-ios/Export/ad-hoc/DistributionSummary.plist': '',
    'build/mobileflow-ios/Build/Products/Debug-iphonesimulator/Demo.app/Info.plist': '', 'build/mobileflow-ios/Build/Products/Debug-iphoneos/Device.app/Info.plist': '',
    'build/mobileflow-ios/Archives/Demo.xcarchive/Info.plist': '', 'build/mobileflow-ios/Build/Products/Debug-iphonesimulator/Fake.app': 'a file, not a bundle'
  }, ['Demo.xcodeproj']);
  const flutter = await fixture({ 'pubspec.yaml': 'dependencies:\n  flutter:\n    sdk: flutter\n', 'build/ios/ipa/Runner.ipa': 'IPA', 'build/ios/iphonesimulator/Runner.app/Info.plist': '', 'build/ios/archive/Runner.xcarchive/Info.plist': '' }, ['ios/Runner.xcodeproj']);
  try {
    const xcode = (await detectIosTarget(f.root))!, products = join(f.root, 'build', 'mobileflow-ios');
    assert.deepEqual(await findIosOutputs(xcode, 'ios-simulator'), [join(products, 'Build', 'Products', 'Debug-iphonesimulator', 'Demo.app')]);
    assert.deepEqual(await findIosOutputs(xcode, 'ios-archive'), [join(products, 'Archives', 'Demo.xcarchive'), join(products, 'Export', 'ad-hoc', 'Demo.ipa')]);
    const app = (await detectIosTarget(flutter.root))!, build = join(flutter.root, 'build', 'ios');
    assert.deepEqual(await findIosOutputs(app, 'ios-simulator'), [join(build, 'iphonesimulator', 'Runner.app')]);
    assert.deepEqual(await findIosOutputs(app, 'ios-archive'), [join(build, 'archive', 'Runner.xcarchive'), join(build, 'ipa', 'Runner.ipa')]);
  } finally { await f.dispose(); await flutter.dispose(); }
});

test('automatic signing adds the App Store Connect key flags to archive and export, and only there', async () => {
  const f = await fixture({}, ['Demo.xcworkspace']);
  try {
    const target = (await detectIosTarget(f.root))!, authentication = { keyPath: '/tmp/k/AuthKey_2X9R4HXF34.p8', keyId: '2X9R4HXF34', issuerId: '57246542-96fe-1a63-e053-0824d011072a' };
    const flags = ['-allowProvisioningUpdates', '-authenticationKeyPath', authentication.keyPath, '-authenticationKeyID', authentication.keyId, '-authenticationKeyIssuerID', authentication.issuerId];
    const plan = await planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo', method: 'app-store', authentication }, 'darwin');
    assert.deepEqual(plan.steps[0].args.slice(-8), [...flags, 'archive']);
    assert.deepEqual(plan.steps[1].args.slice(-7), flags);
    await assert.rejects(planIosBuild(target, { variant: 'ios-simulator', scheme: 'Demo', authentication }, 'darwin'), /Simulator builds do not need/);
    await assert.rejects(planIosBuild({ ...target, kind: 'Flutter' }, { variant: 'ios-archive', method: 'app-store', authentication }, 'darwin'), /flutter build ipa cannot pass an App Store Connect key/);
  } finally { await f.dispose(); }
});
