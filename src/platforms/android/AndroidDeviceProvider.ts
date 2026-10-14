import { DeviceProvider } from '../../core/DeviceProvider';
import { AdbClient } from './AdbClient';

export class AndroidDeviceProvider implements DeviceProvider {
  readonly platform = 'android';
  constructor(private readonly adb: AdbClient) {}
  discover() { return this.adb.discover(); }
}
