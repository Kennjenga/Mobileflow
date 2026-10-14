import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export interface ToolSettings { sdkPath?: string; adbPath?: string; emulatorPath?: string }
export type AndroidTool = 'adb' | 'emulator';
export type FileProbe = (file: string) => Promise<boolean>;
const accessible: FileProbe = async file => {
  try { await access(file, process.platform === 'win32' ? constants.F_OK : constants.X_OK); return true; }
  catch { return false; }
};

export class ToolResolver {
  constructor(
    private readonly settings: () => ToolSettings,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly probe: FileProbe = accessible
  ) {}

  async resolve(tool: AndroidTool): Promise<string> {
    const config = this.settings();
    const explicit = tool === 'adb' ? config.adbPath : config.emulatorPath;
    if (explicit) {
      if (!isAbsolute(explicit) || !await this.probe(explicit)) {
        throw new Error(`Invalid mobileflow.${tool}Path: ${explicit}. Set an absolute path to the ${tool} executable.`);
      }
      return explicit;
    }
    const executable = tool + (this.platform === 'win32' ? '.exe' : '');
    const relative = tool === 'adb' ? 'platform-tools' : 'emulator';
    const sdkRoots = [config.sdkPath, this.env.ANDROID_HOME, this.env.ANDROID_SDK_ROOT,
      this.platform === 'win32' && this.env.LOCALAPPDATA ? join(this.env.LOCALAPPDATA, 'Android', 'Sdk') : undefined];
    for (const sdk of sdkRoots) {
      if (sdk && isAbsolute(sdk)) {
        const candidate = join(sdk, relative, executable);
        if (await this.probe(candidate)) return candidate;
      }
    }
    const pathValue = this.env.PATH ?? this.env.Path ?? '';
    for (const entry of pathValue.split(this.platform === 'win32' ? ';' : delimiter)) {
      const folder = entry.replace(/^"|"$/g, '');
      if (!folder || !isAbsolute(folder)) continue;
      const candidate = join(folder, executable);
      if (await this.probe(candidate)) return candidate;
    }
    throw new Error(`${tool === 'adb' ? 'ADB' : 'Android Emulator'} was not found. Install Android SDK ${relative}, then set mobileflow.sdkPath or mobileflow.${tool}Path, ANDROID_HOME, or PATH.`);
  }
}
