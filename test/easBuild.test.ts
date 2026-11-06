import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, writeFile, chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createEasProfiles, easProfileDescription, planEasBuild, readEasProfiles } from '../src/build/easBuild';
import { detectBuildProject } from '../src/build/projectBuild';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow EAS project ')));
  const pkg = { dependencies: { expo: '*', 'expo-dev-client': '*' } };
  await writeFile(join(root, 'package.json'), JSON.stringify(pkg));
  const project = await detectBuildProject(root);
  const put = async (file: string, value: unknown) => writeFile(join(root, file), JSON.stringify(value));
  return { root, pkg, project, put, dispose: () => rm(root, { recursive: true, force: true }) };
}

test('EAS presets create development, preview and production without native files or overwriting config', async () => {
  const f = await fixture();
  try {
    assert.equal(f.project.needsAndroidSetup, true);
    await assert.rejects(readEasProfiles(f.project), /No eas.json/);
    await createEasProfiles(f.project);
    const config = await readEasProfiles(f.project);
    assert.deepEqual(config.profiles.map(p => p.name), ['development', 'preview', 'production']);
    assert.equal(config.hasDevelopmentClient, true);
    assert.equal(config.profiles[0].android.developmentClient, true);
    assert.equal(config.profiles[1].android.distribution, 'internal');
    assert.equal(config.profiles[2].ios.environment, 'production');
    assert.match(easProfileDescription(config.profiles[0], 'android'), /Development client/);
    const before = await readFile(join(f.root, 'eas.json'), 'utf8');
    await assert.rejects(createEasProfiles(f.project), /already exists/);
    assert.equal(await readFile(join(f.root, 'eas.json'), 'utf8'), before);
    await assert.rejects(readEasProfiles({ ...f.project, kind: 'Flutter' }), /Expo project/);
  } finally { await f.dispose(); }
});

test('EAS inspection resolves inheritance and platform overrides without exposing environment values', async () => {
  const f = await fixture();
  try {
    await f.put('eas.json', { build: {
      base: { developmentClient: true, distribution: 'internal', android: { buildType: 'apk' }, env: { PRIVATE_FIXTURE: 'not for display' } },
      simulator: { extends: 'base', ios: { simulator: true } },
      preview: { extends: 'simulator', developmentClient: false, environment: 'preview' }
    } });
    const config = await readEasProfiles(f.project);
    const preview = config.profiles.find(p => p.name === 'preview')!;
    assert.equal(preview.android.buildType, 'apk');
    assert.equal(preview.ios.simulator, true);
    assert.equal(preview.ios.developmentClient, false);
    assert.match(easProfileDescription(preview, 'ios'), /Internal preview.*iOS Simulator.*preview/);
    assert.doesNotMatch(easProfileDescription(preview, 'android'), /not for display|PRIVATE_FIXTURE/);
    await f.put('package.json', { dependencies: { expo: '*' } });
    assert.equal((await readEasProfiles(f.project)).hasDevelopmentClient, false);
  } finally { await f.dispose(); }
});

test('invalid EAS configuration fails before a build can run', async () => {
  const f = await fixture();
  try {
    for (const build of [{}, { bad: null }, { '--profile': {} }, { a: { extends: 'b' }, b: { extends: 'a' } }, { a: { extends: 'missing' } }, { a: { android: [] } }, { a: { developmentClient: 'yes' } }]) {
      await f.put('eas.json', { build });
      await assert.rejects(readEasProfiles(f.project));
    }
    await writeFile(join(f.root, 'eas.json'), '{'); await assert.rejects(readEasProfiles(f.project), /valid JSON/);
    await writeFile(join(f.root, 'eas.json'), ' '.repeat(262_145)); await assert.rejects(readEasProfiles(f.project), /too large/);
  } finally { await f.dispose(); }
});

test('EAS plans use installed tools and fixed arguments, freeze credentials and never submit or prebuild', async () => {
  const f = await fixture();
  try {
    await createEasProfiles(f.project);
    const profile = (await readEasProfiles(f.project)).profiles[0];
    await assert.rejects(planEasBuild(f.project, profile, 'android', { PATH: '' }), /EAS CLI was not found/);
    const folder = join(f.root, 'tools'); await mkdir(folder);
    await writeFile(join(folder, 'eas.cmd'), '@exit /b 0');
    await writeFile(join(folder, 'eas'), '#!/bin/sh\nexit 0'); await chmod(join(folder, 'eas'), 0o755);
    const windows = await planEasBuild(f.project, profile, 'ios', { PATH: folder }, 'win32');
    assert.equal(windows.command, 'eas.cmd'); assert.equal(windows.shell, true); assert.equal(windows.directory, f.root);
    assert.deepEqual(windows.args, ['build', '--platform', 'ios', '--profile', 'development', '--non-interactive', '--freeze-credentials', '--wait']);
    assert.equal(windows.env?.PATH, `${folder};${folder}`);
    const posix = await planEasBuild(f.project, profile, 'android', { PATH: folder }, 'linux');
    assert.equal(posix.command, join(folder, 'eas')); assert.equal(posix.shell, false);
    assert.doesNotMatch(posix.args.join(' '), /auto-submit|prebuild|npx|--local/);
    await assert.rejects(planEasBuild(f.project, { ...profile, name: 'development;echo bad' }, 'android'), /valid EAS/);

    const local = join(f.root, 'node_modules', 'eas-cli'); await mkdir(join(local, 'bin'), { recursive: true });
    await writeFile(join(local, 'package.json'), JSON.stringify({ bin: { eas: 'bin/run' } }));
    await writeFile(join(local, 'bin', 'run'), '// fixture never executed');
    const localPlan = await planEasBuild(f.project, profile, 'android', { PATH: '' });
    assert.equal(localPlan.command, process.execPath); assert.equal(localPlan.shell, false);
    assert.equal(localPlan.env?.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(localPlan.args[0], await realpath(join(local, 'bin', 'run')));
    await writeFile(join(local, 'package.json'), JSON.stringify({ bin: { eas: '../../outside.js' } }));
    await writeFile(join(f.root, 'outside.js'), '// not an EAS CLI');
    await assert.rejects(planEasBuild(f.project, profile, 'android', { PATH: folder }), /stay inside eas-cli/);
  } finally { await f.dispose(); }
});
