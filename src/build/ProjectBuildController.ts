import * as vscode from 'vscode';
import { basename, isAbsolute } from 'node:path';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { BuildVariant, BuildProject, detectBuildProject, findBuildApks, planBuild, planExpoAndroidSetup } from './projectBuild';
import { BuildTaskRunner } from './BuildTaskRunner';
import { inspectReleaseSetup, releaseReport, releaseSummary, ReleaseSetup } from './releaseSetup';
import { BumpKind, bumpVersionName, planVersionBump, ReleaseRecord, reuseWarning } from './versionBump';
import { CommandCancelled, ProcessExecutor, ProcessRunner } from '../utils/processRunner';
import { ArtifactSignature, findSignatureTools, SignatureTools, signatureLabel, signatureReport, verifyArtifact } from './artifactSignature';

interface BuildRow { label: string; description?: string; icon: string; command?: vscode.Command; folder?: string; projectNode?: boolean }
interface FolderEntry { root: string; project?: BuildProject; release?: ReleaseSetup; signatures?: Record<string, ArtifactSignature>; status: string; artifacts: string[]; available: boolean }
export interface ProjectFolderStore { get(): unknown; set(folders: string[]): PromiseLike<void> }
export interface ReleaseHistoryStore { get(): unknown; set(history: Record<string, ReleaseRecord>): PromiseLike<void> }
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
  constructor(private readonly output: vscode.OutputChannel, private readonly store?: ProjectFolderStore, processes?: ProcessExecutor,
    private readonly findTools: (sdkPath?: string) => Promise<SignatureTools> = findSignatureTools, private readonly history?: ReleaseHistoryStore) {
    this.ownsProcesses = !processes; this.processes = processes ?? new ProcessRunner();
  }
  private key(root: string): string { return process.platform === 'win32' ? root.toLowerCase() : root; }
  getChildren(parent?: BuildRow): BuildRow[] {
    if (!parent) return [...this.folders.values()].map(entry => ({ label: basename(entry.root), description: `${entry.project?.kind ?? 'APK folder'} · ${entry.status}`, icon: 'folder', folder: entry.root, projectNode: true }));
    if (!parent.projectNode || !parent.folder) return [];
    const entry = this.folders.get(this.key(parent.folder)); if (!entry) return [];
    const target = vscode.Uri.file(entry.root);
    const action = (label: string, icon: string, command: string, args: unknown[] = [target]): BuildRow => ({ label, icon, folder: entry.root, command: { command, title: label, arguments: args } });
    if (this.busy) return [{ label: entry.status, icon: this.active === entry ? 'loading~spin' : 'info', folder: entry.root },
      ...(this.active === entry ? [action('Cancel build', 'debug-stop', 'mobileflow.cancelProjectBuild', [])] : [{label:'Another project operation is in progress',icon:'info'}])];
    const release = entry.available && entry.project ? entry.release : undefined;
    return [
      { label: entry.status, icon: 'info', folder: entry.root },
      ...(release ? [action(releaseSummary(release), release.signing === 'release-key' && !release.problems.length ? 'pass' : 'warning', 'mobileflow.showReleaseSetup')] : []),
      action('Install APK file…', 'file', 'mobileflow.installApk', []),
      ...(entry.available ? [action('Install APK from this folder…', 'package', 'mobileflow.installApkFromFolder')] : []),
      action('Install APK from another folder…', 'folder-opened', 'mobileflow.installApkFromFolder', []),
      ...(!entry.available ? [{label:'Folder unavailable; add its new location',icon:'info'}]
        : !entry.project ? [{label:'Building requires an app project root',icon:'info'}]
        : [action(entry.project.needsAndroidSetup ? 'Prepare Android & build APK…' : 'Build APK · Debug', 'play', 'mobileflow.buildProject')]),
      ...(entry.available && entry.project ? [action('Build APK · Release', 'package', 'mobileflow.buildReleaseApk'), action('Build AAB · Release (Google Play)', 'package', 'mobileflow.buildReleaseAab'), action('Bump version…', 'arrow-up', 'mobileflow.bumpVersion')] : []),
      ...(entry.available && entry.project?.needsAndroidSetup ? [action('Prepare Expo Android project…', 'tools', 'mobileflow.prepareAndroidProject')] : []),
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
    if (entry.project) entry.release = await this.inspectRelease(entry.project);
    entry.status = entry.project?.needsAndroidSetup ? 'Android setup required' : entry.project ? 'Ready to build or install' : 'Ready to find and install existing APKs';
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
  private async operate(target: FolderTarget | undefined, action: (entry: FolderEntry) => Promise<void>, failure: string): Promise<void> {
    await this.restore();
    if (this.busy || this.stopped) { if (!this.stopped) void vscode.window.showInformationMessage('A MobileFlow project operation is already running. Finish or cancel it first.'); return; }
    this.busy = true; this.cancelled = false;
    let entry: FolderEntry | undefined;
    try {
      this.requireLocalTrust(); entry = await this.resolveTarget(target); if (!entry || this.stopped || this.cancelled) return;
      this.active = entry; entry.status = 'Preparing…'; this.changed.fire(); await action(entry);
    } catch (error) {
      if (entry) entry.status = error instanceof CommandCancelled ? 'Build cancelled' : failure;
      if (error instanceof CommandCancelled) this.output.appendLine('Operation cancelled. Completed build outputs or downloaded dependencies may remain.');
      else this.report(error);
    } finally {
      if (entry && this.cancelled) entry.status = 'Build cancelled';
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
      const format = variant === 'release-aab' ? 'AAB' : 'APK';
      const mode = variant === 'debug-apk' ? 'debug' : 'release';
      const buildName = `${mode} ${format}`;
      const button = `Build ${format}`;
      const sdkPath = vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath');
      const plan = await planBuild(project, process.platform, process.env, sdkPath, variant), command = [plan.command, ...plan.args].join(' ');
      entry.release = await this.inspectRelease(project); this.changed.fire();
      const reused = mode === 'release' ? reuseWarning(entry.release?.versionCode, this.releaseHistory(project.root)) : undefined;
      const signing = (entry.release ? releaseReport(entry.release).filter(line => !line.startsWith('Version:')).join('\n') : 'Release signing could not be inspected.') + (reused ? `\nWarning: ${reused}` : '');
      const decision = await vscode.window.showWarningMessage(`Build ${project.kind} Android ${buildName}?`, { modal: true,
        detail: `Project: ${project.root}\nWorking folder: ${plan.directory}\nAndroid SDK: ${plan.env?.ANDROID_HOME ?? 'inherited environment or project configuration'}\nCommand: ${command}\n\nOnly continue if you trust this folder and its build scripts. The build executes project and dependency code, writes build outputs and may download Gradle/SDK dependencies. MobileFlow does not install global tools or install, launch or clear apps on devices.${mode === 'release' ? '\nRelease builds use the project’s existing signing configuration:\n' + signing + '\nMobileFlow does not create signing keys or verify the built file’s signature. An AAB cannot be installed directly on a device. Nothing is uploaded or published.' : ''}${(mode === 'debug' && (project.kind === 'React Native' || project.kind === 'Expo')) ? '\nReact Native debug apps normally require Metro when launched. Metro is not started by this build.' : ''}` }, button);
      if (decision !== button || this.stopped || this.cancelled) return;
      this.requireLocalTrust(); entry.status = `Building ${buildName}…`; this.changed.fire();
      this.output.appendLine(`\n${new Date().toISOString()} — ${project.kind} Android ${buildName} build\nProject: ${project.root}\nWorking folder: ${plan.directory}\nAndroid SDK: ${plan.env?.ANDROID_HOME ?? 'inherited environment or project configuration'}\nCommand: ${command}\nCompiler output: MobileFlow task terminal.`);
      await this.runner.run(plan); if (this.stopped || this.cancelled) return;
      if (mode === 'release') await this.recordRelease(project.root, entry.release);
      entry.artifacts = await findBuildApks(project, variant); entry.signatures = undefined; if (this.stopped || this.cancelled) return;
      entry.status = entry.artifacts.length ? 'Build succeeded' : `Build succeeded · locate ${format} in terminal`;
      this.output.appendLine(`Build exited successfully.${entry.artifacts.length ? `\n${format} outputs:\n${entry.artifacts.join('\n')}` : `\nNo ${format} found in conventional app output folders. Check the task terminal for custom module or variant outputs.`}`);
      if (mode === 'release' && entry.artifacts.length) { entry.status = 'Checking signature…'; this.changed.fire(); await this.checkSignatures(entry); entry.status = 'Build succeeded'; if (this.stopped || this.cancelled) return; }
      if (entry.artifacts.length) {
        const artifact = entry.artifacts[0];
        const checked: ArtifactSignature[] = Object.values(entry.signatures ?? {});
        const signing = mode === 'debug' ? 'Debug builds use the debug key.'
          : !checked.length ? 'The signature could not be checked; see the build output.'
          : checked.every(signature => signature.status === 'release') ? 'Signed with a release key; see the build output for the SHA-256 fingerprint.'
          : `Warning: ${[...new Set(checked.filter(signature => signature.status !== 'release').map(signatureLabel))].join(', ')}. Google Play will not accept it.`;
        void vscode.window.showInformationMessage(`Android ${buildName} build succeeded. ${entry.artifacts.length} ${format} output(s) found. ${signing}`, `Show ${format}`).then(choice => { if (choice === `Show ${format}` && !this.stopped) void this.reveal(artifact); });
      } else void vscode.window.showInformationMessage(`Build succeeded; check the task terminal for ${format} locations.`);
    }, 'Build failed');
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
      this.requireLocalTrust();
      // Refuse to overwrite a file that changed while the dialog was open.
      for (const edit of plan.edits) if (await readFile(edit.file, 'utf8') !== edit.before) throw new Error(`${edit.file} changed while the version update was pending. Nothing was written; try again.`);
      for (const edit of plan.edits) await writeFile(edit.file, edit.after, 'utf8');
      entry.release = await this.inspectRelease(project);
      entry.status = `Version ${plan.to.name} (${plan.to.code})`;
      this.output.appendLine(`\nVersion updated for ${project.root}: ${plan.from.name ?? 'unknown'} (${plan.from.code ?? '-'}) → ${plan.to.name} (${plan.to.code})\n${plan.edits.map(edit => `Changed: ${edit.file}`).join('\n')}`);
      void vscode.window.showInformationMessage(`Version updated to ${plan.to.name} (${plan.to.code}).`);
    }, 'Version update failed');
  }
  /** Read-only signature check of built outputs. Missing tools skip the check instead of failing the build. */
  private async checkSignatures(entry: FolderEntry): Promise<void> {
    entry.signatures = {};
    let tools;
    try { tools = await this.findTools(vscode.workspace.getConfiguration('mobileflow').get<string>('sdkPath')); }
    catch (error) { this.output.appendLine(`Signature check skipped: ${error instanceof Error ? error.message : String(error)}`); return; }
    this.output.appendLine('Signature check:');
    for (const file of entry.artifacts) {
      if (this.stopped || this.cancelled) return;
      try { const signature = await verifyArtifact(file, tools, this.processes); entry.signatures[file] = signature; this.output.appendLine(signatureReport(file, signature).join('\n')); }
      catch (error) { this.output.appendLine(`${file}: signature check failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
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
