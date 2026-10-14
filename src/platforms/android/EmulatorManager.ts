import { ChildProcess } from 'node:child_process';
import { checkCancelled, CommandCancelled, ProcessExecutor } from '../../utils/processRunner';
import { ToolResolver } from './toolResolver';
import { centerEmulatorWindow } from '../../utils/emulatorWindow';

export interface Emulator { name: string }
export class EmulatorManager {
  constructor(private readonly resolver: ToolResolver, private readonly runner: ProcessExecutor,
    private readonly stream: (file: string, args: readonly string[]) => ChildProcess,
    private readonly stop: (child: ChildProcess) => void = child => { child.kill(); }) {}

  async list(): Promise<Emulator[]> {
    const result = await this.runner.run(await this.resolver.resolve('emulator'), ['-list-avds']);
    return result.stdout.toString('utf8').split(/\r?\n/).map(name => name.trim())
      .filter(name => /^[A-Za-z0-9_.-]+$/.test(name) && !name.startsWith('-')).map(name => ({ name }));
  }
  async launch(name: string, onOutput: (text: string) => void, signal?: AbortSignal): Promise<void> {
    checkCancelled(signal);
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)) throw new Error('Invalid emulator name.');
    if (!(await this.list()).some(avd => avd.name === name)) throw new Error(`Android Virtual Device ${name} is no longer available.`);
    const file = await this.resolver.resolve('emulator');
    checkCancelled(signal);
    await new Promise<void>((resolve, reject) => {
      const child = this.stream(file, ['-avd', name]);
      if (child.pid && process.platform === 'win32') {
        void centerEmulatorWindow(this.runner, child.pid).catch(error => onOutput(`Unable to center emulator window: ${error instanceof Error ? error.message : String(error)}\n`));
      }
      let detail = '';
      let started = false;
      const collect = (data: Buffer | string) => { const text = data.toString(); detail = (detail + text).slice(-16_384); onOutput(text); };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      const cancel = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); reject(new CommandCancelled()); this.stop(child); };
      const timer = setTimeout(() => { started = true; signal?.removeEventListener('abort', cancel); resolve(); }, 2_000);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      child.once('error', error => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (started) onOutput(`Emulator error: ${error.message}\n`);
        else reject(new Error(`Unable to launch ${name}: ${error.message}`));
      });
      child.once('close', (code, exitSignal) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (!started) reject(new Error(`Emulator ${name} exited during startup (${code ?? exitSignal}). ${detail.trim()}`));
        else if (code !== 0) onOutput(`Emulator ${name} exited (${code ?? exitSignal}).\n`);
      });
    });
  }
}
