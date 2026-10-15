import * as vscode from 'vscode';
import { Device } from '../core/Device';
import { DeviceManager } from '../core/DeviceManager';

export class DeviceTreeProvider implements vscode.TreeDataProvider<Device>, vscode.Disposable {
  private readonly change = new vscode.EventEmitter<Device | undefined | void>();
  readonly onDidChangeTreeData = this.change.event;
  private readonly listener: { dispose(): void };
  constructor(private readonly manager: DeviceManager) {
    this.listener = manager.onChange(() => this.change.fire());
  }
  getChildren(element?: Device): Device[] { return element ? [] : [...this.manager.devices]; }
  getTreeItem(device: Device): vscode.TreeItem {
    const selected = this.manager.activeDevice?.id === device.id;
    const item = new vscode.TreeItem(device.name, vscode.TreeItemCollapsibleState.None);
    item.id = device.id;
    item.description = `${selected ? 'Active · ' : ''}${device.serial} · ${device.state}`;
    item.tooltip = `${device.name}\nSerial: ${device.serial}\nPlatform: ${device.platform}\nType: ${device.type}\nStatus: ${device.state}${selected ? '\nActive device' : ''}${device.platform === 'ios' ? '\nDiscovery only; authorization is unknown. No iOS actions are enabled.' : ''}${device.state === 'unauthorized' && device.platform === 'android' ? '\nUnlock the device and accept the USB debugging prompt.' : ''}`;
    item.contextValue = device.state === 'online' && device.platform === 'android' ? device.type === 'emulator' && /^emulator-[0-9]+$/.test(device.serial) ? 'mobileflow.onlineEmulator' : 'mobileflow.onlineDevice' : 'mobileflow.unavailableDevice';
    item.iconPath = new vscode.ThemeIcon(selected ? 'check' : device.type === 'emulator' ? 'vm' : 'device-mobile',
      device.state === 'online' ? undefined : new vscode.ThemeColor('disabledForeground'));
    item.command = { command: 'mobileflow.selectDevice', title: 'Select Device', arguments: [device] };
    return item;
  }
  dispose(): void { this.listener.dispose(); this.change.dispose(); }
}
