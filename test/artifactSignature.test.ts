import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { findSignatureTools, parseApksigner, parseKeytool, signatureReport, verifyArtifact } from '../src/build/artifactSignature';
import { ProcessFailure, ProcessResult } from '../src/utils/processRunner';

// Captured from apksigner 37.0.0 verifying an APK signed with a throwaway test key.
const APKSIGNER_RELEASE = `Verifies
Verified using v1 scheme (JAR signing): false
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): true
Verified using v3.1 scheme (APK Signature Scheme v3.1): false
Number of signers: 1
V3.0 Signer: certificate DN: CN=Kenn Builds, O=kennbuilds, C=KE
V3.0 Signer: certificate SHA-256 digest: ede5b4995dd8a058bd430c152f5fcdf23acbb6c5daa616a7e976116280707d52
V3.0 Signer: certificate SHA-1 digest: 21c1cda912be0675c1cd727e98795e3a1fd76ead
`;
const FINGERPRINT = 'ED:E5:B4:99:5D:D8:A0:58:BD:43:0C:15:2F:5F:CD:F2:3A:CB:B6:C5:DA:A6:16:A7:E9:76:11:62:80:70:7D:52';
// Captured from JDK 17 keytool -printcert -jarfile on a jarsigner-signed bundle.
const KEYTOOL_SIGNED = `Signer #1:

Certificate #1:
Owner: CN=Kenn Builds, O=kennbuilds, C=KE
Issuer: CN=Kenn Builds, O=kennbuilds, C=KE
Certificate fingerprints:
\t SHA1: 21:C1:CD:A9:12:BE:06:75:C1:CD:72:7E:98:79:5E:3A:1F:D7:6E:AD
\t SHA256: ${FINGERPRINT}
Signature algorithm name: SHA256withRSA
`;

test('apksigner output: release key, schemes and Play-style SHA-256 fingerprint', () => {
  const signature = parseApksigner(APKSIGNER_RELEASE);
  assert.equal(signature.status, 'release'); assert.equal(signature.subject, 'CN=Kenn Builds, O=kennbuilds, C=KE');
  assert.equal(signature.sha256, FINGERPRINT); assert.deepEqual(signature.schemes, ['v2', 'v3']);
});

test('older apksigner "Signer #1" output and the Android debug certificate are recognized', () => {
  const signature = parseApksigner('Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nSigner #1 certificate DN: C=US, O=Android, CN=Android Debug\nSigner #1 certificate SHA-256 digest: 1c0087e3938d01fae2ef4647822feae414da64720a2642b6c2424de65fb7a054\n');
  assert.equal(signature.status, 'debug'); assert.equal(signature.sha256?.slice(0, 8), '1C:00:87');
  assert.match(signatureReport('app.apk', signature).join('\n'), /Google Play rejects files signed with the debug key/);
  assert.equal(parseApksigner('DOES NOT VERIFY\n').status, 'invalid');
});

test('keytool output for signed, unsigned and unreadable bundles', () => {
  const signed = parseKeytool(KEYTOOL_SIGNED);
  assert.equal(signed.status, 'release'); assert.equal(signed.sha256, FINGERPRINT); assert.equal(signed.subject, 'CN=Kenn Builds, O=kennbuilds, C=KE');
  assert.equal(parseKeytool('Not a signed jar file\n').status, 'unsigned');
  assert.equal(parseKeytool('keytool error: something\n').status, 'invalid');
});

function fakeRunner(respond: (file: string, args: readonly string[]) => string | Error) {
  const calls: { file: string; args: readonly string[] }[] = [];
  return { calls, run: async (file: string, args: readonly string[]): Promise<ProcessResult> => {
    calls.push({ file, args }); const value = respond(file, args);
    if (value instanceof Error) throw value;
    return { stdout: Buffer.from(value), stderr: Buffer.alloc(0) };
  } };
}
const tools = { java: '/jdk/bin/java', keytool: '/jdk/bin/keytool', apksignerJar: '/sdk/build-tools/37.0.0/lib/apksigner.jar' };

