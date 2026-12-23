import * as vscode from 'vscode';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { BuildPlan, BuildVariant, BuildProject, detectBuildProject, findBuildApks, planBuild, planExpoAndroidSetup, planFlutterGradleRelease } from './projectBuild';
import { BuildTaskRunner } from './BuildTaskRunner';
import { ManualSigning, profileFolders, readLocalSigning, usableProfiles } from './iosSigning';
import { iosReuseWarning, planIosVersionBump, readIosVersion } from './iosVersion';
import { highestUploadedBuild } from '../publish/appStoreConnect';
import { detectIosBundleIds, detectIosTarget, EXPORT_METHODS, ExportMethod, findIosOutputs, IOS_NEEDS_MAC, IosTarget, IosVariant, listSchemes, planIosBuild, planPodInstall } from './iosBuild';
import { createEasProfiles, easProfileDescription, planEasBuild, readEasProfiles, requireEasProject } from './easBuild';
import { inspectReleaseSetup, releaseReport, releaseSummary, ReleaseSetup } from './releaseSetup';
import { BumpKind, bumpVersionName, planVersionBump, ReleaseRecord, reuseWarning, VersionBumpPlan } from './versionBump';
import { CommandCancelled, ProcessExecutor, ProcessRunner } from '../utils/processRunner';
import { ArtifactSignature, findSignatureTools, SignatureTools, signatureLabel, signatureReport, verifyArtifact } from './artifactSignature';
import { Fetch } from '../publish/googleAuth';
import { managePlayAccess, manageRollout, publishToPlay, syncPlayListing } from '../publish/playPublishFlow';
import { checkIosSigning, loadAscKey, manageAppStoreAccess, registerIosDevice } from '../publish/ascFlow';
import { describeReleaseStep, ReleaseStep, runReleasePipeline, validateReleasePipeline } from '../workflows/releasePipeline';
import { ACTIONS_SECRETS, detectPackageManager, findRepositoryRoot, renderActionsWorkflow } from '../workflows/actionsExport';
import { createUploadKeystore, deleteSigningProfile, injectedSigningEnv, inspectKeystore, loadSigningProfile, saveSigningProfile, SecretStore, SigningProfile } from './signingProfile';

