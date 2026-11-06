import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import type { ReleaseSnapshot } from '../src/views/ReleaseDashboardProvider';

class Emitter {
  listeners = new Set<() => void>();
  event = (listener: () => void) => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
  fire() { for (const listener of this.listeners) listener(); }
  dispose() { this.listeners.clear(); }
}
const originalLoad = (Module as any)._load;
(Module as any)._load = function(id: string, ...args: unknown[]) {
  if (id === 'vscode') return { EventEmitter: Emitter, Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }) },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 }, TreeItem: class { constructor(public label: string, public collapsibleState: number) {} }, ThemeIcon: class {} };
  return originalLoad.call(this, id, ...args);
};
const { releaseRows, ReleaseDashboardProvider } = require('../src/views/ReleaseDashboardProvider') as typeof import('../src/views/ReleaseDashboardProvider');
(Module as any)._load = originalLoad;
const snapshot = (): ReleaseSnapshot => ({ root: '/apps/demo', kind: 'Expo', available: true, status: 'Ready', artifacts: [] });

test('release dashboard separates local evidence from store state and exposes confirmed actions', () => {
  const value = snapshot();
  value.release = { versionName: '1.2.0', versionCode: 12, signing: 'release-key', problems: [], notes: [] };
  value.history = { versionCode: 11, builtAt: '2026-11-06T00:00:00Z' };
  value.profiles = [{ name: 'preview', android: 'Internal preview', ios: 'iOS Simulator' }];
  const project = releaseRows(value), children = project.children!;
  assert.equal(children.find(row => row.label === 'Local version')?.description, '1.2.0 (12)');
  assert.match(children.find(row => row.label === 'Highest locally built version code')!.tooltip!, /not an upload/);
  assert.match(children.find(row => row.label === 'Android signing configuration')!.description!, /verification still required/);
  const stores = children.find(row => row.label === 'Distribution')!;
  assert.equal(stores.children?.length, 2);
  assert.ok(stores.children?.every(row => row.description?.includes('unverified')));
  assert.equal(children.find(row => row.label === 'Build with EAS profile…')?.command?.command, 'mobileflow.buildEasProfile');
  assert.equal(children.find(row => row.label === 'EAS profiles')?.children?.[0].label, 'preview');
});

test('release dashboard handles missing folders, configuration errors and removed artifacts', () => {
  const value = snapshot(); value.available = false;
  assert.equal(releaseRows(value).children?.length, 1);
  assert.equal(releaseRows(value).children?.[0].label, 'Folder unavailable');
  value.available = true; value.easError = 'No eas.json found';
  value.artifacts = [{ file: '/apps/demo/app.aab', signature: 'release key', available: false }];
  const children = releaseRows(value).children!;
  assert.equal(children.find(row => row.label === 'Build artifacts')?.children?.[0].command, undefined);
  assert.equal(children.find(row => row.label === 'EAS profiles')?.children?.[0].description, 'No eas.json found');
  assert.match(children.find(row => row.label === 'Local version')!.description!, /Unknown/);
});

test('release dashboard refreshes on controller changes, retries failures and disposes pending reads', async () => {
  const changes = new Emitter(); let fail = false;
  const provider = new ReleaseDashboardProvider({ onDidChangeTreeData: changes.event,
    releaseSnapshots: async () => { if (fail) throw Error('failure'); return [snapshot()]; } });
  let refreshes = 0; provider.onDidChangeTreeData(() => refreshes++);
  changes.fire(); assert.equal(refreshes, 1);
  const rows = await provider.getChildren(); assert.equal(rows.length, 1);
  assert.equal(provider.getTreeItem(rows[0]).id, '/apps/demo:project');
  fail = true; assert.equal((await provider.getChildren())[0].label, 'Release data unavailable');
  fail = false; assert.equal((await provider.getChildren())[0].label, 'demo');
  const pending = provider.getChildren(); provider.dispose();
  assert.deepEqual(await pending, []); assert.equal(changes.listeners.size, 0);
  assert.deepEqual(await provider.getChildren(), []);
});
