import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { InstalledProfile, parseIdentities, parsePlist, readLocalSigning, readProfile, SECURITY, SigningIdentity, usableProfiles } from '../src/build/iosSigning';
import { detectIosTarget, planIosBuild, renderExportOptions } from '../src/build/iosBuild';

const CERT_A = Buffer.from('certificate A, DER bytes stand-in'), CERT_B = Buffer.from('certificate B, DER bytes stand-in');
const sha1 = (der: Buffer) => createHash('sha1').update(der).digest('hex').toUpperCase();

/** A decoded provisioning profile as `security cms -D` prints it. */
function profileXml(options: { name?: string; uuid?: string; team?: string; appId?: string; type?: 'development' | 'ad-hoc' | 'app-store' | 'enterprise'; expires?: string; platform?: string; certificates?: Buffer[] } = {}) {
  const team = options.team ?? 'ABCDE12345', type = options.type ?? 'app-store';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AppIDName</key><string>Demo &amp; Co</string>
  <key>ExpirationDate</key><date>${options.expires ?? '2027-09-01T00:00:00Z'}</date>
  <key>Name</key><string>${options.name ?? 'Demo Store'}</string>
  <key>Platform</key><array><string>${options.platform ?? 'iOS'}</string></array>
  <key>TeamIdentifier</key><array><string>${team}</string></array>
  <key>UUID</key><string>${options.uuid ?? '11111111-2222-3333-4444-555555555555'}</string>
  <key>Version</key><integer>1</integer>
  <key>DeveloperCertificates</key><array>${(options.certificates ?? [CERT_A]).map(der => `<data>\n${der.toString('base64')}\n</data>`).join('')}</array>
  <key>Entitlements</key><dict>
    <key>application-identifier</key><string>${team}.${options.appId ?? 'xyz.kennbuilds.app'}</string>
    <key>get-task-allow</key>${type === 'development' ? '<true/>' : '<false/>'}
    <key>keychain-access-groups</key><array><string>${team}.*</string></array>
  </dict>
  ${type === 'ad-hoc' || type === 'development' ? '<key>ProvisionedDevices</key><array><string>00008110-000A</string></array>' : ''}
  ${type === 'enterprise' ? '<key>ProvisionsAllDevices</key><true/>' : ''}
</dict>
</plist>`;
}

test('keychain identities are parsed from security find-identity, once each', () => {
  const output = `  1) ${sha1(CERT_A)} "Apple Distribution: Ken Builds (ABCDE12345)"\n  2) ${sha1(CERT_B)} "Apple Development: Ken (XYZ9876543)"\n  3) ${sha1(CERT_A)} "Apple Distribution: Ken Builds (ABCDE12345)"\n     3 valid identities found\n`;
  assert.deepEqual(parseIdentities(output), [{ sha1: sha1(CERT_A), name: 'Apple Distribution: Ken Builds (ABCDE12345)' }, { sha1: sha1(CERT_B), name: 'Apple Development: Ken (XYZ9876543)' }]);
  assert.deepEqual(parseIdentities('     0 valid identities found\n'), []);
});

test('the property list reader handles attributes, entities, data, dates, booleans and nesting', () => {
  const plist = parsePlist(profileXml()) as Record<string, any>;
  assert.equal(plist.AppIDName, 'Demo & Co'); assert.equal(plist.Version, 1);
  assert.ok(Buffer.isBuffer(plist.DeveloperCertificates[0])); assert.deepEqual(plist.DeveloperCertificates[0], CERT_A);
  assert.equal(plist.Entitlements['get-task-allow'], false); assert.deepEqual(plist.Entitlements['keychain-access-groups'], ['ABCDE12345.*']);
  assert.throws(() => parsePlist('<plist><dict><string>no key</string></dict></plist>'), /expected <key>/);
});

test('profiles are classified as development, ad hoc, App Store or enterprise, with certificate fingerprints', () => {
  const read = (options: Parameters<typeof profileXml>[0]) => readProfile('/p.mobileprovision', profileXml(options));
  assert.deepEqual(read({ certificates: [CERT_A, CERT_B] }), { file: '/p.mobileprovision', name: 'Demo Store', uuid: '11111111-2222-3333-4444-555555555555', teamId: 'ABCDE12345', type: 'app-store', expires: '2027-09-01T00:00:00Z', bundleId: 'xyz.kennbuilds.app', certificates: [sha1(CERT_A), sha1(CERT_B)] });
  assert.equal(read({ type: 'development' })?.type, 'development');
  assert.equal(read({ type: 'ad-hoc' })?.type, 'ad-hoc');
  assert.equal(read({ type: 'enterprise' })?.type, 'enterprise');
  assert.equal(read({ appId: '*' })?.bundleId, '*');
  assert.equal(read({ platform: 'OSX' }), undefined, 'macOS profiles are ignored');
  assert.equal(readProfile('/bad', 'not a plist'), undefined);
});

const identity = (der: Buffer, name: string): SigningIdentity => ({ sha1: sha1(der), name });
const profile = (overrides: Partial<InstalledProfile>): InstalledProfile => ({ file: '/p', name: 'P', uuid: 'u', teamId: 'ABCDE12345', type: 'app-store', expires: '2027-09-01T00:00:00Z', bundleId: 'xyz.kennbuilds.app', certificates: [sha1(CERT_A)], ...overrides });

test('only unexpired profiles of the export type that cover the bundle ID and have a local identity are usable', () => {
  const now = Date.parse('2027-01-01T00:00:00Z'), local = [identity(CERT_A, 'Apple Distribution: Ken')];
  const profiles = [
    profile({ name: 'Wildcard', uuid: 'w', bundleId: 'xyz.kennbuilds.*' }),
    profile({ name: 'Exact', uuid: 'e' }),
    profile({ name: 'Expired', uuid: 'x', expires: '2026-12-01T00:00:00Z' }),
    profile({ name: 'Ad hoc', uuid: 'a', type: 'ad-hoc' }),
    profile({ name: 'Other app', uuid: 'o', bundleId: 'com.other.app' }),
    profile({ name: 'No local certificate', uuid: 'n', certificates: [sha1(CERT_B)] })
  ];
  const usable = usableProfiles(profiles, local, 'xyz.kennbuilds.app', 'app-store', now);
  assert.deepEqual(usable.map(entry => entry.profile.name), ['Exact', 'Wildcard'], 'exact bundle IDs come before wildcards');
  assert.deepEqual(usable[0].identities, local);
  assert.deepEqual(usableProfiles(profiles, local, 'xyz.kennbuilds.app', 'ad-hoc', now).map(entry => entry.profile.name), ['Ad hoc']);
  assert.deepEqual(usableProfiles(profiles, [], 'xyz.kennbuilds.app', 'app-store', now), []);
});

test('local signing is read with security only, from both profile folders, skipping duplicates and unreadable files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow profiles-')));
  try {
    const newer = join(root, 'UserData'), older = join(root, 'MobileDevice'); await mkdir(newer); await mkdir(older);
    await writeFile(join(newer, 'a.mobileprovision'), 'A'); await writeFile(join(older, 'a-copy.mobileprovision'), 'A'); await writeFile(join(older, 'broken.mobileprovision'), 'B'); await writeFile(join(older, 'notes.txt'), '');
    const calls: string[][] = [];
    const processes = { run: async (file: string, args: readonly string[]) => {
      assert.equal(file, SECURITY); calls.push([...args]);
      if (args[0] === 'find-identity') return { stdout: Buffer.from(`  1) ${sha1(CERT_A)} "Apple Distribution: Ken"\n`), stderr: Buffer.alloc(0) };
      if (String(args[3]).endsWith('broken.mobileprovision')) throw new Error('security: failed to decode');
      return { stdout: Buffer.from(profileXml()), stderr: Buffer.alloc(0) };
    } };
    const local = await readLocalSigning(processes, [newer, older]);
    assert.equal(local.identities.length, 1); assert.equal(local.profiles.length, 1, 'the same UUID in both folders is listed once');
    assert.equal(local.profiles[0].file, join(newer, 'a.mobileprovision'));
    assert.deepEqual(calls.map(args => args.slice(0, 3)), [['find-identity', '-v', '-p'], ['cms', '-D', '-i'], ['cms', '-D', '-i'], ['cms', '-D', '-i']]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manual signing plans pass the team, identity and profile to the archive and write a manual ExportOptions.plist', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow manual signing-')));
  try {
    await mkdir(join(root, 'Demo.xcworkspace')); await writeFile(join(root, 'ExportOptions.plist'), '<plist/>');
    const target = (await detectIosTarget(root))!;
    const manual = { identity: 'Apple Distribution: Ken & Co (ABCDE12345)', teamId: 'ABCDE12345', profileUuid: '11111111-2222-3333-4444-555555555555', profileName: 'Demo Store', bundleId: 'xyz.kennbuilds.app' };
    const plan = await planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo', method: 'app-store', manual }, 'darwin');
    assert.deepEqual(plan.steps[0].args.slice(-5), ['CODE_SIGN_STYLE=Manual', 'DEVELOPMENT_TEAM=ABCDE12345', `CODE_SIGN_IDENTITY=${manual.identity}`, `PROVISIONING_PROFILE_SPECIFIER=${manual.profileUuid}`, 'archive']);
    assert.equal(plan.projectExportOptions, undefined, 'the chosen profile wins over the project ExportOptions.plist');
    assert.equal(plan.exportOptions?.contents, renderExportOptions('app-store', manual));
    assert.match(plan.exportOptions!.contents, /<key>signingStyle<\/key>\n  <string>manual<\/string>\n  <key>teamID<\/key>\n  <string>ABCDE12345<\/string>\n  <key>signingCertificate<\/key>\n  <string>Apple Distribution: Ken &amp; Co \(ABCDE12345\)<\/string>/);
    assert.match(plan.exportOptions!.contents, /<key>provisioningProfiles<\/key>\n  <dict>\n    <key>xyz\.kennbuilds\.app<\/key>\n    <string>11111111-2222-3333-4444-555555555555<\/string>/);
    await assert.rejects(planIosBuild(target, { variant: 'ios-simulator', scheme: 'Demo', manual }, 'darwin'), /do not need a signing profile/);
    await assert.rejects(planIosBuild({ ...target, kind: 'Flutter' }, { variant: 'ios-archive', method: 'app-store', manual }, 'darwin'), /set the profile in ios\/Runner\.xcworkspace/);
    await assert.rejects(planIosBuild(target, { variant: 'ios-archive', scheme: 'Demo', method: 'app-store', manual, authentication: { keyPath: '/k', keyId: 'K', issuerId: 'I' } }, 'darwin'), /either manual signing or automatic/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
