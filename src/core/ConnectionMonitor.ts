/** Quiet periodic discovery while the device UI or a log stream is in use. */
export class ConnectionMonitor {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private disposed = false;
  constructor(private readonly enabled: () => boolean, private readonly refresh: () => Promise<void>, private readonly intervalMs = 5_000) {}
  start(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
  }
  private async tick(): Promise<void> {
    if (this.disposed || this.running || !this.enabled()) return;
    this.running = true;
    try { await this.refresh(); } catch { /* The refresh owner reports errors. */ }
    finally { this.running = false; }
  }
  dispose(): void { this.disposed = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
