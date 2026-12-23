# MobileFlow

Android project builds, Expo EAS development/preview/production builds, device automation and visual workflows inside VS Code.

**Development preview — version `0.5.1` (pre-release), publisher `kennbuilds`.** Pre-releases use odd minor versions and stable releases even ones. The `kennbuilds` publisher is registered; until the Marketplace listing is live, install the VSIX from [GitHub Releases](https://github.com/Kennjenga/Mobileflow/releases). This is not a stable release. The Marketplace listing page is [marketplace/README.md](marketplace/README.md).

## What MobileFlow does

- Detect Flutter, Expo, React Native and native Android projects and build Android debug APKs, release APKs and release AABs after reviewing the exact folder and command.
- Build Expo development clients, internal previews and production apps on EAS for Android or iOS using named profiles from `eas.json`.
- Discover and explicitly select Android devices and running emulators.
- Capture screenshots, install local APKs, stream Logcat and launch existing Android emulators.
- Create sequential workflows for installation, app launch/stop, metadata, screenshots and bounded logs.
- Create, validate, reorder, save, duplicate, import and export workflows in a visual editor.
- Require exact-target confirmation, retain run artifacts and cancel remaining work without switching devices.
- Build iOS Simulator apps and signed IPAs on macOS for Xcode projects and workspaces, Flutter, React Native and Expo (with `ios/`), and Simulator builds of Swift packages. On Windows and Linux, Expo projects can use EAS cloud builds.
- Edit and save iOS plans. Local iOS device deployment remains unavailable.

Android actions use ADB and an installed APK, independently of the app's framework. This does not qualify Flutter, React Native or general Xcode projects for iOS builds. External xtool can build supported SwiftPM iOS projects with a separately prepared Swift toolchain and Apple SDK.

## Requirements and installation

Use desktop VS Code **1.95 or newer**. Android requires SDK Platform-Tools (ADB). Emulator launching also needs the Android Emulator tool and an AVD created in Android Studio. Some Windows phones need a manufacturer driver. Tools and APKs must be available on the machine running the VS Code UI, including when the project workspace is remote.

To install a local preview, open **Extensions → … → Install from VSIX…**, choose an existing MobileFlow VSIX and reload if requested. Existing baselines are not committed. A source clone needs a new development package; see Development below. Choose a trusted Android device, enable USB debugging, and authorize your computer before using Android actions. MobileFlow does not pair devices automatically.

## Local installation and a missing sidebar

Local VSIX installation works without a Marketplace publisher account. From a prepared source checkout, run:

```sh
npm run install:local
```

This creates a fresh, uniquely named preview VSIX, force-reinstalls the same `kennbuilds.mobileflow` version through the official VS Code CLI, and verifies the selected profile reports the installed version. Existing VSIX files and workflow data are preserved. It does not publish or change the source version. The source checkout needs the development dependencies described below. You can also run **Tasks: Run Task → Install MobileFlow locally**.

For another profile, use `npm run install:local -- --profile "My profile"`. Optional `--user-data-dir`, `--extensions-dir` and `--code-path` arguments target a specific desktop installation. Quoted arguments support folders with spaces. The CLI must be on PATH, or supplied explicitly. Windows uses the official VS Code CLI entry point without executing interpolated shell commands.

After installation, reload VS Code. Open the Command Palette and run **MobileFlow: Show Sidebar**. If the Activity Bar icon is missing, right-click the Activity Bar and check **MobileFlow** to pin it again, or use **View → Open View…** and search for MobileFlow. A hidden/unpinned icon does not mean installation failed.

Keep only one MobileFlow identity enabled. In Extensions, search `@id:mobileflow-local.mobileflow` and `@id:jenga.mobileflow` (earlier local builds), select **Disable** on each, leave `kennbuilds.mobileflow` enabled and reload. Having more than one enabled causes duplicate commands/views and can fail activation. Disabling preserves the legacy installation and its stored workflows. Export/import workflows explicitly when moving between identities. The installer reports legacy copies; it does not uninstall extensions or change profile databases.

## UI walkthrough

1. Open **MobileFlow** in the VS Code Activity Bar. The sidebar contains **Build Projects**, **Devices**, **Available Emulators** and **Workflows**. You can also open the Command Palette and search for **MobileFlow**.
2. Click **Refresh Devices**, check the device identity and select an online Android row. Confirm the **Active** marker. Offline, unauthorized and unknown rows cannot receive actions.
3. Start with **Debug Snapshot** under Workflows. Review the exact target and steps in the native confirmation. This reads device metadata, captures a screenshot and collects recent logs without restarting an app.
4. Open **View → Output** and select **MobileFlow** for run summaries and artifact locations. Streaming logs appear in **MobileFlow Logcat**. Screenshots and logs may contain private information.
5. Run **MobileFlow: New Visual Workflow** or click the Workflows add button. Choose Android, enter a name and choose a template, or add actions from the **Step library**. The sequence runs from top to bottom. Select a step to edit its settings; use **Browse APK** for a local APK and supply package IDs for launch/stop steps. Reorder, resolve validation messages and click **Save**.
6. Use **Review & run** in the builder, review the native confirmation and inspect the Execution area. **Cancel run** stops remaining work but cannot undo device-side changes already applied.
7. Expand **Workflow ID & file options** for **Duplicate**, **Import JSON** and **Export JSON** to reuse definitions. Opening, importing and saving never executes a workflow. Export refuses existing destinations.
8. Choose **iOS (planning only)** in a new draft for an **iOS Device Identity** plan. It can be saved and exported; it cannot run.

To close a running Android emulator, hover over its row in **Devices** and click **Stop Emulator**, or use its context menu. Confirm the name and serial. MobileFlow waits for it to disappear before reporting success. Finish or cancel any active MobileFlow operation on that emulator first. The Command Palette’s **MobileFlow: Stop Emulator** also lets you choose a running emulator. Shutdown closes the virtual device; unsaved app work may be lost. It does not wipe the AVD.

Individual Android commands are available from an online device's context menu and the Command Palette. **Clear Application Data** erases the named app's data, requires a separate destructive-action confirmation, and is excluded from workflows.

## Build an Android app from a folder

In **MobileFlow → Build Projects**, click **Add folders…** in the header (or run **MobileFlow: Add Project Folders**). Select multiple app or APK folders in one picker, or add more later. Each folder appears as an expandable entry with its own **Build APK · Debug**, **Build APK · Release**, **Build AAB · Release (Google Play)**, **Install APK from this folder…**, Expo setup when required, run status and discovered outputs. Adding a folder does not build, generate native files or install anything.

Folders are deduplicated and the list is saved locally in the current VS Code profile (up to 50 entries). **Remove from list** only removes the bookmark; it never deletes project files. A moved or missing saved folder remains marked unavailable. Build and prepare actions on an entry use that exact folder. The Command Palette asks which project to use when several are listed; builds run one at a time with their existing confirmations. APK-only folders offer installation without build-project detection.

Use the build action under the intended app, review the framework, working folder and command, then confirm **Build APK**. **MobileFlow: Build Android Debug APK** also remains available in the Command Palette. Folders can be anywhere on the local machine; they do not have to be workspace roots.

| Project | Choose this folder | Build command | Prerequisites |
| --- | --- | --- | --- |
| Flutter | App root containing `pubspec.yaml` and `android/` | `flutter build apk --debug --no-pub` | Flutter SDK on PATH; run `flutter pub get` first; Android support generated |
| Expo | App root containing `package.json` with an Expo dependency | Separately confirmed local Expo Android generation when needed, then Gradle `assembleDebug` | Prepared Expo/React Native dependencies, Node on PATH, JDK and Android SDK |
| React Native | App root containing `package.json` and `android/` | Android Gradle wrapper: `assembleDebug --console=plain --no-daemon` | Project dependencies installed; native Android project generated; compatible JDK and Android SDK |
| Native Android | Gradle project root, or its parent containing `android/` | Gradle wrapper: `assembleDebug --console=plain --no-daemon` | Gradle wrapper and settings, compatible JDK and Android SDK |

The build runs in a visible VS Code task terminal. Use **Cancel build** in the sidebar, **MobileFlow: Cancel Project Build**, or the task terminal’s terminate action. MobileFlow cancels only its own build task. Build success requires exit code zero; failures and cancellation do not report successful APK creation. Conventional APK/AAB outputs for the selected build type appear as **Show APK** rows after success. Custom modules/output directories may require locating the APK in the terminal.

When `mobileflow.sdkPath` is set, build tasks receive it as `ANDROID_HOME` and a matching `ANDROID_SDK_ROOT`. The setting is checked before execution and shown in the build confirmation/output. This only changes the task environment; MobileFlow does not write `local.properties` or change the machine’s environment. Project-level SDK configuration can still take precedence.

A build does not need a connected device. To deploy separately, use **Install APK from this folder…** to discover its APKs, or **Install APK** on the intended Android device to choose a file directly. React Native debug apps normally need Metro running when launched; this flow does not start Metro. Custom flavors requiring extra arguments, signing configuration, iOS builds and remote-window builds are not covered by this first build flow.

A trusted workspace and an explicit folder/command confirmation are required: build scripts execute project and dependency code. Gradle may download its distribution and project/SDK dependencies into the configured environment. MobileFlow does not install global tools, run package-manager installation automatically or clear project/device data. Folder bookmarks persist locally; run statuses and discovered outputs are maintained per entry for the current session. Windows uses the project’s `gradlew.bat`; Linux/macOS require an executable `gradlew`. Building currently requires a local desktop window so filesystem inspection and task execution happen on the same machine. Windows/macOS build execution and full framework toolchains still need qualification; Linux task orchestration is checked with disposable fixtures.

### Expo apps without an Android directory

Expo apps do not necessarily contain native folders. MobileFlow detects the `expo` dependency and marks missing Android files as **Android setup required**, rather than treating the app as an incomplete plain React Native project. Choose **Prepare Expo Android project…** in Build Projects, or **MobileFlow: Prepare Expo Android Project** in the Command Palette. **Prepare Android & build APK…** offers the same setup step before the separately confirmed APK build.

The setup dialog shows the app folder and command. Commit or back up the app before approving: Expo prebuild creates `android/`, can update `package.json`/configuration and executes configuration plugins. It may download its native template. MobileFlow invokes the app’s installed Expo CLI through Node with `prebuild --platform android --no-install`; it does not use `npx` to fetch a missing CLI, install dependencies automatically, pass `--clean`, request iOS generation, or install anything on a device. See [Expo’s prebuild documentation](https://docs.expo.dev/workflow/continuous-native-generation/).

The app must already have its Expo and React Native dependencies installed using its package manager, and a compatible Node runtime on PATH. Review manifest/config changes after generation and prepare any newly required dependencies before building. Complete native output is checked again before Gradle is offered. If an existing `android/` directory is incomplete, MobileFlow refuses generation over it; restore/resolve those files manually to preserve native customizations. Plain React Native projects without an Expo dependency must have their native Android files restored or the correct app root selected.

## Development, preview and production builds with EAS

For an Expo project, expand its **Build Projects** entry and choose **Build with EAS profile…** (or **MobileFlow: Build with EAS Profile (Development, Preview, Production)** from the Command Palette). Choose Android or iOS, select a profile, then review the project, profile and cloud-build confirmation. This works without an `android/` directory and does not run local Expo prebuild.

If the project has no `eas.json`, use **Set up EAS build profiles…** to create a new file with:

| Profile | Purpose |
| --- | --- |
| `development` | Development client with internal distribution and the development environment. Requires `expo-dev-client`; start Metro separately when using the client. |
| `preview` | Internal test build with the preview environment. Normally includes the JavaScript bundle so testers do not need Metro. |
| `production` | Store build using the production environment. Building does not submit it to a store. |

Existing files are never replaced. Custom profile names, inherited settings (`extends`) and platform overrides are supported. Profile names use letters, digits, hyphens and underscores. MobileFlow reads configuration without evaluating `app.config.js` and never displays profile environment values. The EAS CLI evaluates project code when you confirm a build.

Prepare the project first: install EAS CLI globally or as a project dependency, sign in with `eas login`, link the Expo project, configure signing credentials and EAS environments, and install `expo-dev-client` for a development-client profile. MobileFlow uses the installed CLI and runs `eas build --platform <android|ios> --profile <name> --non-interactive --freeze-credentials --wait`. It does not download CLI tools, log in or create signing credentials for you. Missing prerequisites are reported by MobileFlow or the EAS terminal.

EAS uploads project source to Expo and may consume build quota or incur charges. Build hooks and dependencies run according to the project configuration, and version settings may update app versions. Logs and artifact download links appear in the build terminal. The extension waits for the CLI's successful exit; it does not automatically download, install or submit cloud artifacts. **Cancel build** stops the local task; a submitted cloud build may continue and must be cancelled from Expo's dashboard. Local release pipelines and GitHub Actions export continue to use the existing Gradle/Flutter build steps; EAS is a separate project action.

See [Expo build profiles](https://docs.expo.dev/build/eas-json/) and the [EAS CLI reference](https://docs.expo.dev/eas/cli/). This integration has automated fixture coverage, but a real account-backed EAS build still needs qualification.

## Build an iOS app on macOS

Native iOS builds need macOS with Xcode. Add the app folder to **Build Projects**. MobileFlow detects, without running anything:

- an Xcode workspace or project in the folder or its `ios/` folder (a workspace wins, because CocoaPods apps need it),
- Flutter (`ios/Runner`), React Native and Expo apps with an `ios/` folder,
- a Swift package (`Package.swift`), built for the Simulator only.

Choose **Build iOS · Simulator** or **Build iOS · Archive and IPA…** (or **MobileFlow: Build iOS Simulator App** / **Build iOS Archive and IPA**). MobileFlow lists schemes with `xcodebuild -list -json`, asks for the scheme and configuration (Debug first for the Simulator, Release first for archives), and for archives the export method: development, ad hoc or App Store. A confirmation lists every command before anything runs.

- Simulator: `xcodebuild -scheme <S> -configuration <C> -sdk iphonesimulator -destination "generic/platform=iOS Simulator" -derivedDataPath <app>/build/mobileflow-ios build`.
- Archive: `xcodebuild ... -destination generic/platform=iOS archive`, then `xcodebuild -exportArchive` to `build/mobileflow-ios/Export/<method>/`. MobileFlow writes `ExportOptions-<method>.plist` (automatic signing) next to the derived data, or uses the project's own `ExportOptions.plist` when the app folder has one.
- Flutter: `flutter build ios --simulator --debug --no-pub` and `flutter build ipa --release --no-pub --export-method <method>` (or `--export-options-plist`). Flutter runs `pod install` itself.
- React Native, Expo and Xcode apps with a `Podfile`: when `Pods/Manifest.lock` is missing or does not match `Podfile.lock`, MobileFlow offers `pod install` with its own confirmation first. It never runs it without one.

Outputs (`.app`, `.xcarchive`, `.ipa`) are found in the conventional folders and listed under the project. Builds run as VS Code tasks, so **Cancel build** stops the task and its process tree. Signing uses the project's settings and the certificates and profiles already on the Mac. MobileFlow does not pass `-allowProvisioningUpdates`, create certificates or profiles, or upload anything. `build/` inside the app folder holds the outputs; add it to `.gitignore` if your project does not already ignore it. Expo apps without `ios/` and anyone on Windows or Linux can use **Build with EAS profile…** instead. This is covered by automated tests with fake tools; a real macOS qualification run is tracked in #6.

## Check iOS signing with App Store Connect

Prerequisites: a paid Apple Developer Program membership, and a team API key. In App Store Connect, open **Users and Access > Integrations > App Store Connect API**, create a team key with the **Developer** role or higher (Admin or App Manager also work), and download its `AuthKey_<key ID>.p8` file. Apple lets you download it only once. Note the **key ID** and the **issuer ID** shown above the key list. MobileFlow never asks for your Apple ID password.

**MobileFlow: Manage App Store Connect Access** imports the `.p8` file, pre-fills the key ID from the file name, and asks for the issuer ID. The key must be an EC P-256 key; it is stored only in VS Code SecretStorage. MobileFlow signs a 20-minute ES256 token with Node's `crypto` for each check; tokens are never stored or logged.

**Check iOS signing (App Store Connect)…** (or **MobileFlow: Check iOS Signing**) appears for iOS projects on every OS. It pre-fills the bundle ID from Expo `app.json` or the Xcode project's `PRODUCT_BUNDLE_IDENTIFIER` (test bundles and build-setting variables are skipped), then reads certificates, bundle IDs, devices and profiles with GET requests only. Next-page links are followed only on Apple's API host, up to 2000 items per list. The report in the MobileFlow output lists every certificate and profile with its expiry, and flags:

- certificates and profiles that have expired or expire within 30 days, and profiles that are not active,
- active profiles whose certificates have all expired,
- an app bundle ID that is not registered (wildcard IDs such as `com.example.*` count),
- a missing active development, ad hoc or App Store profile with a valid certificate for the app.

Nothing is created, revoked or registered, and the keychain is not touched.

**Choosing how to sign.** **Build iOS · Archive and IPA…** for Xcode, React Native and Expo apps asks how to sign: the project's signing settings (the default, which changes nothing), manual signing with a certificate and profile on this Mac, or, when an API key is set up, automatic signing with the key.

**Manual signing.** MobileFlow reads keychain signing identities with `security find-identity -v -p codesigning` and installed profiles from `~/Library/Developer/Xcode/UserData/Provisioning Profiles` and `~/Library/MobileDevice/Provisioning Profiles` with `security cms -D -i`. Both are read-only; nothing in the keychain or your account changes. It offers only profiles of the export method's type (development, ad hoc, App Store) that have not expired, cover the app's bundle ID (exact IDs first, then wildcards) and allow a certificate whose identity is in the keychain. The archive gets `CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=<team> CODE_SIGN_IDENTITY=<certificate> PROVISIONING_PROFILE_SPECIFIER=<profile UUID>`, and the export uses a generated manual `ExportOptions.plist` with `teamID`, `signingCertificate` and `provisioningProfiles` (it replaces the project's own `ExportOptions.plist` for that build). Because those build settings apply to every target, MobileFlow refuses manual signing for projects with more than one bundle ID, such as apps with extensions, and says to use the project's settings, automatic signing or an `ExportOptions.plist` instead. Flutter apps are not offered manual signing.

**Automatic signing with the key.** Automatic signing needs a separate confirmation, **Allow account changes**, because `-allowProvisioningUpdates` lets Xcode register the bundle ID and connected devices, create a signing certificate (adding its private key to the login keychain) and create or renew provisioning profiles. MobileFlow then writes the key to a private temporary folder (file mode 0600), passes `-allowProvisioningUpdates -authenticationKeyPath <file> -authenticationKeyID <id> -authenticationKeyIssuerID <issuer>` to both the archive and export steps, and deletes the folder when the build ends, fails or is cancelled. The confirmation shows `<temporary key file>` instead of the path. Flutter apps are not offered this, because `flutter build ipa` cannot pass the key to Xcode.

**Register a device.** **MobileFlow: Register iOS Device in Apple Developer Account** offers iPhones and iPads found by iOS discovery, or a typed UDID (40 hex characters, or the newer `ABCDEF01-0123456789ABCDEF` form). It first looks the UDID up (`GET /v1/devices?filter[udid]=`). An enabled device is reported and nothing is written. A disabled one can be re-enabled (`PATCH`), and a new one registered (`POST /v1/devices`, platform `IOS`), each only after a confirmation that names the UDID and device name and explains that Apple allows 100 devices of each type per membership year and that removing a device does not free its slot until renewal. Existing profiles do not change; regenerate them, or let Xcode do it with automatic signing.

**iOS version and build number.** **Bump iOS version…** (or **MobileFlow: Bump iOS Version and Build Number**) changes the marketing version (`CFBundleShortVersionString`) and build number (`CFBundleVersion`) after a confirmation that lists every file:

- Xcode and React Native: every literal `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` in `project.pbxproj`. Build-setting references such as `$(MARKETING_VERSION)` are left alone. MobileFlow refuses when targets or configurations disagree (the app and its extensions must match for App Store builds), or when an app `Info.plist` hard-codes the version instead of using `$(MARKETING_VERSION)` and `$(CURRENT_PROJECT_VERSION)`.
- Flutter: the `version: x.y.z+N` line in `pubspec.yaml`.
- Expo: `expo.version` and `expo.ios.buildNumber` in `app.json`, and literal values in a generated `ios/` project when they agree.

Only whole-number build numbers are bumped. The new build number is higher than the current one, the highest build number MobileFlow recorded after a successful archive of this project, and, when an App Store Connect key is set up, the highest build uploaded for the app's bundle ID (read-only: `GET /v1/apps` and `GET /v1/builds`, the 200 most recent). If App Store Connect cannot be read, the confirmation says so. Archive confirmations warn when the current build number is not above the one recorded for this project.

Tested against a fake App Store Connect API, fake Xcode and fake `security` output only.

## Find an existing APK automatically

Use **MobileFlow: Install APK from Folder** in the Command Palette, right-click an online Android device in **Devices**, or right-click a local folder in Explorer. In **Build Projects**, use **Install APK from this folder…** to search the selected app without choosing its root again. The welcome panel offers **Add folders…** and **Install APK from Folder**. Under any listed app, use **Install APK from another folder…** to browse independently. **Choose App or APK Folder** also accepts output folders and unrelated projects with APKs; build markers are only needed when you choose to build.

Choose the app’s project root or its build/output folder. No rebuild is required. MobileFlow searches for non-empty APK files, including Flutter `build/app/outputs/flutter-apk` and Gradle `app/build/outputs/apk` directories. One match is selected automatically. Multiple matches require a choice showing each path, size and modification time, so debug/release, flavor and architecture variants are not chosen silently.

Next, select an online Android target if needed and confirm the exact APK and device. MobileFlow checks the APK has not changed and the confirmed device remains available before using the existing ADB installation flow. Cancelling any picker or confirmation installs nothing. The command does not launch apps, clear app data or alter authorization. Installation can replace an installed app, and APK contents/signing are ultimately checked by Android.

Use a trusted workspace and a local folder accessible to the machine running the extension. Dependency/cache directories, nested symbolic links, intermediate outputs and standard Android test APKs are skipped. Scanning is bounded to 10 nested levels, 20,000 entries and 200 APKs. Deep folders are skipped with a warning while discovered APKs remain selectable. If the entry/file cap is exceeded or a folder is inaccessible, choose a narrower APK output directory. Empty APKs, AAB and APKS bundles are not selected. No matching APK means the app still needs to be built or a different output folder selected.

## Configure Android tools

In VS Code Settings, search **MobileFlow**. Resolution checks explicit executable settings, the configured SDK root, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, the default Windows SDK location and PATH. Invalid explicit settings fail instead of silently falling back.

```json
{
  "mobileflow.sdkPath": "C:/Android/Sdk",
  "mobileflow.adbPath": "",
  "mobileflow.emulatorPath": ""
}
```

Replace example paths with absolute paths for your machine; Linux and macOS paths are supported. Settings are machine-scoped. APKs must be local to the VS Code UI host.

## Recovery and safety boundaries

A workflow holds one explicit target and executes approved steps sequentially. Failure, cancellation or confirmed disconnect stops remaining steps. There is no automatic retry, resume, rollback, arbitrary shell/JavaScript step or device switching. Cancellation cannot undo an APK installation or other device work already applied.

Reconnected Android devices require explicit reselection. Streaming Logcat requires an explicit restart after reconnect. Physical USB recovery, authorization loss during a run, and the native Cancel click during a real APK installation still require hardware qualification.

Workflows and drafts use extension-owned VS Code profile storage. Android definitions remain version 1; iOS plans use version 2 in separate storage. A saved platform cannot change. Run artifacts remain in unique `workflow-runs` directories in global storage, including partial output after failure; automatic retention cleanup is not implemented.

## iOS limitation: known USB service crash

**Keep live iPhone discovery disabled on the affected Linux host.** Real discovery and unknown-authorization guards passed with isolated xtool 1.21.0, including an installed-extension baseline check. However, usbmuxd 1.1.1 repeatedly aborted with `free(): invalid pointer` after discovery. The crash reproduced with VS Code closed. Its exact cause remains unconfirmed, and installed-provider recovery is blocked.

Discovery is off by default. It requires reviewed xtool 1.21.0, Python 3 and working usbmuxd; Windows additionally requires a dedicated WSL distribution and separately approved USB forwarding. MobileFlow does not install runtimes, forward USB, change phone trust, pair, configure Apple accounts or start services. Review daemon pairing/preflight behavior before any separately approved live diagnostic. iOS plans remain usable without discovery, but cannot execute.

## Verification and limitations

An earlier Marketplace review recorded **107 passed tests with one Windows-only skip** (108 total), including Marketplace metadata and package-preservation checks. A fresh source copy also passed installation, compilation, tests and audit. Six device-free checks passed for the local review VSIX in an isolated installed VS Code host. These checks do not establish physical recovery or a fix for the daemon crash.

Full native Windows/Linux/macOS qualification, Android hardware recovery and active authorization-loss handling, iPhone authorization-error handling and final release sign-off remain incomplete. Historical reports of 101 preview tests, 23 installed-host checks, 6 restart checks and Windows/WSL discovery are not reconfirmed here because their original raw evidence is missing. Only one original VSIX is available in this checkout; preservation of all six historical packages cannot yet be established.

The current reviewed hardware snapshot is [the dated Marketplace and hardware assessment](website/progress-20261020-kennbuilds-0.5.1-review.json). It preserves PASS, FAIL, PENDING and BLOCKED separately. Raw device identities, crash reports, profiles and hardware evidence stay excluded from both Git and extension packages.

## Development and local documentation

Use Node.js **22 or newer** with the pinned packaging tool and npm. There are no runtime npm dependencies.

```sh
npm ci --ignore-scripts
npm test
npm run website:check
npm run github:check
npm audit
npm run marketplace:check
```

The Marketplace check intentionally reports BLOCKED until publisher ownership is verified. The numeric version and manifest publisher are approved. It does not publish anything or verify account ownership itself.

Press F5 with **Run MobileFlow** to open an Extension Development Host. To build a local review package, use a unique filename:

```sh
npm run package -- mobileflow-my-new-local-review.vsix
```

The script refuses overwrites. For a local pre-release review package, use `npm run package -- UNIQUE-NAME.vsix --pre-release`. This validates numeric versioning but does not establish publisher ownership. `npm run marketplace:package -- UNIQUE-NAME.vsix` additionally enforces submission-readiness metadata/privacy checks. Neither command publishes. Changing from `mobileflow-local.mobileflow` to `jenga.mobileflow` changes the extension identity and its profile storage location. Export saved workflows before switching; automatic storage migration is not implemented.

A source checkout also includes a documentation website and browser-local progress notes. Run `npm run website:serve` after configuring its private authentication file as described in [website operation](website/README.md). The server prints a loopback address. Website files and that server are not included in the VSIX; this README is the extension's self-contained UI guide. The website cannot operate phones or execute workflows, and planning notes cannot change verified gates.

See [contributing](CONTRIBUTING.md), [workflow JSON](docs/workflows.html), [architecture](docs/architecture.md) and [security reporting](SECURITY.md). Configure a private reporting channel before a public listing. Current repository links are provided for source review; public accessibility and hosted CI must be checked before submission. No Marketplace publication, Git tag or deployment is part of readiness preparation.

MIT license. See [LICENSE](LICENSE).

## App identity and release build outputs

**Install & Launch** reads the application ID and launcher activity from the selected APK using the installed SDK Build-Tools `aapt2`; no package or activity typing is required. Configure `mobileflow.sdkPath` if SDK environment variables are unset. A missing tool, invalid APK or missing launcher fails before installation. In a saved custom workflow, leave the Android application ID blank after an Install APK step to use that APK automatically. Clear an old manually entered ID to enable detection. Explicit IDs remain supported for multi-app workflows; restart-only workflows still require an explicit application ID. The resolved app and activity appear in the run confirmation.

Each project offers **Install APK file…**, folder APK discovery, **Build APK · Debug**, **Build APK · Release**, and **Build AAB · Release (Google Play)**. Release commands use the project’s existing signing configuration; MobileFlow does not create keys, verify production signatures or publish artifacts. Under each project, a **Release** row shows the detected version and versionCode (from `pubspec.yaml`, Expo `app.json` or the app Gradle script) and whether the release build type uses a release key, the debug key or no signing config, including missing `key.properties` or keystore files. Click it, or run **MobileFlow: Check Android Release Setup**, for details in the build output. The same summary appears in the release-build confirmation. Inspection only reads build files; it never runs Gradle, and passwords are never parsed or shown. After a successful release build, each output's signature is checked: APKs with SDK Build-Tools `apksigner` (run as `java -jar build-tools/<version>/lib/apksigner.jar`, so no batch file or shell is involved), and AABs with the JDK's `keytool -printcert -jarfile`. The output rows show **release key**, **debug key**, **unsigned** or **signature does not verify**, and the build output lists the certificate subject and SHA-256 fingerprint. **MobileFlow: Verify APK/AAB Signature** checks any file you pick. Java is found through `JAVA_HOME`, Android Studio's bundled JBR, or PATH. If Java or Build-Tools are missing, the check is skipped with a note and the build still succeeds. **Bump version…** under each project, or **MobileFlow: Bump Android App Version**, offers build-number-only, patch, minor or major bumps and edits only the version lines: `version: x.y.z+code` in `pubspec.yaml`; `expo.version` and `expo.android.versionCode` in `app.json`, plus literal values in a generated `android/app/build.gradle`; or the literal `versionCode`/`versionName` in the app Gradle script. Commented lines are skipped and computed values are never rewritten. Each successful release build records its versionCode in the VS Code profile. Later bumps always go past it, and the release-build confirmation warns when the current versionCode was already used.

**Set up release signing…** (or **MobileFlow: Set Up Android Release Signing**) selects an existing keystore or creates a new PKCS12 upload keystore with `keytool` (RSA 2048, 10,000 days). New keystores must be saved outside the project folder, and an existing file is never overwritten. The keystore is opened once to confirm the alias and passwords and to record the certificate SHA-256. The passwords are saved only in VS Code SecretStorage and reach `keytool` through per-process environment variables (`-storepass:env`). Release builds then receive Android Gradle Plugin's injected signing properties (`android.injected.signing.*`, the mechanism Android Studio uses for signed builds) as `ORG_GRADLE_PROJECT_…` variables in the build task's environment. This overrides the project's `signingConfig` for that build only, without editing build files, and the command line and logs show no passwords. `flutter build` does not pass these variables on to Gradle, so Flutter release builds with a MobileFlow key run `android/gradlew assembleRelease` or `bundleRelease` (the tasks `flutter build` runs) and read outputs from `build/app/outputs/apk` or `bundle`. After the build, the signature check confirms every output carries the configured key's SHA-256; a different certificate is flagged. This is the *upload* key: with Play App Signing, Google holds the app signing key, and the setup offers to copy the upload certificate's SHA-256 for Play Console. **Stop using this upload key** deletes the saved passwords and leaves the keystore file untouched. Back up the keystore and its password; MobileFlow cannot recover them.

**Publish to Google Play…** (or **MobileFlow: Publish to Google Play**) uploads a release AAB with the Google Play Android Publisher API v3 in a single edit: open the edit, list tracks, upload the bundle, update the chosen track, commit. If any step fails, the edit is deleted, so nothing stays half-applied. Access uses a Google Cloud service-account JSON key (**MobileFlow: Manage Google Play Access**). The key is validated, accepted only with Google's own token endpoint, and stored only in VS Code SecretStorage. MobileFlow signs a JWT with Node's `crypto` and exchanges it for a one-hour access token, which is never stored or logged. Before any request, MobileFlow requires a release AAB signed with a release key (and with the MobileFlow upload key, if one is set up), pre-fills the package name from `applicationId` or Expo `android.package`, and asks for the track and status (release, a staged production rollout of 50/20/10/5/1%, or draft). Release notes are read from `fastlane/metadata/android/<language>/changelogs/<versionCode>.txt` or `default.txt` (the fastlane *supply* layout), or typed as en-US text. A summary confirmation follows, with a second one for production. Inside the edit, the upload stops if the project's versionCode is not higher than every versionCode already on Google Play's tracks, and the track is not updated if the uploaded bundle reports a different versionCode. Google errors are translated: missing permission or API access, an unknown package (create the app and upload its first release in Play Console by hand), a reused versionCode, the wrong upload key, and draft-only apps. **Manage Google Play rollout…** (or **MobileFlow: Manage Google Play Rollout**) lists in-progress and halted staged releases on every track. Listing is read-only: the edit is discarded, never committed. For the chosen release it offers **increase** (to 2/5/10/20/50%, only above the current fraction), **halt** (in progress only), **resume** (halted only) and **complete** (100%, removing the fraction). After a confirmation that states the before and after and the effect on users, the track is read again inside a new edit. A release whose status or fraction changed in Play Console since it was listed is refused rather than overwritten. As in Google's staged-rollout guide, the update names only the changed release, sent as Google returned it (notes and name kept) with the new status and fraction. Publishing and rollouts share one edit helper that commits on success and deletes the edit on any failure or after read-only use. **Update Google Play store listing…** (or **MobileFlow: Update Google Play Store Listing**) reads the fastlane *supply* layout: `fastlane/metadata/android/<language>/title.txt`, `short_description.txt`, `full_description.txt`, `video.txt`, `images/icon.png`, `images/featureGraphic.png`, `images/tvBanner.png` and `images/<type>Screenshots/*.png` (phone, seven-inch, ten-inch, TV and Wear). Google Play limits (30, 80 and 4000 characters, a YouTube video URL, at most 8 images per type, 8 MB per image) are checked before any request. After a confirmation listing each language and what will change, one edit updates the text (fields missing locally keep their current Play Console value; a language new to the listing needs a `title.txt`), replaces every image of each type present locally, leaves other types untouched, and commits. Any failure discards the edit. This is tested against a fake API only and has not yet been run against a real Play Console account.

**Release pipelines** (schema version 3, `kind: "release"`) run approved release steps on a project folder: `bumpVersion` (`build`/`patch`/`minor`/`major`), `build` (`release-apk`/`release-aab`) and `verifySignature`. Validation requires the bump to come before any build and a build before verify, builds each output type at most once, allows 1–10 steps, and rejects unknown fields. Built-ins: **Release AAB for Google Play**, **Release APK** and **Patch release (APK + AAB)**. They appear in the Workflows view (rocket icon) and run with **MobileFlow: Run Release Pipeline**. Saved pipelines are imported with **Import and Save Workflow** and stored separately (`mobileflow.releasePipelines.v1`), so device workflows (versions 1 and 2), their storage and the visual editor are unchanged. Before anything changes, the run plans the version bump and every build: commands, upload key, Flutter Gradle path and reuse warnings. It then shows one confirmation listing each step. Steps run in order with a cancellable progress notification and stop at the first failure. Each build is planned again after the bump, and the verify step fails if any output is unsigned, debug-signed, signed with the wrong upload key, or could not be checked. Expo projects must be prepared first; pipelines never generate native files. The workflow builder edits release pipelines as a third platform, **Release pipeline · project**. It has its own step library (Bump version, Build release, Verify signatures), dropdowns for the bump type and build output, a 10-step limit, the three built-ins as templates, and live validation that names the step breaking the release order. Saving, updating (with change detection), duplicating, reopening and JSON import/export use the pipeline store. **Review & run** hands the pipeline to the same runner, which asks for the project and shows its single confirmation; step results then appear in the builder's run activity. The step types are defined in the dependency-free `releaseTypes.ts`, so the webview shares them without Node code.

**Export Release Pipeline to GitHub Actions** (context menu on a pipeline in the Workflows view, or the Command Palette) writes `.github/workflows/mobileflow-<pipeline-id>.yml` at the Git repository root, which may be a parent of the project in a monorepo. It never overwrites an existing file, and nothing is committed or pushed. The workflow:
- runs on `workflow_dispatch` and `v*` tags on `ubuntu-latest`, with `contents: read` permissions;
- sets up Temurin JDK 17, plus Flutter (`flutter pub get`, then `flutter build apk --config-only` to write `android/local.properties`) or Node 20 with the project's npm/yarn/pnpm lockfile install;
- decodes the upload keystore from `MOBILEFLOW_UPLOAD_KEYSTORE_BASE64`;
- builds each output with the Gradle wrapper and Android Gradle Plugin's `-Pandroid.injected.signing.*` properties from the `MOBILEFLOW_UPLOAD_KEYSTORE_PASSWORD`, `MOBILEFLOW_UPLOAD_KEY_ALIAS` and `MOBILEFLOW_UPLOAD_KEY_PASSWORD` secrets (GitHub masks them in logs);
- verifies signatures with `apksigner.jar` (APK) and `jarsigner -verify -strict` plus `keytool` (AAB), failing on unsigned, debug-signed, tampered or partially signed outputs and, when a MobileFlow upload key is set up, a wrong fingerprint;
- uploads the outputs as artifacts.

Version bumps are not exported: CI builds the committed version. Projects outside a Git repository, unprepared Expo projects and paths with shell-sensitive characters are refused. The build output lists the secrets to add; MobileFlow never handles their values. `npm run compile` now clears `out/` first, so compiled files from deleted sources can never be packaged.

### GitHub Actions export

Add the four secrets in GitHub (**Settings → Secrets and variables → Actions**), or with the [GitHub CLI](https://cli.github.com/) from the repository folder. `gh` prompts for each password, so it never appears in your shell history. Replace `upload.jks` and `upload` with your keystore path and alias:

```powershell
# PowerShell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("upload.jks")) | gh secret set MOBILEFLOW_UPLOAD_KEYSTORE_BASE64
gh secret set MOBILEFLOW_UPLOAD_KEYSTORE_PASSWORD
gh secret set MOBILEFLOW_UPLOAD_KEY_ALIAS --body "upload"
gh secret set MOBILEFLOW_UPLOAD_KEY_PASSWORD
```

```sh
# bash (Linux, macOS, Git Bash); on macOS use: base64 -i upload.jks
base64 -w0 upload.jks | gh secret set MOBILEFLOW_UPLOAD_KEYSTORE_BASE64
gh secret set MOBILEFLOW_UPLOAD_KEYSTORE_PASSWORD
gh secret set MOBILEFLOW_UPLOAD_KEY_ALIAS --body "upload"
gh secret set MOBILEFLOW_UPLOAD_KEY_PASSWORD
```

Then commit `.github/workflows/mobileflow-<pipeline-id>.yml` and push a `v*` tag, or run the workflow from the **Actions** tab. A successful release build does not establish store readiness. AAB files are build outputs for distribution and cannot be installed directly using the APK install action. Native Windows/macOS and real release builds still need qualification. See the [Android command-line build guide](https://developer.android.com/build/building-cmdline), [Flutter release guide](https://docs.flutter.dev/deployment/android), and [AAPT2 documentation](https://developer.android.com/tools/aapt2).
