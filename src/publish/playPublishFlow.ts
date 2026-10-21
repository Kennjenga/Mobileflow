import * as vscode from 'vscode';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { BuildProject } from '../build/projectBuild';
import { ArtifactSignature } from '../build/artifactSignature';
import { SecretStore } from '../build/signingProfile';
import { accessToken, Fetch, parseServiceAccount, ServiceAccount } from './googleAuth';
import { PlayTrack, publishBundle, PublishRequest, PublishResult, ReleaseNote, ReleaseStatus } from './playPublisher';
import { detectApplicationId, readRepositoryReleaseNotes } from './playProject';

const ACCOUNT_KEY = 'mobileflow.play.serviceAccount.v1';
const SETUP_GUIDE = 'https://developers.google.com/android-publisher/getting_started';

export async function loadPlayAccount(secrets: SecretStore): Promise<ServiceAccount | undefined> {
  const raw = await secrets.get(ACCOUNT_KEY); if (!raw) return;
  try { return parseServiceAccount(raw); } catch { return; }
}
/** Imports a service-account key into SecretStorage. The private key is never written anywhere else. */
export async function choosePlayAccount(secrets: SecretStore): Promise<ServiceAccount | undefined> {
  const file = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectMany: false, title: 'Choose the Google Play service-account key (JSON)', openLabel: 'Use this key', filters: { 'Service-account key': ['json'] } }))?.[0];
  if (!file) return; if (file.scheme !== 'file') throw new Error('Choose a local JSON key file.');
  if ((await stat(file.fsPath)).size > 65_536) throw new Error('That file is too large to be a service-account key.');
  const text = await readFile(file.fsPath, 'utf8'), account = parseServiceAccount(text);
  await secrets.store(ACCOUNT_KEY, text);
  return account;
}
/** Shows, replaces or removes the saved Google Play access. */
export async function managePlayAccess(secrets: SecretStore, output: vscode.OutputChannel): Promise<void> {
  const current = await loadPlayAccount(secrets);
  type Choice = vscode.QuickPickItem & { choice: 'choose' | 'remove' | 'guide' };
  const picked = await vscode.window.showQuickPick<Choice>([
    { choice: 'choose', label: current ? 'Use a different service-account key…' : 'Choose a service-account key…', detail: 'A JSON key for a Google Cloud service account that has release access in Play Console.' },
    ...(current ? [{ choice: 'remove' as const, label: 'Remove Google Play access', detail: `Deletes the saved key for ${current.client_email} from VS Code.` }] : []),
    { choice: 'guide', label: 'How to create a service account', detail: SETUP_GUIDE }
  ], { placeHolder: current ? `Google Play access: ${current.client_email}` : 'Google Play access is not set up' });
  if (picked?.choice === 'guide') { await vscode.env.openExternal(vscode.Uri.parse(SETUP_GUIDE)); return; }
  if (picked?.choice === 'remove') { await secrets.delete(ACCOUNT_KEY); output.appendLine('Google Play access removed from VS Code.'); return; }
  if (picked?.choice === 'choose') {
    const account = await choosePlayAccount(secrets);
    if (account) { output.appendLine(`Google Play access set up for ${account.client_email}. The key is stored only in VS Code secret storage.`); void vscode.window.showInformationMessage(`Google Play access set up for ${account.client_email}.`); }
  }
}

export interface PublishContext {
  project: BuildProject;
  /** Release AAB files found for the project, newest build first. */
  bundles: string[];
  versionCode?: number;
  /** SHA-256 of the MobileFlow upload key, when one is set up. */
  uploadKeySha256?: string;
  secrets: SecretStore;
  output: vscode.OutputChannel;
  verify: (file: string) => Promise<ArtifactSignature | undefined>;
  fetch?: Fetch;
}
type Option<T> = vscode.QuickPickItem & { value: T };

