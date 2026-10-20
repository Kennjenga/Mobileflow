const fs = require('node:fs');
const path = require('node:path');
const { listFiles, PackageManager } = require('@vscode/vsce');

function metadataChecks(manifest, plan, readme) {
  const numericVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(manifest.version);
  return [
    { id: 'numeric-version', status: numericVersion ? 'PASS' : 'BLOCKED', detail: numericVersion ? 'Numeric Marketplace version' : 'Marketplace requires major.minor.patch' },
    { id: 'publisher-ownership', status: plan.publisherOwnershipVerified === true ? 'PASS' : 'BLOCKED', detail: 'Proposed publisher must be registered and controlled by the owner; a missing public page does not establish availability' },
    { id: 'publisher-identity', status: /^[a-z0-9][a-z0-9-]*$/i.test(plan.proposedPublisher || '') && manifest.publisher === plan.proposedPublisher ? 'PASS' : 'BLOCKED', detail: 'Manifest publisher must match the approved publisher ID' },
    { id: 'preview-channel', status: manifest.preview === true && plan.channel === 'pre-release' ? 'PASS' : 'BLOCKED', detail: 'Preview listing and pre-release packaging channel required' },
    { id: 'listing-docs', status: !/\]\(https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[\/)#]|$)/i.test(readme) && readme.includes('usbmuxd') && readme.includes('UI walkthrough') ? 'PASS' : 'BLOCKED', detail: 'Self-contained UI guide, current iPhone limitation and no clickable localhost listing links' }
  ];
}

// The Marketplace listing uses a user-facing README when present; the repository README stays the developer guide.
function listingReadmePath(root) {
  return fs.existsSync(path.join(root, 'marketplace', 'README.md')) ? 'marketplace/README.md' : 'README.md';
}

async function review(root = path.resolve(__dirname, '..')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'marketplace-review.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(root, listingReadmePath(root)), 'utf8');
  const checks = metadataChecks(manifest, plan, readme);
  const files = (await listFiles({ cwd: root, packageManager: PackageManager.None })).map(file => file.replace(/\\/g, '/'));
  const forbidden = /^(?:artifacts|node_modules|test|website|scripts|\.github)(?:\/|$)|\.vsix$|(?:^|\/)\.env(?:\.|$)|(?:handoff|verification).*\.(?:txt|html)$|^marketplace-review\.json$/i;
  const exposed = files.filter(file => forbidden.test(file));
  checks.push({ id: 'package-privacy', status: exposed.length ? 'FAIL' : 'PASS', detail: exposed.length ? `Excluded content in candidate: ${exposed.join(', ')}` : 'Private evidence, credentials, website, tests, tooling and review plan excluded' });
  let iconReady = false;
  if (manifest.icon && files.includes(manifest.icon)) {
    const icon = fs.readFileSync(path.join(root, manifest.icon));
    iconReady = icon.length >= 24 && icon.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && icon.readUInt32BE(16) >= 128 && icon.readUInt32BE(20) >= 128;
  }
  checks.push({ id: 'gallery-icon', status: iconReady ? 'PASS' : 'BLOCKED', detail: 'Included PNG icon must be at least 128 pixels square' });
  return { schemaVersion: 1, checkedAt: new Date().toISOString(), sourceVersion: manifest.version, sourcePublisher: manifest.publisher,
    proposedPublisher: plan.proposedPublisher, channel: plan.channel, status: checks.every(c => c.status === 'PASS') ? 'PASS' : checks.some(c => c.status === 'FAIL') ? 'FAIL' : 'BLOCKED',
    checks, packageFileCount: files.length, limitations: ['Does not establish publisher ownership, hosted CI success or hardware qualification', 'Dependency audit and exact-package installed-host checks must be recorded separately'], published: false };
}
if (require.main === module) review().then(result => { console.log(JSON.stringify(result, null, 2)); if (result.status !== 'PASS') process.exitCode = 1; }).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { review, metadataChecks, listingReadmePath };
