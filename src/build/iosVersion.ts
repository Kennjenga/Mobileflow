import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { IosTarget } from './iosBuild';
import { BumpKind, bumpVersionName, FileEdit, VersionBumpPlan } from './versionBump';

/** The app's marketing version (CFBundleShortVersionString) and build number (CFBundleVersion), and where they live. */
export interface IosVersion { name?: string; build?: number; source: string }

async function contents(file: string): Promise<string | undefined> {
  try { if ((await stat(file)).size > 8 * 1024 * 1024) throw new Error(`File is too large to edit safely: ${file}`); return await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
const BUILD = /^\d{1,9}$/;
const parseBuild = (value: string | undefined, where: string) => {
  if (value === undefined) return undefined;
  if (!BUILD.test(value)) throw new Error(`The build number "${value}" in ${where} is not a whole number. MobileFlow only bumps whole-number build numbers; edit it manually.`);
  return Number(value);
};

async function pbxprojFiles(directory: string): Promise<string[]> {
  return (await readdir(directory, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.xcodeproj')).map(entry => join(directory, entry.name, 'project.pbxproj')).sort();
}
const SETTING = (name: string) => new RegExp(`(\\b${name} = )("?)([^";\\s]+)\\2;`, 'g');
/** The one literal value a build setting has across every configuration and target, or undefined when it is never set literally. */
function single(script: string, name: string, file: string): string | undefined {
  const values = new Set([...script.matchAll(SETTING(name))].map(match => match[3]).filter(value => !value.includes('$')));
  if (values.size > 1) throw new Error(`${file} sets ${name} to different values (${[...values].join(', ')}) in different targets or configurations. Make them the same in Xcode first; App Store builds need the app and its extensions to match.`);
  return values.size ? [...values][0] : undefined;
}
/** Refuses when an app Info.plist hard-codes a version, because it would override the Xcode build settings MobileFlow edits. */
async function refuseLiteralInfoPlist(directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.endsWith('.xcodeproj') || entry.name.endsWith('.xcworkspace') || entry.name === 'Pods' || entry.name === 'build') continue;
    const plist = join(directory, entry.name, 'Info.plist'), text = await contents(plist); if (!text) continue;
    for (const key of ['CFBundleShortVersionString', 'CFBundleVersion']) {
      const value = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text)?.[1];
      if (value !== undefined && !value.includes('$')) throw new Error(`${plist} sets ${key} to "${value}". Change it to $(${key === 'CFBundleVersion' ? 'CURRENT_PROJECT_VERSION' : 'MARKETING_VERSION'}) so the Xcode build settings apply, or edit the version manually.`);
    }
  }
}
async function xcodeVersion(target: IosTarget): Promise<{ file: string; script: string; name?: string; build?: number } | undefined> {
  for (const file of await pbxprojFiles(target.directory)) {
    const script = await contents(file); if (!script) continue;
    const name = single(script, 'MARKETING_VERSION', file), build = single(script, 'CURRENT_PROJECT_VERSION', file);
    if (name !== undefined || build !== undefined) return { file, script, name, build: parseBuild(build, file) };
  }
}

/** Reads the current iOS version without changing anything. */
export async function readIosVersion(target: IosTarget): Promise<IosVersion> {
  if (target.kind === 'Flutter') {
    const file = join(target.root, 'pubspec.yaml'), match = /^version:[ \t]*([^\s+#]+)(?:\+(\d+))?/m.exec(await contents(file) ?? '');
    return { name: match?.[1], build: match?.[2] ? Number(match[2]) : undefined, source: file };
  }
  if (target.kind === 'Expo') {
    const file = join(target.root, 'app.json');
    try {
      const expo = JSON.parse(await contents(file) ?? '{}')?.expo;
      return { name: typeof expo?.version === 'string' ? expo.version : undefined, build: typeof expo?.ios?.buildNumber === 'string' ? parseBuild(expo.ios.buildNumber, file) : undefined, source: file };
    } catch (error) { if (error instanceof SyntaxError) throw new Error('app.json is not valid JSON.'); throw error; }
  }
  if (target.kind === 'Swift package') throw new Error('Swift packages have no app version to bump.');
  const found = await xcodeVersion(target);
  if (!found) throw new Error('The Xcode project does not set MARKETING_VERSION or CURRENT_PROJECT_VERSION as literal values. Set them in the target\'s General tab in Xcode first.');
  return { name: found.name, build: found.build, source: found.file };
}

function replaceAll(script: string, name: string, value: string): string {
  return script.replace(SETTING(name), (match, prefix: string, quote: string, current: string) => current.includes('$') ? match : `${prefix}${quote}${value}${quote};`);
}

/**
 * Plans an iOS version bump without writing anything. The new build number is higher than the current one and
 * than `usedBuild`, the highest build number already used (local release history or App Store Connect).
 */
export async function planIosVersionBump(target: IosTarget, kind: BumpKind, usedBuild = 0): Promise<VersionBumpPlan> {
  const current = await readIosVersion(target);
  const build = Math.max(current.build ?? 0, usedBuild) + 1;
  const to = { name: bumpVersionName(current.name, kind), code: build }, from = { name: current.name, code: current.build };
  const edits: FileEdit[] = [];

  if (target.kind === 'Flutter') {
    const before = (await contents(current.source))!, match = /^(version:[ \t]*)([^\s+#]+)(?:\+(\d+))?/m.exec(before);
    if (!match) throw new Error('pubspec.yaml has no version line such as "version: 1.0.0+1". Add one first.');
    edits.push({ file: current.source, before, after: before.replace(match[0], `${match[1]}${to.name}+${to.code}`) });
    return { from, to, edits };
  }
  if (target.kind === 'Expo') {
    const before = (await contents(current.source))!, json = JSON.parse(before);
    if (!json.expo || typeof json.expo !== 'object') throw new Error('app.json has no "expo" section.');
    json.expo.version = to.name; json.expo.ios = { ...json.expo.ios, buildNumber: String(to.code) };
    const indent = /^([ \t]+)\S/m.exec(before)?.[1] ?? '  ';
    edits.push({ file: current.source, before, after: JSON.stringify(json, null, indent) + (before.endsWith('\n') ? '\n' : '') });
    // A generated ios/ project builds with its own values until the next prebuild; keep literal ones in step.
    try {
      const native = await xcodeVersion(target);
      if (native) edits.push({ file: native.file, before: native.script, after: replaceAll(replaceAll(native.script, 'MARKETING_VERSION', to.name), 'CURRENT_PROJECT_VERSION', String(to.code)) });
    } catch { /* inconsistent native values: app.json still applies on the next prebuild */ }
    return { from, to, edits };
  }
  await refuseLiteralInfoPlist(target.directory);
  const native = (await xcodeVersion(target))!;
  if (native.name === undefined || native.build === undefined) throw new Error(`${native.file} must set both MARKETING_VERSION and CURRENT_PROJECT_VERSION. Set them in Xcode first.`);
  edits.push({ file: native.file, before: native.script, after: replaceAll(replaceAll(native.script, 'MARKETING_VERSION', to.name), 'CURRENT_PROJECT_VERSION', String(to.code)) });
  return { from, to, edits };
}

/** Warns when a build number was already used by an earlier archive or upload. */
export function iosReuseWarning(build: number | undefined, used: { build: number; where: string } | undefined): string | undefined {
  if (build === undefined || !used || build > used.build) return;
  return `Build number ${build} is not higher than ${used.build}, which ${used.where} already used. App Store Connect rejects a reused build number for the same version; bump the version first.`;
}
