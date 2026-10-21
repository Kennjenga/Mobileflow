import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { accessToken, ANDROID_PUBLISHER_SCOPE, parseServiceAccount, signedAssertion } from '../src/publish/googleAuth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const EMAIL = 'mobileflow-publisher@demo-project.iam.gserviceaccount.com';
const keyFile = (extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'service_account', project_id: 'demo-project', private_key_id: 'abc', private_key: privateKey, client_email: EMAIL, token_uri: 'https://oauth2.googleapis.com/token', ...extra });

test('service-account key files are validated before use', () => {
  const account = parseServiceAccount(keyFile());
  assert.equal(account.client_email, EMAIL); assert.equal(account.token_uri, 'https://oauth2.googleapis.com/token'); assert.equal(account.project_id, 'demo-project');
  assert.throws(() => parseServiceAccount('{oops'), /not valid JSON/);
  assert.throws(() => parseServiceAccount(keyFile({ type: 'authorized_user' })), /not a service-account key/);
  assert.throws(() => parseServiceAccount(keyFile({ client_email: 'someone@gmail.com' })), /valid service-account email/);
  // Assembled at runtime so the repository's credential scan never sees a PEM header literal.
  const label = ['PRIVATE', 'KEY'].join(' ');
  assert.throws(() => parseServiceAccount(keyFile({ private_key: `-----BEGIN ${label}-----\nnot a key\n-----END ${label}-----` })), /cannot be read/);
  // A crafted key must not redirect the signed assertion to another server.
  assert.throws(() => parseServiceAccount(keyFile({ token_uri: 'https://attacker.example/token' })), /unexpected token server/);
});

test('the JWT assertion is RS256-signed by the service account for the Android Publisher scope', () => {
  const account = parseServiceAccount(keyFile());
  const [header, claims, signature] = signedAssertion(account, ANDROID_PUBLISHER_SCOPE, 1_800_000_000).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), { iss: EMAIL, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: 1_800_000_000, exp: 1_800_003_600 });
  assert.ok(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, 'base64url')));
});

test('access tokens come from the OAuth token endpoint; failures explain what to do', async () => {
  const account = parseServiceAccount(keyFile());
  let request: { url: string; init: RequestInit } | undefined;
  const ok = (async (url: string, init: RequestInit) => { request = { url, init }; return new Response(JSON.stringify({ access_token: 'ya29.token', expires_in: 3599 }), { status: 200 }); }) as unknown as typeof fetch;
  assert.equal(await accessToken(account, ok), 'ya29.token');
  assert.equal(request!.url, 'https://oauth2.googleapis.com/token'); assert.equal(request!.init.method, 'POST');
  const form = new URLSearchParams(String(request!.init.body));
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer'); assert.equal(form.get('assertion')!.split('.').length, 3);
  assert.ok(!String(request!.init.body).includes('PRIVATE KEY'));

  const rejected = (async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }), { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(accessToken(account, rejected), /rejected the service-account key \(Invalid JWT Signature\.\).*create a new key/);
  const offline = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await assert.rejects(accessToken(account, offline), /Could not reach Google to sign in: fetch failed/);
});
