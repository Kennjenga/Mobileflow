import * as vscode from 'vscode';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { SecretStore } from '../build/signingProfile';
import { Fetch } from './googleAuth';
import { AscKey, Device, enableDevice, findDevice, keyIdFromFileName, parseAscKey, readSigningData, registerDevice, signingReport, SigningReport, validDeviceName, validIssuerId, validKeyId, validUdid } from './appStoreConnect';

const KEY = 'mobileflow.appStoreConnect.key.v1';
const GUIDE = 'https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api';

export async function loadAscKey(secrets: SecretStore): Promise<AscKey | undefined> {
  const raw = await secrets.get(KEY); if (!raw) return;
  try { const value = JSON.parse(raw); return parseAscKey(value.issuerId, value.keyId, value.privateKey); } catch { return; }
}
/** Imports an App Store Connect API key into SecretStorage. The .p8 contents are never written anywhere else. */
export async function chooseAscKey(secrets: SecretStore): Promise<AscKey | undefined> {
  const file = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectMany: false, title: 'Choose the App Store Connect API key (AuthKey_<key ID>.p8)', openLabel: 'Use this key', filters: { 'App Store Connect API key': ['p8'] } }))?.[0];
  if (!file) return; if (file.scheme !== 'file') throw new Error('Choose a local .p8 key file.');
  if ((await stat(file.fsPath)).size > 4096) throw new Error('That file is too large to be an App Store Connect API key.');
  const keyId = await vscode.window.showInputBox({ prompt: 'Key ID of this API key', value: keyIdFromFileName(basename(file.fsPath)), ignoreFocusOut: true, validateInput: validKeyId });
  if (keyId === undefined) return;
  const issuerId = await vscode.window.showInputBox({ prompt: 'Issuer ID (App Store Connect > Users and Access > Integrations)', ignoreFocusOut: true, validateInput: validIssuerId });
  if (issuerId === undefined) return;
  const key = parseAscKey(issuerId, keyId, await readFile(file.fsPath, 'utf8'));
  await secrets.store(KEY, JSON.stringify(key));
  return key;
}
/** Shows, replaces or removes the saved App Store Connect access. */
export async function manageAppStoreAccess(secrets: SecretStore, output: vscode.OutputChannel): Promise<void> {
  const current = await loadAscKey(secrets);
  type Choice = vscode.QuickPickItem & { choice: 'choose' | 'remove' | 'guide' };
  const picked = await vscode.window.showQuickPick<Choice>([
    { choice: 'choose', label: current ? 'Use a different API key\u2026' : 'Choose an API key\u2026', detail: 'A team API key (.p8) from App Store Connect > Users and Access > Integrations. Never your Apple ID password.' },
    ...(current ? [{ choice: 'remove' as const, label: 'Remove App Store Connect access', detail: `Deletes the saved key ${current.keyId} from VS Code.` }] : []),
    { choice: 'guide', label: 'How to create an API key', detail: GUIDE }
  ], { placeHolder: current ? `App Store Connect access: key ${current.keyId}` : 'App Store Connect access is not set up' });
  if (picked?.choice === 'guide') { await vscode.env.openExternal(vscode.Uri.parse(GUIDE)); return; }
  if (picked?.choice === 'remove') { await secrets.delete(KEY); output.appendLine('App Store Connect access removed from VS Code.'); return; }
  if (picked?.choice === 'choose') {
    const key = await chooseAscKey(secrets);
    if (key) { output.appendLine(`App Store Connect access set up with key ${key.keyId}. The key is stored only in VS Code secret storage.`); void vscode.window.showInformationMessage(`App Store Connect access set up with key ${key.keyId}.`); }
  }
}
async function ensureAscKey(secrets: SecretStore): Promise<AscKey | undefined> {
  const key = await loadAscKey(secrets); if (key) return key;
  const choice = await vscode.window.showInformationMessage('App Store Connect access needs a team API key.', { modal: true,
    detail: 'In App Store Connect > Users and Access > Integrations, create a team key with the Developer role or higher and download its .p8 file (Apple allows one download). An Apple Developer Program membership is required. MobileFlow keeps the key in VS Code secret storage only.' }, 'Choose key file\u2026', 'Open guide');
  if (choice === 'Open guide') { await vscode.env.openExternal(vscode.Uri.parse(GUIDE)); return; }
  if (choice === 'Choose key file\u2026') return chooseAscKey(secrets);
}

