import { ChildProcess, spawn } from 'node:child_process';
import { DeviceError } from '../../utils/deviceError';
import { CommandCancelled, checkCancelled } from '../../utils/processRunner';
import { XtoolRuntime } from './XtoolResolver';
export type XtoolOperation = 'version' | 'devices';
export interface XtoolReply { stdout: string; }
export interface XtoolExecutor { run(runtime: XtoolRuntime, operation: XtoolOperation, signal?: AbortSignal): Promise<XtoolReply>; }
export function supervisorCommand(runtime: XtoolRuntime, operation: XtoolOperation): { file: string; args: string[] } {
  if (operation !== 'version' && operation !== 'devices') throw new DeviceError('unsupportedCapability', 'Only xtool version and USB discovery operations are allowed.');
  const args = [runtime.agent, '--tool', runtime.tool, '--operation', operation, ...(operation === 'devices' ? ['--require-usbmuxd'] : [])];
  return runtime.kind === 'wsl'
    ? { file: 'wsl.exe', args: ['--distribution', runtime.distribution!, '--exec', runtime.python, ...args] }
    : { file: runtime.python, args };
}
export function parseSupervisorReply(text: string): XtoolReply {
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const reply = value as Record<string, unknown>;
    if (Object.keys(reply).sort().join(',') !== 'code,status,stdout,version' || reply.version !== 1 ||
      !Number.isInteger(reply.code) || typeof reply.stdout !== 'string' || Buffer.byteLength(reply.stdout) > 65536 ||
      !['ok', 'failed', 'cancelled', 'timeout', 'overflow', 'unavailable'].includes(String(reply.status))) throw new Error();
    if (reply.status === 'unavailable') throw new DeviceError('runtimeUnavailable', 'The iOS USB service is unavailable. Start usbmuxd in the configured Linux/WSL runtime outside MobileFlow, then refresh Devices. No setup is performed automatically.');
    if (reply.status === 'cancelled') throw new CommandCancelled();
    if (reply.status === 'timeout') throw new DeviceError('timeout', 'xtool discovery timed out. Check the device connection and configured runtime, then retry.');
    if (reply.status !== 'ok' || reply.code !== 0) throw new DeviceError('processFailed', 'xtool discovery failed. Check xtool, usbmuxd and USB forwarding outside MobileFlow. No authorization settings were changed.');
    return { stdout: reply.stdout };
  } catch (error) {
    if (error instanceof DeviceError || error instanceof CommandCancelled) throw error;
    throw new DeviceError('invalidOutput', 'The xtool supervisor returned an invalid response. Check the configured tools and supported versions.');
  }
}
/** EOF asks the supervisor to clean its own process group before WSL exits. */
export class XtoolTransport implements XtoolExecutor {
  private readonly children = new Set<ChildProcess>();
  private readonly cancelOwned = new Map<ChildProcess, () => void>();
  private disposed = false;
  constructor(private readonly start: typeof spawn = spawn, private readonly timeoutMs?: number, private readonly graceMs = 3500) {}
  async run(runtime: XtoolRuntime, operation: XtoolOperation, signal?: AbortSignal): Promise<XtoolReply> {
    checkCancelled(signal);
    if (this.disposed) return Promise.reject(new CommandCancelled());
    const command = supervisorCommand(runtime, operation);
    return new Promise((resolve, reject) => {
      const child = this.start(command.file, command.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.children.add(child);
      const output: Buffer[] = []; let bytes = 0; let stopped: 'cancel' | 'timeout' | 'overflow' | undefined; let settled = false;
      let forced: NodeJS.Timeout | undefined;
      const finish = (error?: Error, result?: XtoolReply) => {
        if (settled) return; settled = true; clearTimeout(timer); if (forced) clearTimeout(forced);
        signal?.removeEventListener('abort', cancel); this.children.delete(child); this.cancelOwned.delete(child);
        if (error) reject(error); else resolve(result!);
      };
      const stop = (reason: typeof stopped) => {
        if (stopped || settled) return; stopped = reason;
        child.stdin?.end();
        forced = setTimeout(() => {
          child.kill();
          finish(new DeviceError('cleanupUnverified', 'The xtool supervisor did not confirm shutdown. Guest cleanup is unverified; inspect the configured runtime before retrying.'));
        }, this.graceMs);
      };
      const cancel = () => stop('cancel');
      const timer = setTimeout(() => stop('timeout'), this.timeoutMs ?? (runtime.kind === 'wsl' ? 30000 : 12000));
      this.cancelOwned.set(child, cancel);
      child.stdin?.on('error', () => {});
      child.stdout?.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 262144) stop('overflow'); else output.push(Buffer.from(chunk)); });
      // Drain stderr without exposing potentially sensitive tool diagnostics.
      child.stderr?.on('data', (chunk: Buffer) => { bytes += chunk.length; if (bytes > 262144) stop('overflow'); });
      child.once('error', () => finish(new DeviceError('runtimeUnavailable', 'Cannot start the xtool supervisor. Check Python 3, xtool and the configured runtime.')));
      child.once('close', code => {
        if (settled) return;
        // A structured response is the supervisor's cleanup acknowledgement, even on cancellation.
        try {
          const reply = parseSupervisorReply(Buffer.concat(output).toString('utf8'));
          if (code !== 0) throw new DeviceError('processFailed', 'The xtool supervisor exited unexpectedly.');
          if (stopped === 'cancel') throw new CommandCancelled();
          if (stopped) throw new DeviceError(stopped === 'timeout' ? 'timeout' : 'invalidOutput', 'xtool discovery exceeded its time or output limit.');
          finish(undefined, reply);
        } catch (error) {
          if (stopped === 'timeout' && error instanceof CommandCancelled) finish(new DeviceError('timeout', 'xtool discovery timed out. Check the configured runtime, then retry.'));
          else if (stopped === 'overflow' && error instanceof CommandCancelled) finish(new DeviceError('invalidOutput', 'xtool discovery exceeded its output limit.'));
          else finish(error instanceof Error ? error : new Error('Invalid supervisor result.'));
        }
      });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }
  dispose(): void { this.disposed = true; for (const cancel of this.cancelOwned.values()) cancel(); }
}
