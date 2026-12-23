import { access, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { ProcessExecutor } from '../utils/processRunner';
import type { ManualSigning } from './iosSigning';

export type IosKind = 'Xcode' | 'Swift package' | 'Flutter' | 'React Native' | 'Expo';
export type IosVariant = 'ios-simulator' | 'ios-archive';
export type ExportMethod = 'development' | 'ad-hoc' | 'app-store';
export interface IosContainer { type: 'workspace' | 'project' | 'package'; path: string }
/** An iOS app MobileFlow can build. `directory` is where xcodebuild, pod or flutter run. */
export interface IosTarget { root: string; directory: string; kind: IosKind; container: IosContainer; podfile: boolean; podsReady: boolean }
export interface IosSchemes { schemes: string[]; configurations: string[] }
/** One step of an iOS build, run as a VS Code task like Android builds. */
export interface IosPlan { directory: string; command: string; args: string[]; shell: false; label: string; kind: string }
/** An App Store Connect key file that lets Xcode manage signing in the developer account (-allowProvisioningUpdates). */
export interface XcodeAuthentication { keyPath: string; keyId: string; issuerId: string }
export interface IosBuildChoice { variant: IosVariant; scheme?: string; configuration?: string; method?: ExportMethod; authentication?: XcodeAuthentication; manual?: ManualSigning }
export interface IosBuildPlan {
  target: IosTarget; choice: IosBuildChoice; steps: IosPlan[];
  /** ExportOptions.plist MobileFlow writes before exporting; absent when the project provides its own. */
  exportOptions?: { file: string; contents: string };
  /** The project's own ExportOptions.plist, used as is. */
  projectExportOptions?: string;
}

export const XCODEBUILD = '/usr/bin/xcodebuild';
export const EXPORT_METHODS: { method: ExportMethod; label: string; detail: string }[] = [
  { method: 'development', label: 'Development', detail: 'Installs on devices registered in your development provisioning profile.' },
  { method: 'ad-hoc', label: 'Ad hoc', detail: 'Installs on up to 100 registered devices without the App Store.' },
  { method: 'app-store', label: 'App Store', detail: 'For TestFlight and App Store Connect upload. Nothing is uploaded by this build.' }
];

const isFile = async (file: string) => { try { return (await stat(file)).isFile(); } catch { return false; } };
const isDirectory = async (file: string) => { try { return (await stat(file)).isDirectory(); } catch { return false; } };
async function small(file: string): Promise<string> {
  if (!await isFile(file) || (await stat(file)).size > 262_144) return '';
  return readFile(file, 'utf8');
}
/** The one Xcode workspace or project in a folder; a workspace wins because CocoaPods apps need it. */
async function container(directory: string): Promise<IosContainer | undefined> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const named = (extension: string) => entries.filter(entry => entry.isDirectory() && entry.name.endsWith(extension)).map(entry => entry.name).sort();
  for (const [extension, type] of [['.xcworkspace', 'workspace'], ['.xcodeproj', 'project']] as const) {
    const found = named(extension);
    if (found.length > 1) throw new Error(`${directory} contains several ${extension} bundles (${found.join(', ')}). Choose the folder of the app you want to build.`);
    if (found.length) return { type, path: join(directory, found[0]) };
  }
}
async function pods(directory: string): Promise<{ podfile: boolean; podsReady: boolean }> {
  if (!await isFile(join(directory, 'Podfile'))) return { podfile: false, podsReady: true };
  const lock = await small(join(directory, 'Podfile.lock')), manifest = await small(join(directory, 'Pods', 'Manifest.lock'));
  return { podfile: true, podsReady: !!lock && lock === manifest };
}

/**
 * Finds an iOS target without running anything. Returns undefined when the folder has no iOS app,
 * such as a React Native app without ios/ or an Android-only project.
 */
