import { Device } from '../../core/Device';
import { discoveryOnlyCapabilities } from '../../core/DeviceCapabilities';
import { DeviceError } from '../../utils/deviceError';
/** Strict parser pinned to xtool 1.21.0; discovery does not establish trust. */
export function parseXtoolDevices(text: string): Device[] {
  if (Buffer.byteLength(text) > 65536) throw new DeviceError('invalidOutput', 'xtool returned too much discovery output.');
  const devices = new Map<string, Device>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([^\x00-\x1f\x7f]{1,256}) \[(usb|USB|network|Network)\]: ([A-Fa-f0-9]{40}|[A-Fa-f0-9]{8}-[A-Fa-f0-9]{16})$/.exec(line);
    if (!match) throw new DeviceError('invalidOutput', 'Unexpected xtool discovery output. Only xtool 1.21.0 USB discovery is qualified for parsing.');
    const [, name, connection, rawUdid] = match;
    // Never silently select a network route when USB is absent.
    if (connection.toLowerCase() !== 'usb') continue;
    const udid = rawUdid.toUpperCase();
    const existing = devices.get(udid);
    if (existing && existing.name !== name) throw new DeviceError('invalidOutput', 'xtool returned conflicting device identities. Refresh after checking the USB connection.');
    devices.set(udid, { id: `ios:${udid}`, serial: udid, name, platform: 'ios', type: 'physical', state: 'unknown',
      authorization: 'unknown', backend: { id: 'xtool', transport: 'usb' }, capabilities: discoveryOnlyCapabilities });
    if (devices.size > 128) throw new DeviceError('invalidOutput', 'xtool returned too many devices.');
  }
  return [...devices.values()];
}
