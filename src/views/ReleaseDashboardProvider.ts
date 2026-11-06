import * as vscode from 'vscode';
import { basename } from 'node:path';
import type { ReleaseSetup } from '../build/releaseSetup';
import type { ReleaseRecord } from '../build/versionBump';

/** Deliberately excludes signing profiles, credentials and EAS environment values. */
export interface ReleaseSnapshot {
  root: string; kind?: string; available: boolean; status: string;
  release?: ReleaseSetup; error?: string; history?: ReleaseRecord;
  artifacts: { file: string; signature: string; available: boolean }[];
  profiles?: { name: string; android: string; ios: string }[]; easError?: string;
}
export interface ReleaseDashboardSource {
  releaseSnapshots(): Promise<ReleaseSnapshot[]>;
  onDidChangeTreeData: vscode.Event<void>;
}
export interface ReleaseRow {
  id: string; label: string; description?: string; tooltip?: string; icon: string;
  children?: ReleaseRow[]; command?: vscode.Command;
}
export function releaseRows(snapshot: ReleaseSnapshot): ReleaseRow {
  const root = snapshot.root;
  const row = (id: string, label: string, description: string, icon = 'info', command?: string): ReleaseRow => ({
    id: `${root}:${id}`, label, description, icon,
    ...(command ? { command: { command, title: label, arguments: [vscode.Uri.file(root)] } } : {})
  });
  const project = row('project', basename(root), snapshot.kind ?? 'APK folder', 'folder');
  project.tooltip = root;
  if (!snapshot.available) { project.children = [row('missing', 'Folder unavailable', 'Add its new location', 'warning')]; return project; }
  const children = project.children = [row('status', 'Current session', snapshot.status, 'pulse', 'mobileflow.showBuildOutput')];
  if (!snapshot.kind) { children.push(row('unsupported', 'App configuration unavailable', 'Choose an app project root', 'info')); return project; }
  const release = snapshot.release;
  children.push(row('version', 'Local version', release ? `${release.versionName ?? 'Unknown'} (${release.versionCode ?? 'unknown code'})` : 'Unknown', 'versions', 'mobileflow.bumpVersion'));
  const signing = release?.signing === 'release-key' && !release.problems.length;
  const ready = row('signing', 'Android signing configuration', signing ? 'Release key configured; artifact verification still required' : release?.signing ?? 'Unknown', signing ? 'key' : 'warning', 'mobileflow.showReleaseSetup');
  ready.tooltip = [snapshot.error, ...(release?.problems ?? []), ...(release?.notes ?? [])].filter(Boolean).join('\n') || 'Configuration inspection does not verify a built artifact.';
  children.push(ready);
  const history = snapshot.history;
  const built = row('history', 'Highest locally built version code', history ? `${history.versionCode}${history.versionName ? ` · ${history.versionName}` : ''}` : 'No recorded release build', 'history');
  built.tooltip = history ? `Recorded ${history.builtAt}. This is local build evidence, not an upload or store version.` : 'Build history records successful local release tasks only. EAS results remain in the build terminal.';
  children.push(built);
  const artifacts = row('artifacts', 'Build artifacts', `${snapshot.artifacts.length} observed this session`, 'package');
  artifacts.children = snapshot.artifacts.length ? snapshot.artifacts.map((artifact, index) => ({
    id: `${root}:artifact:${index}`, label: basename(artifact.file), description: artifact.available ? artifact.signature : 'File no longer available',
    tooltip: `${artifact.file}\nSignature describes the last check this session. Verify again if the file changed.`, icon: artifact.available ? 'package' : 'warning',
    ...(artifact.available ? { command: { command: 'mobileflow.revealBuildArtifact', title: 'Reveal artifact', arguments: [artifact.file] } } : {})
  })) : [row('no-artifacts', 'No local artifacts recorded', 'Run a local build to discover outputs')];
  children.push(artifacts);
  if (snapshot.kind === 'Expo') {
    const profiles = row('eas', 'EAS profiles', snapshot.easError ? 'Configuration needs attention' : `${snapshot.profiles?.length ?? 0} configured`, snapshot.easError ? 'warning' : 'cloud');
    profiles.children = snapshot.easError ? [row('eas-error', 'Profiles unavailable', snapshot.easError, 'warning', 'mobileflow.setUpEasProfiles')] :
      snapshot.profiles?.map(profile => ({ ...row(`eas:${profile.name}`, profile.name, `Android: ${profile.android} · iOS: ${profile.ios}`, 'cloud'), tooltip: 'Configured profile only; no cloud build or submission has been verified.' }));
    children.push(profiles, row('eas-build', 'Build with EAS profile…', 'Review platform and profile', 'cloud-upload', 'mobileflow.buildEasProfile'));
  }
  const stores = row('stores', 'Distribution', 'Live store data has not been checked', 'globe');
  stores.children = [row('play', 'Google Play', 'Track versions, last upload, rollout and review: unverified'),
    row('apple', 'App Store / TestFlight', 'Versions, last upload and review: unverified')];
  children.push(stores, row('release-build', 'Build release AAB…', 'Review local build', 'package', 'mobileflow.buildReleaseAab'));
  return project;
}

/** Native tree controls inherit VS Code theme, accessibility and keyboard navigation. */
export class ReleaseDashboardProvider implements vscode.TreeDataProvider<ReleaseRow>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscription: vscode.Disposable;
  private disposed = false;
  constructor(private readonly source: ReleaseDashboardSource) {
    this.subscription = source.onDidChangeTreeData(() => this.refresh());
  }
  refresh(): void { if (!this.disposed) this.changed.fire(); }
  async getChildren(parent?: ReleaseRow): Promise<ReleaseRow[]> {
    if (this.disposed) return [];
    if (parent) return parent.children ?? [];
    try {
      const snapshots = await this.source.releaseSnapshots();
      return this.disposed ? [] : snapshots.map(releaseRows);
    } catch {
      return this.disposed ? [] : [{ id: 'release-error', label: 'Release data unavailable', description: 'Refresh to retry', icon: 'warning' }];
    }
  }
  getTreeItem(row: ReleaseRow): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label, row.children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = row.id; item.description = row.description; item.tooltip = row.tooltip ?? row.description;
    item.iconPath = new vscode.ThemeIcon(row.icon); item.command = row.command;
    return item;
  }
  dispose(): void { this.disposed = true; this.subscription.dispose(); this.changed.dispose(); }
}
