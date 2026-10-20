import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { BuildProject } from './projectBuild';

export type SigningKind = 'release-key' | 'debug-key' | 'unsigned' | 'not-generated' | 'unknown';
export interface ReleaseSetup {
  versionName?: string; versionCode?: number; versionSource?: string;
  signing: SigningKind; signingSource?: string;
  notes: string[]; problems: string[];
}
const SIGNING_LABEL: Record<SigningKind, string> = {
  'release-key': 'release key', 'debug-key': 'debug key', unsigned: 'unsigned',
  'not-generated': 'Android project not generated', unknown: 'signing not recognized'
};

const isFile = async (file: string): Promise<boolean> => { try { return (await stat(file)).isFile(); } catch { return false; } };
async function contents(file: string): Promise<string> {
  if (!await isFile(file)) return '';
  if ((await stat(file)).size > 262_144) throw new Error(`File is too large to inspect: ${file}`);
  return readFile(file, 'utf8');
}
/** Drop comments so commented-out signing blocks are ignored; keeps `https://` inside strings. */
function stripComments(script: string): string {
  return script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'\w])\/\/.*$/gm, '$1');
}
/** Body of the first `name { … }` block (Groovy) or `getByName/create/named("name") { … }` block (Kotlin DSL). */
function block(script: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:\\b${name}\\s*|\\b(?:getByName|create|named|maybeCreate)\\(\\s*["']${name}["']\\s*\\)\\s*)\\{`);
  const match = pattern.exec(script); if (!match) return;
  let depth = 1, index = match.index + match[0].length;
  for (const start = index; index < script.length; index++) {
    if (script[index] === '{') depth++;
    else if (script[index] === '}' && --depth === 0) return script.slice(start, index);
  }
}

/**
 * Passive inspection of a project's release version and signing setup. Reads build
 * files only; never runs Gradle, never reads or reports passwords or key material.
 */
export async function inspectReleaseSetup(project: BuildProject): Promise<ReleaseSetup> {
  const setup: ReleaseSetup = { signing: 'unknown', notes: [], problems: [] };
  const gradleRoot = project.kind === 'Flutter' ? join(project.root, 'android') : project.directory;
  const appDir = join(gradleRoot, 'app');
  let appScript = '', appScriptName = '';
  for (const name of ['build.gradle', 'build.gradle.kts']) {
    const text = await contents(join(appDir, name));
    if (text) { appScript = stripComments(text); appScriptName = `app/${name}`; break; }
  }

  // Version: Flutter and Expo keep it outside Gradle, which reads it at build time.
  if (project.kind === 'Flutter') {
    const match = /^version:\s*([^\s+#]+)(?:\+(\d+))?/m.exec(await contents(join(project.root, 'pubspec.yaml')));
    if (match) Object.assign(setup, { versionName: match[1], versionCode: match[2] ? Number(match[2]) : undefined, versionSource: 'pubspec.yaml' });
    else setup.problems.push('pubspec.yaml has no version. Add one such as "version: 1.0.0+1".');
  } else if (project.kind === 'Expo') {
    const text = await contents(join(project.root, 'app.json'));
    let expo: { version?: unknown; android?: { versionCode?: unknown } } | undefined;
    try { expo = text ? JSON.parse(text)?.expo : undefined; } catch { setup.problems.push('app.json is not valid JSON.'); }
    if (typeof expo?.version === 'string') Object.assign(setup, { versionName: expo.version, versionSource: 'app.json' });
    if (Number.isSafeInteger(expo?.android?.versionCode)) setup.versionCode = expo!.android!.versionCode as number;
    if (!setup.versionSource && (await isFile(join(project.root, 'app.config.js')) || await isFile(join(project.root, 'app.config.ts')))) {
      setup.notes.push('Version comes from a dynamic app.config file, which MobileFlow does not execute.');
    }
    if (await isFile(join(project.root, 'eas.json'))) setup.notes.push('eas.json found: EAS Build can manage Android signing credentials for cloud builds.');
  }
  if (!setup.versionSource && appScript) {
    const code = /\bversionCode\s*(?:=\s*)?(\d+)\b/.exec(appScript), name = /\bversionName\s*(?:=\s*)?["']([^"']+)["']/.exec(appScript);
    if (code || name) Object.assign(setup, { versionName: name?.[1], versionCode: code ? Number(code[1]) : undefined, versionSource: appScriptName });
  }
  if (setup.versionCode === undefined && setup.versionSource) setup.problems.push(`No versionCode found in ${setup.versionSource}. Google Play requires an increasing versionCode.`);
  if (!setup.versionSource && !setup.problems.length) setup.problems.push('No app version was found.');

  // Signing: which config the release build type uses, and whether its keystore exists.
  if (project.needsAndroidSetup) { setup.signing = 'not-generated'; return setup; }
  if (!appScript) { setup.problems.push('The app module build file (app/build.gradle) was not found.'); return setup; }
  const release = block(block(appScript, 'buildTypes') ?? '', 'release') ?? '';
  const reference = /\bsigningConfig\s*(?:=\s*)?signingConfigs\s*(?:\.\s*getByName\(\s*["']([\w-]+)["']\s*\)|\[\s*["']([\w-]+)["']\s*\]|\.\s*([\w-]+))/.exec(release);
  const configName = reference?.[1] ?? reference?.[2] ?? reference?.[3];
  setup.signingSource = appScriptName;
  if (!configName) {
    if (/\bsigningConfig\b/.test(release)) setup.problems.push(`The release build type in ${appScriptName} sets signingConfig in a form MobileFlow does not recognize.`);
    else { setup.signing = 'unsigned'; setup.problems.push('The release build type has no signingConfig, so release outputs are unsigned. Google Play needs an upload-key signature.'); }
    return setup;
  }
  if (configName === 'debug') {
    setup.signing = 'debug-key';
    setup.problems.push('Release builds are signed with the debug key. Google Play rejects debug-signed uploads; configure a release (upload) key.');
    return setup;
  }
  const config = block(block(appScript, 'signingConfigs') ?? '', configName);
  if (config === undefined) { setup.problems.push(`The release build type uses signingConfigs.${configName}, which is not defined in ${appScriptName}.`); return setup; }
  setup.signing = 'release-key';

  const literal = /\bstoreFile\s*(?:=\s*)?(rootProject\.file|file)\(\s*["']([^"'$]+)["']\s*\)/.exec(config);
  if (literal) {
    const keystore = resolve(literal[1] === 'file' ? appDir : gradleRoot, literal[2]);
    if (!await isFile(keystore)) setup.problems.push(`The keystore file referenced by signingConfigs.${configName} was not found: ${keystore}`);
  } else if (/System\.getenv|providers\.environmentVariable/.test(config)) {
    setup.notes.push(`signingConfigs.${configName} reads its keystore settings from environment variables.`);
  } else if (/Properties\[|getProperty\(|\.properties/.test(config) || /key\.properties/.test(appScript)) {
    // Flutter's documented setup: android/key.properties holds storeFile and the passwords.
    const file = /["']([^"'$]*key\.properties)["']/.exec(appScript)?.[1] ?? 'key.properties';
    const properties = resolve(gradleRoot, file);
    const text = await contents(properties);
    if (!text) setup.problems.push(`Signing settings are read from ${file}, which was not found in ${gradleRoot}. Create it locally and keep it out of version control.`);
    else {
      // Only the storeFile entry is read; password entries are never parsed or reported.
      const storeFile = /^\s*storeFile\s*[=:]\s*(.+?)\s*$/m.exec(text)?.[1];
      if (!storeFile) setup.problems.push(`${file} has no storeFile entry.`);
      else if (!await isFile(isAbsolute(storeFile) ? storeFile : resolve(appDir, storeFile))) setup.problems.push(`The keystore listed in ${file} was not found: ${storeFile}`);
    }
  }
  return setup;
}

export function releaseSummary(setup: ReleaseSetup): string {
  const version = setup.versionName ? `${setup.versionName}${setup.versionCode !== undefined ? ` (${setup.versionCode})` : ''}` : 'version unknown';
  return `Release ${version} · ${SIGNING_LABEL[setup.signing]}${setup.problems.length ? ` · ${setup.problems.length} issue${setup.problems.length === 1 ? '' : 's'}` : ''}`;
}

export function releaseReport(setup: ReleaseSetup): string[] {
  return [
    `Version: ${setup.versionName ?? 'unknown'}${setup.versionCode !== undefined ? `, versionCode ${setup.versionCode}` : ''}${setup.versionSource ? ` (from ${setup.versionSource})` : ''}`,
    `Release signing: ${SIGNING_LABEL[setup.signing]}${setup.signingSource ? ` (from ${setup.signingSource})` : ''}`,
    ...setup.problems.map(problem => `Issue: ${problem}`),
    ...setup.notes.map(note => `Note: ${note}`)
  ];
}
