// Enumerate tests in Node so Windows and POSIX shells use the same files.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const directory = path.join(root, 'out', 'test');
const files = fs.readdirSync(directory).filter(name => name.endsWith('.test.js')).sort();
if (!files.length) throw new Error('No compiled unit tests found; run npm run compile first.');
const result = spawnSync(process.execPath, ['--test', ...files.map(name => path.join(directory, name))], {
  cwd: root, stdio: 'inherit', windowsHide: true
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
