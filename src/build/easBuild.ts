import { access, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import type { BuildPlan, BuildProject } from './projectBuild';

export type EasPlatform = 'android' | 'ios';
type Options = Record<string, unknown>;
export interface EasProfile { name: string; android: Options; ios: Options }
export interface EasProfiles { source: string; profiles: EasProfile[]; hasDevelopmentClient: boolean }
const profileName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const object = (value: unknown): value is Options => !!value && typeof value === 'object' && !Array.isArray(value);
async function readJson(file: string): Promise<{ source: string; data: Options }> {
  if ((await stat(file)).size > 262_144) throw new Error('The project configuration is too large to inspect.');
  const source = await readFile(file, 'utf8');
  let data: unknown;
  try { data = JSON.parse(source); } catch { throw new Error('The project configuration must contain valid JSON.'); }
  if (!object(data)) throw new Error('The project configuration must be a JSON object.');
  return { source, data };
}
export function requireEasProject(project: BuildProject): void {
  if (project.kind !== 'Expo') throw new Error('EAS build profiles require an Expo project. Use the existing local build actions for Flutter and native Android projects.');
}
/** Inspect configuration only. Never evaluates app.config.js, runs CLI tools or reads credentials. */
export async function readEasProfiles(project: BuildProject): Promise<EasProfiles> {
  requireEasProject(project);
  let config: Awaited<ReturnType<typeof readJson>>;
  try { config = await readJson(join(project.root, 'eas.json')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('No eas.json found. Choose Set up EAS build profiles to create development, preview and production profiles.');
    throw error;
  }
  const build = config.data.build;
  if (!object(build) || !Object.keys(build).length) throw new Error('Add at least one build profile to eas.json.');
  if (Object.keys(build).length > 100) throw new Error('Use at most 100 EAS build profiles.');
  const resolve = (name: string, trail: string[] = []): Options => {
    if (!profileName.test(name)) throw new Error('EAS profile names must use 1–64 letters, digits, hyphens or underscores, starting with a letter or digit.');
    if (trail.includes(name) || trail.length >= 5) throw new Error('EAS profile inheritance is circular or exceeds five profiles.');
    const own = Object.hasOwn(build, name) ? build[name] : undefined;
    if (!object(own)) throw new Error(`EAS profile "${name}" is missing or is not an object.`);
    if (own.extends !== undefined && typeof own.extends !== 'string') throw new Error(`EAS profile "${name}" has an invalid extends value.`);
    for (const platform of ['android', 'ios']) if (own[platform] !== undefined && !object(own[platform])) throw new Error(`EAS profile "${name}" has an invalid ${platform} configuration.`);
    const parent = typeof own.extends === 'string' ? resolve(own.extends, [...trail, name]) : {};
    return { ...parent, ...own, android: { ...(parent.android as Options), ...(own.android as Options) }, ios: { ...(parent.ios as Options), ...(own.ios as Options) } };
  };
  const profiles = Object.keys(build).map(name => {
    const value = resolve(name);
    const platform = (key: EasPlatform) => {
      const options = { ...value, ...(value[key] as Options) };
      if (options.developmentClient !== undefined && typeof options.developmentClient !== 'boolean') throw new Error(`EAS profile "${name}" needs a boolean developmentClient.`);
      return options;
    };
    return { name, android: platform('android'), ios: platform('ios') };
  });
  const { data: pkg } = await readJson(join(project.root, 'package.json'));
  const hasDevelopmentClient = [pkg.dependencies, pkg.devDependencies].some(deps => object(deps) && typeof deps['expo-dev-client'] === 'string');
  return { source: config.source, profiles, hasDevelopmentClient };
}
export function easProfileDescription(profile: EasProfile, platform: EasPlatform): string {
  const options = profile[platform];
  return [options.developmentClient ? 'Development client' : options.distribution === 'internal' ? 'Internal preview' : 'Store build',
    platform === 'ios' && options.simulator === true ? 'iOS Simulator' : platform === 'ios' ? 'iOS device' : options.buildType === 'apk' ? 'Android APK' : 'Android',
    typeof options.environment === 'string' && ['development', 'preview', 'production'].includes(options.environment) ? options.environment : ''].filter(Boolean).join(' · ');
}
/** Creates a new file only; existing configuration is never replaced. */
export async function createEasProfiles(project: BuildProject): Promise<string> {
  requireEasProject(project);
  const file = join(project.root, 'eas.json');
  const config = { build: {
    development: { developmentClient: true, distribution: 'internal', environment: 'development' },
    preview: { distribution: 'internal', environment: 'preview' },
    production: { environment: 'production' }
  } };
  try { await writeFile(file, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('eas.json already exists. Edit its profiles directly; MobileFlow never replaces your configuration.'); throw error; }
  return file;
}
/** Uses a project-local EAS CLI or an installed global CLI. Never downloads tools. */
export async function planEasBuild(project: BuildProject, profile: EasProfile, platform: EasPlatform, env = process.env, host = process.platform): Promise<BuildPlan> {
  requireEasProject(project);
  if (!profileName.test(profile.name) || !['android', 'ios'].includes(platform)) throw new Error('Choose a valid EAS profile and platform.');
  const args = ['build', '--platform', platform, '--profile', profile.name, '--non-interactive', '--freeze-credentials', '--wait'];
  const label = `EAS: ${profile.name} · ${platform}`;
  const localRoot = join(project.root, 'node_modules', 'eas-cli');
  try {
    const { data } = await readJson(join(localRoot, 'package.json'));
    const bin = object(data.bin) ? data.bin.eas : undefined;
    if (typeof bin !== 'string') throw new Error('The project-local eas-cli package has no eas executable.');
    const executable = await realpath(join(localRoot, bin)), inside = relative(await realpath(localRoot), executable);
    if (inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside) || !(await stat(executable)).isFile()) throw new Error('The project-local EAS executable must stay inside eas-cli.');
    // In a VS Code extension host process.execPath is Electron, not a standalone Node binary.
    // Node ignores this flag; Electron needs it to execute the CLI instead of opening an editor.
    return { ...project, directory: project.root, command: process.execPath, args: [executable, ...args], shell: false, label, env: { ELECTRON_RUN_AS_NODE: '1' } };
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const windows = host === 'win32', pathValue = env.PATH ?? env.Path ?? '';
  for (const entry of pathValue.split(windows ? ';' : delimiter)) {
    const folder = entry.replace(/^"|"$/g, ''); if (!isAbsolute(folder)) continue;
    const executable = join(folder, windows ? 'eas.cmd' : 'eas');
    try { await access(executable, windows ? constants.F_OK : constants.X_OK); if (!(await stat(executable)).isFile()) continue; } catch { continue; }
    return { ...project, directory: project.root, command: windows ? 'eas.cmd' : executable, args, shell: windows, label,
      ...(windows ? { env: { PATH: `${folder};${pathValue}` } } : {}) };
  }
  throw new Error('EAS CLI was not found. Install eas-cli, sign in with eas login, and configure this project and its signing credentials with EAS before building.');
}
