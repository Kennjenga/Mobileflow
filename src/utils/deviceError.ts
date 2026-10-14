export type DeviceErrorCode = 'unsupportedCapability' | 'toolMissing' | 'runtimeUnavailable' | 'unsupportedVersion' | 'invalidOutput' | 'timeout' | 'processFailed' | 'cleanupUnverified';
/** Messages intentionally exclude raw tool output, credentials and pairing records. */
export class DeviceError extends Error {
  constructor(readonly code: DeviceErrorCode, message: string) { super(message); this.name = 'DeviceError'; }
}
