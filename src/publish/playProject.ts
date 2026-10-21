import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BuildProject } from '../build/projectBuild';
import { ReleaseNote } from './playPublisher';

async function contents(file: string): Promise<string | undefined> {
  try { if ((await stat(file)).size > 262_144) return; return await readFile(file, 'utf8'); } catch { return; }
}
const live = (script: string) => script.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'\w])\/\/.*$/gm, '$1');

/** The app's package name (applicationId) when the project states it literally; used to pre-fill the publish form. */
export async function detectApplicationId(project: BuildProject): Promise<string | undefined> {
  if (project.kind === 'Expo') {
    try { const id = JSON.parse(await contents(join(project.root, 'app.json')) ?? '{}')?.expo?.android?.package; if (typeof id === 'string') return id; } catch { /* fall through to Gradle */ }
  }
  const gradleRoot = project.kind === 'Flutter' ? join(project.root, 'android') : project.directory;
  for (const name of ['build.gradle', 'build.gradle.kts']) {
    const script = await contents(join(gradleRoot, 'app', name));
    const id = script && /\bapplicationId\s*(?:=\s*)?["']([A-Za-z][\w.]*)["']/.exec(live(script))?.[1];
    if (id) return id;
  }
}

const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2}|-[0-9]{3})?$/;
/**
 * Release notes from the fastlane "supply" layout, so notes can live in the repository:
 * fastlane/metadata/android/<language>/changelogs/<versionCode>.txt, falling back to default.txt.
 */
export async function readRepositoryReleaseNotes(projectRoot: string, versionCode: number | undefined): Promise<ReleaseNote[]> {
  const base = join(projectRoot, 'fastlane', 'metadata', 'android');
  const languages = await readdir(base, { withFileTypes: true }).catch(() => []);
  const notes: ReleaseNote[] = [];
  for (const entry of languages) {
    if (!entry.isDirectory() || !LANGUAGE.test(entry.name)) continue;
    const changelogs = join(base, entry.name, 'changelogs');
    const text = (versionCode !== undefined ? await contents(join(changelogs, `${versionCode}.txt`)) : undefined) ?? await contents(join(changelogs, 'default.txt'));
    if (text?.trim()) notes.push({ language: entry.name, text: text.trim() });
  }
  return notes.sort((a, b) => a.language.localeCompare(b.language));
}
