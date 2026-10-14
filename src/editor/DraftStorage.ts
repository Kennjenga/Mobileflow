import { open, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
const limit = 128 * 1024;
/** Drafts are isolated from the Memento used by saved v0.2 workflows. */
export class DraftStorage {
  private pending: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}
  async get(): Promise<unknown | undefined> {
    await this.pending;
    let handle; try { handle = await open(this.file, 'r'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    try {
      const buffer = Buffer.alloc(limit + 1); let count = 0;
      while (count < buffer.length) { const part = await handle.read(buffer, count, buffer.length - count, count); if (!part.bytesRead) break; count += part.bytesRead; }
      if (count > limit) throw new Error('The editor draft exceeds 128 KiB. Saved workflows are unaffected.');
      return JSON.parse(buffer.subarray(0, count).toString('utf8'));
    } finally { await handle.close(); }
  }
  set(value: unknown): Promise<void> {
    const text = JSON.stringify(value); if (Buffer.byteLength(text, 'utf8') > limit) return Promise.reject(new Error('The editor draft exceeds 128 KiB.'));
    const operation = this.pending.catch(() => {}).then(async () => { await mkdir(dirname(this.file), { recursive: true }); await writeFile(this.file, text, { encoding: 'utf8', mode: 0o600 }); });
    this.pending = operation; return operation;
  }
}
