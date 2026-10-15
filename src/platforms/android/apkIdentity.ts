import { access, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { validActivityClass, validPackageId } from './AdbClient';
import { inspectApk } from './apkFiles';
import { ProcessExecutor } from '../../utils/processRunner';
import { WorkflowDefinition } from '../../workflows/types';

export interface ApkIdentity { packageId: string; activity?: string }
export function parseApkIdentity(text: string): ApkIdentity {
  const packageId = /^package: name='([^']+)'/m.exec(text)?.[1];
  const activity = /^launchable-activity: name='([^']+)'/m.exec(text)?.[1];
  if (!packageId || !validPackageId(packageId)) throw new Error('Cannot read a valid application ID from this APK.');
  if (!activity || !validActivityClass(activity)) throw new Error(`APK ${packageId} does not declare a supported launcher activity. Choose the app APK, not a library or test APK.`);
  return { packageId, activity };
}
export async function readApkIdentity(file: string, sdkPath: string | undefined, runner: ProcessExecutor, env = process.env): Promise<ApkIdentity> {
  const before = await inspectApk(file);
  const roots = [sdkPath, env.ANDROID_HOME, env.ANDROID_SDK_ROOT,
    process.platform === 'win32' && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : undefined];
  for (const root of roots) {
    if (!root || !isAbsolute(root)) continue;
    const versions = await readdir(join(root, 'build-tools')).catch(() => [] as string[]);
    for (const version of versions.sort((a,b) => b.localeCompare(a, undefined, {numeric:true}))) {
      const tool = join(root, 'build-tools', version, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2');
      try { await access(tool, process.platform === 'win32' ? constants.F_OK : constants.X_OK); } catch { continue; }
      const result = await runner.run(tool, ['dump', 'badging', file], {timeoutMs:15000, maxBuffer:4*1024*1024});
      if ((await inspectApk(file)).fingerprint !== before.fingerprint) throw new Error('APK changed during inspection. Select it again.');
      return parseApkIdentity(result.stdout.toString('utf8'));
    }
  }
  throw new Error('APK identity detection needs Android SDK Build-Tools (aapt2). Set mobileflow.sdkPath to your installed Android SDK.');
}
/** Empty app IDs explicitly mean the preceding APK; explicit IDs preserve multi-app workflows. */
export async function resolveWorkflowApks(definition: WorkflowDefinition, read: (file:string)=>Promise<ApkIdentity>): Promise<WorkflowDefinition> {
  if (definition.version !== 1) return definition;
  let apk: string | undefined;
  const identities = new Map<string, ApkIdentity>();
  const steps = [] as typeof definition.steps;
  for (const step of definition.steps) {
    if (step.type === 'install') apk = step.apkPath;
    if ((step.type === 'launch' || step.type === 'stop') && !step.packageId) {
      if (!apk) throw new Error('Automatic app identity requires an Install APK step before launch or stop.');
      let identity = identities.get(apk);
      if (!identity) { identity = await read(apk); identities.set(apk, identity); }
      steps.push(step.type === 'launch' ? {...step, packageId:identity.packageId, activity:step.activity || identity.activity} : {...step,packageId:identity.packageId});
    } else steps.push({...step});
  }
  return {...definition, steps};
}
