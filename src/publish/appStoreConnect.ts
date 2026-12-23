import { createPrivateKey, createSign } from 'node:crypto';
import { Fetch } from './googleAuth';

/** A team App Store Connect API key. The private key lives only in VS Code SecretStorage. */
export interface AscKey { issuerId: string; keyId: string; privateKey: string }

const API = 'https://api.appstoreconnect.apple.com/v1';
const KEY_ID = /^[A-Z0-9]{10}$/;
const ISSUER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The key ID from Apple's download name, AuthKey_<KEY ID>.p8, used to pre-fill the prompt. */
export const keyIdFromFileName = (name: string) => /^AuthKey_([A-Z0-9]{10})\.p8$/.exec(name)?.[1];
export const validKeyId = (value: string) => KEY_ID.test(value.trim()) ? undefined : 'The key ID is 10 capital letters and digits, shown next to the key in App Store Connect.';
export const validIssuerId = (value: string) => ISSUER_ID.test(value.trim()) ? undefined : 'The issuer ID is a UUID shown above the key list in App Store Connect > Users and Access > Integrations.';

/** Checks the key before it is stored: an EC P-256 private key, as Apple's .p8 files are. */
export function parseAscKey(issuerId: string, keyId: string, pem: string): AscKey {
  const issuer = issuerId.trim(), id = keyId.trim();
  const problem = validIssuerId(issuer) ?? validKeyId(id); if (problem) throw new Error(problem);
  let key;
  try { key = createPrivateKey(pem); } catch { throw new Error('This file is not a readable private key. Choose the AuthKey_<key ID>.p8 file downloaded from App Store Connect.'); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('App Store Connect keys use the P-256 curve; this key does not.');
  return { issuerId: issuer, keyId: id, privateKey: pem.trim() + '\n' };
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');
/** A short-lived (20 minute) ES256 token for the App Store Connect API. Never logged or stored. */
export function ascToken(key: AscKey, now = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: key.keyId, typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: key.issuerId, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' }));
  const signature = createSign('SHA256').update(`${header}.${claims}`).sign({ key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${claims}.${base64url(signature)}`;
}

interface AppleErrors { errors?: { status?: string; code?: string; title?: string; detail?: string }[] }
/** Turns App Store Connect errors into messages that say what to change. */
export function ascError(status: number, body: AppleErrors): Error {
  const first = body.errors?.[0], detail = first?.detail ?? first?.title ?? `HTTP ${status}`;
  if (status === 401) return new Error(`App Store Connect rejected the API key. Check the issuer ID and key ID, and that the key has not been revoked. (${detail})`);
  if (status === 403) return new Error(`This API key's role cannot read signing data. Use a key with the Admin, App Manager or Developer role. (${detail})`);
  if (status === 429) return new Error('App Store Connect rate limit reached. Wait a minute and try again.');
  return new Error(`App Store Connect: ${detail}`);
}

interface Relation { data?: { id: string; type: string }[] | { id: string; type: string } }
interface Resource<A> { id: string; type: string; attributes?: A; relationships?: Record<string, Relation> }
interface Page<A> { data?: Resource<A>[]; links?: { next?: string } }

export interface Certificate { id: string; name: string; type: string; expires?: string; serial?: string }
export interface BundleId { id: string; identifier: string; name: string; platform?: string }
export interface Device { id: string; name: string; udid: string; status: string; deviceClass?: string }
export interface Profile { id: string; name: string; type: string; state: string; expires?: string; uuid?: string; bundleId?: string; certificates: string[]; devices: string[] }
export interface SigningData { certificates: Certificate[]; bundleIds: BundleId[]; devices: Device[]; profiles: Profile[]; truncated: string[] }

const MAX_PAGES = 10;
/** Reads every page of a list (up to 2000 items), and follows next links only on Apple's API host. */
async function list<A>(path: string, token: string, fetchImpl: Fetch, signal?: AbortSignal): Promise<{ items: Resource<A>[]; truncated: boolean }> {
  const items: Resource<A>[] = [];
  let url: string | undefined = `${API}/${path}`;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    if (!url.startsWith(`${API}/`)) throw new Error('App Store Connect returned an unexpected next-page link.');
    const response = await fetchImpl(url, { signal, headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json().catch(() => ({})) as Page<A> & AppleErrors;
    if (!response.ok) throw ascError(response.status, body);
    items.push(...(body.data ?? [])); url = body.links?.next;
  }
  return { items, truncated: !!url };
}
const ids = (relation?: Relation) => Array.isArray(relation?.data) ? relation!.data.map(item => item.id) : [];

/** Lists certificates, bundle IDs, devices and profiles. Read-only: only GET requests are sent. */
export async function readSigningData(key: AscKey, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<SigningData> {
  const fetchImpl = options.fetch ?? fetch, token = ascToken(key), truncated: string[] = [];
  const get = async <A>(name: string, path: string) => { const result = await list<A>(path, token, fetchImpl, options.signal); if (result.truncated) truncated.push(name); return result.items; };
  const certificates = await get<{ name?: string; displayName?: string; certificateType?: string; expirationDate?: string; serialNumber?: string }>('certificates', 'certificates?limit=200');
  const bundleIds = await get<{ identifier?: string; name?: string; platform?: string }>('bundle IDs', 'bundleIds?limit=200');
  const devices = await get<{ name?: string; udid?: string; status?: string; deviceClass?: string }>('devices', 'devices?limit=200');
  const profiles = await get<{ name?: string; profileType?: string; profileState?: string; expirationDate?: string; uuid?: string }>('profiles', 'profiles?limit=200&include=bundleId,certificates,devices&limit[certificates]=50&limit[devices]=50');
  return {
    certificates: certificates.map(item => ({ id: item.id, name: item.attributes?.displayName ?? item.attributes?.name ?? item.id, type: item.attributes?.certificateType ?? 'UNKNOWN',
      ...(item.attributes?.expirationDate ? { expires: item.attributes.expirationDate } : {}), ...(item.attributes?.serialNumber ? { serial: item.attributes.serialNumber } : {}) })),
    bundleIds: bundleIds.map(item => ({ id: item.id, identifier: item.attributes?.identifier ?? '', name: item.attributes?.name ?? '', ...(item.attributes?.platform ? { platform: item.attributes.platform } : {}) })),
    devices: devices.map(item => ({ id: item.id, name: item.attributes?.name ?? item.id, udid: item.attributes?.udid ?? '', status: item.attributes?.status ?? 'UNKNOWN', ...(item.attributes?.deviceClass ? { deviceClass: item.attributes.deviceClass } : {}) })),
    profiles: profiles.map(item => {
      const bundle = item.relationships?.bundleId?.data;
      return { id: item.id, name: item.attributes?.name ?? item.id, type: item.attributes?.profileType ?? 'UNKNOWN', state: item.attributes?.profileState ?? 'UNKNOWN',
        ...(item.attributes?.expirationDate ? { expires: item.attributes.expirationDate } : {}), ...(item.attributes?.uuid ? { uuid: item.attributes.uuid } : {}),
        ...(bundle && !Array.isArray(bundle) ? { bundleId: bundle.id } : {}), certificates: ids(item.relationships?.certificates), devices: ids(item.relationships?.devices) };
    }),
    truncated
  };
}

/** Whether a registered bundle identifier (possibly a wildcard such as com.example.*) covers an app's bundle ID. */
export function bundleMatches(registered: string, app: string): boolean {
  if (registered === '*') return true;
  return registered.endsWith('.*') ? app.startsWith(registered.slice(0, -1)) : registered === app;
}

export type Severity = 'error' | 'warning';
export interface SigningIssue { severity: Severity; message: string }
export interface SigningReport { lines: string[]; issues: SigningIssue[] }
const DAY = 86_400_000, SOON = 30;
const IOS_PROFILES: Record<string, string> = { IOS_APP_DEVELOPMENT: 'development', IOS_APP_ADHOC: 'ad hoc', IOS_APP_STORE: 'App Store' };

/**
 * Checks expiry, and whether the app's bundle ID has an active, unexpired iOS profile of each kind that
 * contains a valid certificate. Pure: the same data and date always give the same report.
 */
export function signingReport(data: SigningData, appBundleId: string | undefined, now = Date.now()): SigningReport {
  const issues: SigningIssue[] = [], lines: string[] = [];
  const days = (date?: string) => date ? Math.floor((Date.parse(date) - now) / DAY) : undefined;
  const when = (date?: string) => { const left = days(date); return left === undefined ? 'no expiry date' : left < 0 ? `expired ${date!.slice(0, 10)}` : `expires ${date!.slice(0, 10)} (${left} days)`; };
  const validCertificate = new Set(data.certificates.filter(cert => (days(cert.expires) ?? 1) >= 0).map(cert => cert.id));

  lines.push(`Certificates (${data.certificates.length}):`);
  for (const cert of data.certificates) {
    lines.push(`  ${cert.type} "${cert.name}": ${when(cert.expires)}`);
    const left = days(cert.expires);
    if (left !== undefined && left < 0) issues.push({ severity: 'warning', message: `Certificate "${cert.name}" (${cert.type}) has expired.` });
    else if (left !== undefined && left < SOON) issues.push({ severity: 'warning', message: `Certificate "${cert.name}" (${cert.type}) expires in ${left} days.` });
  }
  const bundles = new Map(data.bundleIds.map(bundle => [bundle.id, bundle]));
  lines.push(`Bundle IDs (${data.bundleIds.length}): ${data.bundleIds.map(bundle => bundle.identifier).join(', ') || 'none'}`);
  const enabled = data.devices.filter(device => device.status === 'ENABLED').length;
  lines.push(`Devices: ${enabled} enabled, ${data.devices.length - enabled} disabled`);

  lines.push(`Profiles (${data.profiles.length}):`);
  for (const profile of data.profiles) {
    const bundle = profile.bundleId ? bundles.get(profile.bundleId)?.identifier : undefined;
    lines.push(`  ${profile.type} "${profile.name}" for ${bundle ?? 'unknown bundle ID'}: ${profile.state}, ${when(profile.expires)}, ${profile.certificates.length} certificate(s), ${profile.devices.length} device(s)`);
    const left = days(profile.expires);
    if (profile.state !== 'ACTIVE') issues.push({ severity: 'warning', message: `Profile "${profile.name}" is ${profile.state}. Regenerate it in the Apple Developer portal or let Xcode manage signing.` });
    else if (left !== undefined && left < 0) issues.push({ severity: 'warning', message: `Profile "${profile.name}" has expired.` });
    else if (left !== undefined && left < SOON) issues.push({ severity: 'warning', message: `Profile "${profile.name}" expires in ${left} days.` });
    if (profile.state === 'ACTIVE' && profile.certificates.length && !profile.certificates.some(id => validCertificate.has(id))) {
      issues.push({ severity: 'error', message: `Profile "${profile.name}" only contains expired or revoked certificates, so builds signed with it will fail.` });
    }
  }

  if (appBundleId) {
    lines.push(`App bundle ID: ${appBundleId}`);
    if (!data.bundleIds.some(bundle => bundleMatches(bundle.identifier, appBundleId))) issues.push({ severity: 'error', message: `${appBundleId} is not registered. Register it in Certificates, Identifiers & Profiles, or let Xcode do it with automatic signing.` });
    for (const [type, label] of Object.entries(IOS_PROFILES)) {
      const usable = data.profiles.filter(profile => profile.type === type && profile.state === 'ACTIVE' && (days(profile.expires) ?? 1) >= 0
        && !!profile.bundleId && bundleMatches(bundles.get(profile.bundleId)?.identifier ?? '', appBundleId) && profile.certificates.some(id => validCertificate.has(id)));
      lines.push(`  ${label}: ${usable.length ? usable.map(profile => `"${profile.name}"`).join(', ') : 'no usable profile'}`);
      if (!usable.length) issues.push({ severity: 'warning', message: `No active ${label} profile with a valid certificate covers ${appBundleId}. Exports with the ${label} method need one, unless Xcode manages signing.` });
    }
  }
  for (const name of data.truncated) issues.push({ severity: 'warning', message: `Only the first 2000 ${name} were read.` });
  return { lines, issues };
}

/** Apple device UDIDs: 40 hex characters (older devices) or 8-16 hex with a hyphen (iPhone XS and later). */
export const validUdid = (value: string) => /^[0-9a-f]{40}$/i.test(value.trim()) || /^[0-9a-f]{8}-[0-9a-f]{16}$/i.test(value.trim()) ? undefined : 'Use the device UDID, such as ABCDEF01-0123456789ABCDEF.';
export const validDeviceName = (value: string) => value.trim() && value.trim().length <= 50 ? undefined : 'Use a name of 1 to 50 characters.';

async function send<T>(method: 'GET' | 'POST' | 'PATCH', path: string, key: AscKey, options: { fetch?: Fetch; signal?: AbortSignal }, body?: unknown): Promise<T> {
  const response = await (options.fetch ?? fetch)(`${API}/${path}`, { method, signal: options.signal,
    headers: { Authorization: `Bearer ${ascToken(key)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const parsed = await response.json().catch(() => ({})) as T & AppleErrors;
  if (!response.ok) {
    if (response.status === 409) throw new Error(`App Store Connect refused the device: ${parsed.errors?.[0]?.detail ?? 'conflict'}. Check that the UDID is correct and that the yearly device limit has not been reached.`);
    throw ascError(response.status, parsed);
  }
  return parsed;
}
const toDevice = (item: Resource<{ name?: string; udid?: string; status?: string; deviceClass?: string }>): Device =>
  ({ id: item.id, name: item.attributes?.name ?? item.id, udid: item.attributes?.udid ?? '', status: item.attributes?.status ?? 'UNKNOWN', ...(item.attributes?.deviceClass ? { deviceClass: item.attributes.deviceClass } : {}) });

/** The registered device with this UDID, if any. Read-only. */
export async function findDevice(key: AscKey, udid: string, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<Device | undefined> {
  const body = await send<Page<{ name?: string; udid?: string; status?: string }>>('GET', `devices?filter[udid]=${encodeURIComponent(udid.trim())}&limit=10`, key, options);
  const match = (body.data ?? []).find(item => item.attributes?.udid?.toLowerCase() === udid.trim().toLowerCase());
  return match && toDevice(match);
}
/** Registers an iOS device. Each registration uses one of the account's yearly device slots. */
export async function registerDevice(key: AscKey, device: { name: string; udid: string }, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<Device> {
  const body = await send<{ data: Resource<{ name?: string; udid?: string; status?: string }> }>('POST', 'devices', key, options,
    { data: { type: 'devices', attributes: { name: device.name.trim(), platform: 'IOS', udid: device.udid.trim() } } });
  return toDevice(body.data);
}
/** Re-enables a disabled device. */
export async function enableDevice(key: AscKey, id: string, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<Device> {
  const body = await send<{ data: Resource<{ name?: string; udid?: string; status?: string }> }>('PATCH', `devices/${encodeURIComponent(id)}`, key, options,
    { data: { type: 'devices', id, attributes: { status: 'ENABLED' } } });
  return toDevice(body.data);
}

/**
 * The highest whole-number build (CFBundleVersion) uploaded for the app with this bundle ID, from its 200 most
 * recent builds. `app` is false when App Store Connect has no app with that bundle ID. Read-only.
 */
export async function highestUploadedBuild(key: AscKey, bundleId: string, options: { fetch?: Fetch; signal?: AbortSignal } = {}): Promise<{ app: boolean; build?: number }> {
  const apps = await send<Page<{ bundleId?: string }>>('GET', `apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=10`, key, options);
  const app = (apps.data ?? []).find(item => item.attributes?.bundleId === bundleId);
  if (!app) return { app: false };
  const builds = await send<Page<{ version?: string }>>('GET', `builds?filter[app]=${encodeURIComponent(app.id)}&sort=-uploadedDate&limit=200`, key, options);
  const numbers = (builds.data ?? []).map(item => item.attributes?.version ?? '').filter(version => /^\d{1,9}$/.test(version)).map(Number);
  return numbers.length ? { app: true, build: Math.max(...numbers) } : { app: true };
}
