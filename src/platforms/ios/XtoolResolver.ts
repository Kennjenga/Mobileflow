import { isAbsolute, posix } from 'node:path';
import { DeviceError } from '../../utils/deviceError';
import { ProcessExecutor } from '../../utils/processRunner';
export interface XtoolSettings { enabled?: boolean; path?: string; distribution?: string; pythonPath?: string; }
export interface XtoolRuntime { kind: 'local' | 'wsl'; tool: string; python: string; agent: string; distribution?: string; }
const cleanPath = (value: string) => value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
export class XtoolResolver {
  private cached?: { key: string; runtime: XtoolRuntime };
  constructor(private readonly settings: () => XtoolSettings, private readonly executor: ProcessExecutor,
    private readonly agent: string, private readonly host = process.platform) {}
  get enabled(): boolean { return this.settings().enabled === true; }
  async resolve(): Promise<XtoolRuntime> {
    const config = this.settings();
    if (!config.enabled) throw new DeviceError('runtimeUnavailable', 'iOS discovery is disabled. Enable MobileFlow iOS discovery after configuring xtool.');
    const wsl = this.host === 'win32';
    const tool = config.path ?? '';
    const python = config.pythonPath || '/usr/bin/python3';
    if (!tool || !cleanPath(tool) || !(wsl ? posix.isAbsolute(tool) : isAbsolute(tool)))
      throw new DeviceError('toolMissing', 'Set MobileFlow iOS xtoolPath to an absolute executable path (inside WSL on Windows). No tools are installed automatically.');
    if (!cleanPath(python) || !(wsl ? posix.isAbsolute(python) : isAbsolute(python)))
      throw new DeviceError('runtimeUnavailable', 'Set MobileFlow iOS pythonPath to an absolute Python 3 executable path.');
    if (!wsl && this.host !== 'linux' && this.host !== 'darwin')
      throw new DeviceError('runtimeUnavailable', 'This xtool host platform is not supported.');
    const distribution = config.distribution;
    if (wsl && (!distribution || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(distribution) || /^docker-desktop(?:-data)?$/i.test(distribution)))
      throw new DeviceError('runtimeUnavailable', 'Configure a dedicated WSL development distribution. MobileFlow will not use Docker internal distributions.');
    const key = JSON.stringify([this.host, tool, python, distribution, this.agent]);
    if (this.cached?.key === key) return this.cached.runtime;
    let agent = this.agent;
    if (wsl) {
      try {
        const result = await this.executor.run('wsl.exe', ['--distribution', distribution!, '--exec', '/usr/bin/wslpath', '-a', '-u', this.agent], { timeoutMs: 30000, maxBuffer: 8192 });
        agent = result.stdout.toString('utf8').trim();
        if (!posix.isAbsolute(agent) || !cleanPath(agent)) throw new Error('Invalid mapped path');
      } catch { throw new DeviceError('runtimeUnavailable', 'Cannot access the configured WSL distribution or bundled supervisor. Check the distribution and wslpath; no setup is performed automatically.'); }
    }
    const runtime: XtoolRuntime = { kind: wsl ? 'wsl' : 'local', tool, python, agent, distribution: wsl ? distribution : undefined };
    this.cached = { key, runtime }; return runtime;
  }
}
