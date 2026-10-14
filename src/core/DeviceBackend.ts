import { Device } from './Device';
export interface DeviceBackend { readonly id: string; readonly transport: 'usb' | 'network'; }
/** One physical target has one lease, regardless of backend or transport. */
export function deviceOperationKey(device: Pick<Device, 'platform' | 'serial'>): string {
  return `${device.platform}:${device.serial}`;
}
