import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ACTIONS_SECRETS, detectPackageManager, findRepositoryRoot, renderActionsWorkflow, verifyScript } from '../src/workflows/actionsExport';
import { builtinReleasePipelines, ReleasePipeline } from '../src/workflows/releasePipeline';
import type { BuildProject } from '../src/build/projectBuild';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const repo = join(tmpdir(), 'repo');
const aab = builtinReleasePipelines.find(item => item.id === 'release-aab-play')!;
const both = builtinReleasePipelines.find(item => item.id === 'release-patch-both')!;
const SHA = 'ED:E5:B4:99:5D:D8:A0:58:BD:43:0C:15:2F:5F:CD:F2:3A:CB:B6:C5:DA:A6:16:A7:E9:76:11:62:80:70:7D:52';
const project = (kind: BuildProject['kind'], folder = 'apps/demo', extra: Partial<BuildProject> = {}): BuildProject => {
  const root = join(repo, ...folder.split('/'));
  return { root, directory: kind === 'Native Android' || kind === 'Flutter' ? root : join(root, 'android'), kind, ...extra };
};

test('repository root and package manager detection', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow actions repo-')));
  try {
    await mkdir(join(root, '.git')); await mkdir(join(root, 'apps', 'demo'), { recursive: true });
    assert.equal(await findRepositoryRoot(join(root, 'apps', 'demo')), root);
    assert.equal(await detectPackageManager(join(root, 'apps', 'demo')), 'npm');
    await writeFile(join(root, 'apps', 'demo', 'yarn.lock'), ''); assert.equal(await detectPackageManager(join(root, 'apps', 'demo')), 'yarn');
    await writeFile(join(root, 'apps', 'demo', 'pnpm-lock.yaml'), ''); assert.equal(await detectPackageManager(join(root, 'apps', 'demo')), 'pnpm');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('native projects build with the Gradle wrapper and injected signing from secrets, then verify and upload', () => {
  const { path, yaml, notes } = renderActionsWorkflow(aab, { project: project('Native Android'), repositoryRoot: repo, uploadKeySha256: SHA });
  assert.equal(path, '.github/workflows/mobileflow-release-aab-play.yml');
  assert.match(yaml, /^name: "Release AAB for Google Play"$/m);
  assert.match(yaml, /^on:\n  workflow_dispatch:\n  push:\n    tags: \["v\*"\]$/m);
  assert.match(yaml, /^permissions:\n  contents: read$/m);
  assert.match(yaml, /working-directory: "apps\/demo"\n        env:\n          STORE_PASSWORD: \$\{\{ secrets\.MOBILEFLOW_UPLOAD_KEYSTORE_PASSWORD \}\}/);
  assert.match(yaml, /\.\/gradlew bundleRelease --no-daemon --console=plain \\\n {12}-Pandroid\.injected\.signing\.store\.file="\$RUNNER_TEMP\/upload\.jks"/);
  assert.match(yaml, /EXPECTED='ede5b4995dd8a058bd430c152f5fcdf23acbb6c5daa616a7e976116280707d52'/);
  assert.match(yaml, /path: \|\n {12}apps\/demo\/app\/build\/outputs\/bundle\/release\/\*\.aab/);
  assert.doesNotMatch(yaml, /setup-node|flutter-action/);
  // Secrets appear only as references; MobileFlow never writes their values.
  for (const [name] of ACTIONS_SECRETS) assert.match(yaml, new RegExp(`\\$\\{\\{ secrets\\.${name} \\}\\}`));
  assert.deepEqual(yaml.match(/secrets\.\w+/g)!.filter(ref => !ACTIONS_SECRETS.some(([name]) => ref === `secrets.${name}`)), []);
  assert.match(notes.join(' '), /Bump version step is not exported/);
});

test('Flutter prepares local.properties with --config-only and builds through android/gradlew', () => {
  const { yaml, notes } = renderActionsWorkflow(both, { project: project('Flutter', '.'), repositoryRoot: repo });
  assert.match(yaml, /uses: subosito\/flutter-action@v2/);
  assert.match(yaml, /working-directory: "\."\n        run: \|\n          flutter pub get\n.*\n          flutter build apk --config-only/);
  assert.match(yaml, /working-directory: "android"[\s\S]*assembleRelease[\s\S]*working-directory: "android"[\s\S]*bundleRelease/);
  assert.match(yaml, /\.\/build\/app\/outputs\/apk\/release\/\*\.apk\n {12}\.\/build\/app\/outputs\/bundle\/release\/\*\.aab/);
  assert.match(yaml, /EXPECTED=''/); assert.match(notes.join(' '), /cannot compare the certificate fingerprint/);
});

test('React Native and Expo install dependencies with the project package manager', () => {
  const install = (manager: 'npm' | 'yarn' | 'pnpm') => /Install JavaScript dependencies\n.*\n {8}run: (.*)/.exec(renderActionsWorkflow(aab, { project: project('React Native'), repositoryRoot: repo, packageManager: manager }).yaml)![1];
  assert.equal(install('npm'), 'npm ci'); assert.equal(install('yarn'), 'corepack enable && yarn install --frozen-lockfile'); assert.equal(install('pnpm'), 'corepack enable && pnpm install --frozen-lockfile');
  const expo = renderActionsWorkflow(aab, { project: project('Expo'), repositoryRoot: repo }).yaml;
  assert.match(expo, /working-directory: "apps\/demo\/android"/); assert.match(expo, /apps\/demo\/android\/app\/build\/outputs\/bundle\/release\/\*\.aab/);
});

test('exports refuse what CI could not reproduce safely', () => {
  assert.throws(() => renderActionsWorkflow(aab, { project: project('Expo', 'apps/demo', { needsAndroidSetup: true }), repositoryRoot: repo }), /never runs Expo prebuild/);
  const noBuild = { ...aab, steps: [{ type: 'bumpVersion', bump: 'build' }] } as ReleasePipeline;
  assert.throws(() => renderActionsWorkflow(noBuild, { project: project('Native Android'), repositoryRoot: repo }), /no Build step/);
  assert.throws(() => renderActionsWorkflow(aab, { project: { ...project('Native Android'), root: join(tmpdir(), 'elsewhere'), directory: join(tmpdir(), 'elsewhere') }, repositoryRoot: repo }), /inside the Git repository/);
  assert.throws(() => renderActionsWorkflow(aab, { project: project('Native Android', "apps/it's$(x)"), repositoryRoot: repo }), /cannot be used safely/);
  assert.throws(() => renderActionsWorkflow(aab, { project: project('Native Android'), repositoryRoot: repo, uploadKeySha256: 'AA:BB' }), /not a SHA-256/);
});

test('the verify script quotes directories and keeps globs, and fails closed', () => {
  const script = verifyScript(['apps/my demo/build/*.aab'], 'abc').join('\n');
  assert.match(script, /files=\('apps\/my demo\/build\/'\*\.aab\)/);
  assert.match(script, /set -euo pipefail/); assert.match(script, /No release outputs were found to verify/);
  assert.match(script, /java -jar "\$BUILD_TOOLS\/lib\/apksigner\.jar" verify --print-certs/); assert.match(script, /CN=Android Debug/);
});

test('generated AAB verification accepts a signed bundle and rejects tampered or partially signed bundles', async t => {
  const bash = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';
  if ((process.platform === 'win32' && !existsSync(bash)) || ['jar', 'jarsigner', 'keytool'].some(tool => spawnSync(tool, ['-help'], { windowsHide: true }).error)) {
    t.skip('Requires Git Bash and a JDK'); return;
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow AAB verification-')));
  const run = (tool: string, args: string[]) => {
    const result = spawnSync(tool, args, { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `${tool}: ${result.stdout}\n${result.stderr}`);
  };
  try {
    await mkdir(join(root, 'sdk', 'build-tools', 'test'), { recursive: true });
    await mkdir(join(root, 'payload'));
    await writeFile(join(root, 'payload', 'content.txt'), 'original bundle content');
    run('keytool', ['-genkeypair', '-keystore', 'upload.p12', '-storepass', 'changeit', '-alias', 'upload', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '3650', '-dname', 'CN=MobileFlow Test', '-noprompt']);
    run('jar', ['--create', '--file', 'bundle.aab', '-C', 'payload', 'content.txt']);
    run('jarsigner', ['-keystore', 'upload.p12', '-storepass', 'changeit', 'bundle.aab', 'upload']);
    await writeFile(join(root, 'verify.sh'), verifyScript(['*.aab']).join('\n') + '\n');
    const verify = () => spawnSync(bash, ['verify.sh'], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...process.env, ANDROID_HOME: 'sdk' } });
    const signed = verify(); assert.equal(signed.status, 0, signed.stdout + signed.stderr);

    await writeFile(join(root, 'payload', 'extra.txt'), 'unsigned entry');
    run('jar', ['--update', '--file', 'bundle.aab', '-C', 'payload', 'extra.txt']);
    const partial = verify(); assert.notEqual(partial.status, 0); assert.match(partial.stdout, /signature does not verify/);

    await writeFile(join(root, 'payload', 'content.txt'), 'tampered bundle content');
    run('jar', ['--update', '--file', 'bundle.aab', '-C', 'payload', 'content.txt']);
    const tampered = verify(); assert.notEqual(tampered.status, 0); assert.match(tampered.stdout, /signature does not verify/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
