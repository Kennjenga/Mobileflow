import { readFile } from 'node:fs/promises';
import { Fetch } from './googleAuth';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const UPLOAD = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications';

export type PlayTrack = 'internal' | 'alpha' | 'beta' | 'production';
export type ReleaseStatus = 'completed' | 'inProgress' | 'draft';
export interface ReleaseNote { language: string; text: string }
export interface PublishRequest {
  packageName: string; file: string; track: PlayTrack; status: ReleaseStatus;
  /** Staged rollout fraction (0 < f < 1); only with status "inProgress". */
  userFraction?: number;
  releaseNotes: ReleaseNote[];
  /** The versionCode MobileFlow expects inside the bundle; checked before and after upload. */
  expectedVersionCode?: number;
}
export interface PublishResult { versionCode: number; track: PlayTrack; status: ReleaseStatus; userFraction?: number }
export type PublishStep = 'Opening edit' | 'Checking tracks' | 'Uploading bundle' | 'Updating track' | 'Committing';

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2}|-[0-9]{3})?$/;

interface GoogleError { error?: { code?: number; message?: string; status?: string } }
/** Turns Google API errors into messages that say what to change. */
export function playError(status: number, body: GoogleError, context: { packageName: string; serviceAccount?: string }): Error {
  const message = body.error?.message ?? `HTTP ${status}`;
  if (status === 401) return new Error('Google rejected the access token. Set up Google Play access again with a valid service-account key.');
  if (status === 403 || body.error?.status === 'PERMISSION_DENIED') {
    return new Error(`The service account${context.serviceAccount ? ` ${context.serviceAccount}` : ''} cannot manage ${context.packageName}. In Play Console → Users and permissions, invite it with release permissions for this app, and enable the Google Play Android Developer API in its Google Cloud project. (${message})`);
  }
  if (status === 404 || /package not found|No application was found/i.test(message)) {
    return new Error(`Play Console has no app with the package name ${context.packageName}. Create the app in Play Console and upload its first release there by hand; the API can only update existing apps. (${message})`);
  }
  if (/version code.*already been used|versionCode.*already/i.test(message)) return new Error(`Google Play has already received this versionCode. Bump the version, rebuild and try again. (${message})`);
  if (/signed with the wrong key|wrong signing key|upload key/i.test(message)) return new Error(`The bundle is not signed with this app's registered upload key. Check MobileFlow's upload key fingerprint against Play Console → App integrity. (${message})`);
  if (/draft app/i.test(message)) return new Error(`This app has not been published yet, so Google Play only accepts draft releases. Choose "Draft" as the release status. (${message})`);
  return new Error(`Google Play: ${message}`);
}

/** Highest versionCode in any release on any track, or 0 when the app has none. */
export function highestVersionCode(tracks: { releases?: { versionCodes?: (string | number)[] }[] }[]): number {
  return Math.max(0, ...tracks.flatMap(track => track.releases ?? []).flatMap(release => release.versionCodes ?? []).map(Number).filter(Number.isSafeInteger));
}

export function validatePublishRequest(request: PublishRequest): void {
  if (!PACKAGE.test(request.packageName)) throw new Error(`"${request.packageName}" is not a valid Android package name.`);
  if (!/\.aab$/i.test(request.file)) throw new Error('Google Play publishing needs an Android App Bundle (.aab). Build it with Build AAB · Release.');
  if (!['internal', 'alpha', 'beta', 'production'].includes(request.track)) throw new Error('Choose the internal, closed (alpha), open (beta) or production track.');
  if (request.userFraction !== undefined) {
    if (request.status !== 'inProgress') throw new Error('A rollout percentage needs the "inProgress" release status.');
    if (!(request.userFraction > 0 && request.userFraction < 1)) throw new Error('The rollout fraction must be between 0 and 1.');
  } else if (request.status === 'inProgress') throw new Error('A staged rollout ("inProgress") needs a rollout percentage.');
  for (const note of request.releaseNotes) {
    if (!LANGUAGE.test(note.language)) throw new Error(`"${note.language}" is not a Play language code such as en-US.`);
    if (note.text.length > 500) throw new Error(`Release notes for ${note.language} exceed Google Play's 500-character limit.`);
  }
}

