import { access, readdir, readFile, realpath, stat, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';

export type BuildVariant = 'debug-apk' | 'release-apk' | 'release-aab';
export type ProjectKind = 'Flutter' | 'React Native' | 'Expo' | 'Native Android';
export interface BuildProject { root: string; directory: string; kind: ProjectKind; needsAndroidSetup?: boolean }
export interface BuildPlan extends BuildProject { command: string; args: string[]; env?: Record<string, string>; shell: boolean; label?: string }
const exists = async (file: string): Promise<boolean> => { try { return (await stat(file)).isFile(); } catch { return false; } };
async function contents(file: string): Promise<string> {
  if (!await exists(file)) return '';
  if ((await stat(file)).size > 262_144) throw new Error(`Project marker is too large to inspect: ${file}`);
  return readFile(file, 'utf8');
}
async function gradleProject(directory: string): Promise<boolean> {
  return (await exists(join(directory, 'settings.gradle')) || await exists(join(directory, 'settings.gradle.kts')))
    && (await exists(join(directory, 'gradlew')) || await exists(join(directory, 'gradlew.bat')));
}
/** Inspection never executes package scripts, Gradle, Flutter or device tools. */
export async function detectBuildProject(folder: string): Promise<BuildProject> {
  if (!isAbsolute(folder)) throw new Error('Choose an absolute local project folder.');
  const root = await realpath(folder);
  if (!(await stat(root)).isDirectory()) throw new Error('Choose a project folder.');
  const pubspec = await contents(join(root, 'pubspec.yaml'));
  const manifest = await contents(join(root, 'package.json'));
  let reactNative = false, expo = false;
  if (manifest) {
    let pkg: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    try { pkg = JSON.parse(manifest); } catch { throw new Error('The selected folder contains an invalid package.json.'); }
    expo = !!pkg && typeof pkg === 'object' && !!(pkg.dependencies?.expo || pkg.devDependencies?.expo);
    reactNative = expo || !!pkg && typeof pkg === 'object' && !!(pkg.dependencies?.['react-native'] || pkg.devDependencies?.['react-native']);
  }
  const flutter = /^\s*sdk:\s*flutter\s*(?:#.*)?$/m.test(pubspec);
  if (flutter && reactNative) throw new Error('This folder contains both Flutter and React Native markers. Choose the specific app folder.');
  if (flutter) {
    if (!await gradleProject(join(root, 'android'))) throw new Error('Flutter was detected, but its android/ Gradle project is missing. Add Android support with Flutter tooling first.');
    return { root, directory: root, kind: 'Flutter' };
  }
  if (reactNative) {
    const ready = await gradleProject(join(root, 'android'));
    if (!ready && !expo) throw new Error('React Native was detected without Expo, but android/ is missing or incomplete. Choose the app root containing android/ with its Gradle wrapper and settings, or restore the native project files.');
    return { root, directory: join(root, 'android'), kind: expo ? 'Expo' : 'React Native', ...(!ready ? { needsAndroidSetup: true } : {}) };
  }
  for (const directory of [root, join(root, 'android')]) {
    if (!await gradleProject(directory)) continue;
    const scripts = await Promise.all(['build.gradle', 'build.gradle.kts', 'app/build.gradle', 'app/build.gradle.kts'].map(file => contents(join(directory, file))));
    if (scripts.some(script => /com\.android\.(?:application|library)|\bandroid\s*\{/.test(script)) || await exists(join(directory, 'app', 'src', 'main', 'AndroidManifest.xml'))) {
      return { root, directory, kind: 'Native Android' };
    }
  }
  throw new Error('No buildable Android app found in this folder. Choose a Flutter, Expo or React Native app root, or a native Android Gradle root. To install an existing APK from any project or output folder, use MobileFlow: Install APK from Folder.');
}
async function sdkTaskEnv(sdkPath: string | undefined): Promise<Record<string, string> | undefined> {
  if (!sdkPath) return;
  if (!isAbsolute(sdkPath)) throw new Error('mobileflow.sdkPath must be an absolute Android SDK directory.');
  let sdk: string;
  try { sdk = await realpath(sdkPath); if (!(await stat(sdk)).isDirectory()) throw new Error('not a directory'); }
  catch { throw new Error('mobileflow.sdkPath is unavailable or is not a directory. Set it to an installed Android SDK root before building.'); }
  // Scope the override to this task; do not edit the app or the machine environment.
  return { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk };
}
/**
 * Flutter release build through the app's own Gradle wrapper (the tasks `flutter build` runs). Used when
 * MobileFlow injects an upload key: `flutter build` does not pass the injected-signing variables to Gradle.
 */
export async function planFlutterGradleRelease(project: BuildProject, variant: BuildVariant, platform = process.platform, sdkPath?: string): Promise<BuildPlan> {
  if (project.kind !== 'Flutter' || variant === 'debug-apk') throw new Error('Gradle-wrapper Flutter builds are only used for release outputs.');
  if (!await exists(join(project.root, '.dart_tool', 'package_config.json'))) throw new Error('Flutter dependencies are not prepared. Run flutter pub get in this project, then build again.');
  const directory = join(project.root, 'android');
  if (!/^\s*flutter\.sdk\s*=/m.test(await contents(join(directory, 'local.properties')))) {
    throw new Error('android/local.properties does not record the Flutter SDK yet. Run flutter pub get (or one flutter build) in this project, then build again.');
  }
  const windows = platform === 'win32', wrapper = join(directory, windows ? 'gradlew.bat' : 'gradlew');
  try { await access(wrapper, windows ? constants.F_OK : constants.X_OK); }
  catch { throw new Error(windows ? 'The Flutter project needs android/gradlew.bat for Windows builds.' : 'The Flutter project needs an executable android/gradlew wrapper.'); }
  const taskEnv = await sdkTaskEnv(sdkPath);
  return { ...project, directory, command: windows ? '.\\gradlew.bat' : wrapper, args: [variant === 'release-aab' ? 'bundleRelease' : 'assembleRelease', '--console=plain', '--no-daemon'],
    shell: windows, label: `Flutter: Android release ${variant === 'release-aab' ? 'AAB' : 'APK'} (Gradle)`, ...(taskEnv ? { env: taskEnv } : {}) };
}
export async function planBuild(project: BuildProject, platform = process.platform, env = process.env, sdkPath?: string, variant: BuildVariant = 'debug-apk'): Promise<BuildPlan> {
  if (!['debug-apk', 'release-apk', 'release-aab'].includes(variant)) throw new Error('Choose Debug APK, Release APK or Release AAB.');
  const windows = platform === 'win32';
  const mode = variant === 'debug-apk' ? 'debug' : 'release';
  const format = variant === 'release-aab' ? 'AAB' : 'APK';
  const label = `${project.kind}: Android ${mode} ${format}`;
  if (project.needsAndroidSetup) throw new Error('Prepare the Expo Android project before building its APK.');
  const taskEnv = await sdkTaskEnv(sdkPath);
  if (project.kind === 'Flutter') {
    if (!await exists(join(project.root, '.dart_tool', 'package_config.json'))) throw new Error('Flutter dependencies are not prepared. Run flutter pub get in this project, then build again.');
    const pathValue = env.PATH ?? env.Path ?? '';
    const executable = windows ? 'flutter.bat' : 'flutter';
    for (const entry of pathValue.split(windows ? ';' : delimiter)) {
      const folder = entry.replace(/^"|"$/g, '');
      if (!isAbsolute(folder)) continue;
      const file = join(folder, executable);
      try { await access(file, windows ? constants.F_OK : constants.X_OK); } catch { continue; }
      if (!await exists(file)) continue;
      // Windows batch launch uses a fixed command; the resolved folder is passed as environment data.
      return { ...project, command: windows ? executable : file, args: ['build', format === 'AAB' ? 'appbundle' : 'apk', `--${mode}`, '--no-pub'], shell: windows, label,
        ...(windows ? { env: { ...taskEnv, PATH: `${folder};${pathValue}` } } : taskEnv ? { env: taskEnv } : {}) };
    }
    throw new Error('Flutter SDK was not found on PATH. Install Flutter, add its bin folder to PATH, then restart VS Code.');
  }
  if ((project.kind === 'React Native' || project.kind === 'Expo') && !await exists(join(project.root, 'node_modules', 'react-native', 'package.json'))) {
    throw new Error('React Native dependencies are not prepared. Install this project’s dependencies with its package manager, then build again.');
  }
  const wrapper = join(project.directory, windows ? 'gradlew.bat' : 'gradlew');
  try { await access(wrapper, windows ? constants.F_OK : constants.X_OK); }
  catch { throw new Error(windows ? 'The project needs gradlew.bat for Windows builds.' : 'The project needs an executable gradlew wrapper. Check its executable permission before retrying.'); }
  return { ...project, command: windows ? '.\\gradlew.bat' : wrapper, args: [format === 'AAB' ? 'bundleRelease' : mode === 'release' ? 'assembleRelease' : 'assembleDebug', '--console=plain', '--no-daemon'], shell: windows, label, ...(taskEnv ? { env: taskEnv } : {}) };
}
/** Plans native generation only. Execution requires its own explicit source-change confirmation. */
export async function planExpoAndroidSetup(project: BuildProject, platform = process.platform, env = process.env): Promise<BuildPlan> {
  if (project.kind !== 'Expo' || !project.needsAndroidSetup) throw new Error('This project does not need Expo Android generation.');
  // An incomplete native folder may contain hand-written changes. Never run prebuild over it.
  try { await lstat(join(project.root, 'android')); throw new Error('An existing android/ folder is incomplete. Restore or back it up and resolve it manually; MobileFlow will not regenerate over existing native files.'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const expoRoot = join(project.root, 'node_modules', 'expo');
  const manifest = await contents(join(expoRoot, 'package.json'));
  if (!manifest || !await exists(join(project.root, 'node_modules', 'react-native', 'package.json'))) throw new Error('Prepare this Expo project’s dependencies with its package manager before generating Android files. No packages are installed automatically.');
  let bin: unknown;
  try { const pkg = JSON.parse(manifest); bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.expo; }
  catch { throw new Error('The installed Expo package.json is invalid. Repair this project’s dependencies first.'); }
  if (typeof bin !== 'string' || !bin || isAbsolute(bin)) throw new Error('The installed Expo package has no supported local CLI entry point.');
  const cli = resolve(expoRoot, bin), within = relative(expoRoot, cli);
  if (within.startsWith('..') || isAbsolute(within) || !await exists(cli)) throw new Error('The installed Expo CLI entry point is missing or outside its package. Repair the project dependencies.');
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const entry of pathValue.split(platform === 'win32' ? ';' : delimiter)) {
    const folder = entry.replace(/^"|"$/g, ''); if (!isAbsolute(folder)) continue;
    const node = join(folder, platform === 'win32' ? 'node.exe' : 'node');
    try { await access(node, platform === 'win32' ? constants.F_OK : constants.X_OK); } catch { continue; }
    if (await exists(node)) return { ...project, directory: project.root, command: node, args: [cli, 'prebuild', '--platform', 'android', '--no-install'], shell: false, label: 'Expo: prepare Android project' };
  }
  throw new Error('Node.js was not found on PATH. Install a version supported by this Expo SDK, then restart VS Code.');
}
/** Scan conventional APK output folders only; do not walk node_modules or follow symlinks. */
export async function findBuildApks(project: BuildProject, variant: BuildVariant = 'debug-apk', viaGradle = false): Promise<string[]> {
  const bundle = variant === 'release-aab';
  // Flutter copies APKs to flutter-apk/; a direct Gradle build leaves them in Gradle's apk/ folder.
  const roots = bundle ? [join(project.kind === 'Flutter' ? join(project.root,'build') : project.directory, 'app', ...(project.kind === 'Flutter' ? [] : ['build']), 'outputs', 'bundle')] : project.kind === 'Flutter' ? [join(project.root, 'build', 'app', 'outputs', viaGradle ? 'apk' : 'flutter-apk')]
    : [join(project.directory, 'app', 'build', 'outputs', 'apk')];
  const apks: string[] = [];
  async function walk(folder: string, depth: number, base = folder): Promise<void> {
    let entries;
    try { entries = await readdir(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const file = join(folder, entry.name);
      const outputPath = relative(base, file);
      if (entry.isDirectory() && depth > 0) await walk(file, depth - 1, base);
      else if (entry.isFile() && (bundle ? /\.aab$/i : /\.apk$/i).test(entry.name) && !/androidTest/i.test(outputPath) && (variant === 'debug-apk' ? /(?:^|[\\/])debug(?:[\\/]|$)|-debug\.apk$/i : /(?:^|[\\/])release(?:[\\/]|$)|-release(?:-unsigned)?\.(?:apk|aab)$/i).test(outputPath)) apks.push(file);
    }
  }
  for (const folder of roots) await walk(folder, 4);
  return apks.sort();
}
