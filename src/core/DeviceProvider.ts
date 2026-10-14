import { Device } from './Device';

export interface DeviceProvider {
  readonly platform: string;
  discover(): Promise<Device[]>;
}
