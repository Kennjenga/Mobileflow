import * as vscode from 'vscode';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { BuildProject } from '../build/projectBuild';
import { ArtifactSignature } from '../build/artifactSignature';
import { SecretStore } from '../build/signingProfile';
import { accessToken, Fetch, parseServiceAccount, ServiceAccount } from './googleAuth';
import { PlayTrack, publishBundle, PublishRequest, PublishResult, ReleaseNote, ReleaseStatus } from './playPublisher';
import { detectApplicationId, readRepositoryReleaseNotes } from './playProject';
import { percent, readStagedReleases, RolloutAction, updateRollout } from './playRollout';
import { describeListing, ListingSyncResult, readRepositoryListing, syncListing, validateListings } from './playListing';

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

async function ensurePlayAccount(secrets: SecretStore): Promise<ServiceAccount | undefined> {
  const account = await loadPlayAccount(secrets); if (account) return account;
  const choice = await vscode.window.showInformationMessage('Google Play access needs a service-account key with release access to your app.', { modal: true,
    detail: 'Create a service account in Google Cloud, enable the Google Play Android Developer API, then invite the account in Play Console → Users and permissions with release permissions. MobileFlow keeps the key in VS Code secret storage only.' }, 'Choose key file…', 'Open setup guide');
  if (choice === 'Open setup guide') { await vscode.env.openExternal(vscode.Uri.parse(SETUP_GUIDE)); return; }
  if (choice === 'Choose key file…') return choosePlayAccount(secrets);
}
async function askPackageName(project: BuildProject): Promise<string | undefined> {
  return vscode.window.showInputBox({ prompt: 'Package name of the app in Play Console', value: await detectApplicationId(project), ignoreFocusOut: true,
    validateInput: value => /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value) ? undefined : 'Use the app’s package name, such as com.example.app.' });
}

