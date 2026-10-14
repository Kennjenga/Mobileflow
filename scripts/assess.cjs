// Passive inventory only: never invoke device tools, start daemons or write files.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const evidencePaths = [
  'artifacts/ios/physical-reconnect-20261013T093848/report.html',
  'artifacts/ios/physical-recovery-20261013T104727/completed-handoff.txt',
  'artifacts/ios/preview-summary-20261011.json',
  'docs/release-validation.html'
];

function inspectFile(root, relative) {
  // Do not follow evidence symlinks outside the selected workspace.
  let file = root;
  try {
    for (const part of relative.split('/')) {
      file = path.join(file, part);
      if (fs.lstatSync(file).isSymbolicLink()) return { path: relative, status: 'BLOCKED', reason: 'Symlink requires manual review' };
    }
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { path: relative, status: 'BLOCKED', reason: 'Not a regular file' };
    return {
      path: relative, status: 'PENDING', reason: 'Present; content and outcomes require review',
      bytes: stat.size, modifiedAt: stat.mtime.toISOString(),
      sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    };
  } catch (error) {
    if (error.code === 'ENOENT') return { path: relative, status: 'BLOCKED', reason: 'Evidence missing from this workspace' };
    return { path: relative, status: 'BLOCKED', reason: 'Evidence unreadable' };
  }
}

function findTool(name, platform, env) {
  const executable = platform === 'win32' ? `${name}.exe` : name;
  const folders = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : path.delimiter);
  for (const entry of folders) {
    const folder = entry.replace(/^"|"$/g, '');
    if (!folder || !path.isAbsolute(folder) || /(?:^|[\\/])fleetpro(?:[\\/]|$)/i.test(folder)) continue;
    const candidate = path.join(folder, executable);
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      return { status: 'FOUND', path: candidate, executed: false };
    } catch { /* Continue searching; never execute the candidate. */ }
  }
  return { status: 'MISSING', executed: false };
}

function assess(root = path.resolve(__dirname, '..'), platform = process.platform, env = process.env) {
  root = path.resolve(root);
  if (/(?:^|[\\/])fleetpro(?:[\\/]|$)/i.test(root)) throw new Error('Excluded workspace.');
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Select a workspace directory rather than a symlink.');
  root = fs.realpathSync(root);
  if (/(?:^|[\\/])fleetpro(?:[\\/]|$)/i.test(root)) throw new Error('Excluded workspace.');
  const manifestInfo = inspectFile(root, 'package.json');
  if (!manifestInfo.sha256) throw new Error('Select a MobileFlow workspace with a readable package.json.');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (manifest.name !== 'mobileflow') throw new Error('Selected directory is not a MobileFlow workspace.');
  const related = [];
  const docs = path.join(root, 'docs');
  if (fs.existsSync(docs) && !fs.lstatSync(docs).isSymbolicLink() && fs.statSync(docs).isDirectory()) {
    for (const name of fs.readdirSync(docs).sort()) {
      if (/phase4|handoff|verification/i.test(name)) related.push(`docs/${name}`);
    }
  }
  const evidence = [...new Set([...evidencePaths, ...related])].map(file => inspectFile(root, file));
  const packages = fs.readdirSync(root).filter(name => /\.vsix$/i.test(name)).sort().map(file => inspectFile(root, file));
  const tools = Object.fromEntries(['adb', 'xtool', 'python3', ...(platform === 'win32' ? ['wsl', 'usbipd'] : [])]
    .map(name => [name, findTool(name, platform, env)]));
  const gates = [
    ['android-usb', 'Android physical USB recovery', 'Android hardware operator', 'Identified device; separately approved disconnect during discovery and a non-destructive run', 'Observe loss, bounded cancellation, same-device recovery and no silent replay'],
    ['android-auth-loss', 'Android active-run authorization loss', 'Android hardware operator', 'Separate approval for the exact debugging authorization change and restoration', 'Observe real authorization loss; stop device operations; report error and recover safely'],
    ['iphone-usb', 'iPhone packaged-provider USB recovery', platform === 'win32' ? 'Windows + configured WSL' : 'Native host; Windows ownership evidence reviewed separately', 'Diagnose historical ownership failure; approve each proposed USB state change', 'Packaged provider rediscovers the same iPhone after controlled recovery'],
    ['iphone-auth', 'Real iPhone authorization-error handling', 'iPhone hardware operator', 'Approved procedure; separate approval for any trust change; iOS execution disabled', 'Real authorization error classified; execution remains unavailable'],
    ['native-linux', 'Native Linux qualification', 'Native Linux host', 'Agreed host and hardware qualification matrix', 'Record all required native host and device checks; unit tests alone do not qualify'],
    ['native-macos', 'Native macOS qualification', 'Native macOS host', 'Agreed host and hardware qualification matrix', 'Record all required native host and device checks; unit tests alone do not qualify'],
    ['release-review', 'Final release-readiness review', 'Release owner', 'Reconciled gate evidence; all six historical VSIX packages accounted for', 'All required gates reviewed with explicit outcomes; no automatic release status change']
  ].map(([id, title, owner, prerequisites, acceptance]) => ({
    id, title, status: id === 'release-review' || id === 'iphone-usb' ? 'BLOCKED' : 'PENDING',
    owner, prerequisites, acceptance,
    plannedEvidencePath: `artifacts/release-gates/${id}/<UTC-run-id>/results.json`,
    evidencePaths: id === 'iphone-usb' ? evidencePaths.slice(0, 2) : id === 'release-review' ? evidencePaths : related,
    reason: 'No gate is confirmed by passive inventory; review historical evidence and perform approved verification'
  }));
  return {
    schemaVersion: 1, assessedAt: new Date().toISOString(), workspace: root, platform,
    version: manifest.version, mode: 'read-only', evidence, packages,
    packagePreservation: { expectedHistoricalCount: 6, found: packages.length, status: 'PENDING', reason: 'Inventory cannot establish historical preservation; compare hashes with saved evidence' },
    environment: { tools, deviceConnections: 'NOT_ASSESSED', usbOwnership: 'NOT_ASSESSED',
      wslForwarding: platform === 'win32' ? 'NOT_ASSESSED' : 'NOT_APPLICABLE_TO_NATIVE_HOST',
      workersAndDaemons: 'NOT_ASSESSED', reason: 'No discovery, process control, WSL startup or device-tool invocation performed' },
    gates, releaseStatusChanged: false,
    limitations: ['File modification times are not test execution timestamps', 'Tool presence does not prove runtime health', 'Public progress summaries are historical claims, not raw verification evidence']
  };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--root' || !args[1])) throw new Error('Usage: node scripts/assess.cjs [--root WORKSPACE]');
    process.stdout.write(`${JSON.stringify(assess(args[1]), null, 2)}\n`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { assess };
