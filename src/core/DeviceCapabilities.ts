import { Device } from './Device';
import { DeviceError } from '../utils/deviceError';
export type DeviceCapability = 'discover' | 'screenshot' | 'installApk' | 'clearAppData' | 'logs' | 'workflows';
export type DeviceCapabilities = Readonly<Record<DeviceCapability, boolean>>;
export const androidCapabilities: DeviceCapabilities = Object.freeze({ discover: true, screenshot: true, installApk: true, clearAppData: true, logs: true, workflows: true });
export const discoveryOnlyCapabilities: DeviceCapabilities = Object.freeze({ discover: true, screenshot: false, installApk: false, clearAppData: false, logs: false, workflows: false });
export function capabilitiesFor(device: Device): DeviceCapabilities {
  return device.platform === 'android' ? device.capabilities ?? androidCapabilities : discoveryOnlyCapabilities;
}
export function requireAndroidCapability(device: Device, capability: DeviceCapability): Device {
  if (device.platform !== 'android' || !capabilitiesFor(device)[capability]) {
    throw new DeviceError('unsupportedCapability', 'This command requires an Android device. Select an online Android device; iOS currently supports discovery only.');
  }
  return device;
}
