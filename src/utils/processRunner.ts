import { ChildProcess, execFile, spawn } from 'node:child_process';
import { join } from 'node:path';

export interface ProcessResult { stdout: Buffer; stderr: Buffer }
/** `env` adds variables for this process only; use it to pass secrets instead of command-line arguments. */
export interface RunOptions { timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal; env?: Record<string, string>; cwd?: string }
export class CommandCancelled extends Error {
  constructor() { super('Command cancelled.'); this.name = 'CommandCancelled'; }
}
export function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CommandCancelled();
}
/** Cancel one waiter without aborting discovery shared by other commands. */
export function cancellableWait<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => { signal.removeEventListener('abort', cancel); reject(new CommandCancelled()); };
    promise.then(value => { signal.removeEventListener('abort', cancel); resolve(value); }, error => { signal.removeEventListener('abort', cancel); reject(error); });
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}
export interface ProcessExecutor {
  run(file: string, args: readonly string[], options?: RunOptions): Promise<ProcessResult>;
}
export class ProcessFailure extends Error {
  /** `output` is the failed process's stdout, for tools that report errors there (such as keytool). */
  constructor(message: string, readonly code: string | number | undefined, readonly timedOut = false, readonly output = '') {
    super(message); this.name = 'ProcessFailure';
  }
}

export class ProcessRunner implements ProcessExecutor {
  private readonly children = new Set<ChildProcess>();
  private readonly processTrees = new Set<ChildProcess>();
  private disposed = false;

  run(file: string, args: readonly string[], options: RunOptions = {}): Promise<ProcessResult> {
    if (this.disposed) return Promise.reject(new Error('MobileFlow has stopped.'));
    if (options.signal?.aborted) return Promise.reject(new CommandCancelled());
    return new Promise((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? 15_000;
      const child = execFile(file, [...args], {
        encoding: 'buffer', shell: false, windowsHide: true, ...(options.env ? { env: { ...process.env, ...options.env } } : {}), ...(options.cwd ? { cwd: options.cwd } : {}),
        timeout: timeoutMs, maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024, signal: options.signal
      }, (error, stdout, stderr) => {
        this.children.delete(child);
        if (options.signal?.aborted) { reject(new CommandCancelled()); return; }
        if (error) {
          const timedOut = !!error.killed && error.signal === 'SIGTERM';
          const detail = stderr.toString('utf8').trim() || error.message;
          reject(new ProcessFailure(timedOut ? `${file} timed out after ${timeoutMs} ms.` : `${file}: ${detail}`, error.code ?? undefined, timedOut, stdout.toString('utf8')));
        } else resolve({ stdout, stderr });
      });
      this.children.add(child);
    });
  }

  stop(child: ChildProcess): void {
    if (process.platform === 'win32' && child.pid && this.processTrees.has(child)) {
      execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, timeout: 10_000 },
        error => { if (error) child.kill(); });
    } else child.kill();
  }

  stream(file: string, args: readonly string[], options: { killProcessTree?: boolean; windowsHide?: boolean } = {}): ChildProcess {
    if (this.disposed) throw new Error('MobileFlow has stopped.');
    const child = spawn(file, [...args], { shell: false, windowsHide: options.windowsHide ?? true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.children.add(child);
    if (options.killProcessTree) this.processTrees.add(child);
    child.once('close', () => { this.children.delete(child); this.processTrees.delete(child); });
    // Keep errors handled even if the caller is disposed during startup.
    child.on('error', () => { this.children.delete(child); this.processTrees.delete(child); });
    return child;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const child of this.children) {
      this.stop(child);
    }
    this.children.clear();
    this.processTrees.clear();
  }
}
