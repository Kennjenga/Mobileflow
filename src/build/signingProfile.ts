import { stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { ProcessExecutor, ProcessFailure } from '../utils/processRunner';

/**
 * An upload key MobileFlow applies to release builds. Passwords live only in VS Code SecretStorage
 * and reach keytool and Gradle through per-process environment variables, never command lines.
 */
export interface SigningProfile {
  storeFile: string; alias: string; storePassword: string; keyPassword: string;
  /** Certificate details recorded at setup, to confirm later builds were signed with this key. */
  subject: string; sha256: string;
}
export interface SecretStore {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}
const secretKey = (projectKey: string) => `mobileflow.signing.v1:${projectKey}`;

export async function loadSigningProfile(secrets: SecretStore, projectKey: string): Promise<SigningProfile | undefined> {
  const raw = await secrets.get(secretKey(projectKey)); if (!raw) return;
  try {
    const value = JSON.parse(raw) as Partial<SigningProfile>;
    const fields = ['storeFile', 'alias', 'storePassword', 'keyPassword', 'subject', 'sha256'] as const;
    return fields.every(field => typeof value[field] === 'string') ? value as SigningProfile : undefined;
  } catch { return; }
}
export async function saveSigningProfile(secrets: SecretStore, projectKey: string, profile: SigningProfile): Promise<void> {
  await secrets.store(secretKey(projectKey), JSON.stringify(profile));
}
export async function deleteSigningProfile(secrets: SecretStore, projectKey: string): Promise<void> {
  await secrets.delete(secretKey(projectKey));
}

/**
 * Android Gradle Plugin's injected signing properties (the mechanism Android Studio uses for signed builds),
 * supplied as ORG_GRADLE_PROJECT_ environment variables so they override the project's signingConfig
 * for this build only, without editing build files or exposing passwords in the task command line.
 */
export function injectedSigningEnv(profile: SigningProfile): Record<string, string> {
  return {
    'ORG_GRADLE_PROJECT_android.injected.signing.store.file': profile.storeFile,
    'ORG_GRADLE_PROJECT_android.injected.signing.store.password': profile.storePassword,
    'ORG_GRADLE_PROJECT_android.injected.signing.key.alias': profile.alias,
    'ORG_GRADLE_PROJECT_android.injected.signing.key.password': profile.keyPassword
  };
}

const ENGLISH = ['-J-Duser.language=en', '-J-Duser.country=US'];
const STORE_PASS = 'MOBILEFLOW_KEYSTORE_PASSWORD', KEY_PASS = 'MOBILEFLOW_KEY_PASSWORD';
const ALIAS = /^[A-Za-z0-9._-]{1,64}$/;

function keytoolProblem(error: unknown): Error {
  if (!(error instanceof ProcessFailure)) return error instanceof Error ? error : new Error(String(error));
  if (error.timedOut) return new Error('keytool did not respond in time.');
  // keytool prints its errors to stdout, so read both streams.
  const text = `${error.output}\n${error.message}`;
  if (/password was incorrect|tampered with/i.test(text)) return new Error('The keystore password is incorrect.');
  const alias = /Alias <([^>]*)> does not exist/.exec(text);
  if (alias) return new Error(`The keystore has no key with the alias "${alias[1]}".`);
  if (/Cannot recover key|UnrecoverableKey/i.test(text)) return new Error('The key password is incorrect.');
  if (/Invalid keystore format|not a keystore|Unrecognized keystore/i.test(text)) return new Error('The file is not a Java keystore (.jks, .keystore or .p12).');
  return new Error(text.split(/\r?\n/).find(line => /keytool error/i.test(line))?.replace(/^.*keytool error:\s*(?:[\w.]+Exception:\s*)?/i, '') ?? 'keytool could not read the keystore.');
}

export interface KeystoreEntry { subject: string; sha256: string }
/** Opens the keystore with the given passwords (passed via environment variables) and returns the key's certificate. */
export async function inspectKeystore(keytool: string, storeFile: string, alias: string, storePassword: string, keyPassword: string, runner: ProcessExecutor): Promise<KeystoreEntry> {
  if (!isAbsolute(storeFile)) throw new Error('Choose the keystore by its full path.');
  if (!ALIAS.test(alias)) throw new Error('Key aliases may contain letters, digits, dots, hyphens and underscores (up to 64).');
  const env = { [STORE_PASS]: storePassword, [KEY_PASS]: keyPassword };
  let listing: string;
  try { listing = (await runner.run(keytool, [...ENGLISH, '-list', '-v', '-keystore', storeFile, '-alias', alias, '-storepass:env', STORE_PASS], { env, timeoutMs: 30_000 })).stdout.toString('utf8'); }
  catch (error) { throw keytoolProblem(error); }
  if (!/Entry type:\s*PrivateKeyEntry/i.test(listing)) throw new Error(`"${alias}" is a certificate only, not a signing key.`);
  // Signing a certificate request needs the private key, so this proves the key password too (JKS keystores).
  try { await runner.run(keytool, [...ENGLISH, '-certreq', '-keystore', storeFile, '-alias', alias, '-storepass:env', STORE_PASS, '-keypass:env', KEY_PASS], { env, timeoutMs: 30_000 }); }
  catch (error) { throw keytoolProblem(error); }
  const subject = /^Owner:\s*(.+)$/m.exec(listing)?.[1]?.trim(), sha256 = /^\s*SHA256:\s*([0-9A-F:]+)/im.exec(listing)?.[1];
  if (!subject || !sha256) throw new Error('keytool did not report the key certificate.');
  return { subject, sha256: sha256.toUpperCase() };
}

/** Distinguished-name parts are restricted so they cannot alter the -dname structure. */
const DN_PART = /^[\p{L}\p{N} .'&-]{1,64}$/u;
export interface NewUploadKey { storeFile: string; alias: string; password: string; name: string; organization?: string; country?: string }
/** Creates a new PKCS12 upload keystore. Never overwrites an existing file. */
export async function createUploadKeystore(keytool: string, key: NewUploadKey, runner: ProcessExecutor): Promise<KeystoreEntry> {
  if (!isAbsolute(key.storeFile)) throw new Error('Choose where to save the keystore.');
  if (await stat(key.storeFile).then(() => true, () => false)) throw new Error(`${key.storeFile} already exists. MobileFlow never overwrites a keystore; choose a new file name.`);
  if (!ALIAS.test(key.alias)) throw new Error('Key aliases may contain letters, digits, dots, hyphens and underscores (up to 64).');
  if (key.password.length < 8) throw new Error('Use a keystore password of at least 8 characters.');
  if (!DN_PART.test(key.name) || (key.organization && !DN_PART.test(key.organization))) throw new Error('Names may contain letters, digits, spaces and . \' & - (up to 64 characters).');
  if (key.country && !/^[A-Za-z]{2}$/.test(key.country)) throw new Error('Use a two-letter country code, such as KE or US.');
  const dname = [`CN=${key.name}`, key.organization ? `O=${key.organization}` : '', key.country ? `C=${key.country.toUpperCase()}` : ''].filter(Boolean).join(', ');
  try {
    await runner.run(keytool, [...ENGLISH, '-genkeypair', '-keystore', key.storeFile, '-storetype', 'PKCS12', '-alias', key.alias,
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', dname, '-storepass:env', STORE_PASS, '-keypass:env', STORE_PASS],
      { env: { [STORE_PASS]: key.password }, timeoutMs: 60_000 });
  } catch (error) { throw keytoolProblem(error); }
  return inspectKeystore(keytool, key.storeFile, key.alias, key.password, key.password, runner);
}
