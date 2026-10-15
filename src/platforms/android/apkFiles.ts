import { lstat, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { checkCancelled } from '../../utils/processRunner';

export interface ApkFile { path: string; size: number; modified: number; fingerprint: string }
export async function inspectApk(file: string): Promise<ApkFile> {
  if (!isAbsolute(file) || !/\.apk$/i.test(file)) throw new Error('Choose a local .apk file.');
  const info = await lstat(file);
  if (!info.isFile() || info.size === 0) throw new Error('The APK must be a non-empty regular file. Symbolic links are not selected automatically.');
  return { path: file, size: info.size, modified: info.mtimeMs, fingerprint: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':') };
}
const excluded = new Set(['node_modules', '.git', '.gradle', '.dart_tool', '.pub-cache', '.idea', '.vscode', 'Pods', 'intermediates']);
/** Bounded, read-only discovery; never executes project files or follows nested symlinks. */
export async function findFolderApks(folder: string, signal?: AbortSignal): Promise<{ root: string; files: ApkFile[] }> {
  if (!isAbsolute(folder)) throw new Error('Choose an absolute local project or build folder.');
  const root = await realpath(folder);
  if (!(await lstat(root)).isDirectory()) throw new Error('Choose a project or build folder.');
  const files: ApkFile[] = [];
  let visited = 0;
  async function walk(directory: string, depth: number): Promise<void> {
    checkCancelled(signal);
    const entries = await opendir(directory);
    for await (const entry of entries) {
      checkCancelled(signal);
      if (++visited > 20_000) throw new Error('This folder is too large to inspect completely. Choose a narrower build or APK output folder.');
      const file = join(directory, entry.name), output = relative(root, file);
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || excluded.has(entry.name)) continue;
      if (entry.isDirectory()) {
        if (depth === 0) throw new Error('The folder is nested too deeply to inspect completely. Choose a narrower build or APK output folder.');
        await walk(file, depth - 1);
      } else if (entry.isFile() && /\.apk$/i.test(entry.name) && !/(?:^|[\\/])androidTest(?:[\\/]|$)|-androidTest\.apk$/i.test(output)) {
        const info = await lstat(file);
        if (!info.isFile() || info.size === 0) continue;
        files.push(await inspectApk(file));
        if (files.length > 200) throw new Error('More than 200 APKs were found. Choose a narrower build or APK output folder.');
      }
    }
  }
  try { await walk(root, 10); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw new Error(`Could not fully inspect the folder (${(error as NodeJS.ErrnoException).code}). Choose an accessible build or APK output folder and retry.`);
    throw error;
  }
  return { root, files: files.sort((a,b) => b.modified - a.modified || a.path.localeCompare(b.path)) };
}
