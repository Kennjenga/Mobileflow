import { access, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { ProcessExecutor, ProcessFailure } from '../utils/processRunner';

export type SignatureStatus = 'release' | 'debug' | 'unsigned' | 'invalid';
export interface ArtifactSignature {
  status: SignatureStatus;
  /** Certificate subject, e.g. "CN=Kenn Builds, O=kennbuilds, C=KE". */
  subject?: string;
  /** Uppercase, colon-separated SHA-256 certificate fingerprint, as shown in Play Console. */
  sha256?: string;
  /** Signature schemes that verified (APK only), e.g. ["v2", "v3"]. */
  schemes: string[];
  detail?: string;
}
export interface SignatureTools { java: string; keytool: string; apksignerJar?: string }
type Probe = (file: string) => Promise<boolean>;
const executable: Probe = async file => { try { await access(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK); return true; } catch { return false; } };
const readable: Probe = async file => { try { await access(file, constants.R_OK); return true; } catch { return false; } };

/** The Android debug keystore always uses this subject. Google Play rejects uploads signed with it. */
const DEBUG_SUBJECT = /\bCN=Android Debug\b/i;
const fingerprint = (hex: string) => hex.replace(/[^0-9a-f]/gi, '').toUpperCase().match(/../g)?.join(':');
const classify = (subject: string | undefined): SignatureStatus => subject && DEBUG_SUBJECT.test(subject) ? 'debug' : 'release';

/** Parses `apksigner verify --print-certs --verbose` output from current and older build-tools. */
export function parseApksigner(text: string): ArtifactSignature {
  if (!/^Verifies\b/m.test(text) && !/certificate DN:/.test(text)) return { status: 'invalid', schemes: [], detail: text.trim().split(/\r?\n/)[0] || 'apksigner did not confirm the signature.' };
  const subject = /(?:Signer #1|V[\d.]+ Signer)\s*:?\s*certificate DN:\s*(.+)/.exec(text)?.[1]?.trim();
  const digest = /(?:Signer #1|V[\d.]+ Signer)\s*:?\s*certificate SHA-256 digest:\s*([0-9a-f]+)/i.exec(text)?.[1];
  const schemes = [...text.matchAll(/Verified using (v[\d.]+) scheme[^:]*:\s*true/g)].map(match => match[1]);
  return { status: classify(subject), subject, sha256: digest ? fingerprint(digest) : undefined, schemes };
}
/** Parses `keytool -printcert -jarfile` output (used for AAB files, which apksigner cannot verify). */
export function parseKeytool(text: string): ArtifactSignature {
  if (/Not a signed jar file/i.test(text)) return { status: 'unsigned', schemes: [], detail: 'The bundle has no JAR signature.' };
  const subject = /^Owner:\s*(.+)$/m.exec(text)?.[1]?.trim();
  const digest = /^\s*SHA256:\s*([0-9A-F:]+)/im.exec(text)?.[1];
  if (!subject || !digest) return { status: 'invalid', schemes: [], detail: 'keytool did not report a signing certificate.' };
  return { status: classify(subject), subject, sha256: fingerprint(digest), schemes: [] };
}

/** Finds Java (for keytool and apksigner.jar) and the newest SDK build-tools apksigner.jar. Never installs anything. */
export async function findSignatureTools(sdkPath: string | undefined, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  canExecute: Probe = executable, canRead: Probe = readable): Promise<SignatureTools> {
  const exe = (name: string) => name + (platform === 'win32' ? '.exe' : '');
  const javaHomes = [env.JAVA_HOME,
    platform === 'win32' ? join(env.ProgramFiles || 'C:\\Program Files', 'Android', 'Android Studio', 'jbr') : undefined,
    platform === 'darwin' ? '/Applications/Android Studio.app/Contents/jbr/Contents/Home' : undefined];
  const candidates = javaHomes.filter((home): home is string => !!home && isAbsolute(home)).map(home => join(home, 'bin', exe('java')));
  for (const entry of (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter)) {
    const folder = entry.replace(/^"|"$/g, ''); if (folder && isAbsolute(folder)) candidates.push(join(folder, exe('java')));
  }
  let java: string | undefined;
  for (const candidate of candidates) if (await canExecute(candidate) && await canExecute(join(dirname(candidate), exe('keytool')))) { java = candidate; break; }
  if (!java) throw new Error('Signature checks need a Java runtime with keytool. Install a JDK (or Android Studio) and set JAVA_HOME.');

  const home = env.USERPROFILE || env.HOME;
  const sdkRoots = [sdkPath, env.ANDROID_HOME, env.ANDROID_SDK_ROOT,
    platform === 'win32' && env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : undefined,
    platform === 'darwin' && home ? join(home, 'Library', 'Android', 'sdk') : undefined,
    platform === 'linux' && home ? join(home, 'Android', 'Sdk') : undefined];
  let apksignerJar: string | undefined;
  for (const root of sdkRoots) {
    if (!root || !isAbsolute(root) || apksignerJar) continue;
    const versions = await readdir(join(root, 'build-tools')).catch(() => [] as string[]);
    for (const version of versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      const jar = join(root, 'build-tools', version, 'lib', 'apksigner.jar');
      if (await canRead(jar)) { apksignerJar = jar; break; }
    }
  }
  return { java, keytool: join(dirname(java), exe('keytool')), apksignerJar };
}

/**
 * Verifies a built APK (apksigner) or AAB (keytool). Read-only: the file is never modified,
 * and no keystore or password is involved.
 */
export async function verifyArtifact(file: string, tools: SignatureTools, runner: ProcessExecutor): Promise<ArtifactSignature> {
  if (/\.aab$/i.test(file)) {
    const result = await runner.run(tools.keytool, ['-J-Duser.language=en', '-J-Duser.country=US', '-printcert', '-jarfile', file], { timeoutMs: 30_000 });
    return parseKeytool(result.stdout.toString('utf8'));
  }
  if (!/\.apk$/i.test(file)) throw new Error('Choose an .apk or .aab file.');
  if (!tools.apksignerJar) throw new Error('APK signature checks need Android SDK Build-Tools (apksigner). Install Build-Tools with the SDK Manager or set mobileflow.sdkPath.');
  try {
    const result = await runner.run(tools.java, ['-jar', tools.apksignerJar, 'verify', '--print-certs', '--verbose', file], { timeoutMs: 60_000 });
    return parseApksigner(result.stdout.toString('utf8'));
  } catch (error) {
    // apksigner exits non-zero for unsigned or tampered APKs; that is a result, not a tool failure.
    if (!(error instanceof ProcessFailure) || error.timedOut) throw error;
    const unsigned = /Missing META-INF\/MANIFEST\.MF|No JAR signatures|no signatures/i.test(error.message);
    const lines = error.message.split(/\r?\n/);
    // Prefer apksigner's own ERROR line; for malformed files it prints a Java exception instead.
    const reason = lines.find(line => /ERROR/.test(line))?.trim() ?? lines.find(line => /Exception:/.test(line))?.replace(/^.*?Exception:\s*/, '').trim();
    return { status: unsigned ? 'unsigned' : 'invalid', schemes: [], detail: unsigned ? 'The APK has no signature.' : reason || 'The signature does not verify.' };
  }
}

const LABEL: Record<SignatureStatus, string> = { release: 'release key', debug: 'debug key', unsigned: 'unsigned', invalid: 'signature does not verify' };
export function signatureLabel(signature: ArtifactSignature): string { return LABEL[signature.status]; }
export function signatureReport(file: string, signature: ArtifactSignature): string[] {
  return [
    `${file}: ${LABEL[signature.status]}${signature.schemes.length ? ` (${signature.schemes.join(', ')})` : ''}`,
    ...(signature.subject ? [`  Certificate: ${signature.subject}`] : []),
    ...(signature.sha256 ? [`  SHA-256: ${signature.sha256}`] : []),
    ...(signature.status === 'debug' ? ['  Google Play rejects files signed with the debug key. Configure a release (upload) key.'] : []),
    ...(signature.status === 'unsigned' ? ['  Unsigned files cannot be installed or uploaded. Configure release signing.'] : []),
    ...(signature.detail && signature.status !== 'unsigned' ? [`  ${signature.detail}`] : [])
  ];
}
