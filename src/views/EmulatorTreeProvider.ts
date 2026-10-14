import * as vscode from 'vscode';
import { Emulator, EmulatorManager } from '../platforms/android/EmulatorManager';

export class EmulatorTreeProvider implements vscode.TreeDataProvider<Emulator>, vscode.Disposable {
  private items: Emulator[] = [];
  private readonly change = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.change.event;
  private disposed = false;
  private refreshing: Promise<void> | undefined;
  constructor(private readonly manager: EmulatorManager) {}
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.load().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }
  private async load(): Promise<void> {
    try { const items = await this.manager.list(); if (!this.disposed) this.items = items; }
    catch (error) { this.items = []; throw error; }
    finally { if (!this.disposed) this.change.fire(); }
  }
  getChildren(element?: Emulator): Emulator[] { return element ? [] : [...this.items]; }
  getTreeItem(avd: Emulator): vscode.TreeItem {
    const item = new vscode.TreeItem(avd.name);
    item.id = `avd:${avd.name}`; item.description = 'Android Virtual Device';
    item.iconPath = new vscode.ThemeIcon('vm'); item.contextValue = 'mobileflow.avd';
    item.tooltip = `${avd.name}\nUse Launch Emulator to start this Android Virtual Device.`;
    return item;
  }
  dispose(): void { this.disposed = true; this.change.dispose(); }
}