export async function detectIosTarget(folder: string): Promise<IosTarget | undefined> {
  if (!isAbsolute(folder)) throw new Error('Choose an absolute local project folder.');
  const root = await realpath(folder);
  const pubspec = await small(join(root, 'pubspec.yaml')), manifest = await small(join(root, 'package.json'));
  let kind: IosKind | undefined;
  if (/^\s*sdk:\s*flutter\s*(?:#.*)?$/m.test(pubspec)) kind = 'Flutter';
  else if (manifest) {
    try {
      const pkg = JSON.parse(manifest), has = (name: string) => !!(pkg?.dependencies?.[name] || pkg?.devDependencies?.[name]);
      kind = has('expo') ? 'Expo' : has('react-native') ? 'React Native' : undefined;
    } catch { return; }
  }
  if (kind) {
    const directory = join(root, 'ios'), found = await container(directory);
    return found ? { root, directory, kind, container: found, ...await pods(directory) } : undefined;
  }
  for (const directory of [root, join(root, 'ios')]) {
    const found = await container(directory);
    if (found) return { root, directory, kind: 'Xcode', container: found, ...await pods(directory) };
  }
  if (await isFile(join(root, 'Package.swift'))) return { root, directory: root, kind: 'Swift package', container: { type: 'package', path: join(root, 'Package.swift') }, podfile: false, podsReady: true };
}

/** Parses `xcodebuild -list -json`, which may print log lines before the JSON. */
export function parseSchemes(output: string): IosSchemes {
  const start = output.indexOf('{');
  if (start < 0) throw new Error('xcodebuild did not list any schemes.');
  let parsed: { project?: { schemes?: string[]; configurations?: string[] }; workspace?: { schemes?: string[] } };
  try { parsed = JSON.parse(output.slice(start)); } catch { throw new Error('xcodebuild returned a scheme list MobileFlow could not read.'); }
  const schemes = (parsed.project?.schemes ?? parsed.workspace?.schemes ?? []).filter(name => typeof name === 'string');
  const configurations = (parsed.project?.configurations ?? []).filter(name => typeof name === 'string');
  if (!schemes.length) throw new Error('This Xcode project has no shared schemes. In Xcode, open Product > Scheme > Manage Schemes and tick Shared.');
  return { schemes, configurations: configurations.length ? configurations : ['Debug', 'Release'] };
}
const containerArgs = (target: IosTarget) => target.container.type === 'package' ? [] : [target.container.type === 'workspace' ? '-workspace' : '-project', target.container.path];

/** Lists schemes and configurations. Flutter apps always build the Runner scheme through Flutter. */
export async function listSchemes(target: IosTarget, processes: ProcessExecutor, signal?: AbortSignal): Promise<IosSchemes> {
  if (target.kind === 'Flutter') return { schemes: ['Runner'], configurations: ['Debug', 'Release'] };
  const result = await processes.run(XCODEBUILD, ['-list', '-json', ...containerArgs(target)], { cwd: target.directory, timeoutMs: 120_000, signal });
  return parseSchemes(result.stdout.toString('utf8'));
}

export const IOS_NEEDS_MAC = 'Native iOS builds need macOS with Xcode. On Windows and Linux, build Expo apps with Build with EAS profile, or open this project on a Mac.';
function requireMac(platform: string): void { if (platform !== 'darwin') throw new Error(IOS_NEEDS_MAC); }
async function onPath(executable: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const file = join(folder, executable);
    try { await access(file, constants.X_OK); if (await isFile(file)) return file; } catch { /* keep looking */ }
  }
}
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function renderExportOptions(method: ExportMethod, manual?: ManualSigning): string {
  const signing = manual
    ? `  <key>signingStyle</key>\n  <string>manual</string>\n  <key>teamID</key>\n  <string>${xml(manual.teamId)}</string>\n  <key>signingCertificate</key>\n  <string>${xml(manual.identity)}</string>\n`
      + `  <key>provisioningProfiles</key>\n  <dict>\n    <key>${xml(manual.bundleId)}</key>\n    <string>${xml(manual.profileUuid)}</string>\n  </dict>\n`
    : `  <key>signingStyle</key>\n  <string>automatic</string>\n`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n`
    + `  <key>method</key>\n  <string>${method}</string>\n${signing}  <key>destination</key>\n  <string>export</string>\n</dict>\n</plist>\n`;
}
/** Where MobileFlow points xcodebuild's derived data, so outputs are easy to find and stay inside the project. */
export const derivedData = (target: IosTarget) => join(target.directory, 'build', 'mobileflow-ios');

/** CocoaPods install, run only after its own confirmation. Flutter runs pod install itself during its build. */
export async function planPodInstall(target: IosTarget, platform = process.platform, env = process.env): Promise<IosPlan> {
  requireMac(platform);
  if (!target.podfile || target.kind === 'Flutter') throw new Error('This project does not need pod install from MobileFlow.');
  if ((target.kind === 'React Native' || target.kind === 'Expo') && !await isFile(join(target.root, 'node_modules', 'react-native', 'package.json'))) {
    throw new Error('React Native dependencies are not prepared. Install this project\'s dependencies with its package manager, then try again.');
  }
  const pod = await onPath('pod', env);
  if (!pod) throw new Error('CocoaPods (pod) was not found on PATH. Install CocoaPods, then restart VS Code.');
  return { directory: target.directory, command: pod, args: ['install'], shell: false, label: `${target.kind}: pod install`, kind: target.kind };
}

/** Plans an iOS build without running anything. Archives are exported to an IPA in a second step. */
export async function planIosBuild(target: IosTarget, choice: IosBuildChoice, platform = process.platform, env = process.env): Promise<IosBuildPlan> {
  requireMac(platform);
  if (target.podfile && !target.podsReady && target.kind !== 'Flutter') throw new Error('CocoaPods are not installed or are out of date. Run pod install first.');
  const simulator = choice.variant === 'ios-simulator';
  if (!simulator && !choice.method) throw new Error('Choose how to export the IPA: development, ad hoc or App Store.');
  const projectExportOptions = !simulator && !choice.manual && await isFile(join(target.directory, 'ExportOptions.plist')) ? join(target.directory, 'ExportOptions.plist') : undefined;
  const label = `${target.kind}: iOS ${simulator ? 'Simulator app' : 'archive and IPA'}`;

  if (choice.authentication && simulator) throw new Error('Simulator builds do not need App Store Connect signing.');
  if (choice.authentication && target.kind === 'Flutter') throw new Error('flutter build ipa cannot pass an App Store Connect key to Xcode. Sign in to your Apple account in Xcode instead, or open ios/Runner.xcworkspace and archive it as an Xcode project.');
  if (choice.manual && (simulator || target.kind === 'Flutter' || target.kind === 'Swift package')) throw new Error(simulator ? 'Simulator builds do not need a signing profile.' : 'Manual signing from MobileFlow is available for Xcode, React Native and Expo archives. For Flutter, set the profile in ios/Runner.xcworkspace or add an ExportOptions.plist to ios/.');
  if (choice.manual && choice.authentication) throw new Error('Choose either manual signing or automatic signing with the App Store Connect key.');
  const auth = choice.authentication ? ['-allowProvisioningUpdates', '-authenticationKeyPath', choice.authentication.keyPath, '-authenticationKeyID', choice.authentication.keyId, '-authenticationKeyIssuerID', choice.authentication.issuerId] : [];
  if (target.kind === 'Flutter') {
    if (!await isFile(join(target.root, '.dart_tool', 'package_config.json'))) throw new Error('Flutter dependencies are not prepared. Run flutter pub get in this project, then build again.');
    const flutter = await onPath('flutter', env);
    if (!flutter) throw new Error('Flutter SDK was not found on PATH. Install Flutter, add its bin folder to PATH, then restart VS Code.');
    const args = simulator ? ['build', 'ios', '--simulator', '--debug', '--no-pub']
      : ['build', 'ipa', '--release', '--no-pub', ...(projectExportOptions ? ['--export-options-plist', projectExportOptions] : ['--export-method', choice.method!])];
    return { target, choice, steps: [{ directory: target.root, command: flutter, args, shell: false, label, kind: target.kind }], ...(projectExportOptions ? { projectExportOptions } : {}) };
  }

  if (!choice.scheme) throw new Error('Choose the scheme to build.');
  if (target.kind === 'Swift package' && !simulator) throw new Error('Swift packages can be built for the Simulator here. To archive an app, open it as an Xcode project.');
  const configuration = choice.configuration ?? (simulator ? 'Debug' : 'Release'), derived = derivedData(target);
  const common = [...containerArgs(target), '-scheme', choice.scheme, '-configuration', configuration];
  if (simulator) {
    const args = [...common, ...(target.kind === 'Swift package' ? [] : ['-sdk', 'iphonesimulator']), '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived, 'build'];
    return { target, choice: { ...choice, configuration }, steps: [{ directory: target.directory, command: XCODEBUILD, args, shell: false, label, kind: target.kind }] };
  }
  const archive = join(derived, 'Archives', `${choice.scheme}.xcarchive`);
  // Build settings apply to every target in the scheme, so apps with extensions need their own ExportOptions.plist instead.
  const manual = choice.manual ? ['CODE_SIGN_STYLE=Manual', `DEVELOPMENT_TEAM=${choice.manual.teamId}`, `CODE_SIGN_IDENTITY=${choice.manual.identity}`, `PROVISIONING_PROFILE_SPECIFIER=${choice.manual.profileUuid}`] : [];
  const exportOptions = projectExportOptions ? undefined : { file: join(derived, `ExportOptions-${choice.method}.plist`), contents: renderExportOptions(choice.method!, choice.manual) };
  return {
    target, choice: { ...choice, configuration }, ...(exportOptions ? { exportOptions } : {}), ...(projectExportOptions ? { projectExportOptions } : {}),
    steps: [
      { directory: target.directory, command: XCODEBUILD, args: [...common, '-destination', 'generic/platform=iOS', '-derivedDataPath', derived, '-archivePath', archive, ...auth, ...manual, 'archive'], shell: false, label: `${target.kind}: iOS archive`, kind: target.kind },
      { directory: target.directory, command: XCODEBUILD, args: ['-exportArchive', '-archivePath', archive, '-exportPath', join(derived, 'Export', choice.method!), '-exportOptionsPlist', projectExportOptions ?? exportOptions!.file, ...auth], shell: false, label: `${target.kind}: export IPA`, kind: target.kind }
    ]
  };
}

/** Looks in the conventional output folders only. `.app` and `.xcarchive` are folders; symlinks are not followed. */
export async function findIosOutputs(target: IosTarget, variant: IosVariant): Promise<string[]> {
  const found: string[] = [];
  async function collect(folder: string, match: RegExp, depth: number): Promise<void> {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const file = join(folder, entry.name);
      if (match.test(entry.name)) found.push(file);
      else if (entry.isDirectory() && depth > 0) await collect(file, match, depth - 1);
    }
  }
  const simulator = variant === 'ios-simulator';
  if (target.kind === 'Flutter') {
    const build = join(target.root, 'build', 'ios');
    if (simulator) await collect(join(build, 'iphonesimulator'), /\.app$/i, 0);
    else { await collect(join(build, 'ipa'), /\.ipa$/i, 0); await collect(join(build, 'archive'), /\.xcarchive$/i, 0); }
  } else {
    const derived = derivedData(target);
    if (simulator) {
      const products = join(derived, 'Build', 'Products');
      for (const entry of await readdir(products, { withFileTypes: true }).catch(() => [])) {
        if (entry.isDirectory() && /-iphonesimulator$/.test(entry.name)) await collect(join(products, entry.name), /\.app$/i, 0);
      }
    } else { await collect(join(derived, 'Export'), /\.ipa$/i, 1); await collect(join(derived, 'Archives'), /\.xcarchive$/i, 0); }
  }
  const usable: string[] = [];
  for (const file of found) if (/\.ipa$/i.test(file) ? await isFile(file) : await isDirectory(file)) usable.push(file);
  return usable.sort();
}

/**
 * The app's bundle identifiers, read from app.json (Expo) or the Xcode project file, without running anything.
 * Test bundles and identifiers built from build settings, such as $(PRODUCT_NAME), are left out.
 */
export async function detectIosBundleIds(target: IosTarget): Promise<string[]> {
  const found = new Set<string>();
  if (target.kind === 'Expo') {
    try { const id = JSON.parse(await small(join(target.root, 'app.json')) || '{}')?.expo?.ios?.bundleIdentifier; if (typeof id === 'string') found.add(id); } catch { /* fall through to the Xcode project */ }
  }
  if (target.kind !== 'Swift package') {
    const projects = (await readdir(target.directory, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory() && entry.name.endsWith('.xcodeproj'));
    for (const project of projects) {
      const file = join(target.directory, project.name, 'project.pbxproj');
      if (!await isFile(file) || (await stat(file)).size > 8 * 1024 * 1024) continue;
      for (const match of (await readFile(file, 'utf8')).matchAll(/PRODUCT_BUNDLE_IDENTIFIER = "?([^";\s]+)"?;/g)) {
        const id = match[1];
        if (!id.includes('$') && !/Tests$/i.test(id)) found.add(id);
      }
    }
  }
  return [...found].sort();
}
