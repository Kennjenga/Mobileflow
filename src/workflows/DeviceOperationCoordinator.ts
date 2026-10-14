import { Device } from '../core/Device';
import { deviceOperationKey } from '../core/DeviceBackend';
/** A shared lease prevents workflows and ordinary commands racing on one device. */
export class DeviceOperationCoordinator {
  private readonly held = new Set<string>();
  acquire(target: string | Device): () => void {
    // Legacy callers pass an Android serial; new providers pass a Device.
    const serial = typeof target === 'string' ? `android:${target}` : deviceOperationKey(target);
    if (this.held.has(serial)) throw new Error(`Device ${serial} is busy. Wait for its operation to finish or cancel it.`);
    this.held.add(serial);
    let released = false;
    return () => { if (!released) { released = true; this.held.delete(serial); } };
  }
}
