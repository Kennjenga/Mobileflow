import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUploadKeystore, deleteSigningProfile, injectedSigningEnv, inspectKeystore, loadSigningProfile, saveSigningProfile, SigningProfile } from '../src/build/signingProfile';
import { findSignatureTools } from '../src/build/artifactSignature';
import { ProcessFailure, ProcessResult, ProcessRunner, RunOptions } from '../src/utils/processRunner';

const PASSWORD = 'correct-horse-battery';
const profile: SigningProfile = { storeFile: '/keys/upload.jks', alias: 'upload', storePassword: PASSWORD, keyPassword: PASSWORD, subject: 'CN=Dev', sha256: 'AA:BB' };
// Shape of `keytool -list -v -alias upload` (a single alias prints no keystore header).
const LISTING = 'Alias name: upload\nEntry type: PrivateKeyEntry\nOwner: CN=Kenn Builds, O=kennbuilds, C=KE\nCertificate fingerprints:\n\t SHA1: 21:C1\n\t SHA256: ED:E5:B4:99\n';

function fakeRunner(respond: (args: readonly string[], options?: RunOptions) => string | Error) {
  const calls: { file: string; args: readonly string[]; options?: RunOptions }[] = [];
  return { calls, run: async (file: string, args: readonly string[], options?: RunOptions): Promise<ProcessResult> => {
    calls.push({ file, args, options }); const value = respond(args, options);
    if (value instanceof Error) throw value;
    return { stdout: Buffer.from(value), stderr: Buffer.alloc(0) };
  } };
}
const noPasswordsInArgs = (calls: { args: readonly string[] }[]) => calls.every(call => !call.args.some(arg => arg.includes(PASSWORD)));

test('injected signing uses Android Gradle Plugin property names through ORG_GRADLE_PROJECT_ variables', () => {
  assert.deepEqual(injectedSigningEnv(profile), {
    'ORG_GRADLE_PROJECT_android.injected.signing.store.file': '/keys/upload.jks',
    'ORG_GRADLE_PROJECT_android.injected.signing.store.password': PASSWORD,
    'ORG_GRADLE_PROJECT_android.injected.signing.key.alias': 'upload',
    'ORG_GRADLE_PROJECT_android.injected.signing.key.password': PASSWORD
  });
});

test('profiles round-trip through secret storage and malformed entries are ignored', async () => {
  const values = new Map<string, string>();
  const secrets = { get: async (key: string) => values.get(key), store: async (key: string, value: string) => { values.set(key, value); }, delete: async (key: string) => { values.delete(key); } };
  await saveSigningProfile(secrets, 'c:\\apps\\demo', profile);
  assert.deepEqual([...values.keys()], ['mobileflow.signing.v1:c:\\apps\\demo']);
  assert.deepEqual(await loadSigningProfile(secrets, 'c:\\apps\\demo'), profile);
  values.set('mobileflow.signing.v1:other', '{not json'); assert.equal(await loadSigningProfile(secrets, 'other'), undefined);
  values.set('mobileflow.signing.v1:other', JSON.stringify({ ...profile, storePassword: undefined })); assert.equal(await loadSigningProfile(secrets, 'other'), undefined);
  await deleteSigningProfile(secrets, 'c:\\apps\\demo'); assert.equal(await loadSigningProfile(secrets, 'c:\\apps\\demo'), undefined);
});

test('inspectKeystore passes passwords only through the environment and verifies the key itself', async () => {
  const runner = fakeRunner(args => args.includes('-list') ? LISTING : 'CSR');
  const entry = await inspectKeystore('/jdk/keytool', '/keys/upload.jks', 'upload', PASSWORD, PASSWORD, runner);
  assert.deepEqual(entry, { subject: 'CN=Kenn Builds, O=kennbuilds, C=KE', sha256: 'ED:E5:B4:99' });
  assert.equal(runner.calls.length, 2); assert.ok(runner.calls[1].args.includes('-certreq'));
  assert.ok(noPasswordsInArgs(runner.calls));
  for (const call of runner.calls) {
    assert.equal(call.options?.env?.MOBILEFLOW_KEYSTORE_PASSWORD, PASSWORD);
    assert.ok(call.args.includes('-storepass:env') && call.args.includes('MOBILEFLOW_KEYSTORE_PASSWORD'));
  }
});

