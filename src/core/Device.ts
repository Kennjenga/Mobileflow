import { DeviceCapabilities } from './DeviceCapabilities';
import { DeviceBackend } from './DeviceBackend';
export type DeviceState = 'online' | 'offline' | 'unauthorized' | 'unknown';
export interface Device {
  id: string;
  serial: string;
  name: string;
  platform: string;
  type: 'physical' | 'emulator';
  state: DeviceState;
  capabilities?: DeviceCapabilities;
  backend?: DeviceBackend;
  authorization?: 'unknown' | 'authorized' | 'unauthorized';
}
