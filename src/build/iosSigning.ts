import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ProcessExecutor } from '../utils/processRunner';
import type { ExportMethod } from './iosBuild';

export const SECURITY = '/usr/bin/security';
/** A code-signing identity in the keychain: a certificate with its private key. */
export interface SigningIdentity { sha1: string; name: string }
export type ProfileType = 'development' | 'ad-hoc' | 'app-store' | 'enterprise';
export interface InstalledProfile {
  file: string; name: string; uuid: string; teamId: string; type: ProfileType; expires: string;
  /** The bundle ID part of application-identifier; may be a wildcard such as com.example.* or *. */
  bundleId: string;
  /** SHA-1 fingerprints of the certificates the profile allows, uppercase hex. */
  certificates: string[];
}
/** Manual signing settings for one archive and export. */
export interface ManualSigning { identity: string; teamId: string; profileUuid: string; profileName: string; bundleId: string }

/** Parses `security find-identity -v -p codesigning`. Duplicates (same identity in two keychains) are kept once. */
export function parseIdentities(output: string): SigningIdentity[] {
  const seen = new Map<string, SigningIdentity>();
  for (const match of output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"\s*$/gm)) if (!seen.has(match[1])) seen.set(match[1], { sha1: match[1], name: match[2] });
  return [...seen.values()];
}

type PlistValue = string | number | boolean | Buffer | PlistValue[] | { [key: string]: PlistValue };
/** A small reader for the XML property lists that `security cms -D` prints for provisioning profiles. */
export function parsePlist(xml: string): PlistValue {
  const tokens = [...xml.replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '').matchAll(/<(\/?)(\w+)(?:\s[^>]*?)?(\/?)>|([^<]+)/g)];
  let index = 0;
  const text = () => { const token = tokens[index]; if (token && token[4] !== undefined) { index++; return token[4]; } return ''; };
  const close = (name: string) => { const token = tokens[index++]; if (!token || token[1] !== '/' || token[2] !== name) throw new Error(`Malformed property list near <${name}>.`); };
  const skipSpace = () => { while (tokens[index]?.[4] !== undefined && !tokens[index][4].trim()) index++; };
  const unescape = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  function value(): PlistValue {
    skipSpace();
    const token = tokens[index++]; if (!token || token[4] !== undefined) throw new Error('Malformed property list.');
    const [, , name, selfClosing] = token;
    if (selfClosing) { if (name === 'true') return true; if (name === 'false') return false; if (name === 'array') return []; if (name === 'dict') return {}; return ''; }
    if (name === 'plist') { const inner = value(); skipSpace(); close('plist'); return inner; }
    if (name === 'string' || name === 'date') { const result = unescape(text()); close(name); return result; }
    if (name === 'integer' || name === 'real') { const result = Number(text().trim()); close(name); return result; }
    if (name === 'data') { const result = Buffer.from(text().replace(/\s+/g, ''), 'base64'); close('data'); return result; }
    if (name === 'array') { const items: PlistValue[] = []; for (skipSpace(); tokens[index] && tokens[index][1] !== '/'; skipSpace()) items.push(value()); close('array'); return items; }
    if (name === 'dict') {
      const result: { [key: string]: PlistValue } = {};
      for (skipSpace(); tokens[index] && tokens[index][1] !== '/'; skipSpace()) {
        const key = tokens[index++]; if (!key || key[2] !== 'key') throw new Error('Malformed property list: expected <key>.');
        const keyName = unescape(text()); close('key'); result[keyName] = value();
      }
      close('dict'); return result;
    }
    throw new Error(`Unsupported property list element <${name}>.`);
  }
  return value();
}