export interface PlayApiOptions { fetch?: Fetch; signal?: AbortSignal; serviceAccount?: string }
/** Requests scoped to one open Play edit. Paths are relative to the edit, such as "tracks/production". */
export interface PlayEdit {
  get<T>(path: string): Promise<T>;
  put<T>(path: string, body: unknown): Promise<T>;
  delete<T>(path: string): Promise<T>;
  upload<T>(path: string, bytes: Uint8Array, contentType?: string): Promise<T>;
}
/**
 * Runs `work` inside one Play edit. With `commit`, a successful run is committed; otherwise (read-only use)
 * the edit is deleted. Any failure deletes the edit, so nothing stays half-applied in Play Console.
 */
export async function withPlayEdit<T>(packageName: string, token: string, options: PlayApiOptions & { commit: boolean; onCommit?: () => void; onOpen?: () => void },
  work: (edit: PlayEdit) => Promise<T>): Promise<T> {
  const fetchImpl = options.fetch ?? fetch, app = encodeURIComponent(packageName);
  const call = async <R>(method: string, url: string, body?: unknown, contentType = 'application/json'): Promise<R> => {
    const response = await fetchImpl(url, { method, signal: options.signal, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': contentType } : {}) },
      body: body === undefined ? undefined : contentType === 'application/json' ? JSON.stringify(body) : body as Uint8Array });
    const text = await response.text();
    const parsed = text ? (() => { try { return JSON.parse(text); } catch { return {}; } })() : {};
    if (!response.ok) throw playError(response.status, parsed, { packageName, serviceAccount: options.serviceAccount });
    return parsed as R;
  };
  options.onOpen?.();
  const opened = await call<{ id?: string }>('POST', `${API}/${app}/edits`, {});
  if (!opened.id) throw new Error('Google Play did not open an edit.');
  const editUrl = `${API}/${app}/edits/${encodeURIComponent(opened.id)}`, uploadUrl = `${UPLOAD}/${app}/edits/${encodeURIComponent(opened.id)}`;
  const discard = () => fetchImpl(editUrl, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  let result: T;
  try {
    result = await work({
      get: path => call('GET', `${editUrl}/${path}`),
      put: (path, body) => call('PUT', `${editUrl}/${path}`, body),
      delete: path => call('DELETE', `${editUrl}/${path}`),
      upload: (path, bytes, contentType = 'application/octet-stream') => call('POST', `${uploadUrl}/${path}`, bytes, contentType)
    });
    if (options.commit) { options.onCommit?.(); await call('POST', `${editUrl}:commit`); }
  } catch (error) { await discard(); throw error; }
  if (!options.commit) await discard();
  return result;
}

/** Uploads an App Bundle and releases it to one track in a single Play edit. */
export async function publishBundle(request: PublishRequest, token: string, options: PlayApiOptions & { onStep?: (step: PublishStep) => void } = {}): Promise<PublishResult> {
  validatePublishRequest(request);
  return withPlayEdit(request.packageName, token, { ...options, commit: true, onOpen: () => options.onStep?.('Opening edit'), onCommit: () => options.onStep?.('Committing') }, async edit => {
    options.onStep?.('Checking tracks');
    const { tracks = [] } = await edit.get<{ tracks?: { releases?: { versionCodes?: string[] }[] }[] }>('tracks');
    const highest = highestVersionCode(tracks);
    if (request.expectedVersionCode !== undefined && request.expectedVersionCode <= highest) {
      throw new Error(`versionCode ${request.expectedVersionCode} is not higher than ${highest}, which Google Play already has. Bump the version, rebuild and try again.`);
    }
    options.onStep?.('Uploading bundle');
    const bundle = await edit.upload<{ versionCode?: number }>('bundles?uploadType=media', await readFile(request.file));
    if (!Number.isSafeInteger(bundle.versionCode)) throw new Error('Google Play did not report the uploaded bundle’s versionCode.');
    if (request.expectedVersionCode !== undefined && bundle.versionCode !== request.expectedVersionCode) {
      throw new Error(`The bundle contains versionCode ${bundle.versionCode}, but the project says ${request.expectedVersionCode}. Rebuild the AAB so it matches the project.`);
    }
    options.onStep?.('Updating track');
    const release = { versionCodes: [String(bundle.versionCode)], status: request.status, ...(request.userFraction !== undefined ? { userFraction: request.userFraction } : {}),
      ...(request.releaseNotes.length ? { releaseNotes: request.releaseNotes } : {}) };
    await edit.put(`tracks/${request.track}`, { track: request.track, releases: [release] });
    return { versionCode: bundle.versionCode!, track: request.track, status: request.status, ...(request.userFraction !== undefined ? { userFraction: request.userFraction } : {}) };
  });
}
