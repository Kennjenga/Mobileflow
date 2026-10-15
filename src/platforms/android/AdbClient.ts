import { ChildProcess } from 'node:child_process';
import { Device, DeviceState } from '../../core/Device';
import { checkCancelled, ProcessExecutor, ProcessResult, RunOptions } from '../../utils/processRunner';
import { ToolResolver } from './toolResolver';

export function parseAdbDevices(output: string): Device[] {
  const devices: Device[] = [];
  for (const line of output.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith('List of devices') || text.startsWith('*')) continue;
    const [serial, rawState, ...properties] = text.split(/\s+/);
    if (!serial || !rawState) continue;
    const state: DeviceState = rawState === 'device' ? 'online' : rawState === 'offline' || rawState === 'unauthorized' ? rawState : 'unknown';
    const model = properties.find(p => p.startsWith('model:'))?.slice(6).replace(/_/g, ' ');
    devices.push({ id: `android:${serial}`, serial, name: model || serial,
      platform: 'android', type: serial.startsWith('emulator-') ? 'emulator' : 'physical', state });
  }
  return devices;
}

export function deviceArgs(serial: string, args: readonly string[]): string[] {
  if (!serial || serial.startsWith('-') || /[\s\x00-\x1f]/.test(serial)) throw new Error('Invalid device serial.');
  return ['-s', serial, ...args];
}

export function validPackageId(value: string): boolean {
  return !/\s/.test(value) && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value);
}
export function validActivityClass(value: string): boolean {
  // ADB shell arguments must exclude shell expansion characters, including '$'.
  return value.length <= 255 && /^(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)$/.test(value);
}

export class AdbClient {
  constructor(private readonly resolver: ToolResolver, private readonly runner: ProcessExecutor) {}
  async discover(): Promise<Device[]> {
    const result = await this.run(['devices', '-l']);
    return parseAdbDevices(result.stdout.toString('utf8'));
  }
  async run(args: readonly string[], options?: RunOptions): Promise<ProcessResult> {
    checkCancelled(options?.signal);
    const file = await this.resolver.resolve('adb');
    checkCancelled(options?.signal);
    return this.runner.run(file, args, options);
  }
  async screenshot(serial: string, signal?: AbortSignal): Promise<Buffer> {
    const result = await this.run(deviceArgs(serial, ['exec-out', 'screencap', '-p']), { maxBuffer: 64 * 1024 * 1024, signal });
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    if (!result.stdout.subarray(0, 8).equals(signature)) throw new Error('Device returned invalid PNG screenshot data.');
    return result.stdout;
  }
  async install(serial: string, apkPath: string, signal?: AbortSignal): Promise<string> {
    const result = await this.run(deviceArgs(serial, ['install', '-r', apkPath]), { timeoutMs: 120_000, signal });
    const output = Buffer.concat([result.stdout, result.stderr]).toString('utf8');
    if (!/^Success\s*$/m.test(output)) throw new Error(`APK installation failed: ${output.trim()}`);
    return output;
  }
  async stopEmulator(serial: string, signal?: AbortSignal): Promise<void> {
    if (!/^emulator-[0-9]+$/.test(serial)) throw new Error('Stop Emulator requires an Android emulator serial.');
    await this.run(deviceArgs(serial, ['emu', 'kill']), { signal, timeoutMs: 10_000 });
  }
  async clearData(serial: string, packageId: string, signal?: AbortSignal): Promise<string> {
    if (!validPackageId(packageId)) throw new Error('Invalid Android package identifier.');
    const result = await this.run(deviceArgs(serial, ['shell', 'pm', 'clear', packageId]), { signal });
    const output = Buffer.concat([result.stdout, result.stderr]).toString('utf8');
    if (output.trim() !== 'Success') throw new Error(`Clear application data failed: ${output.trim()}`);
    return output;
  }
  async logcat(serial: string, stream: (file: string, args: readonly string[]) => ChildProcess): Promise<ChildProcess> {
    return stream(await this.resolver.resolve('adb'), deviceArgs(serial, ['logcat', '-v', 'threadtime']));
  }
  async launch(serial: string, packageId: string, signal?: AbortSignal, activity?: string): Promise<string> {
    if (!validPackageId(packageId)) throw new Error('Invalid Android package identifier.');
    let component: string;
    if (activity !== undefined) {
      // Also validate at this API boundary; workflows are not the only possible caller.
      if (!validActivityClass(activity)) throw new Error('Invalid Android activity class.');
      component = `${packageId}/${activity}`;
    } else {
      const resolved = await this.run(deviceArgs(serial, ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', packageId]), { signal });
      const candidates = resolved.stdout.toString('utf8').trim().split(/\r?\n/);
      const found = candidates.find(line => { const [pkg, activity, extra] = line.split('/'); return pkg === packageId && !!activity && extra === undefined && validActivityClass(activity); });
      if (!found) throw new Error(`No launcher activity found for ${packageId}. Supply its activity class, such as .MainActivity, or choose an app with a launcher.`);
      component = found;
    }
    const result = await this.run(deviceArgs(serial, ['shell', 'am', 'start', '-W', '-n', component]), { signal });
    const text = Buffer.concat([result.stdout, result.stderr]).toString('utf8');
    if (!/^Status: ok\s*$/m.test(text) || /Error:|Exception|Permission Denial/i.test(text)) throw new Error(`App launch failed: ${text.trim()}`);
    return text;
  }
  async stopApp(serial: string, packageId: string, signal?: AbortSignal): Promise<void> {
    if (!validPackageId(packageId)) throw new Error('Invalid Android package identifier.');
    await this.checkPackage(serial, packageId, signal);
    await this.run(deviceArgs(serial, ['shell', 'am', 'force-stop', packageId]), { signal });
  }
  async checkPackage(serial: string, packageId: string, signal?: AbortSignal): Promise<void> {
    if (!validPackageId(packageId)) throw new Error('Invalid Android package identifier.');
    const result = await this.run(deviceArgs(serial, ['shell', 'pm', 'path', packageId]), { signal });
    if (!/^package:/m.test(result.stdout.toString('utf8'))) throw new Error(`App ${packageId} is not installed on ${serial}. Install it before running this workflow.`);
  }
  async metadata(serial: string, signal?: AbortSignal): Promise<Record<string, string>> {
    const data: Record<string, string> = {};
    for (const property of ['ro.product.model', 'ro.build.version.release', 'ro.build.version.sdk']) {
      const result = await this.run(deviceArgs(serial, ['shell', 'getprop', property]), { signal });
      data[property] = result.stdout.toString('utf8').trim();
    }
    return data;
  }
  async boundedLogs(serial: string, lines: number, signal?: AbortSignal): Promise<string> {
    if (!Number.isInteger(lines) || lines < 1 || lines > 1000) throw new Error('Choose 1–1000 log lines.');
    const result = await this.run(deviceArgs(serial, ['logcat', '-d', '-t', String(lines), '-v', 'threadtime']), { signal, maxBuffer: 4 * 1024 * 1024 });
    return result.stdout.toString('utf8');
  }
}