test('keytool failures become clear messages', async () => {
  const cases: [string, RegExp][] = [
    ['keytool error: java.io.IOException: keystore password was incorrect', /keystore password is incorrect/],
    ['keytool error: java.lang.Exception: Alias <nosuch> does not exist', /no key with the alias "nosuch"/],
    ['keytool error: java.security.UnrecoverableKeyException: Cannot recover key', /key password is incorrect/],
    ['keytool error: java.io.IOException: Invalid keystore format', /not a Java keystore/]
  ];
  for (const [message, expected] of cases) {
    // keytool reports errors on stdout; the failure message itself only says the command failed.
    const runner = fakeRunner(() => new ProcessFailure('/jdk/keytool: Command failed', 1, false, `${message}\njava.io.IOException: details`));
    await assert.rejects(inspectKeystore('/jdk/keytool', '/keys/upload.jks', 'upload', PASSWORD, PASSWORD, runner), expected);
  }
  const certificateOnly = fakeRunner(() => LISTING.replace('PrivateKeyEntry', 'trustedCertEntry'));
  await assert.rejects(inspectKeystore('/jdk/keytool', '/keys/upload.jks', 'upload', PASSWORD, PASSWORD, certificateOnly), /certificate only/);
  await assert.rejects(inspectKeystore('/jdk/keytool', 'relative.jks', 'upload', PASSWORD, PASSWORD, certificateOnly), /full path/);
  await assert.rejects(inspectKeystore('/jdk/keytool', '/keys/upload.jks', 'bad alias!', PASSWORD, PASSWORD, certificateOnly), /aliases may contain/i);
});

test('createUploadKeystore validates input, never overwrites and builds a safe distinguished name', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow keystore create-')));
  try {
    const storeFile = join(root, 'upload.jks');
    const runner = fakeRunner(args => args.includes('-list') ? LISTING : '');
    const key = { storeFile, alias: 'upload', password: PASSWORD, name: 'Kenn Builds', organization: 'kennbuilds', country: 'ke' };
    await createUploadKeystore('/jdk/keytool', key, runner);
    const generate = runner.calls[0].args;
    assert.equal(generate[generate.indexOf('-dname') + 1], 'CN=Kenn Builds, O=kennbuilds, C=KE');
    assert.deepEqual(['-storetype', '-keyalg', '-keysize', '-validity'].map(flag => generate[generate.indexOf(flag) + 1]), ['PKCS12', 'RSA', '2048', '10000']);
    assert.ok(noPasswordsInArgs(runner.calls));
    await assert.rejects(createUploadKeystore('/jdk/keytool', { ...key, name: 'Evil, CN=Injected' }, runner), /Names may contain/);
    await assert.rejects(createUploadKeystore('/jdk/keytool', { ...key, password: 'short' }, runner), /at least 8/);
    await assert.rejects(createUploadKeystore('/jdk/keytool', { ...key, country: 'KEN' }, runner), /two-letter country/);
    await writeFile(storeFile, 'existing keystore');
    const before = runner.calls.length;
    await assert.rejects(createUploadKeystore('/jdk/keytool', key, runner), /never overwrites a keystore/); assert.equal(runner.calls.length, before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('real keytool: create, inspect and reject a wrong password', async t => {
  let keytool: string;
  try { keytool = (await findSignatureTools(undefined)).keytool; } catch { t.skip('No JDK with keytool on this machine.'); return; }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow real keytool-')));
  const runner = new ProcessRunner();
  try {
    const storeFile = join(root, 'upload.jks');
    const created = await createUploadKeystore(keytool, { storeFile, alias: 'upload', password: PASSWORD, name: 'MobileFlow Test' }, runner);
    assert.equal(created.subject, 'CN=MobileFlow Test'); assert.match(created.sha256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    assert.deepEqual(await inspectKeystore(keytool, storeFile, 'upload', PASSWORD, PASSWORD, runner), created);
    await assert.rejects(inspectKeystore(keytool, storeFile, 'upload', 'wrong-password', 'wrong-password', runner), /keystore password is incorrect/);
    await assert.rejects(inspectKeystore(keytool, storeFile, 'other', PASSWORD, PASSWORD, runner), /no key with the alias "other"/);
  } finally { runner.dispose(); await rm(root, { recursive: true, force: true }); }
});