/** The full publish flow. Every network call happens after the final confirmation. */
export async function publishToPlay(context: PublishContext): Promise<PublishResult | undefined> {
  const { project, secrets, output } = context;
  let account = await loadPlayAccount(secrets);
  if (!account) {
    const choice = await vscode.window.showInformationMessage('Google Play publishing needs a service-account key with release access to your app.', { modal: true,
      detail: 'Create a service account in Google Cloud, enable the Google Play Android Developer API, then invite the account in Play Console → Users and permissions with release permissions. MobileFlow keeps the key in VS Code secret storage only.' }, 'Choose key file…', 'Open setup guide');
    if (choice === 'Open setup guide') { await vscode.env.openExternal(vscode.Uri.parse(SETUP_GUIDE)); return; }
    if (choice !== 'Choose key file…') return;
    account = await choosePlayAccount(secrets); if (!account) return;
  }

  if (!context.bundles.length) throw new Error('No release AAB was found for this project. Run Build AAB · Release (Google Play) first.');
  const file = context.bundles.length === 1 ? context.bundles[0]
    : (await vscode.window.showQuickPick(context.bundles.map(bundle => ({ label: basename(bundle), description: bundle, value: bundle })), { placeHolder: 'Choose the App Bundle to publish' }))?.value;
  if (!file) return;

  const signature = await context.verify(file);
  if (signature && signature.status !== 'release') throw new Error(`${basename(file)} is ${signature.status === 'debug' ? 'signed with the debug key' : signature.status === 'unsigned' ? 'unsigned' : 'not correctly signed'}. Google Play only accepts bundles signed with your upload key.`);
  if (signature && context.uploadKeySha256 && signature.sha256 !== context.uploadKeySha256) throw new Error(`${basename(file)} is not signed with this project's MobileFlow upload key (expected SHA-256 ${context.uploadKeySha256}). Rebuild the AAB.`);

  const detected = await detectApplicationId(project);
  const packageName = await vscode.window.showInputBox({ prompt: 'Package name of the app in Play Console', value: detected, ignoreFocusOut: true,
    validateInput: value => /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value) ? undefined : 'Use the app’s package name, such as com.example.app.' });
  if (!packageName) return;

  const track = (await vscode.window.showQuickPick<Option<PlayTrack>>([
    { label: 'Internal testing', description: 'internal', detail: 'Up to 100 testers, available within minutes. Recommended first.', value: 'internal' },
    { label: 'Closed testing', description: 'alpha', detail: 'Testers you invite by email or group.', value: 'alpha' },
    { label: 'Open testing', description: 'beta', detail: 'Anyone can join from the Play Store listing.', value: 'beta' },
    { label: 'Production', description: 'production', detail: 'Everyone on Google Play. Requires a second confirmation.', value: 'production' }
  ], { placeHolder: 'Choose the Google Play track' }))?.value;
  if (!track) return;

  const statuses: Option<{ status: ReleaseStatus; fraction?: number }>[] = track === 'production'
    ? [{ label: 'Full rollout (100%)', value: { status: 'completed' } },
      ...[50, 20, 10, 5, 1].map(percent => ({ label: `Staged rollout: ${percent}% of users`, value: { status: 'inProgress' as const, fraction: percent / 100 } })),
      { label: 'Draft', detail: 'Uploads the release without rolling it out. Required for apps that are not published yet.', value: { status: 'draft' } }]
    : [{ label: 'Release to testers now', value: { status: 'completed' } },
      { label: 'Draft', detail: 'Uploads the release without making it available. Required for apps that are not published yet.', value: { status: 'draft' } }];
  const status = (await vscode.window.showQuickPick(statuses, { placeHolder: 'Release status' }))?.value;
  if (!status) return;

  let releaseNotes: ReleaseNote[] = await readRepositoryReleaseNotes(project.root, context.versionCode);
  if (!releaseNotes.length) {
    const text = await vscode.window.showInputBox({ prompt: 'Release notes in English (en-US), optional', placeHolder: 'What’s new in this version', ignoreFocusOut: true,
      validateInput: value => value.length > 500 ? 'Google Play allows up to 500 characters.' : undefined });
    if (text === undefined) return;
    releaseNotes = text.trim() ? [{ language: 'en-US', text: text.trim() }] : [];
  }

  const request: PublishRequest = { packageName, file, track, status: status.status, ...(status.fraction !== undefined ? { userFraction: status.fraction } : {}), releaseNotes,
    ...(context.versionCode !== undefined ? { expectedVersionCode: context.versionCode } : {}) };
  const rollout = status.status === 'draft' ? 'draft (not rolled out)' : status.fraction !== undefined ? `staged rollout to ${status.fraction * 100}% of users` : track === 'production' ? 'full rollout to all users' : 'available to testers';
  const summary = `App: ${packageName}\nTrack: ${track}\nRelease: ${rollout}\nversionCode: ${context.versionCode ?? 'read from the bundle'}\nBundle: ${file}\n`
    + `Signature: ${signature?.sha256 ? `SHA-256 ${signature.sha256}` : 'not checked locally (Java or Build-Tools missing); Google Play verifies it'}\n`
    + `Release notes: ${releaseNotes.length ? releaseNotes.map(note => note.language).join(', ') : 'none'}\nService account: ${account.client_email}`;
  if (await vscode.window.showWarningMessage(`Publish ${basename(file)} to Google Play?`, { modal: true, detail: `${summary}\n\nThis uploads the bundle to Google and changes the ${track} track. It cannot be undone from MobileFlow.` }, 'Publish to Google Play') !== 'Publish to Google Play') return;
  if (track === 'production' && status.status !== 'draft'
    && await vscode.window.showWarningMessage(`Release ${packageName} to production users?`, { modal: true, detail: `${rollout}.\nUsers will start receiving this version. You can halt a staged rollout in Play Console.` }, 'Release to production') !== 'Release to production') return;

  output.appendLine(`\n${new Date().toISOString()} — Google Play publish\n${summary}`);
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Publishing to Google Play (${track})`, cancellable: true }, async (progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort());
    const token = await accessToken(account!, context.fetch, abort.signal);
    return publishBundle(request, token, { fetch: context.fetch, signal: abort.signal, serviceAccount: account!.client_email, onStep: step => { progress.report({ message: step }); output.appendLine(`${step}…`); } });
  });
  output.appendLine(`Published versionCode ${result.versionCode} to ${result.track} (${rollout}).`);
  void vscode.window.showInformationMessage(`Published versionCode ${result.versionCode} to Google Play ${result.track}.`, 'Open Play Console')
    .then(open => { if (open) void vscode.env.openExternal(vscode.Uri.parse('https://play.google.com/console')); });
  return result;
}