test('verifyArtifact uses keytool for AAB and apksigner.jar through Java for APK, without a shell', async () => {
  const runner = fakeRunner(file => file === tools.keytool ? KEYTOOL_SIGNED : APKSIGNER_RELEASE);
  assert.equal((await verifyArtifact('/out/app-release.aab', tools, runner)).status, 'release');
  assert.deepEqual(runner.calls[0], { file: tools.keytool, args: ['-J-Duser.language=en', '-J-Duser.country=US', '-printcert', '-jarfile', '/out/app-release.aab'] });
  assert.equal((await verifyArtifact('/out/app-release.apk', tools, runner)).sha256, FINGERPRINT);
  assert.deepEqual(runner.calls[1], { file: tools.java, args: ['-jar', tools.apksignerJar, 'verify', '--print-certs', '--verbose', '/out/app-release.apk'] });
  await assert.rejects(verifyArtifact('/out/notes.txt', tools, runner), /\.apk or \.aab/);
  await assert.rejects(verifyArtifact('/out/app.apk', { ...tools, apksignerJar: undefined }, runner), /Build-Tools \(apksigner\)/);
});

test('apksigner failures become unsigned or invalid results; timeouts still fail', async () => {
  let failure: Error = new ProcessFailure('/jdk/bin/java: DOES NOT VERIFY\nERROR: Missing META-INF/MANIFEST.MF', 1);
  const runner = fakeRunner(() => failure);
  assert.equal((await verifyArtifact('/out/app-release-unsigned.apk', tools, runner)).status, 'unsigned');
  failure = new ProcessFailure('/jdk/bin/java: DOES NOT VERIFY\nERROR: APK Signature Scheme v2 signer #1: APK integrity check failed', 1);
  const tampered = await verifyArtifact('/out/app.apk', tools, runner);
  assert.equal(tampered.status, 'invalid'); assert.match(tampered.detail!, /integrity check failed/);
  failure = new ProcessFailure('/jdk/bin/java: Exception in thread "main" com.android.apksig.apk.ApkFormatException: Failed to read AndroidManifest.xml\n\tat com.android.apksig.ApkVerifier.verify(ApkVerifier.java:166)', 1);
  const malformed = await verifyArtifact('/out/app.apk', tools, runner);
  assert.equal(malformed.status, 'invalid'); assert.equal(malformed.detail, 'Failed to read AndroidManifest.xml');
  failure = new ProcessFailure('/jdk/bin/java timed out after 60000 ms.', undefined, true);
  await assert.rejects(verifyArtifact('/out/app.apk', tools, runner), /timed out/);
});

test('tool discovery prefers JAVA_HOME, requires keytool beside java and picks the newest build-tools', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'MobileFlow signature tools-')));
  try {
    for (const version of ['34.0.0', '37.0.0', '36.1.0']) { await mkdir(join(root, 'sdk', 'build-tools', version, 'lib'), { recursive: true }); }
    await writeFile(join(root, 'sdk', 'build-tools', '36.1.0', 'lib', 'apksigner.jar'), 'jar');
    await writeFile(join(root, 'sdk', 'build-tools', '34.0.0', 'lib', 'apksigner.jar'), 'jar');
    const jdk = join(root, 'jdk'), pathJava = join(root, 'path-bin');
    const present = new Set([join(jdk, 'bin', 'java'), join(jdk, 'bin', 'keytool'), join(pathJava, 'java')]);
    const canExecute = async (file: string) => present.has(file);
    const found = await findSignatureTools(join(root, 'sdk'), { JAVA_HOME: jdk, PATH: pathJava }, 'linux', canExecute);
    assert.equal(found.java, join(jdk, 'bin', 'java')); assert.equal(found.keytool, join(jdk, 'bin', 'keytool'));
    assert.equal(found.apksignerJar, join(root, 'sdk', 'build-tools', '36.1.0', 'lib', 'apksigner.jar'));
    // A java without keytool beside it (a JRE) is skipped.
    await assert.rejects(findSignatureTools(join(root, 'sdk'), { PATH: pathJava }, 'linux', canExecute), /Java runtime with keytool/);
    const noSdk = await findSignatureTools(undefined, { JAVA_HOME: jdk }, 'linux', canExecute);
    assert.equal(noSdk.apksignerJar, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
