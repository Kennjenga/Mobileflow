# MobileFlow

Build Android apps locally, build Expo apps with EAS profiles, and manage devices, emulators and repeatable workflows without leaving VS Code.

> **Preview release.** MobileFlow is in active development. Local iOS support is limited to device discovery and workflow planning. Expo projects can also request Android or iOS cloud builds through an installed EAS CLI; real EAS builds still need qualification.

## Features

- **Local release dashboard.** Open **MobileFlow: Show Release Dashboard** to compare saved projects' local versions, Android signing configuration, recorded build version codes, session artifacts and EAS profiles. Refresh reads local files only. Google Play and App Store/TestFlight versions, uploads, review and rollout data are explicitly unverified; live store synchronization is not included.

- **Development, preview and production builds.** For Expo projects, choose **Build with EAS profile…**, select Android or iOS and choose a profile from `eas.json`. **Set up EAS build profiles…** creates development-client, internal preview and production profiles without replacing existing settings. Uses your installed EAS CLI and configured Expo account, environments and signing credentials. Build logs and artifact links appear in the terminal. Cloud builds require confirmation and may consume quota or incur charges. Cancel stops local waiting; cancel a submitted cloud build separately on Expo. Store submission and artifact installation are separate actions.

- **Build Android apps from any folder.** Detects Flutter, Expo, React Native and native Android projects and builds a debug APK, release APK or release AAB (Google Play). You review the folder and exact command before anything runs.
- **Devices and emulators.** Discover connected Android devices and running emulators, choose the active device, launch or stop emulators, and capture screenshots.
- **Release readiness.** Each project shows its version and whether release builds are signed with a release key, the debug key or not at all, with the issues Google Play would reject. Run **MobileFlow: Check Android Release Setup** for details. Passwords are never shown.
- **Signature check.** After a release build, MobileFlow verifies each APK or AAB and shows whether it's signed with a release key, the debug key or not at all, plus the certificate's SHA-256 fingerprint (the same one Play Console shows). **MobileFlow: Verify APK/AAB Signature** checks any file. This needs a JDK and the Android SDK Build-Tools.
- **Upload key setup.** **Set up release signing…** lets you pick your existing upload keystore or create a new one, and MobileFlow signs release builds with it without editing your build files. Passwords stay in VS Code's encrypted secret storage and are never written to settings, project files, logs or command lines. After each build MobileFlow confirms the output carries that key's fingerprint. It's your *upload* key: with Play App Signing, Google keeps the app signing key, and you can copy the upload certificate's SHA-256 for Play Console.
- **Publish to Google Play.** **Publish to Google Play…** uploads a release AAB to the internal, closed, open or production track, with release notes (typed in or read from `fastlane/metadata/android/<language>/changelogs/`) and staged rollout for production. Before anything is uploaded, MobileFlow checks the bundle's signature and that its versionCode is higher than every release Google Play already has, then asks you to confirm, twice for production. Uses a Google Cloud service-account key with release access to your app (**MobileFlow: Manage Google Play Access**). Your app must already exist in Play Console with its first release uploaded there. **Manage Google Play rollout…** lists staged rollouts on every track and lets you increase, halt, resume or complete one.
- **Release pipelines.** One click takes a project from source to a verified, store-ready file. For example, **Release AAB for Google Play** bumps the versionCode, builds the AAB and checks it's signed with your release key. You confirm once, with every step listed, and it stops at the first problem. Pipelines appear in the Workflows view. Build your own in the workflow builder: choose **Release pipeline** as the platform, then add, reorder and configure steps. **Export Release Pipeline to GitHub Actions** turns a pipeline into a CI workflow that builds, signs with your upload key from repository secrets, verifies signatures and uploads the outputs.
- **Version bumps.** **Bump version…** raises the versionCode and, if you like, the patch, minor or major version, editing only the version lines in `pubspec.yaml`, `app.json` or Gradle. MobileFlow remembers the highest versionCode you've built for release, never reuses it, and warns before rebuilding a versionCode that was already used.
- **Install and launch.** Install an APK straight from a build output folder. MobileFlow reads the app ID and launcher activity from the APK, so you don't have to type them.
- **Logcat.** Stream device logs into a dedicated output channel.
- **Visual workflow builder.** Chain steps such as install, launch, stop, device info, screenshot and recent logs into a workflow, then save, duplicate, import or export it as JSON.
- **Safe by design.** Every run targets one confirmed device, asks for confirmation first, stops on failure or disconnect, and can be cancelled. MobileFlow never pairs devices, installs global tools or changes project files on its own.

