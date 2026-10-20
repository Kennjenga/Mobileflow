// Build and reinstall a fresh local VSIX. No Marketplace account or publishing step.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

function parseArgs(args) {
  const result = { cli: undefined, profileArgs: [] };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index], value = args[++index];
    if (!['--code-path', '--profile', '--user-data-dir', '--extensions-dir'].includes(flag) || !value || value.startsWith('--')) throw Error('Options: --code-path PATH, --profile NAME, --user-data-dir PATH, --extensions-dir PATH.');
    if (flag === '--code-path') result.cli = value;
    else result.profileArgs.push(flag, value);
  }
  return result;
}
function resolveCli(explicit, platform = process.platform, env = process.env, exists = fs.existsSync, read = fs.readFileSync) {
  const paths = platform === 'win32' ? path.win32 : path;
  const candidates = explicit ? [paths.resolve(explicit)] : (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : path.delimiter)
    .map(folder => folder.replace(/^"|"$/g, '')).filter(folder => folder && paths.isAbsolute(folder))
    .flatMap(folder => platform === 'win32' ? ['code.cmd','code-insiders.cmd','Code.exe','Code - Insiders.exe'].map(name => paths.join(folder, name)) : [paths.join(folder, 'code')]);
  for (const candidate of candidates) {
    if (!exists(candidate)) continue;
    if (platform !== 'win32') return { file: candidate, prefix: [], env };
    // Launch the official CLI through Electron in Node mode; never interpolate .cmd text into a shell.
    const base = paths.dirname(candidate);
    for (const directory of [base, paths.dirname(base)]) {
      // Current Windows installers place resources under a versioned directory.
      // Read only a literal official launcher line; never execute batch text or
      // search arbitrary subdirectories for a stale CLI from an earlier update.
      for (const launcher of ['code.cmd', 'code-insiders.cmd']) {
        const batch = paths.join(directory, 'bin', launcher);
        if (!exists(batch)) continue;
        let text;
        try { text = read(batch, 'utf8'); } catch { continue; }
        if (typeof text !== 'string' || text.length > 65536) continue;
        const lines = [...text.matchAll(/^\s*"%~dp0\.\.[\\/](Code(?: - Insiders)?\.exe)"\s+"%~dp0\.\.[\\/]((?:[a-zA-Z0-9_-]+[\\/])*resources[\\/]app[\\/]out[\\/]cli\.js)"\s+%\*\s*$/gim)];
        if (lines.length !== 1) continue;
        const file = paths.join(directory, lines[0][1]);
        const cli = paths.resolve(directory, lines[0][2]);
        const relative = paths.relative(directory, cli);
        if (relative.startsWith('..') || paths.isAbsolute(relative)) continue;
        if (exists(file) && exists(cli)) return { file, prefix: [cli], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
      }
      const cli = paths.join(directory, 'resources', 'app', 'out', 'cli.js');
      for (const executable of ['Code.exe', 'Code - Insiders.exe']) {
        const file = paths.join(directory, executable);
        if (exists(file) && exists(cli)) return { file, prefix: [cli], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
      }
    }
  }
  throw Error('VS Code CLI was not found. Add the code command to PATH or supply --code-path with the official code launcher path.');
}
function installLocal(args, root = path.resolve(__dirname, '..')) {
  const options = parseArgs(args), cli = resolveCli(options.cli);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const id = `${manifest.publisher}.${manifest.name}`;
  const invoke = command => {
    const result = spawnSync(cli.file, [...cli.prefix, ...options.profileArgs, ...command], { cwd: root, env: cli.env, encoding: 'utf8', shell: false, windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error((result.stderr || result.stdout || `VS Code exited ${result.status}`).trim());
    return result.stdout;
  };
  const versionOutput = invoke(['--version']);
  const version = versionOutput.match(/^(\d+)\.(\d+)\.(\d+)/m);
  const minimum = manifest.engines?.vscode?.match(/^\^(\d+)\.(\d+)\.(\d+)$/);
  if (version && minimum) {
    const actual = version.slice(1, 4).map(Number), required = minimum.slice(1, 4).map(Number);
    if (actual[0] !== required[0] || actual[1] < required[1] || actual[1] === required[1] && actual[2] < required[2]) throw Error(`This extension requires VS Code ${manifest.engines.vscode}; the selected editor is ${version[0]}. Update VS Code before installing.`);
  }
  const filename = `mobileflow-${manifest.publisher}-${manifest.version}-local-${randomUUID()}.vsix`;
  const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'package.cjs'), filename, '--pre-release'], { cwd: root, stdio: 'inherit', shell: false });
  if (build.error) throw build.error;
  if (build.status !== 0) throw Error('Local packaging failed; the installed extension was not changed.');
  const file = path.join(root, filename);
  if (!fs.existsSync(file)) throw Error('Packaging did not produce the expected VSIX; installation was not attempted.');
  process.stdout.write(invoke(['--install-extension', file, '--force']));
  const installed = invoke(['--list-extensions', '--show-versions']).trim().split(/\r?\n/);
  if (!installed.includes(`${id}@${manifest.version}`)) throw Error(`VS Code did not confirm ${id}@${manifest.version} in the selected profile.`);
  console.log(`Local installation verified: ${id}@${manifest.version}\nPreserved package: ${file}\nReload VS Code, then run MobileFlow: Show Sidebar.\nIf the icon stays hidden, right-click the Activity Bar and check MobileFlow.`);
  const legacy = ['mobileflow-local.mobileflow', 'jenga.mobileflow'].filter(legacyId => legacyId !== id && installed.some(line => line.startsWith(`${legacyId}@`)));
  if (legacy.length) console.log(`The legacy MobileFlow extension is also installed. Disable ${legacy.join(' and ')} in Extensions if enabled, keep ${id} enabled, and reload. Existing workflows remain in their original profile storage.`);
}
if (require.main === module) {
  try { installLocal(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { parseArgs, resolveCli, installLocal };