export interface RolloutContext { project: BuildProject; secrets: SecretStore; output: vscode.OutputChannel; fetch?: Fetch }
/** Lists staged rollouts on Google Play and increases, halts, resumes or completes one after confirmation. */
export async function manageRollout(context: RolloutContext): Promise<string | undefined> {
  const { output } = context;
  const account = await ensurePlayAccount(context.secrets); if (!account) return;
  const packageName = await askPackageName(context.project); if (!packageName) return;
  const api = (signal: AbortSignal) => ({ fetch: context.fetch, signal, serviceAccount: account.client_email });

  const staged = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading Google Play tracks…', cancellable: true }, async (_progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort());
    return readStagedReleases(packageName, await accessToken(account, context.fetch, abort.signal), api(abort.signal));
  });
  if (!staged.length) { void vscode.window.showInformationMessage(`${packageName} has no staged rollout in progress or halted on any track.`); return; }

  const target = staged.length === 1 ? staged[0] : (await vscode.window.showQuickPick(staged.map(release => ({
    label: `${release.track} · versionCode ${release.versionCodes.join(', ')}`, description: `${percent(release.userFraction)} · ${release.status === 'halted' ? 'halted' : 'rolling out'}`, value: release
  })), { placeHolder: 'Choose the staged rollout to change' }))?.value;
  if (!target) return;

  const current = target.userFraction ?? 0;
  const increases = [0.02, 0.05, 0.1, 0.2, 0.5].filter(fraction => fraction > current)
    .map(fraction => ({ label: `${target.status === 'halted' ? 'Resume at' : 'Increase to'} ${percent(fraction)}`, value: { kind: 'increase', fraction } as RolloutAction }));
  const actions: Option<RolloutAction>[] = target.status === 'inProgress'
    ? [...increases, { label: 'Halt rollout', detail: 'Stops offering this version to more users. Users who already updated keep it.', value: { kind: 'halt' } },
      { label: 'Complete rollout (100%)', detail: 'Offers this version to all users.', value: { kind: 'complete' } }]
    : [{ label: `Resume at ${percent(target.userFraction)}`, value: { kind: 'resume' } }, ...increases,
      { label: 'Complete rollout (100%)', detail: 'Offers this version to all users.', value: { kind: 'complete' } }];
  const action = (await vscode.window.showQuickPick(actions, { placeHolder: `${target.track} · versionCode ${target.versionCodes.join(', ')} is ${target.status === 'halted' ? 'halted' : 'rolling out'} at ${percent(target.userFraction)}` }))?.value;
  if (!action) return;

  const outcome = action.kind === 'halt' ? `halted at ${percent(target.userFraction)}` : action.kind === 'resume' ? `resumed at ${percent(target.userFraction)}`
    : action.kind === 'complete' ? 'completed (100% of users)' : `rolling out to ${percent(action.fraction)}`;
  const impact = action.kind === 'halt' ? 'No new users receive this version. Users who already updated keep it, and you can resume later.'
    : action.kind === 'complete' ? 'Every user on this track is offered this version. A completed rollout cannot be staged again.'
    : 'More users start receiving this version. Google Play does not allow lowering a rollout percentage.';
  if (await vscode.window.showWarningMessage(`Change the ${target.track} rollout of ${packageName}?`, { modal: true,
    detail: `Project: ${context.project.root}\nversionCode: ${target.versionCodes.join(', ')}\nNow: ${target.status === 'halted' ? 'halted' : 'rolling out'} at ${percent(target.userFraction)}\nAfter: ${outcome}\n\n${impact}\nService account: ${account.client_email}` }, 'Apply change') !== 'Apply change') return;

  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Updating the ${target.track} rollout…`, cancellable: true }, async (_progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort());
    await updateRollout(packageName, target, action, await accessToken(account, context.fetch, abort.signal), api(abort.signal));
  });
  const summary = `${packageName} ${target.track} versionCode ${target.versionCodes.join(', ')}: ${outcome}`;
  output.appendLine(`\n${new Date().toISOString()} — Google Play rollout\n${summary}`);
  void vscode.window.showInformationMessage(`Rollout ${outcome}.`);
  return summary;
}

/** Uploads store listing text and images from fastlane/metadata/android. Every network call happens after the confirmation. */
export async function syncPlayListing(context: RolloutContext): Promise<ListingSyncResult | undefined> {
  const { project, output } = context;
  const listings = await readRepositoryListing(project.root);
  if (!listings.length) throw new Error('No store listing was found. Add fastlane/metadata/android/<language>/title.txt, short_description.txt, full_description.txt or images/ (the fastlane supply layout).');
  await validateListings(listings);
  const account = await ensurePlayAccount(context.secrets); if (!account) return;
  const packageName = await askPackageName(project); if (!packageName) return;
  const summary = `Project: ${project.root}\nApp: ${packageName}\n${listings.map(describeListing).join('\n')}\nService account: ${account.client_email}`;
  if (await vscode.window.showWarningMessage(`Update the Google Play store listing of ${packageName}?`, { modal: true,
    detail: `${summary}\n\nText fields replace the current ones. Each image type listed replaces every image of that type on Google Play. Fields and image types not in the repository are left as they are. Google may review the listing before it goes live.` }, 'Update store listing') !== 'Update store listing') return;
  output.appendLine(`\n${new Date().toISOString()}: Google Play store listing\n${summary}`);
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Updating the Google Play store listing', cancellable: true }, async (progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort());
    const token = await accessToken(account, context.fetch, abort.signal);
    return syncListing(packageName, listings, token, { fetch: context.fetch, signal: abort.signal, serviceAccount: account.client_email, onStep: step => { progress.report({ message: step }); output.appendLine(`${step}...`); } });
  });
  output.appendLine(`Store listing updated for ${result.languages.join(', ')}: ${result.textUpdates} text update(s), ${result.imagesUploaded} image(s) uploaded.`);
  void vscode.window.showInformationMessage(`Google Play store listing updated for ${result.languages.length} language(s).`);
  return result;
}

/** The full publish flow. Every network call happens after the final confirmation. */
export async function publishToPlay(context: PublishContext): Promise<PublishResult | undefined> {
  const { project, secrets, output } = context;
  const account = await ensurePlayAccount(secrets); if (!account) return;

  if (!context.bundles.length) throw new Error('No release AAB was found for this project. Run Build AAB · Release (Google Play) first.');
  const file = context.bundles.length === 1 ? context.bundles[0]
    : (await vscode.window.showQuickPick(context.bundles.map(bundle => ({ label: basename(bundle), description: bundle, value: bundle })), { placeHolder: 'Choose the App Bundle to publish' }))?.value;
  if (!file) return;

  const signature = await context.verify(file);
  if (signature && signature.status !== 'release') throw new Error(`${basename(file)} is ${signature.status === 'debug' ? 'signed with the debug key' : signature.status === 'unsigned' ? 'unsigned' : 'not correctly signed'}. Google Play only accepts bundles signed with your upload key.`);
  if (signature && context.uploadKeySha256 && signature.sha256 !== context.uploadKeySha256) throw new Error(`${basename(file)} is not signed with this project's MobileFlow upload key (expected SHA-256 ${context.uploadKeySha256}). Rebuild the AAB.`);

  const packageName = await askPackageName(project); if (!packageName) return;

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