/** Reads the fields MobileFlow needs from a decoded provisioning profile. Returns undefined for non-iOS or unreadable profiles. */
export function readProfile(file: string, xml: string): InstalledProfile | undefined {
  let plist: PlistValue;
  try { plist = parsePlist(xml); } catch { return; }
  if (!plist || typeof plist !== 'object' || Array.isArray(plist) || Buffer.isBuffer(plist)) return;
  const dict = plist as { [key: string]: PlistValue };
  const entitlements = (dict.Entitlements ?? {}) as { [key: string]: PlistValue };
  const appId = typeof entitlements['application-identifier'] === 'string' ? entitlements['application-identifier'] as string : '';
  const team = Array.isArray(dict.TeamIdentifier) && typeof dict.TeamIdentifier[0] === 'string' ? dict.TeamIdentifier[0] as string : '';
  const platforms = Array.isArray(dict.Platform) ? dict.Platform : [];
  if (!appId.startsWith(`${team}.`) || !team || typeof dict.UUID !== 'string' || typeof dict.Name !== 'string' || typeof dict.ExpirationDate !== 'string') return;
  if (platforms.length && !platforms.includes('iOS')) return;
  const type: ProfileType = dict.ProvisionsAllDevices === true ? 'enterprise' : entitlements['get-task-allow'] === true ? 'development' : Array.isArray(dict.ProvisionedDevices) ? 'ad-hoc' : 'app-store';
  const certificates = (Array.isArray(dict.DeveloperCertificates) ? dict.DeveloperCertificates : []).filter(Buffer.isBuffer).map(der => createHash('sha1').update(der as Buffer).digest('hex').toUpperCase());
  return { file, name: dict.Name, uuid: dict.UUID, teamId: team, type, expires: dict.ExpirationDate, bundleId: appId.slice(team.length + 1), certificates };
}

/** Where Xcode keeps downloaded profiles: the Xcode 16 folder first, then the older one. */
export const profileFolders = (home = homedir()) => [join(home, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'), join(home, 'Library', 'MobileDevice', 'Provisioning Profiles')];

/** Lists keychain signing identities and installed profiles. Read-only: nothing in the keychain or Xcode changes. */
export async function readLocalSigning(processes: ProcessExecutor, folders = profileFolders(), signal?: AbortSignal): Promise<{ identities: SigningIdentity[]; profiles: InstalledProfile[] }> {
  const identities = parseIdentities((await processes.run(SECURITY, ['find-identity', '-v', '-p', 'codesigning'], { timeoutMs: 30_000, signal })).stdout.toString('utf8'));
  const profiles = new Map<string, InstalledProfile>();
  for (const folder of folders) {
    const files = (await readdir(folder, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isFile() && entry.name.endsWith('.mobileprovision')).map(entry => join(folder, entry.name)).sort().slice(0, 300);
    for (const file of files) {
      let xml: string;
      try { xml = (await processes.run(SECURITY, ['cms', '-D', '-i', file], { timeoutMs: 15_000, signal })).stdout.toString('utf8'); } catch { continue; }
      const profile = readProfile(file, xml); if (profile && !profiles.has(profile.uuid)) profiles.set(profile.uuid, profile);
    }
  }
  return { identities, profiles: [...profiles.values()] };
}

const METHOD_TYPE: Record<ExportMethod, ProfileType> = { development: 'development', 'ad-hoc': 'ad-hoc', 'app-store': 'app-store' };
const covers = (pattern: string, bundleId: string) => pattern === '*' || (pattern.endsWith('.*') ? bundleId.startsWith(pattern.slice(0, -1)) : pattern === bundleId);
/**
 * Profiles that can sign this bundle ID for this export method right now: right type, not expired, covering
 * the bundle ID, and allowing at least one certificate whose identity is in the keychain. Exact IDs sort first.
 */
export function usableProfiles(profiles: InstalledProfile[], identities: SigningIdentity[], bundleId: string, method: ExportMethod, now = Date.now()): { profile: InstalledProfile; identities: SigningIdentity[] }[] {
  const local = new Map(identities.map(identity => [identity.sha1, identity]));
  return profiles
    .filter(profile => profile.type === METHOD_TYPE[method] && Date.parse(profile.expires) > now && covers(profile.bundleId, bundleId))
    .map(profile => ({ profile, identities: profile.certificates.map(sha1 => local.get(sha1)).filter((identity): identity is SigningIdentity => !!identity) }))
    .filter(entry => entry.identities.length)
    .sort((a, b) => Number(b.profile.bundleId === bundleId) - Number(a.profile.bundleId === bundleId) || a.profile.name.localeCompare(b.profile.name));
}
