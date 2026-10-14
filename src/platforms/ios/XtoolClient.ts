import { Device } from '../../core/Device';
import { DeviceError } from '../../utils/deviceError';
import { checkCancelled } from '../../utils/processRunner';
import { XtoolResolver } from './XtoolResolver';
import { XtoolExecutor } from './XtoolTransport';
import { parseXtoolDevices } from './XtoolDiscovery';
export class XtoolClient {
  constructor(private readonly resolver: XtoolResolver, private readonly executor: XtoolExecutor) {}
  async discover(signal?: AbortSignal): Promise<Device[]> {
    if (!this.resolver.enabled) return [];
    checkCancelled(signal);
    const runtime = await this.resolver.resolve(); checkCancelled(signal);
    const version = await this.executor.run(runtime, 'version', signal);
    if (version.stdout.trim() !== 'xtool 1.21.0') throw new DeviceError('unsupportedVersion', 'Only xtool 1.21.0 is supported by this discovery adapter. Configure that version; MobileFlow does not install or update tools.');
    const result = await this.executor.run(runtime, 'devices', signal);
    checkCancelled(signal); return parseXtoolDevices(result.stdout);
  }
}
