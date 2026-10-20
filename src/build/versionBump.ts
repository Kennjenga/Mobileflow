import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BuildProject } from './projectBuild';

export type BumpKind = 'build' | 'patch' | 'minor' | 'major';
export interface FileEdit { file: string; before: string; after: string }
export interface VersionBumpPlan {
  from: { name?: string; code?: number };
  to: { name: string; code: number };
  edits: FileEdit[];
}
/** The highest versionCode a project has successfully built for release, per canonical project root. */
export interface ReleaseRecord { versionCode: number; versionName?: string; builtAt: string }

const MAX_VERSION_CODE = 2_100_000_000; // Google Play's upper limit for versionCode.
async function contents(file: string): Promise<string | undefined> {
  try { if ((await stat(file)).size > 262_144) throw new Error(`File is too large to edit safely: ${file}`); return await readFile(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

/** Bumps 1–3 numeric components; a pre-release or build suffix is dropped. "1.0" + patch = "1.0.1". */
export function bumpVersionName(name: string | undefined, kind: BumpKind): string {
  if (kind === 'build') { if (!name) throw new Error('No versionName was found to keep.'); return name; }
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(name ?? '');
  if (!match) throw new Error(`versionName "${name ?? ''}" is not numeric (such as 1.2.3). Choose "Build number only" or edit it manually.`);
  let [major, minor, patch] = [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
  if (kind === 'major') { major++; minor = 0; patch = 0; } else if (kind === 'minor') { minor++; patch = 0; } else patch++;
  return `${major}.${minor}.${patch}`;
}

/** Replaces the first match that is not inside a `//` line comment. */
function replaceFirstLive(script: string, pattern: RegExp, replace: (match: RegExpExecArray) => string): string | undefined {
  for (const match of script.matchAll(new RegExp(pattern.source, 'g'))) {
    const lineStart = script.lastIndexOf('\n', match.index! - 1) + 1;
    if (/(^|[^:"'\w])\/\//.test(script.slice(lineStart, match.index))) continue;
    return script.slice(0, match.index) + replace(match as RegExpExecArray) + script.slice(match.index! + match[0].length);
  }
}
function replaceGradleVersion(script: string, file: string, name: string, code: number): string {
  const withCode = replaceFirstLive(script, /(\bversionCode\s*(?:=\s*)?)(\d+)\b/, match => `${match[1]}${code}`);
  if (withCode === undefined) throw new Error(`${file} does not set versionCode as a plain number. Edit it manually; MobileFlow only changes literal values.`);
  return replaceFirstLive(withCode, /(\bversionName\s*(?:=\s*)?)(["'])([^"']*)\2/, match => `${match[1]}${match[2]}${name}${match[2]}`) ?? withCode;
}

/**
 * Plans a version bump without writing anything. The new versionCode is always greater than both the
 * current one and the highest versionCode previously built for release, so a code is never reused.
 */
export async function planVersionBump(project: BuildProject, kind: BumpKind, history?: ReleaseRecord): Promise<VersionBumpPlan> {
  const gradleRoot = project.kind === 'Flutter' ? join(project.root, 'android') : project.directory;
  const gradleFiles = ['build.gradle', 'build.gradle.kts'].map(name => join(gradleRoot, 'app', name));
  const nextCode = (current: number | undefined) => {
    const code = Math.max(current ?? 0, history?.versionCode ?? 0) + 1;
    if (code > MAX_VERSION_CODE) throw new Error(`versionCode ${code} exceeds Google Play's limit of ${MAX_VERSION_CODE}.`);
    return code;
  };

  if (project.kind === 'Flutter') {
    const file = join(project.root, 'pubspec.yaml'), before = await contents(file);
    const match = before && /^(version:[ \t]*)([^\s+#]+)(?:\+(\d+))?/m.exec(before);
    if (!before || !match) throw new Error('pubspec.yaml has no version line such as "version: 1.0.0+1". Add one first.');
    const from = { name: match[2], code: match[3] ? Number(match[3]) : undefined };
    const to = { name: bumpVersionName(from.name, kind), code: nextCode(from.code) };
    return { from, to, edits: [{ file, before, after: before.replace(match[0], `${match[1]}${to.name}+${to.code}`) }] };
  }

  if (project.kind === 'Expo') {
    const file = join(project.root, 'app.json'), before = await contents(file);
    if (!before) throw new Error('Expo version bumps need a static app.json. Dynamic app.config files are not edited.');
    let json: { expo?: { version?: unknown; android?: { versionCode?: unknown } } };
    try { json = JSON.parse(before); } catch { throw new Error('app.json is not valid JSON.'); }
    if (!json.expo || typeof json.expo !== 'object') throw new Error('app.json has no "expo" section.');
    const from = { name: typeof json.expo.version === 'string' ? json.expo.version : undefined,
      code: Number.isSafeInteger(json.expo.android?.versionCode) ? json.expo.android!.versionCode as number : undefined };
    const to = { name: bumpVersionName(from.name, kind), code: nextCode(from.code) };
    json.expo.version = to.name; json.expo.android = { ...json.expo.android, versionCode: to.code };
    const indent = /^([ \t]+)\S/m.exec(before)?.[1] ?? '  ';
    const edits: FileEdit[] = [{ file, before, after: JSON.stringify(json, null, indent) + (before.endsWith('\n') ? '\n' : '') }];
    // A generated android/ project builds with its own literal values until the next prebuild; keep it in step.
    if (!project.needsAndroidSetup) {
      for (const gradle of gradleFiles) {
        const script = await contents(gradle);
        if (!script) continue;
        // Only literal values are kept in step; a computed versionCode follows app.json on the next prebuild.
        try { edits.push({ file: gradle, before: script, after: replaceGradleVersion(script, gradle, to.name, to.code) }); } catch { /* no literal versionCode */ }
        break;
      }
    }
    return { from, to, edits };
  }

  for (const file of gradleFiles) {
    const before = await contents(file); if (before === undefined) continue;
    const live = before.replace(/(^|[^:"'\w])\/\/.*$/gm, '$1');
    const code = /\bversionCode\s*(?:=\s*)?(\d+)\b/.exec(live)?.[1], name = /\bversionName\s*(?:=\s*)?["']([^"']+)["']/.exec(live)?.[1];
    const from = { name, code: code ? Number(code) : undefined };
    const to = { name: bumpVersionName(from.name, kind), code: nextCode(from.code) };
    return { from, to, edits: [{ file, before, after: replaceGradleVersion(before, file, to.name, to.code) }] };
  }
  throw new Error('The app module build file (app/build.gradle) was not found.');
}

/** Reports when a versionCode was already used by an earlier successful release build of this project. */
export function reuseWarning(versionCode: number | undefined, history?: ReleaseRecord): string | undefined {
  if (versionCode === undefined || !history || versionCode > history.versionCode) return;
  return `versionCode ${versionCode} is not higher than ${history.versionCode}, which a release build already used on ${history.builtAt.slice(0, 10)}. Google Play rejects reused or lower versionCodes; bump the version first.`;
}
