import { createPrivateKey, createSign } from 'node:crypto';

/** The fields MobileFlow uses from a Google Cloud service-account JSON key. */
export interface ServiceAccount { client_email: string; private_key: string; token_uri: string; project_id?: string }
export type Fetch = typeof fetch;

export const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/**
 * Validates a service-account key file's contents. Only Google's token endpoint is accepted, so a
 * crafted key file cannot send a signed assertion to another server.
 */
export function parseServiceAccount(text: string): ServiceAccount {
  let value: Record<string, unknown>;
  try { value = JSON.parse(text); } catch { throw new Error('The file is not valid JSON. Choose the service-account key (.json) downloaded from Google Cloud.'); }
  if (value?.type !== 'service_account') throw new Error('This JSON is not a service-account key. In Google Cloud, create a key for a service account and download it as JSON.');
  const { client_email, private_key, token_uri, project_id } = value;
  if (typeof client_email !== 'string' || !/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(client_email)) throw new Error('The key has no valid service-account email.');
  if (typeof private_key !== 'string') throw new Error('The key has no private key.');
  try { createPrivateKey(private_key); } catch { throw new Error('The private key in this file cannot be read.'); }
  if (token_uri !== undefined && token_uri !== GOOGLE_TOKEN_URI) throw new Error('The key file points to an unexpected token server. Use a key downloaded from Google Cloud.');
  return { client_email, private_key, token_uri: GOOGLE_TOKEN_URI, ...(typeof project_id === 'string' ? { project_id } : {}) };
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');

/** A signed JWT assertion for the OAuth 2.0 service-account flow (RFC 7523). Valid for one hour. */
export function signedAssertion(account: ServiceAccount, scope: string, now = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: account.client_email, scope, aud: account.token_uri, iat: now, exp: now + 3600 }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(account.private_key);
  return `${header}.${claims}.${base64url(signature)}`;
}

/** Exchanges the signed assertion for a short-lived access token. The token is never logged or stored. */
export async function accessToken(account: ServiceAccount, fetchImpl: Fetch = fetch, signal?: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(account.token_uri, { method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedAssertion(account, ANDROID_PUBLISHER_SCOPE) }).toString() });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(`Could not reach Google to sign in: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await response.json().catch(() => ({})) as { access_token?: unknown; error?: unknown; error_description?: unknown };
  if (!response.ok || typeof body.access_token !== 'string') {
    const reason = typeof body.error_description === 'string' ? body.error_description : typeof body.error === 'string' ? body.error : `HTTP ${response.status}`;
    throw new Error(/invalid_grant/.test(String(body.error)) ? `Google rejected the service-account key (${reason}). The key may have been deleted or disabled; create a new key in Google Cloud.` : `Google sign-in failed: ${reason}`);
  }
  return body.access_token;
}