interface BuildRow { label: string; description?: string; icon: string; command?: vscode.Command; folder?: string; projectNode?: boolean }
interface UploadKeySummary { alias: string; sha256: string; storeFile: string }
interface PreparedBuild {
  project: BuildProject; variant: BuildVariant; mode: 'debug' | 'release'; format: 'APK' | 'AAB'; buildName: string; button: string;
  plan: BuildPlan; command: string; location: string; profile?: SigningProfile; viaGradle: boolean; detail: string;
}
export interface ReleasePipelineOutcome {
  state: 'succeeded' | 'failed' | 'cancelled';
  project: string;
  steps: { type: ReleaseStep['type']; state: string; message?: string }[];
  outputs: string[];
}
/** Only non-secret fields reach the tree. */
const summarize = (profile?: SigningProfile): UploadKeySummary | undefined => profile && { alias: profile.alias, sha256: profile.sha256, storeFile: profile.storeFile };
interface FolderEntry { root: string; project?: BuildProject; ios?: IosTarget; release?: ReleaseSetup; uploadKey?: UploadKeySummary; signatures?: Record<string, ArtifactSignature>; status: string; artifacts: string[]; available: boolean }
export interface ProjectFolderStore { get(): unknown; set(folders: string[]): PromiseLike<void> }
export interface ReleaseHistoryStore { get(): unknown; set(history: Record<string, ReleaseRecord>): PromiseLike<void> }
/** Optional services; tests replace processes, tools and network access. */
export interface ProjectBuildOptions {
  planEas?: typeof planEasBuild;
  processes?: ProcessExecutor;
  findTools?: (sdkPath?: string) => Promise<SignatureTools>;
  history?: ReleaseHistoryStore;
  secrets?: SecretStore;
  fetch?: Fetch;
  /** The host OS; tests use it to plan macOS-only iOS builds anywhere. */
  platform?: NodeJS.Platform;
  /** Folders holding installed provisioning profiles; tests point them at fixtures. */
  profileFolders?: string[];
}
type FolderTarget = vscode.Uri | BuildRow;
export class ProjectBuildController implements vscode.TreeDataProvider<BuildRow>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly runner = new BuildTaskRunner();
  private readonly folders = new Map<string, FolderEntry>();
  private restoring?: Promise<void>;
  private active?: FolderEntry;
  private busy = false;
  private stopped = false;
  private cancelled = false;
  private readonly ownsProcesses: boolean;
  private readonly processes: ProcessExecutor & { dispose?: () => void };
  private readonly findTools: (sdkPath?: string) => Promise<SignatureTools>;
  private readonly history?: ReleaseHistoryStore;
  private readonly secrets?: SecretStore;
  private readonly fetchImpl?: Fetch;
  private readonly easPlanner: typeof planEasBuild;
  private readonly platform: NodeJS.Platform;
  private readonly profileFolders?: string[];
  constructor(private readonly output: vscode.OutputChannel, private readonly store?: ProjectFolderStore, options: ProjectBuildOptions = {}) {
    this.ownsProcesses = !options.processes; this.processes = options.processes ?? new ProcessRunner();
    this.findTools = options.findTools ?? findSignatureTools; this.history = options.history; this.secrets = options.secrets; this.fetchImpl = options.fetch; this.easPlanner = options.planEas ?? planEasBuild; this.platform = options.platform ?? process.platform; this.profileFolders = options.profileFolders;
  }
  private key(root: string): string { return process.platform === 'win32' ? root.toLowerCase() : root; }
  getChildren(parent?: BuildRow): BuildRow[] {
    if (!parent) return [...this.folders.values()].map(entry => ({ label: basename(entry.root), description: `${entry.project?.kind ?? entry.ios?.kind ?? 'APK folder'} · ${entry.status}`, icon: 'folder', folder: entry.root, projectNode: true }));
    if (!parent.projectNode || !parent.folder) return [];
    const entry = this.folders.get(this.key(parent.folder)); if (!entry) return [];
    const target = vscode.Uri.file(entry.root);
    const action = (label: string, icon: string, command: string, args: unknown[] = [target]): BuildRow => ({ label, icon, folder: entry.root, command: { command, title: label, arguments: args } });
    if (this.busy) return [{ label: entry.status, icon: this.active === entry ? 'loading~spin' : 'info', folder: entry.root },
      ...(this.active === entry ? [action(entry.status.startsWith('EAS ') ? 'Stop EAS task (cloud build may continue)' : 'Cancel build', 'debug-stop', 'mobileflow.cancelProjectBuild', [])] : [{label:'Another project operation is in progress',icon:'info'}])];
    const release = entry.available && entry.project ? entry.release : undefined;
    return [
      { label: entry.status, icon: 'info', folder: entry.root },
      ...(release ? [action(releaseSummary(release), release.signing === 'release-key' && !release.problems.length ? 'pass' : 'warning', 'mobileflow.showReleaseSetup')] : []),
      ...(entry.available && entry.project && this.secrets ? [entry.uploadKey
        ? action(`Upload key: ${entry.uploadKey.alias} · SHA-256 ${entry.uploadKey.sha256.slice(0, 11)}…`, 'key', 'mobileflow.setUpSigning')
        : action('Set up release signing…', 'key', 'mobileflow.setUpSigning')] : []),
      action('Install APK file…', 'file', 'mobileflow.installApk', []),
      ...(entry.available ? [action('Install APK from this folder…', 'package', 'mobileflow.installApkFromFolder')] : []),
      action('Install APK from another folder…', 'folder-opened', 'mobileflow.installApkFromFolder', []),
      ...(!entry.available ? [{label:'Folder unavailable; add its new location',icon:'info'}]
        : !entry.project ? (entry.ios ? [] : [{label:'Building requires an app project root',icon:'info'}])
        : [action(entry.project.needsAndroidSetup ? 'Prepare Android & build APK…' : 'Build APK · Debug', 'play', 'mobileflow.buildProject')]),
      ...(entry.available && entry.project ? [action('Build APK · Release', 'package', 'mobileflow.buildReleaseApk'), action('Build AAB · Release (Google Play)', 'package', 'mobileflow.buildReleaseAab'), action('Bump version…', 'arrow-up', 'mobileflow.bumpVersion'), ...(this.secrets ? [action('Publish to Google Play…', 'cloud-upload', 'mobileflow.publishToPlay'), action('Manage Google Play rollout…', 'settings-gear', 'mobileflow.managePlayRollout'), action('Update Google Play store listing…', 'repo-push', 'mobileflow.syncPlayListing')] : [])] : []),
      ...(entry.available && entry.project?.needsAndroidSetup ? [action('Prepare Expo Android project…', 'tools', 'mobileflow.prepareAndroidProject')] : []),
      ...(entry.available && entry.project?.kind === 'Expo' ? [action('Build with EAS profile…', 'cloud-upload', 'mobileflow.buildEasProfile'), action('Set up EAS build profiles…', 'settings-gear', 'mobileflow.setUpEasProfiles')] : []),
      ...(entry.available && entry.ios ? (this.platform === 'darwin'
        ? [action('Build iOS · Simulator', 'device-mobile', 'mobileflow.buildIosSimulator'), ...(entry.ios.kind !== 'Swift package' ? [action('Build iOS · Archive and IPA…', 'package', 'mobileflow.buildIosArchive')] : [])]
        : [{ label: 'iOS builds need macOS with Xcode', icon: 'info', folder: entry.root }]) : []),
      ...(entry.available && entry.ios && entry.ios.kind !== 'Swift package' ? [action('Bump iOS version…', 'arrow-up', 'mobileflow.bumpIosVersion')] : []),
      ...(entry.available && entry.ios && this.secrets ? [action('Check iOS signing (App Store Connect)…', 'shield', 'mobileflow.checkIosSigning')] : []),
      ...entry.artifacts.map(file => {
        const signature = entry.signatures?.[file];
        return { ...action(basename(file), signature && signature.status !== 'release' ? 'warning' : 'package', 'mobileflow.revealBuildArtifact', [file]), description: signature ? signatureLabel(signature) : undefined };
      }),
      action('Remove from list', 'close', 'mobileflow.removeBuildProject')
    ];
  }
  getTreeItem(row: BuildRow): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label, row.projectNode ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    item.description = row.description; item.iconPath = new vscode.ThemeIcon(row.icon); item.command = row.command;
    item.tooltip = row.command?.command === 'mobileflow.revealBuildArtifact' ? row.command.arguments?.[0] : row.folder;
    if (row.projectNode && row.folder) { item.id = `mobileflow.project:${this.key(row.folder)}`; item.contextValue = 'mobileflow.projectFolder'; }
    return item;
  }
  restore(): Promise<void> { return this.restoring ??= this.loadSaved(); }
  private async loadSaved(): Promise<void> {
    try {
      const saved = this.store?.get(); if (!Array.isArray(saved)) return;
      for (const root of saved.slice(0, 50)) {
        if (typeof root !== 'string' || !isAbsolute(root) || this.stopped) continue;
        const entry = await this.inspectRoot(root); if (!this.stopped) this.folders.set(this.key(entry.root), entry);
      }
      if (!this.stopped) this.changed.fire();
    } catch (error) { this.report(error); }
  }
  private async inspectRoot(root: string): Promise<FolderEntry> {
    const entry: FolderEntry = { root, status: 'Folder unavailable', artifacts: [], available: false };
    try { entry.root = await realpath(root); if (!(await stat(entry.root)).isDirectory()) return entry; entry.available = true; }
    catch { return entry; }
    try { entry.project = await detectBuildProject(entry.root); }
    catch (error) { this.output.appendLine(`Build detection for ${entry.root}: ${error instanceof Error ? error.message : String(error)}\nExisting APK installation is still available.`); }
    try { entry.ios = await detectIosTarget(entry.root); }
    catch (error) { this.output.appendLine(`iOS detection for ${entry.root}: ${error instanceof Error ? error.message : String(error)}`); }
    if (entry.project) { entry.release = await this.inspectRelease(entry.project); entry.uploadKey = summarize(await this.signingProfile(entry.root)); }
    entry.status = entry.project?.needsAndroidSetup ? 'Android setup required' : entry.project || entry.ios ? 'Ready to build or install' : 'Ready to find and install existing APKs';
    return entry;
  }
  private async persist(): Promise<void> { await this.store?.set([...this.folders.values()].map(entry => entry.root)); }
  private requireLocalTrust(): void {
    if (!vscode.workspace.isTrusted) throw new Error('Trust the workspace before building. Project build scripts execute code on this machine.');
    if (vscode.env.remoteName) throw new Error('Open the project in a local desktop VS Code window to build with MobileFlow. Remote task execution is not qualified yet.');
  }
  private async addRoot(root: string): Promise<FolderEntry> {
    const canonical = await realpath(root);
    if (!(await stat(canonical)).isDirectory()) throw new Error('Choose a project or APK folder.');
    const existing = this.folders.get(this.key(canonical)); if (existing) return existing;
    if (this.folders.size >= 50) throw new Error('Up to 50 project folders can be saved. Remove an entry before adding more.');
    const entry = await this.inspectRoot(canonical); this.folders.set(this.key(entry.root), entry); return entry;
  }
  private async pickFolders(multiple: boolean): Promise<readonly vscode.Uri[] | undefined> {
    return vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: multiple,
      title: multiple ? 'Add app projects or APK folders' : 'Choose an app project or APK folder', openLabel: multiple ? 'Add folders' : 'Use folder', defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri });
  }
  async select(): Promise<void> {
    await this.restore();
    if (this.busy || this.stopped) { if (!this.stopped) void vscode.window.showInformationMessage('Finish or cancel the current operation before adding folders.'); return; }
    this.busy = true; this.cancelled = false; this.changed.fire();
    try {
      this.requireLocalTrust(); const selected = await this.pickFolders(true); if (!selected || this.stopped || this.cancelled) return;
      const errors: string[] = [];
      for (const uri of selected) {
        if (this.stopped || this.cancelled) break;
        try { if (uri.scheme !== 'file') throw new Error('Choose local folders available on this machine.'); await this.addRoot(uri.fsPath); }
        catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
      }
      await this.persist(); if (errors.length) throw new Error(errors.join('\n'));
    } catch (error) { this.report(error); }
    finally { this.busy = false; if (!this.stopped) this.changed.fire(); }
  }
  private targetPath(target: FolderTarget): string {
    if ('scheme' in target) { if (target.scheme === 'file') return target.fsPath; }
    else if (target.projectNode && target.folder) return target.folder;
    throw new Error('Choose a project folder from the MobileFlow list.');
  }
  private async resolveTarget(target?: FolderTarget): Promise<FolderEntry | undefined> {
    if (target) {
      const entry = this.folders.get(this.key(this.targetPath(target)));
      if (!entry) throw new Error('Add this project folder to MobileFlow first.');
      return entry;
    }
    if (this.folders.size === 1) return this.folders.values().next().value;
    if (this.folders.size > 1) {
      const choice = await vscode.window.showQuickPick([...this.folders.values()].map(entry => ({ label: basename(entry.root), description: entry.root, detail: entry.status, entry })), { placeHolder: 'Choose the project for this operation', matchOnDescription: true });
      return choice?.entry;
    }
    const chosen = await this.pickFolders(false); if (!chosen?.[0] || this.stopped || this.cancelled) return;
    if (chosen[0].scheme !== 'file') throw new Error('Choose a local app or APK folder.');
    const entry = await this.addRoot(chosen[0].fsPath); await this.persist(); return entry;
  }
  private async operate(target: FolderTarget | undefined, action: (entry: FolderEntry) => Promise<void>, failure: string, cancelledStatus = 'Build cancelled'): Promise<void> {
    await this.restore();
    if (this.busy || this.stopped) { if (!this.stopped) void vscode.window.showInformationMessage('A MobileFlow project operation is already running. Finish or cancel it first.'); return; }
    this.busy = true; this.cancelled = false;
    let entry: FolderEntry | undefined;
    try {
      this.requireLocalTrust(); entry = await this.resolveTarget(target); if (!entry || this.stopped || this.cancelled) return;
      this.active = entry; entry.status = 'Preparing…'; this.changed.fire(); await action(entry);
    } catch (error) {
      if (entry) entry.status = error instanceof CommandCancelled ? cancelledStatus : failure;
      if (error instanceof CommandCancelled) this.output.appendLine('Operation cancelled. Completed build outputs or downloaded dependencies may remain.');
      else this.report(error);
    } finally {
      if (entry && this.cancelled) entry.status = cancelledStatus;
      else if (entry && entry.status === 'Preparing…') entry.status = entry.project?.needsAndroidSetup ? 'Android setup required' : 'Ready to build or install';
      this.busy = false; this.active = undefined; if (!this.stopped) this.changed.fire();
    }
  }
  async build(target?: FolderTarget, variant: BuildVariant = 'debug-apk'): Promise<void> {
    await this.operate(target, async entry => {
      let project = await detectBuildProject(entry.root); entry.project = project; entry.artifacts = [];
      if (project.needsAndroidSetup) {
        const prepared = await this.generateAndroid(entry, project); if (!prepared) return;
        project = prepared; entry.project = project;
      }
      const prepared = await this.prepareBuild(entry, project, variant);
      const decision = await vscode.window.showWarningMessage(`Build ${project.kind} Android ${prepared.buildName}?`, { modal: true, detail: prepared.detail }, prepared.button);
      if (decision !== prepared.button || this.stopped || this.cancelled) return;
      if (await this.executeBuild(entry, prepared)) this.notifyBuild(entry, prepared);
    }, 'Build failed');
  }
  async setUpEasProfiles(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); requireEasProject(project); entry.project = project;
      const decision = await vscode.window.showWarningMessage('Create development, preview and production build profiles?', { modal: true,
        detail: `Project: ${project.root}\nFile: ${join(project.root, 'eas.json')}\n\nCreates a new eas.json with a development client profile, an internal preview profile and a production store profile. An existing file is never replaced. No build starts. Install expo-dev-client for development builds, then set up your Expo account, project and signing credentials with EAS CLI.` }, 'Create EAS profiles');
      if (decision !== 'Create EAS profiles' || this.stopped || this.cancelled) return;
      this.requireLocalTrust();
      const file = await createEasProfiles(project); entry.status = 'EAS build profiles created';
      this.output.appendLine(`Created ${file}. Install expo-dev-client for development builds, sign in with eas login, then configure this project and its signing credentials with EAS CLI. Use Build with EAS profile to choose a profile and platform.`);
      void vscode.window.showInformationMessage('Created eas.json. Configure EAS access and credentials, then choose Build with EAS profile.');
    }, 'EAS profile setup failed');
  }
  async buildEasProfile(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); entry.project = project;
      const config = await readEasProfiles(project);
      const platform = await vscode.window.showQuickPick([{ label: 'Android', value: 'android' as const }, { label: 'iOS', value: 'ios' as const }], { placeHolder: 'Choose the platform to build on EAS' });
      if (!platform || this.stopped || this.cancelled) return;
      const choice = await vscode.window.showQuickPick(config.profiles.map(profile => ({ label: profile.name, description: easProfileDescription(profile, platform.value), profile })), { placeHolder: 'Choose development, preview, production or another eas.json profile' });
      if (!choice || this.stopped || this.cancelled) return;
      if (choice.profile[platform.value].developmentClient && !config.hasDevelopmentClient) throw new Error('This development profile needs expo-dev-client. Install it in the project with Expo tooling, then retry.');
      const plan = await this.easPlanner(project, choice.profile, platform.value);
      const decision = await vscode.window.showWarningMessage(`Build ${choice.profile.name} for ${platform.label} on EAS?`, { modal: true,
        detail: `Project: ${project.root}\nProfile: ${choice.profile.name}\nPlatform: ${platform.label}\n${easProfileDescription(choice.profile, platform.value)}\n\nUses your installed EAS CLI and signed-in Expo account. Uploads project source to Expo's build service, runs project and dependency code, and uses your configured EAS environment and signing credentials. Build quota or charges may apply. Profile settings may update app versions. The build terminal shows progress and artifact links.\n\nCommand: ${plan.command} ${plan.args.join(' ')}\n\nMobileFlow waits for completion. Cancel stops the local task; a submitted cloud build may continue and must be cancelled from Expo's dashboard. This action does not submit to Google Play or the App Store, install apps, or start Metro.` }, 'Build on EAS');
      if (decision !== 'Build on EAS' || this.stopped || this.cancelled) return;
      this.requireLocalTrust();
      const fresh = await readEasProfiles(project);
      if (fresh.source !== config.source || fresh.hasDevelopmentClient !== config.hasDevelopmentClient) throw new Error('EAS configuration changed while the confirmation was open. Review the build again.');
      entry.status = `EAS ${choice.profile.name} · ${platform.label} building`; this.changed.fire();
      this.output.appendLine(`Starting EAS ${choice.profile.name} for ${platform.label}: ${project.root}\nBuild progress and artifact links are in the build terminal. Cancellation stops local waiting; a submitted cloud build may continue on Expo.`);
      await this.runner.run(plan);
      if (this.stopped || this.cancelled) return;
      entry.status = `EAS ${choice.profile.name} · ${platform.label} succeeded`;
      void vscode.window.showInformationMessage(`EAS ${choice.profile.name} build completed for ${platform.label}. Open its artifact link in the build terminal.${choice.profile[platform.value].developmentClient ? ' Start Metro separately to use this development client.' : ''} No store submission was performed.`);
    }, 'EAS build failed', 'EAS task stopped; check cloud build status');
  }
  /**
   * Builds an iOS Simulator app, or an archive exported to an IPA, on macOS. pod install runs only after its own
   * confirmation; the build runs only after a confirmation that lists every command.
   */
  async buildIos(target?: FolderTarget, variant: IosVariant = 'ios-simulator'): Promise<void> {
    await this.operate(target, async entry => {
      let ios = await detectIosTarget(entry.root);
      if (!ios) throw new Error('No iOS app was found in this folder. Choose an Xcode project or workspace folder, a Swift package, or a Flutter, React Native or Expo app with an ios/ folder. Expo apps without ios/ can use Build with EAS profile.');
      entry.ios = ios;
      if (this.platform !== 'darwin') throw new Error(IOS_NEEDS_MAC);
      if (ios.podfile && !ios.podsReady && ios.kind !== 'Flutter') {
        const pod = await planPodInstall(ios, this.platform);
        const decision = await vscode.window.showWarningMessage('Install CocoaPods dependencies first?', { modal: true,
          detail: `Project: ${ios.root}\nWorking folder: ${pod.directory}\nCommand: ${[pod.command, ...pod.args].join(' ')}\n\nPods/ is missing or does not match Podfile.lock. pod install runs the Podfile and podspecs, downloads pods, and writes Pods/ and the Xcode workspace. Nothing is built yet.` }, 'Run pod install');
        if (decision !== 'Run pod install' || this.stopped || this.cancelled) return;
        this.requireLocalTrust(); entry.status = 'Installing pods…'; this.changed.fire();
        this.output.appendLine(`\n${new Date().toISOString()}: pod install for ${ios.root}\nOutput: MobileFlow task terminal.`);
        await this.runner.run(pod); if (this.stopped || this.cancelled) return;
        ios = await detectIosTarget(entry.root);
        if (!ios || (ios.podfile && !ios.podsReady)) throw new Error('pod install finished, but Pods/Manifest.lock still does not match Podfile.lock. See the build terminal.');
        entry.ios = ios;
      }
      entry.status = 'Reading schemes…'; this.changed.fire();
      const { schemes, configurations } = await listSchemes(ios, this.processes);
      if (this.stopped || this.cancelled) return;
      const flutter = ios.kind === 'Flutter', simulator = variant === 'ios-simulator', preferred = simulator ? 'Debug' : 'Release';
      const scheme = flutter ? undefined : schemes.length === 1 ? schemes[0] : (await vscode.window.showQuickPick(schemes.map(label => ({ label })), { placeHolder: 'Choose the scheme to build' }))?.label;
      if (!flutter && !scheme || this.stopped || this.cancelled) return;
      const ordered = [...configurations.filter(name => name === preferred), ...configurations.filter(name => name !== preferred)];
      const configuration = flutter ? undefined : ordered.length === 1 ? ordered[0] : (await vscode.window.showQuickPick(ordered.map(label => ({ label })), { placeHolder: 'Choose the build configuration' }))?.label;
      if (!flutter && !configuration || this.stopped || this.cancelled) return;
      let method: ExportMethod | undefined;
      if (!simulator) {
        method = (await vscode.window.showQuickPick(EXPORT_METHODS.map(option => ({ label: option.label, detail: option.detail, method: option.method })), { placeHolder: 'Choose how to export the IPA' }))?.method;
        if (!method || this.stopped || this.cancelled) return;
      }
      // Automatic signing with the App Store Connect key lets Xcode change the developer account, so it is opt-in twice.
      const key = !simulator && !flutter && this.secrets ? await loadAscKey(this.secrets) : undefined;
      let automatic = false, manual: ManualSigning | undefined;
      if (!simulator && !flutter) {
        type Signing = vscode.QuickPickItem & { signing: 'project' | 'manual' | 'automatic' };
        const signing = await vscode.window.showQuickPick<Signing>([
          { label: 'Use the project\'s signing settings', detail: 'Certificates and profiles already in the keychain and Xcode. Nothing changes in your Apple Developer account.', signing: 'project' },
          { label: 'Manual: choose a certificate and profile on this Mac', detail: 'Reads signing identities and installed provisioning profiles. Nothing in the keychain or your account changes.', signing: 'manual' },
          ...(key ? [{ label: `Automatic signing with App Store Connect key ${key.keyId}`, detail: 'Xcode may register the bundle ID and devices, and create or renew certificates and profiles in your Apple Developer account.', signing: 'automatic' as const }] : [])
        ], { placeHolder: 'Choose how to sign the archive' });
        if (!signing || this.stopped || this.cancelled) return;
        automatic = signing.signing === 'automatic';
        if (signing.signing === 'manual') { manual = await this.chooseManualSigning(ios, method!); if (!manual || this.stopped || this.cancelled) return; }
      }
      if (automatic && key) {
        const allow = await vscode.window.showWarningMessage('Allow Xcode to change your Apple Developer account?', { modal: true,
          detail: `Project: ${ios.root}\nApp Store Connect key: ${key.keyId} (issuer ${key.issuerId})\n\nWith -allowProvisioningUpdates, Xcode may register the app's bundle ID and connected devices, create a signing certificate and add its private key to your login keychain, and create or renew provisioning profiles. These changes stay in your Apple Developer account after the build. The key is written to a private temporary file for this build only and deleted afterwards.` }, 'Allow account changes');
        if (allow !== 'Allow account changes' || this.stopped || this.cancelled) return;
      }
      const authentication = automatic && key ? { keyPath: '<temporary key file>', keyId: key.keyId, issuerId: key.issuerId } : undefined;
      const choice = { variant, scheme, configuration, method, ...(authentication ? { authentication } : {}), ...(manual ? { manual } : {}) };
      const plan = await planIosBuild(ios, choice, this.platform);
      const version = simulator ? undefined : await readIosVersion(ios).catch(() => undefined);
      const reused = iosReuseWarning(version?.build, this.iosHistory(ios.root) && { build: this.iosHistory(ios.root)!.versionCode, where: `an archive on ${this.iosHistory(ios.root)!.builtAt.slice(0, 10)}` });
      const commands = plan.steps.map(step => [step.command, ...step.args].join(' '));
      const what = simulator ? 'Simulator app' : 'archive and IPA';
      const detail = `Project: ${ios.root}\nWorking folder: ${plan.steps[0].directory}\n${scheme ? `Scheme: ${scheme} (${plan.choice.configuration})\n` : ''}${method ? `Export: ${method}${plan.projectExportOptions ? `, using ${plan.projectExportOptions}` : ''}\n` : ''}Commands:\n${commands.join('\n')}\n\n`
        + `Only continue if you trust this folder and its build scripts. The build executes project and dependency code, including build phases and package plugins, writes build outputs and may download Swift packages${flutter && ios.podfile ? '. Flutter runs pod install itself when needed' : ''}. `
        + (simulator ? 'Simulator apps are not signed for devices. MobileFlow does not boot a Simulator or install the app.'
          : manual ? `Signing: manual with "${manual.identity}" and profile "${manual.profileName}" (${manual.profileUuid}) for ${manual.bundleId}, team ${manual.teamId}. Read from this Mac; nothing in the keychain or your Apple Developer account changes, and nothing is uploaded to App Store Connect.`
          : automatic ? `Signing: automatic with App Store Connect key ${key!.keyId}. You allowed Xcode to change your Apple Developer account. Nothing is uploaded to App Store Connect.`
          : 'Signing uses the project\'s settings and the certificates and provisioning profiles already on this Mac. MobileFlow does not create or change certificates or profiles, and nothing is uploaded to App Store Connect.');
      const decision = await vscode.window.showWarningMessage(`Build ${ios.kind} iOS ${what}?`, { modal: true, detail: reused ? `${detail}\nWarning: ${reused}` : detail }, 'Build iOS');
      if (decision !== 'Build iOS' || this.stopped || this.cancelled) return;
      this.requireLocalTrust(); entry.artifacts = []; entry.signatures = undefined;
      if (plan.exportOptions) { await mkdir(dirname(plan.exportOptions.file), { recursive: true }); await writeFile(plan.exportOptions.file, plan.exportOptions.contents); }
      this.output.appendLine(`\n${new Date().toISOString()}: ${ios.kind} iOS ${what} build\nProject: ${ios.root}\n${commands.join('\n')}\nCompiler output: MobileFlow task terminal.`);
      let keyFolder: string | undefined;
      try {
        let steps = plan.steps;
        if (authentication && key) {
          keyFolder = await mkdtemp(join(tmpdir(), 'mobileflow-asc-'));
          const keyPath = join(keyFolder, `AuthKey_${key.keyId}.p8`);
          await writeFile(keyPath, key.privateKey, { mode: 0o600 });
          steps = (await planIosBuild(ios, { ...choice, authentication: { ...authentication, keyPath } }, this.platform)).steps;
        }
        for (const step of steps) {
          entry.status = `${step.label.slice(step.label.indexOf(': ') + 2)}…`; this.changed.fire();
          await this.runner.run(step); if (this.stopped || this.cancelled) return;
        }
      } finally { if (keyFolder) await rm(keyFolder, { recursive: true, force: true }); }
      if (version?.build !== undefined) await this.recordIosBuild(ios.root, version.build, version.name);
      entry.artifacts = await findIosOutputs(ios, variant); if (this.stopped || this.cancelled) return;
      entry.status = entry.artifacts.length ? 'iOS build succeeded' : 'iOS build succeeded · locate output in terminal';
      this.output.appendLine(`Build exited successfully.${entry.artifacts.length ? `\niOS outputs:\n${entry.artifacts.join('\n')}` : '\nNo output was found in the conventional folders. Check the task terminal.'}`);
      const first = entry.artifacts[0];
      void vscode.window.showInformationMessage(`iOS ${what} build succeeded.${first ? ` ${entry.artifacts.length} output(s) found.` : ' Check the task terminal for its location.'}`, ...(first ? ['Show output'] : []))
        .then(choice => { if (choice === 'Show output' && first && !this.stopped) void this.reveal(first); });
    }, 'iOS build failed');
  }
  /** Picks an installed profile and keychain identity that can sign this app for the export method. Read-only. */
  private async chooseManualSigning(ios: IosTarget, method: ExportMethod): Promise<ManualSigning | undefined> {
    const bundleIds = await detectIosBundleIds(ios);
    if (bundleIds.length !== 1) throw new Error(bundleIds.length
      ? `This project has ${bundleIds.length} bundle IDs (${bundleIds.join(', ')}), for example app extensions. Manual signing from MobileFlow applies one profile to every target, so use the project's signing settings, automatic signing, or an ExportOptions.plist with a profile for each bundle ID.`
      : 'MobileFlow could not find the app\'s bundle ID (PRODUCT_BUNDLE_IDENTIFIER) in the Xcode project. Use the project\'s signing settings instead.');
    const bundleId = bundleIds[0];
    const local = await readLocalSigning(this.processes, this.profileFolders ?? profileFolders());
    const options = usableProfiles(local.profiles, local.identities, bundleId, method);
    if (!options.length) throw new Error(`No installed ${method} profile for ${bundleId} is valid and matches a signing identity in your keychain (${local.identities.length} identities, ${local.profiles.length} profiles found). Download profiles in Xcode > Settings > Accounts, or run Check iOS signing.`);
    const picked = options.length === 1 ? options[0] : (await vscode.window.showQuickPick(options.map(option => ({ label: option.profile.name, description: `${option.profile.type} \u00b7 expires ${option.profile.expires.slice(0, 10)}`,
      detail: `${option.profile.bundleId} \u00b7 team ${option.profile.teamId} \u00b7 ${option.identities.map(identity => identity.name).join(', ')}`, option })), { placeHolder: `Choose the ${method} profile for ${bundleId}` }))?.option;
    if (!picked) return;
    const identity = picked.identities.length === 1 ? picked.identities[0] : (await vscode.window.showQuickPick(picked.identities.map(candidate => ({ label: candidate.name, description: candidate.sha1, candidate })), { placeHolder: 'Choose the signing certificate' }))?.candidate;
    if (!identity) return;
    return { identity: identity.name, teamId: picked.profile.teamId, profileUuid: picked.profile.uuid, profileName: picked.profile.name, bundleId };
  }
  /** Every check and the confirmation text for a build, without asking anything or running anything. */
  private async prepareBuild(entry: FolderEntry, project: BuildProject, variant: BuildVariant): Promise<PreparedBuild> {
    const format = variant === 'release-aab' ? 'AAB' : 'APK';
    const mode = variant === 'debug-apk' ? 'debug' : 'release';
    const sdkPath = vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath');
    const profile = mode === 'release' ? await this.signingProfile(project.root) : undefined;
    if (profile && !await stat(profile.storeFile).then(file => file.isFile(), () => false)) throw new Error(`The upload keystore for this project was not found: ${profile.storeFile}. Choose Set up release signing… to select it again.`);
    // `flutter build` does not forward injected signing to Gradle, so keyed Flutter releases run the Gradle wrapper.
    const viaGradle = !!profile && project.kind === 'Flutter';
    const plan = viaGradle ? await planFlutterGradleRelease(project, variant, process.platform, sdkPath) : await planBuild(project, process.platform, process.env, sdkPath, variant);
    const command = [plan.command, ...plan.args].join(' ');
    entry.release = await this.inspectRelease(project); this.changed.fire();
    const reused = mode === 'release' ? reuseWarning(entry.release?.versionCode, this.releaseHistory(project.root)) : undefined;
    // Passwords travel only in the task environment; the command line and logs show none of them.
    if (profile) plan.env = { ...plan.env, ...injectedSigningEnv(profile) };
    const signing = (profile
      ? `Upload key from MobileFlow: "${profile.alias}" in ${profile.storeFile}\nCertificate SHA-256: ${profile.sha256}\nIt overrides the project’s signingConfig for this build only. Passwords are passed through the task environment and are not shown.`
      : 'Release builds use the project’s existing signing configuration:\n' + (entry.release ? releaseReport(entry.release).filter(line => !line.startsWith('Version:')).join('\n') : 'Release signing could not be inspected.'))
      + (reused ? `\nWarning: ${reused}` : '');
    const location = `Working folder: ${plan.directory}\nAndroid SDK: ${plan.env?.ANDROID_HOME ?? 'inherited environment or project configuration'}\nCommand: ${command}`;
    const detail = `Project: ${project.root}\n${location}\n\nOnly continue if you trust this folder and its build scripts. The build executes project and dependency code, writes build outputs and may download Gradle/SDK dependencies. MobileFlow does not install global tools or install, launch or clear apps on devices.${mode === 'release' ? '\n' + signing + '\nThe signature of each output is checked after the build. An AAB cannot be installed directly on a device. Nothing is uploaded or published.' : ''}${(mode === 'debug' && (project.kind === 'React Native' || project.kind === 'Expo')) ? '\nReact Native debug apps normally require Metro when launched. Metro is not started by this build.' : ''}`;
    return { project, variant, mode, format, buildName: `${mode} ${format}`, button: `Build ${format}`, plan, command, location, profile, viaGradle, detail };
  }
  /** Runs a confirmed build and checks release signatures. Returns false when stopped or cancelled. */
  private async executeBuild(entry: FolderEntry, prepared: PreparedBuild): Promise<boolean> {
    const { project, mode, format, buildName, plan, profile } = prepared;
    this.requireLocalTrust(); entry.status = `Building ${buildName}…`; this.changed.fire();
    this.output.appendLine(`\n${new Date().toISOString()} — ${project.kind} Android ${buildName} build\nProject: ${project.root}\n${prepared.location}\nCompiler output: MobileFlow task terminal.`);
    await this.runner.run(plan); if (this.stopped || this.cancelled) return false;
    if (mode === 'release') await this.recordRelease(project.root, entry.release);
    entry.artifacts = await findBuildApks(project, prepared.variant, prepared.viaGradle); entry.signatures = undefined; if (this.stopped || this.cancelled) return false;
    entry.status = entry.artifacts.length ? 'Build succeeded' : `Build succeeded · locate ${format} in terminal`;
    this.output.appendLine(`Build exited successfully.${entry.artifacts.length ? `\n${format} outputs:\n${entry.artifacts.join('\n')}` : `\nNo ${format} found in conventional app output folders. Check the task terminal for custom module or variant outputs.`}`);
    if (mode === 'release' && entry.artifacts.length) { entry.status = 'Checking signature…'; this.changed.fire(); await this.checkSignatures(entry, profile?.sha256); entry.status = 'Build succeeded'; if (this.stopped || this.cancelled) return false; }
    return true;
  }
  private notifyBuild(entry: FolderEntry, prepared: PreparedBuild): void {
    const { mode, format, buildName } = prepared;
    if (!entry.artifacts.length) { void vscode.window.showInformationMessage(`Build succeeded; check the task terminal for ${format} locations.`); return; }
    const artifact = entry.artifacts[0];
    const checked: ArtifactSignature[] = Object.values(entry.signatures ?? {});
    const signing = mode === 'debug' ? 'Debug builds use the debug key.'
      : !checked.length ? 'The signature could not be checked; see the build output.'
      : checked.every(signature => signature.status === 'release') ? 'Signed with a release key; see the build output for the SHA-256 fingerprint.'
      : `Warning: ${[...new Set(checked.filter(signature => signature.status !== 'release').map(signatureLabel))].join(', ')}. Google Play will not accept it.`;
    void vscode.window.showInformationMessage(`Android ${buildName} build succeeded. ${entry.artifacts.length} ${format} output(s) found. ${signing}`, `Show ${format}`).then(choice => { if (choice === `Show ${format}` && !this.stopped) void this.reveal(artifact); });
  }
  private async generateAndroid(entry: FolderEntry, project: BuildProject): Promise<BuildProject | undefined> {
    const plan = await planExpoAndroidSetup(project); if (this.stopped || this.cancelled) return;
    const decision = await vscode.window.showWarningMessage('Generate the Android project for this Expo app?', { modal: true,
      detail: `Project: ${project.root}\nCommand: ${[plan.command, ...plan.args].join(' ')}\n\nCommit or back up this project first. Expo creates android/ and may change package.json and app configuration. It executes local configuration/plugins and may download its native template. This is separate from building an APK. MobileFlow uses the installed local Expo CLI with --no-install, never --clean, and will not generate over an existing android/ folder. No iOS project or device operation is requested. Review any manifest changes and prepare dependencies if Expo reports they are needed.`
    }, 'Generate Android project');
    if (decision !== 'Generate Android project' || this.stopped || this.cancelled) return;
    this.requireLocalTrust(); const confirmed = await planExpoAndroidSetup(await detectBuildProject(project.root));
    if (this.stopped || this.cancelled) return;
    entry.status = 'Preparing Android project…'; this.changed.fire();
    this.output.appendLine(`Expo Android setup: ${project.root}\n${[confirmed.command, ...confirmed.args].join(' ')}\nReview project changes after generation.`);
    try { await this.runner.run(confirmed); }
    catch (error) { if (error instanceof CommandCancelled) throw error; throw new Error(`Expo Android setup failed: ${error instanceof Error ? error.message : String(error)}`); }
    if (this.stopped || this.cancelled) return;
    const prepared = await detectBuildProject(project.root);
    if (prepared.needsAndroidSetup) throw new Error('Expo finished without producing a complete Android Gradle project. Inspect the task terminal; APK building has not started.');
    entry.status = 'Android project ready'; this.output.appendLine('Expo Android project generated. Review package/configuration changes before continuing.');
    return prepared;
  }
  async prepareAndroid(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); entry.project = project;
      if (!project.needsAndroidSetup) { entry.status = 'Android project already ready'; return; }
      const prepared = await this.generateAndroid(entry, project);
      if (prepared) { entry.project = prepared; entry.release = await this.inspectRelease(prepared); entry.status = 'Android project ready'; }
      else entry.status = 'Android setup required';
    }, 'Android setup failed');
  }
  async remove(target?: FolderTarget): Promise<void> {
    await this.restore(); if (this.stopped) return;
    if (this.busy) { void vscode.window.showInformationMessage('Finish or cancel the current operation before removing a folder.'); return; }
    try {
      if (!this.folders.size) return;
      const entry = await this.resolveTarget(target); if (!entry) return;
      this.folders.delete(this.key(entry.root)); await this.persist(); this.changed.fire();
    }
    catch (error) { this.report(error); }
  }
  private releaseHistory(root: string): ReleaseRecord | undefined {
    const saved = this.history?.get(); if (!saved || typeof saved !== 'object') return;
    const record = (saved as Record<string, unknown>)[this.key(root)] as ReleaseRecord | undefined;
    return record && Number.isSafeInteger(record.versionCode) && typeof record.builtAt === 'string' ? record : undefined;
  }
  /** Remembers the highest versionCode built for release, so later bumps and builds never reuse it. */
  private async recordRelease(root: string, release: ReleaseSetup | undefined): Promise<void> {
    if (!this.history || release?.versionCode === undefined) return;
    const previous = this.releaseHistory(root); if (previous && previous.versionCode >= release.versionCode) return;
    const saved = this.history.get();
    const all = { ...(saved && typeof saved === 'object' ? saved as Record<string, ReleaseRecord> : {}) };
    all[this.key(root)] = { versionCode: release.versionCode, versionName: release.versionName, builtAt: new Date().toISOString() };
    try { await this.history.set(all); } catch (error) { this.output.appendLine(`Could not save release history: ${error instanceof Error ? error.message : String(error)}`); }
  }
  async bumpVersion(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); entry.project = project;
      const current = await inspectReleaseSetup(project), history = this.releaseHistory(project.root);
      const code = Math.max(current.versionCode ?? 0, history?.versionCode ?? 0) + 1;
      const preview = (kind: BumpKind) => { try { return `${bumpVersionName(current.versionName, kind)} (${code})`; } catch { return undefined; } };
      const choices = ([['build', 'Build number only'], ['patch', 'Patch'], ['minor', 'Minor'], ['major', 'Major']] as [BumpKind, string][])
        .map(([bump, label]) => ({ bump, label, description: preview(bump) }))
        .filter(choice => choice.description);
      if (!choices.length) throw new Error('No version to bump was found. Check the project with MobileFlow: Check Android Release Setup.');
      const picked = await vscode.window.showQuickPick(choices, { placeHolder: `Current version ${current.versionName ?? 'unknown'} (${current.versionCode ?? 'no versionCode'}). Choose the new version.` });
      if (!picked || this.stopped || this.cancelled) return;
      const plan = await planVersionBump(project, picked.bump, history);
      const decision = await vscode.window.showWarningMessage(`Update ${basename(project.root)} to version ${plan.to.name} (${plan.to.code})?`, { modal: true,
        detail: `From: ${plan.from.name ?? 'unknown'} (${plan.from.code ?? 'no versionCode'})\nTo: ${plan.to.name} (${plan.to.code})\n${history ? `Highest versionCode built for release here: ${history.versionCode} (${history.builtAt.slice(0, 10)})\n` : ''}\nFiles to change (version lines only):\n${plan.edits.map(edit => edit.file).join('\n')}\n\nCommit or back up first if you want to undo this easily.` }, 'Update version');
      if (decision !== 'Update version' || this.stopped || this.cancelled) return;
      await this.writeVersionBump(entry, project, plan);
      void vscode.window.showInformationMessage(`Version updated to ${plan.to.name} (${plan.to.code}).`);
    }, 'Version update failed');
  }
  /**
   * Runs a release pipeline on one project after a single confirmation that lists every step.
   * All planning (bump, build prerequisites, signing) happens before anything changes.
   */
  async runReleasePipeline(input: unknown, target?: FolderTarget,
    onStep?: (step: { index: number; type: ReleaseStep['type']; state: string; message?: string }) => void): Promise<ReleasePipelineOutcome | undefined> {
    const pipeline = validateReleasePipeline(input);
    let outcome: ReleasePipelineOutcome | undefined;
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); entry.project = project;
      if (project.needsAndroidSetup) throw new Error('Prepare the Expo Android project first (Prepare Expo Android project…). Release pipelines never generate native files.');
      const bumpStep = pipeline.steps.find((step): step is Extract<ReleaseStep, { type: 'bumpVersion' }> => step.type === 'bumpVersion');
      const bumpPlan = bumpStep ? await planVersionBump(project, bumpStep.bump, this.releaseHistory(project.root)) : undefined;
      const previews = new Map<string, PreparedBuild>();
      for (const step of pipeline.steps) if (step.type === 'build') previews.set(step.variant, await this.prepareBuild(entry, project, step.variant));
      const first = [...previews.values()][0];
      const lines = pipeline.steps.map((step, index) => `${index + 1}. ${describeReleaseStep(step)}${step.type === 'bumpVersion' && bumpPlan
        ? `: ${bumpPlan.from.name ?? '?'} (${bumpPlan.from.code ?? '-'}) → ${bumpPlan.to.name} (${bumpPlan.to.code}), editing ${bumpPlan.edits.map(edit => basename(edit.file)).join(', ')}`
        : step.type === 'build' ? `: ${previews.get(step.variant)!.command}` : step.type === 'verifySignature' ? ': every output must be signed with a release key' : ''}`);
      const signing = first ? first.detail.slice(first.detail.indexOf('\nOnly continue')) : '';
      const decision = await vscode.window.showWarningMessage(`Run “${pipeline.name}” on ${basename(project.root)}?`, { modal: true,
        detail: `Project: ${project.root}\n\n${lines.join('\n')}\n${signing}\n\nSteps run in order and stop at the first failure. You can cancel from the progress notification.` }, 'Run pipeline');
      if (decision !== 'Run pipeline' || this.stopped || this.cancelled) return;
      this.requireLocalTrust();
      this.output.appendLine(`\n${new Date().toISOString()} — release pipeline “${pipeline.name}” on ${project.root}\n${lines.join('\n')}`);
      const outputs: string[] = [], signatures: Record<string, ArtifactSignature> = {};
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: pipeline.name, cancellable: true }, async (progress, cancellation) => {
        const abort = new AbortController();
        cancellation.onCancellationRequested(() => { abort.abort(); this.cancel(); });
        const stopIfCancelled = () => { if (this.cancelled || this.stopped) { abort.abort(); throw new CommandCancelled(); } };
        return runReleasePipeline(pipeline, {
          bumpVersion: async () => { await this.writeVersionBump(entry, project, bumpPlan!); return `${bumpPlan!.to.name} (${bumpPlan!.to.code})`; },
          build: async variant => {
            // Planned again after the bump, so the build sees the new version and current signing setup.
            const prepared = await this.prepareBuild(entry, project, variant);
            if (!await this.executeBuild(entry, prepared)) stopIfCancelled();
            stopIfCancelled();
            outputs.push(...entry.artifacts); Object.assign(signatures, entry.signatures ?? {});
            if (!entry.artifacts.length) throw new Error(`The build succeeded but no ${prepared.format} was found in the conventional output folders.`);
            return `${entry.artifacts.length} ${prepared.format} output(s)`;
          },
          verifySignature: async () => {
            const unchecked = outputs.filter(file => !signatures[file]);
            if (unchecked.length) throw new Error(`Signatures could not be checked for ${unchecked.map(file => basename(file)).join(', ')}. Install a JDK and Android SDK Build-Tools; see the build output.`);
            const bad = outputs.filter(file => signatures[file].status !== 'release');
            if (bad.length) throw new Error(bad.map(file => `${basename(file)}: ${signatureLabel(signatures[file])}${signatures[file].detail ? ` (${signatures[file].detail})` : ''}`).join('; '));
            const fingerprints = [...new Set(outputs.map(file => signatures[file].sha256).filter(Boolean))];
            return `${outputs.length} output(s) signed with a release key${fingerprints.length === 1 ? ` (SHA-256 ${fingerprints[0]!.slice(0, 23)}…)` : ''}`;
          }
        }, abort.signal, step => {
          if (step.state === 'running') progress.report({ message: `${step.index + 1}/${pipeline.steps.length} ${describeReleaseStep(step.step)}` });
          else this.output.appendLine(`Step ${step.index + 1} ${describeReleaseStep(step.step)}: ${step.state}${step.message ? ` — ${step.message}` : ''}`);
          onStep?.({ index: step.index, type: step.step.type, state: step.state, ...(step.message ? { message: step.message } : {}) });
        });
      });
      entry.artifacts = outputs; entry.signatures = signatures;
      entry.status = result.state === 'succeeded' ? `${pipeline.name}: succeeded` : `${pipeline.name}: ${result.state} at step ${result.steps.length}`;
      outcome = { state: result.state, project: project.root, steps: result.steps.map(step => ({ type: step.step.type, state: step.state, message: step.message })), outputs };
      const message = `${pipeline.name}: ${result.state}. ${result.steps.filter(step => step.state === 'succeeded').length}/${pipeline.steps.length} steps completed.${result.error ? ` ${result.error}` : ''}`;
      if (result.state === 'failed') void vscode.window.showErrorMessage(message); else void vscode.window.showInformationMessage(message);
    }, 'Release pipeline failed');
    return outcome;
  }
  /**
   * Writes a GitHub Actions workflow that reproduces a release pipeline in CI. Never overwrites a file;
   * the signing secrets are referenced by name and their values never pass through MobileFlow.
   */
  async exportPipelineToActions(input: unknown, target?: FolderTarget): Promise<string | undefined> {
    const pipeline = validateReleasePipeline(input);
    let written: string | undefined;
    await this.operate(target, async entry => {
      const project = await detectBuildProject(entry.root); entry.project = project;
      const repositoryRoot = await findRepositoryRoot(project.root);
      if (!repositoryRoot) throw new Error(`${project.root} is not inside a Git repository. Initialize Git (or open the repository folder) before exporting a GitHub Actions workflow.`);
      const key = await this.signingProfile(project.root);
      const rendered = renderActionsWorkflow(pipeline, { project, repositoryRoot, uploadKeySha256: key?.sha256,
        ...(project.kind === 'React Native' || project.kind === 'Expo' ? { packageManager: await detectPackageManager(project.root) } : {}) });
      const file = join(repositoryRoot, ...rendered.path.split('/'));
      const decision = await vscode.window.showWarningMessage(`Create ${rendered.path} for “${pipeline.name}”?`, { modal: true,
        detail: `Project: ${project.root}\nRepository: ${repositoryRoot}\nFile: ${file}\n\nThe workflow runs on manual dispatch and on v* tags, builds with the Gradle wrapper on ubuntu-latest, verifies signatures${key ? ` against SHA-256 ${key.sha256.slice(0, 23)}…` : ''} and uploads the outputs as artifacts.\n${rendered.notes.map(note => `Note: ${note}`).join('\n')}\n\nAdd these repository secrets before running it:\n${ACTIONS_SECRETS.map(([name]) => name).join('\n')}\n\nAn existing file is never overwritten. Nothing is committed or pushed.` }, 'Create workflow file');
      if (decision !== 'Create workflow file' || this.stopped || this.cancelled) return;
      this.requireLocalTrust();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, rendered.yaml, { encoding: 'utf8', flag: 'wx' }).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${rendered.path} already exists. Delete or rename it first; MobileFlow never overwrites a workflow file.`);
        throw error;
      });
      written = file; entry.status = 'GitHub Actions workflow created';
      this.output.appendLine(`\nCreated ${file} from “${pipeline.name}”.\n${rendered.notes.map(note => `Note: ${note}`).join('\n')}\n`
        + 'Add these repository secrets in GitHub (Settings → Secrets and variables → Actions). MobileFlow never handles their values:\n'
        + ACTIONS_SECRETS.map(([name, description]) => `  ${name}: ${description}`).join('\n')
        + `\n${key ? `Your upload keystore: ${key.storeFile} (alias "${key.alias}").\n` : ''}`
        + 'Ready-made GitHub CLI commands are in the MobileFlow README under "GitHub Actions export". Then commit the workflow file and push, or run it from the Actions tab.');
      this.output.show(true);
      void vscode.window.showInformationMessage(`Created ${rendered.path}. Add the four MOBILEFLOW_UPLOAD_* secrets (see the build output), then commit and push.`, 'Open workflow file')
        .then(choice => { if (choice && !this.stopped) void vscode.window.showTextDocument(vscode.Uri.file(file)); });
    }, 'Export failed');
    return written;
  }
  private async applyVersionEdits(plan: VersionBumpPlan): Promise<void> {
    this.requireLocalTrust();
    // Refuse to overwrite a file that changed while the confirmation was open.
    for (const edit of plan.edits) if (await readFile(edit.file, 'utf8') !== edit.before) throw new Error(`${edit.file} changed while the version update was pending. Nothing was written; try again.`);
    for (const edit of plan.edits) await writeFile(edit.file, edit.after, 'utf8');
  }
  /** The highest iOS build number archived here, kept next to the Android history under its own key. */
  private iosHistory(root: string): ReleaseRecord | undefined {
    const saved = this.history?.get(); if (!saved || typeof saved !== 'object') return;
    const record = (saved as Record<string, ReleaseRecord>)[`${this.key(root)}#ios`];
    return record && Number.isSafeInteger(record.versionCode) && typeof record.builtAt === 'string' ? record : undefined;
  }
  private async recordIosBuild(root: string, build: number, name?: string): Promise<void> {
    if (!this.history || (this.iosHistory(root)?.versionCode ?? 0) >= build) return;
    const saved = this.history.get();
    const all = { ...(saved && typeof saved === 'object' ? saved as Record<string, ReleaseRecord> : {}), [`${this.key(root)}#ios`]: { versionCode: build, versionName: name, builtAt: new Date().toISOString() } };
    try { await this.history.set(all); } catch (error) { this.output.appendLine(`Could not save iOS build history: ${error instanceof Error ? error.message : String(error)}`); }
  }
  /**
   * Bumps the iOS version and build number. The build number is raised above the current one, the highest
   * archived here and, with an App Store Connect key, the highest uploaded build. Files change only after a confirmation.
   */
  async bumpIosVersion(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      const ios = await detectIosTarget(entry.root);
      if (!ios) throw new Error('No iOS app was found in this folder.');
      entry.ios = ios;
      const current = await readIosVersion(ios), local = this.iosHistory(ios.root);
      let remote: number | undefined, remoteNote = 'not checked (no App Store Connect key)';
      const key = this.secrets ? await loadAscKey(this.secrets) : undefined;
      if (key) {
        const bundleIds = await detectIosBundleIds(ios);
        if (bundleIds.length !== 1) remoteNote = `not checked (${bundleIds.length ? 'several bundle IDs' : 'bundle ID not found'})`;
        else {
          try {
            const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading uploaded builds from App Store Connect\u2026', cancellable: true }, async (_progress, cancellation) => {
              const abort = new AbortController(); cancellation.onCancellationRequested(() => abort.abort()); return highestUploadedBuild(key, bundleIds[0], { fetch: this.fetchImpl, signal: abort.signal });
            });
            remote = found.build; remoteNote = !found.app ? `no app with bundle ID ${bundleIds[0]} yet` : found.build === undefined ? 'no builds uploaded yet' : `highest uploaded build ${found.build}`;
          } catch (error) { remoteNote = `not checked (${error instanceof Error ? error.message : String(error)})`; this.output.appendLine(`App Store Connect build check skipped: ${remoteNote}`); }
        }
      }
      if (this.stopped || this.cancelled) return;
      const used = Math.max(local?.versionCode ?? 0, remote ?? 0), next = Math.max(current.build ?? 0, used) + 1;
      const preview = (kind: BumpKind) => { try { return `${bumpVersionName(current.name, kind)} (${next})`; } catch { return undefined; } };
      const choices = ([['build', 'Build number only'], ['patch', 'Patch'], ['minor', 'Minor'], ['major', 'Major']] as [BumpKind, string][])
        .map(([bump, label]) => ({ bump, label, description: preview(bump) })).filter(choice => choice.description);
      if (!choices.length) throw new Error(`No iOS version to bump was found in ${current.source}.`);
      const picked = await vscode.window.showQuickPick(choices, { placeHolder: `Current iOS version ${current.name ?? 'unknown'} (${current.build ?? 'no build number'}). Choose the new version.` });
      if (!picked || this.stopped || this.cancelled) return;
      const plan = await planIosVersionBump(ios, picked.bump, used);
      const decision = await vscode.window.showWarningMessage(`Update ${basename(ios.root)} to iOS version ${plan.to.name} (${plan.to.code})?`, { modal: true,
        detail: `Project: ${ios.root}\nFrom: ${plan.from.name ?? 'unknown'} (${plan.from.code ?? 'no build number'})\nTo: ${plan.to.name} (${plan.to.code})\nHighest build archived here: ${local ? `${local.versionCode} (${local.builtAt.slice(0, 10)})` : 'none recorded'}\nApp Store Connect: ${remoteNote}\n\nFiles to change (version values only):\n${plan.edits.map(edit => edit.file).join('\n')}\n\nCommit or back up first if you want to undo this easily.` }, 'Update version');
      if (decision !== 'Update version' || this.stopped || this.cancelled) return;
      await this.applyVersionEdits(plan);
      entry.status = `iOS version ${plan.to.name} (${plan.to.code})`;
      this.output.appendLine(`\niOS version updated for ${ios.root}: ${plan.from.name ?? 'unknown'} (${plan.from.code ?? '-'}) to ${plan.to.name} (${plan.to.code})\n${plan.edits.map(edit => `Changed: ${edit.file}`).join('\n')}`);
      void vscode.window.showInformationMessage(`iOS version updated to ${plan.to.name} (${plan.to.code}).`);
    }, 'iOS version update failed');
  }
  private async writeVersionBump(entry: FolderEntry, project: BuildProject, plan: VersionBumpPlan): Promise<void> {
    await this.applyVersionEdits(plan);
    entry.release = await this.inspectRelease(project);
    entry.status = `Version ${plan.to.name} (${plan.to.code})`;
    this.output.appendLine(`\nVersion updated for ${project.root}: ${plan.from.name ?? 'unknown'} (${plan.from.code ?? '-'}) → ${plan.to.name} (${plan.to.code})\n${plan.edits.map(edit => `Changed: ${edit.file}`).join('\n')}`);
  }
  /** Uploads a release AAB to Google Play. All prompts and checks run before any network request. */
  async publishToPlay(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep Google Play credentials.');
      const project = await detectBuildProject(entry.root); entry.project = project;
      const built = entry.artifacts.filter(file => /\.aab$/i.test(file));
      const bundles = built.length ? built : await findBuildApks(project, 'release-aab');
      const release = await this.inspectRelease(project), key = await this.signingProfile(project.root);
      const sdkPath = vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath');
      const result = await publishToPlay({ project, bundles, versionCode: release?.versionCode, uploadKeySha256: key?.sha256, secrets: this.secrets, output: this.output, fetch: this.fetchImpl,
        verify: async file => {
          try { return await verifyArtifact(file, await this.findTools(sdkPath), this.processes); }
          catch (error) { this.output.appendLine(`Local signature check skipped: ${error instanceof Error ? error.message : String(error)}`); }
        } });
      if (result) entry.status = `Published ${result.versionCode} to Play ${result.track}`;
    }, 'Publish failed');
  }
  async managePlayRollout(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep Google Play credentials.');
      const project = await detectBuildProject(entry.root); entry.project = project;
      const summary = await manageRollout({ project, secrets: this.secrets, output: this.output, fetch: this.fetchImpl });
      if (summary) entry.status = 'Google Play rollout updated';
    }, 'Rollout change failed');
  }
  /** Read-only check of certificates, profiles, bundle IDs and devices against this app's bundle ID. */
  async checkIosSigning(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep App Store Connect credentials.');
      const ios = await detectIosTarget(entry.root);
      if (!ios) throw new Error('No iOS app was found in this folder. Choose an Xcode project or a Flutter, React Native or Expo app with an ios/ folder.');
      entry.ios = ios;
      const report = await checkIosSigning({ root: ios.root, bundleIds: await detectIosBundleIds(ios), secrets: this.secrets, output: this.output, fetch: this.fetchImpl });
      if (report) { const problems = report.issues.filter(issue => issue.severity === 'error').length; entry.status = problems ? `iOS signing: ${problems} problem(s)` : report.issues.length ? `iOS signing: ${report.issues.length} warning(s)` : 'iOS signing: OK'; }
    }, 'iOS signing check failed');
  }
  /** Registers a connected or typed iOS device in the Apple Developer account after a confirmation. */
  async registerIosDevice(connected: { name: string; udid: string }[] = []): Promise<void> {
    if (this.stopped) return;
    try { if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep App Store Connect credentials.'); await registerIosDevice({ connected, secrets: this.secrets, output: this.output, fetch: this.fetchImpl }); }
    catch (error) { this.report(error); }
  }
  async manageAppStoreAccess(): Promise<void> {
    if (this.stopped) return;
    try { if (!this.secrets) throw new Error('Secure storage is unavailable.'); await manageAppStoreAccess(this.secrets, this.output); }
    catch (error) { this.report(error); }
  }
  /** Uploads store listing text and images from the fastlane supply layout after a confirmation. */
  async syncPlayListing(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep Google Play credentials.');
      const project = await detectBuildProject(entry.root); entry.project = project;
      const result = await syncPlayListing({ project, secrets: this.secrets, output: this.output, fetch: this.fetchImpl });
      if (result) entry.status = 'Google Play store listing updated';
    }, 'Store listing update failed');
  }
  async managePlayAccess(): Promise<void> {
    if (this.stopped) return;
    try { if (!this.secrets) throw new Error('Secure storage is unavailable.'); await managePlayAccess(this.secrets, this.output); }
    catch (error) { this.report(error); }
  }
  /** Read-only signature check of built outputs. Missing tools skip the check instead of failing the build. */
  private async checkSignatures(entry: FolderEntry, expectedSha256?: string): Promise<void> {
    entry.signatures = {};
    let tools;
    try { tools = await this.findTools(vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath')); }
    catch (error) { this.output.appendLine(`Signature check skipped: ${error instanceof Error ? error.message : String(error)}`); return; }
    this.output.appendLine('Signature check:');
    for (const file of entry.artifacts) {
      if (this.stopped || this.cancelled) return;
      try {
        const signature = await verifyArtifact(file, tools, this.processes);
        // The upload key is injected; a different certificate means the project's Gradle setup ignored it.
        if (expectedSha256 && signature.sha256 && signature.sha256 !== expectedSha256) {
          signature.status = 'invalid'; signature.detail = `Not signed with the configured upload key (expected SHA-256 ${expectedSha256}). The project's Gradle setup may override injected signing.`;
        }
        entry.signatures[file] = signature; this.output.appendLine(signatureReport(file, signature).join('\n'));
      } catch (error) { this.output.appendLine(`${file}: signature check failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
  private async signingProfile(root: string): Promise<SigningProfile | undefined> {
    if (!this.secrets) return;
    try { return await loadSigningProfile(this.secrets, this.key(root)); }
    catch (error) { this.output.appendLine(`Could not read the saved upload key: ${error instanceof Error ? error.message : String(error)}`); }
  }
  /** Chooses or creates an upload keystore for a project and keeps its passwords in SecretStorage. */
  async setUpSigning(target?: FolderTarget): Promise<void> {
    await this.operate(target, async entry => {
      if (!this.secrets) throw new Error('Secure storage is unavailable, so MobileFlow cannot keep signing passwords.');
      const project = await detectBuildProject(entry.root); entry.project = project;
      const existing = await this.signingProfile(project.root);
      type Choice = vscode.QuickPickItem & { choice: 'existing' | 'create' | 'copy' | 'remove' };
      const choices: Choice[] = [
        ...(existing ? [{ choice: 'copy' as const, label: 'Copy upload certificate SHA-256', description: existing.sha256.slice(0, 23) + '…', detail: 'Paste it in Play Console when Google asks for your upload certificate.' }] : []),
        { choice: 'existing', label: existing ? 'Use a different keystore…' : 'Use an existing keystore…', detail: 'A .jks, .keystore or .p12 file you already sign this app with.' },
        { choice: 'create', label: 'Create a new upload keystore…', detail: 'For apps that use Play App Signing: Google keeps the app signing key, you sign uploads with this key.' },
        ...(existing ? [{ choice: 'remove' as const, label: 'Stop using this upload key', detail: 'Forgets the passwords saved in VS Code. The keystore file is not touched.' }] : [])
      ];
      const picked = await vscode.window.showQuickPick(choices, { placeHolder: existing ? `Upload key "${existing.alias}" is set up for ${basename(project.root)}` : `Release signing for ${basename(project.root)}. Passwords are kept in VS Code's encrypted secret storage.` });
      if (!picked || this.stopped || this.cancelled) return;
      if (picked.choice === 'copy' && existing) { await vscode.env.clipboard.writeText(existing.sha256); void vscode.window.showInformationMessage('Upload certificate SHA-256 copied.'); return; }
      if (picked.choice === 'remove') {
        if (await vscode.window.showWarningMessage(`Stop using upload key "${existing!.alias}" for ${basename(project.root)}?`, { modal: true, detail: `Release builds will use the project’s own signingConfig again. The saved passwords are deleted from VS Code; the keystore file stays at ${existing!.storeFile}.` }, 'Stop using key') !== 'Stop using key') return;
        await deleteSigningProfile(this.secrets, this.key(project.root)); entry.uploadKey = undefined;
        this.output.appendLine(`\nUpload key removed for ${project.root}. The keystore file was not changed.`); return;
      }
      const tools = await this.findTools(vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath'));
      const ask = (prompt: string, options: vscode.InputBoxOptions = {}) => vscode.window.showInputBox({ prompt, ignoreFocusOut: true, ...options });
      let profile: SigningProfile;
      if (picked.choice === 'existing') {
        const file = (await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectMany: false, title: 'Choose the upload keystore', openLabel: 'Use keystore', filters: { Keystores: ['jks', 'keystore', 'p12', 'pfx'] } }))?.[0];
        if (!file || this.stopped) return; if (file.scheme !== 'file') throw new Error('Choose a local keystore file.');
        const alias = await ask('Key alias', { value: 'upload' }); if (!alias) return;
        const storePassword = await ask('Keystore password', { password: true }); if (!storePassword) return;
        let keyPassword = storePassword, entryInfo;
        try { entryInfo = await inspectKeystore(tools.keytool, file.fsPath, alias, storePassword, keyPassword, this.processes); }
        catch (error) {
          // Older JKS keystores can have a separate key password.
          if (!(error instanceof Error) || !/key password is incorrect/.test(error.message)) throw error;
          const separate = await ask(`Key password for "${alias}" (this keystore uses a separate key password)`, { password: true }); if (!separate) return;
          keyPassword = separate; entryInfo = await inspectKeystore(tools.keytool, file.fsPath, alias, storePassword, keyPassword, this.processes);
        }
        profile = { storeFile: file.fsPath, alias, storePassword, keyPassword, subject: entryInfo.subject, sha256: entryInfo.sha256 };
      } else {
        const target = await vscode.window.showSaveDialog({ title: 'Save the new upload keystore (outside the project, and back it up)', saveLabel: 'Create keystore', filters: { Keystores: ['jks'] },
          defaultUri: vscode.Uri.file(join(homedir(), `${basename(project.root).replace(/[^\w.-]/g, '-')}-upload.jks`)) });
        if (!target || this.stopped) return; if (target.scheme !== 'file') throw new Error('Choose a local file.');
        const inside = relative(project.root, target.fsPath);
        if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error('Save the keystore outside the project folder so it is never committed to version control.');
        const alias = await ask('Key alias', { value: 'upload' }); if (!alias) return;
        const password = await ask('Keystore password (at least 8 characters)', { password: true, validateInput: value => value.length >= 8 ? undefined : 'Use at least 8 characters.' }); if (!password) return;
        if (await ask('Confirm the keystore password', { password: true, validateInput: value => value === password ? undefined : 'The passwords do not match.' }) !== password) return;
        const name = await ask('Your name or your team’s name for the certificate (CN)'); if (!name) return;
        const organization = await ask('Organization (optional)') ?? '';
        const country = await ask('Two-letter country code (optional, such as KE)') ?? '';
        const created = await createUploadKeystore(tools.keytool, { storeFile: target.fsPath, alias, password, name, organization: organization || undefined, country: country || undefined }, this.processes);
        profile = { storeFile: target.fsPath, alias, storePassword: password, keyPassword: password, subject: created.subject, sha256: created.sha256 };
      }
      if (this.stopped) return;
      await saveSigningProfile(this.secrets, this.key(project.root), profile); entry.uploadKey = summarize(profile);
      this.output.appendLine(`\nUpload key set up for ${project.root}\nKeystore: ${profile.storeFile}\nAlias: ${profile.alias}\nCertificate: ${profile.subject}\nSHA-256: ${profile.sha256}\n`
        + 'Release builds from MobileFlow now sign with this key. Passwords are stored in VS Code secret storage only.\n'
        + 'This is your upload key. With Play App Signing, Google holds the app signing key and you sign uploads with this one. For a new app, register this certificate when you enrol; for an existing app, ask Play Console for an upload key reset if you are replacing a key.\n'
        + 'Back up the keystore file and its password somewhere safe. MobileFlow cannot recover them.');
      this.output.show(true);
      const action = await vscode.window.showInformationMessage(`Upload key "${profile.alias}" is ready. Back up the keystore file and password.`, 'Copy SHA-256');
      if (action === 'Copy SHA-256') await vscode.env.clipboard.writeText(profile.sha256);
    }, 'Signing setup failed');
  }
  /** Verifies any APK or AAB the user picks. Read-only; it does not need a project or a trusted workspace. */
  async verifySignature(): Promise<void> {
    if (this.stopped) return;
    try {
      const picked = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, title: 'Choose an APK or AAB to verify', openLabel: 'Verify signature', filters: { 'Android packages': ['apk', 'aab'] } });
      const file = picked?.[0]; if (!file || this.stopped) return;
      if (file.scheme !== 'file') throw new Error('Choose a local APK or AAB file.');
      const tools = await this.findTools(vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath'));
      const signature = await verifyArtifact(file.fsPath, tools, this.processes); if (this.stopped) return;
      this.output.appendLine(`\nSignature check:\n${signatureReport(file.fsPath, signature).join('\n')}`); this.output.show(true);
      const message = `${basename(file.fsPath)}: ${signatureLabel(signature)}${signature.sha256 ? ` · SHA-256 ${signature.sha256.slice(0, 23)}…` : ''}`;
      if (signature.status === 'release') void vscode.window.showInformationMessage(message); else void vscode.window.showWarningMessage(message);
    } catch (error) { this.report(error); }
  }
  /** Passive: reads build files only. Failures go to the output channel, never into the tree. */
  private async inspectRelease(project: BuildProject): Promise<ReleaseSetup | undefined> {
    try { return await inspectReleaseSetup(project); }
    catch (error) { this.output.appendLine(`Release setup for ${project.root}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  async showReleaseSetup(target?: FolderTarget): Promise<void> {
    await this.restore(); if (this.stopped) return;
    if (this.busy) { void vscode.window.showInformationMessage('Finish or cancel the current operation before checking release setup.'); return; }
    try {
      const entry = await this.resolveTarget(target); if (!entry || this.stopped) return;
      if (!entry.project) throw new Error('Release setup applies to an app project root. This folder only offers existing APKs.');
      entry.release = await inspectReleaseSetup(entry.project); this.changed.fire();
      this.output.appendLine(`\nRelease setup for ${entry.root} (${entry.project.kind}):\n${releaseReport(entry.release).join('\n')}\nNothing was changed. Passwords and key material are never shown.`);
      this.output.show(true);
    } catch (error) { this.report(error); }
  }
  cancel(): void { if (this.busy) { this.cancelled = true; this.runner.cancel(); } }
  showOutput(): void { this.output.show(true); }
  async reveal(file: unknown): Promise<void> {
    if (typeof file !== 'string' || ![...this.folders.values()].some(entry => entry.artifacts.includes(file))) return;
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
  }
  private report(error: unknown): void {
    if (this.stopped) return;
    const message = error instanceof Error ? error.message : String(error); this.output.appendLine(message); this.output.show(true);
    void vscode.window.showErrorMessage(`MobileFlow build: ${message}`);
  }
  dispose(): void { this.stopped = true; this.runner.dispose(); if (this.ownsProcesses) this.processes.dispose?.(); this.changed.dispose(); }
}
