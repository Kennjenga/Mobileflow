import { DeviceError } from './deviceError';
import { ProcessFailure } from './processRunner';

/** Keep full diagnostics in Output; notifications explain how to recover. */
export function userError(error: unknown): string {
  if (error instanceof DeviceError) return error.message;
  const text = error instanceof Error ? error.message : String(error);
  if (/unauthorized/i.test(text)) return 'The phone has not allowed USB debugging. Unlock it, accept the USB debugging prompt, then refresh Devices.';
  if (/device offline/i.test(text)) return 'The Android device is offline. Wait for it to finish starting, or reconnect its USB cable, then refresh Devices.';
  if (/device .*not found|no devices\/emulators found|device disconnected/i.test(text)) return 'The target device disconnected. Reconnect it, refresh Devices, select it again, and retry.';
  if ((error instanceof ProcessFailure && error.timedOut) || /timed out after \d+ ms/.test(text)) return 'Android took too long to respond. Check that the device is connected and unlocked, then retry. See MobileFlow Output for details.';
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(text)) return 'The installed app uses a different signing key. Build the APK with the same key, or manually remove the old app if you accept losing its data.';
  if (/INSTALL_FAILED_VERSION_DOWNGRADE/.test(text)) return 'This APK is older than the installed app. Build an APK with an equal or higher version code.';
  if (/INSTALL_FAILED_INSUFFICIENT_STORAGE/.test(text)) return 'The device has too little free space. Free some storage, then install the APK again.';
  if (/INSTALL_PARSE_FAILED|INSTALL_FAILED_INVALID_APK/.test(text)) return 'Android could not read this APK. Choose a valid built Android APK and try again.';
  if (/system image.*(missing|not found)|Broken AVD system path|Cannot find AVD system path/i.test(text)) return 'The emulator’s Android system image is missing. Install its matching image in Android Studio Device Manager, or choose another emulator.';
  if (/ENOENT/.test(text)) return 'An Android tool could not be found. Check MobileFlow’s SDK, ADB, and emulator path settings.';
  return text.length > 450 ? `${text.slice(0, 400)}… See MobileFlow Output for full details.` : text;
}