## Requirements

- Desktop VS Code **1.95** or newer.
- Android SDK Platform-Tools (`adb`). Launching emulators also needs the Android Emulator and an AVD created in Android Studio.
- To build, you need your project's own toolchain: a JDK and the Android SDK, plus Flutter or Node.js where relevant.
- On a phone, turn on USB debugging and authorize this computer.

## UI walkthrough

1. Open **MobileFlow** from the Activity Bar. The sidebar shows **Build Projects**, **Devices**, **Available Emulators** and **Workflows**. If the icon is hidden, run **MobileFlow: Show Sidebar** from the Command Palette.
2. Click **Refresh Devices** and select an online Android device. It is marked **Active**.
3. Under **Workflows**, run **Debug Snapshot**. It reads device information, takes a screenshot and collects recent logs without restarting any app. Results and file locations appear in **View → Output → MobileFlow**.
4. To create your own workflow, run **MobileFlow: New Visual Workflow**. Pick a template or add steps from the **Step library**, fill in each step's settings, then click **Save** and **Review & run**.
5. To build, click **Add folders…** in **Build Projects** and choose your app folder. Expand it and choose **Build APK · Debug**, **Build APK · Release** or **Build AAB · Release (Google Play)**. The build runs in a VS Code terminal, and the finished APK or AAB appears under the project.
6. Use **Install APK from this folder…** to install a built APK on the active device.

## Supported projects

| Project | Folder to choose | Notes |
| --- | --- | --- |
| Flutter | App root with `pubspec.yaml` | Run `flutter pub get` first |
| Expo | App root with `package.json` | MobileFlow can generate the `android/` folder with Expo prebuild once you confirm |
| React Native | App root with `android/` | Install project dependencies first |
| Native Android | Gradle project root | Uses the project's Gradle wrapper |

Release builds use your project's existing signing configuration.

## Settings

Search **MobileFlow** in Settings. If the Android SDK isn't found automatically through `ANDROID_HOME`, `ANDROID_SDK_ROOT` or PATH, set its location:

```json
{
  "mobileflow.sdkPath": "C:/Android/Sdk"
}
```

`mobileflow.adbPath` and `mobileflow.emulatorPath` can point to specific executables.

## Known limitations

- iOS: experimental iPhone discovery uses xtool and is turned off by default. Native local iOS builds, installs and app execution are not available yet; Expo projects can use EAS cloud builds. On some Linux hosts, a known usbmuxd issue can interrupt discovery.
- Cancelling a workflow stops the remaining steps, but it can't undo changes already made on the device.
- Physical USB reconnection and native macOS/Linux testing are still being qualified.

## Roadmap

Coming next: store listing sync for Google Play, iOS builds and deployment, and App Store publishing. Follow progress on [GitHub](https://github.com/Kennjenga/Mobileflow/issues/18).

## Privacy

MobileFlow collects no telemetry or personal data. It runs the Android tools you have installed (such as `adb`, the emulator and your project's Gradle wrapper) on your machine, only when you start an action. Screenshots, logs and workflow files stay in local VS Code storage.

The only network requests MobileFlow makes itself are to Google, and only when you run **Publish to Google Play** or **Manage Google Play rollout**: it signs in with your service-account key (`oauth2.googleapis.com`) and reads or updates your app's releases (`androidpublisher.googleapis.com`). Uploads and rollout changes happen only after you confirm them. Your service-account key and upload-key passwords are kept in VS Code's encrypted secret storage and are never sent anywhere else or written to logs.

When you confirm an EAS build, the EAS CLI uploads project source to Expo and uses your configured Expo account, build environment and signing credentials. MobileFlow does not copy those credentials into its own storage. EAS build traffic and project build scripts are separate from the extension's direct Google API requests described above.

## Feedback

Report bugs and request features at [GitHub Issues](https://github.com/Kennjenga/Mobileflow/issues). MobileFlow is open source under the MIT license.
