import { EventEmitter } from 'node:events';
import { Device } from './Device';
import { DeviceProvider } from './DeviceProvider';
export interface SelectionStore { get(): string | undefined; set(id: string | undefined): PromiseLike<void>; }
interface Scan { epoch: number; promise: Promise<Device[]>; }
export class DeviceManager {
  private readonly events = new EventEmitter();
  private items: Device[] = [];
  private selectedId: string | undefined;
  private readonly batches = new Map<string, Promise<void>>();
  private readonly scans = new Map<string, Scan>();
  private readonly epochs = new Map<string, number>();
  private readonly health = new Map<string, string>();
  private disposed = false;
  constructor(private readonly providers: DeviceProvider[], private readonly store: SelectionStore) {
    if (new Set(providers.map(provider => provider.platform)).size !== providers.length) throw new Error('Register one discovery provider per platform.');
    this.selectedId = store.get();
  }
  get devices(): readonly Device[] { return this.items; }
  get activeDevice(): Device | undefined { return this.items.find(d => d.id === this.selectedId && d.state === 'online'); }
  get providerErrors(): ReadonlyMap<string, string> { return new Map(this.health); }
  onChange(listener: () => void): { dispose(): void } {
    this.events.on('change', listener);
    return { dispose: () => { this.events.off('change', listener); } };
  }
  /** A bound Android operation must not wait for an optional iOS backend. */
  refresh(platform?: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const key = platform ?? '*';
    const pending = this.batches.get(key); if (pending) return pending;
    const providers = platform ? this.providers.filter(provider => provider.platform === platform) : this.providers;
    if (!providers.length) return Promise.reject(new Error(`No discovery provider for ${platform}.`));
    const promise = this.discover(providers).finally(() => { this.batches.delete(key); });
    this.batches.set(key, promise); return promise;
  }
  private scan(provider: DeviceProvider): Scan {
    const current = this.scans.get(provider.platform); if (current) return current;
    const epoch = (this.epochs.get(provider.platform) ?? 0) + 1;
    this.epochs.set(provider.platform, epoch);
    const promise = Promise.resolve().then(() => provider.discover()).finally(() => {
      if (this.scans.get(provider.platform)?.epoch === epoch) this.scans.delete(provider.platform);
    });
    const scan = { epoch, promise }; this.scans.set(provider.platform, scan); return scan;
  }
  private async discover(providers: DeviceProvider[]): Promise<void> {
    const scans = providers.map(provider => this.scan(provider));
    const results = await Promise.allSettled(scans.map(scan => scan.promise));
    if (this.disposed) return;
    const refreshed = new Set<string>(); const failures = new Map<string, string>();
    for (const [index, result] of results.entries()) {
      const platform = providers[index].platform;
      // An older full refresh cannot overwrite a newer targeted refresh.
      if (this.epochs.get(platform) !== scans[index].epoch) continue;
      refreshed.add(platform);
      this.items = this.items.filter(device => device.platform !== platform);
      if (result.status === 'fulfilled') { this.items.push(...result.value); this.health.delete(platform); }
      else {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        this.health.set(platform, message); failures.set(platform, message);
      }
    }
    const selectedPlatform = this.selectedId?.split(':')[0];
    const selectedProviderFailed = !!selectedPlatform && failures.has(selectedPlatform);
    if (this.selectedId && selectedPlatform && refreshed.has(selectedPlatform) && !this.activeDevice && !selectedProviderFailed) {
      this.selectedId = undefined; await this.store.set(undefined);
    }
    if (refreshed.size) this.events.emit('change');
    const fatal = selectedPlatform ? selectedProviderFailed : refreshed.size > 0 && failures.size === refreshed.size;
    if (fatal) throw new Error([...failures.values()].join('\n'));
  }
  async select(id: string): Promise<Device> {
    const device = this.items.find(d => d.id === id);
    if (!device || device.state !== 'online') throw new Error(device?.platform === 'ios'
      ? 'Select an online device. This iOS entry is discovery-only: authorization has not been verified. MobileFlow does not change device trust.'
      : 'Select an online device. For unauthorized devices, unlock the device and accept the USB debugging prompt.');
    this.selectedId = id; await this.store.set(id); this.events.emit('change'); return device;
  }
  dispose(): void { this.disposed = true; this.events.removeAllListeners(); }
}
