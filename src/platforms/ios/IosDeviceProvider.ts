import { DeviceProvider } from '../../core/DeviceProvider';
import { XtoolClient } from './XtoolClient';
export class IosDeviceProvider implements DeviceProvider {
  readonly platform = 'ios';
  constructor(private readonly client: XtoolClient) {}
  discover() { return this.client.discover(); }
}