export interface SigningCheckContext { root: string; bundleIds: string[]; secrets: SecretStore; output: vscode.OutputChannel; fetch?: Fetch }
/** Reads certificates, profiles, bundle IDs and devices from App Store Connect and reports problems. Read-only. */
export async function checkIosSigning(context: SigningCheckContext): Promise<SigningReport | undefined> {
  const key = await ensureAscKey(context.secrets); if (!key) return;
  const bundleId = context.bundleIds.length > 1
    ? (await vscode.window.showQuickPick(context.bundleIds.map(label => ({ label })), { placeHolder: 'Choose the bundle ID to check' }))?.label
    : await vscode.window.showInputBox({ prompt: 'Bundle ID of the app to check (leave empty to check the account only)', value: context.bundleIds[0] ?? '', ignoreFocusOut: true,
      validateInput: value => !value || /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(value) ? undefined : 'Use a bundle ID such as com.example.app.' });
  if (bundleId === undefined) return;
  const data = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading signing data from App Store Connect\u2026', cancellable: true }, async (_progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort());
    return readSigningData(key, { fetch: context.fetch, signal: abort.signal });
  });
  const report = signingReport(data, bundleId || undefined);
  const errors = report.issues.filter(issue => issue.severity === 'error').length;
  context.output.appendLine(`\n${new Date().toISOString()}: iOS signing check (key ${key.keyId})\nProject: ${context.root}\n${report.lines.join('\n')}`
    + `\n${report.issues.length ? report.issues.map(issue => `${issue.severity === 'error' ? 'Problem' : 'Warning'}: ${issue.message}`).join('\n') : 'No problems found.'}`);
  const summary = report.issues.length ? `iOS signing: ${errors} problem(s), ${report.issues.length - errors} warning(s).` : 'iOS signing: no problems found.';
  void vscode.window.showInformationMessage(summary, 'Show details').then(choice => { if (choice) context.output.show(true); });
  return report;
}

export interface RegisterDeviceContext { connected: { name: string; udid: string }[]; secrets: SecretStore; output: vscode.OutputChannel; fetch?: Fetch }
/**
 * Registers a connected (or typed) iPhone in the Apple Developer account for development and ad hoc profiles.
 * The account is read first; registering or re-enabling needs an explicit confirmation.
 */
export async function registerIosDevice(context: RegisterDeviceContext): Promise<Device | undefined> {
  const key = await ensureAscKey(context.secrets); if (!key) return;
  type Choice = vscode.QuickPickItem & { device?: { name: string; udid: string } };
  const choice = await vscode.window.showQuickPick<Choice>([
    ...context.connected.map(device => ({ label: device.name, description: device.udid, detail: 'Connected to this computer', device })),
    { label: 'Enter a UDID\u2026', detail: 'For a device that is not connected. Find it in Finder or Xcode > Devices and Simulators.' }
  ], { placeHolder: 'Choose the iPhone or iPad to register in your Apple Developer account' });
  if (!choice) return;
  const udid = choice.device?.udid ?? await vscode.window.showInputBox({ prompt: 'Device UDID', ignoreFocusOut: true, validateInput: validUdid });
  if (!udid) return; if (validUdid(udid)) throw new Error(validUdid(udid));
  const api = (signal: AbortSignal) => ({ fetch: context.fetch, signal });
  const existing = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking App Store Connect devices\u2026', cancellable: true }, async (_progress, cancellation) => {
    const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort()); return findDevice(key, udid, api(abort.signal));
  });
  if (existing?.status === 'ENABLED') {
    context.output.appendLine(`Device ${udid} is already registered as "${existing.name}" and enabled.`);
    void vscode.window.showInformationMessage(`"${existing.name}" is already registered and enabled. Profiles that should include it may still need to be regenerated.`);
    return existing;
  }
  const name = existing?.name ?? await vscode.window.showInputBox({ prompt: 'Name for this device in your Apple Developer account', value: choice.device?.name ?? '', ignoreFocusOut: true, validateInput: validDeviceName });
  if (!name) return;
  const action = existing ? 'Enable device' : 'Register device';
  const detail = `UDID: ${udid.trim()}\nName: ${name.trim()}\nApp Store Connect key: ${key.keyId}\n\n`
    + (existing ? `This device is registered but ${existing.status.toLowerCase()}. Enabling it lets new or regenerated development and ad hoc profiles include it.`
      : 'Registering adds this device to your Apple Developer account so development and ad hoc profiles can include it. Apple allows 100 devices of each type per membership year; removing or disabling a device does not free its slot until the membership renews.')
    + ' Existing profiles do not change: regenerate them, or let Xcode do it with automatic signing.';
  if (await vscode.window.showWarningMessage(`${existing ? 'Enable' : 'Register'} this device in your Apple Developer account?`, { modal: true, detail }, action) !== action) return;
  const device = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: existing ? 'Enabling device\u2026' : 'Registering device\u2026', cancellable: false }, async () => {
    const abort = new AbortController();
    return existing ? enableDevice(key, existing.id, api(abort.signal)) : registerDevice(key, { name, udid }, api(abort.signal));
  });
  context.output.appendLine(`\n${new Date().toISOString()}: ${existing ? 'enabled' : 'registered'} iOS device "${device.name}" (${device.udid}) with key ${key.keyId}. Regenerate development and ad hoc profiles to include it.`);
  void vscode.window.showInformationMessage(`"${device.name}" ${existing ? 'enabled' : 'registered'}. Regenerate development and ad hoc profiles to include it.`);
  return device;
}
