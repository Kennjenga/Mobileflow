import { ChildProcess } from 'node:child_process';
import { AdbClient } from './AdbClient';

export class LogcatSession {
  private child: ChildProcess | undefined;
  private generation = 0;
  private disposed = false;
  serial: string | undefined;
  constructor(private readonly adb: AdbClient,
    private readonly stream: (file: string, args: readonly string[]) => ChildProcess,
    private readonly append: (text: string) => void) {}

  async start(serial: string): Promise<void> {
    if (this.disposed) throw new Error('Logcat has stopped.');
    this.stop();
    const generation = this.generation;
    const child = await this.adb.logcat(serial, this.stream);
    if (this.disposed || generation !== this.generation) { child.kill(); return; }
    this.child = child; this.serial = serial;
    this.append(`\n--- Logcat: ${serial} ---\n`);
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    const append = (data: string) => { if (this.child === child) this.append(data); };
    child.stdout?.on('data', append); child.stderr?.on('data', append);
    child.once('error', error => { if (this.child === child) { this.append(`Logcat failed: ${error.message}\n`); this.child = undefined; this.serial = undefined; } });
    child.once('close', (code, signal) => {
      if (this.child === child) {
        this.append(`\nLogcat stopped (${code ?? signal}).\n`);
        this.child = undefined; this.serial = undefined;
      }
    });
  }
  stop(): void {
    this.generation++;
    const child = this.child;
    this.child = undefined; this.serial = undefined;
    if (child) { child.kill(); this.append('\nLogcat stopped.\n'); }
  }
  dispose(): void { this.disposed = true; this.stop(); }
}
