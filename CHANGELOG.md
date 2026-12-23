# Changelog

## Unreleased

- iOS version and build numbers (#14, part 5, not yet verified on a Mac): **Bump iOS version…** updates `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` in the Xcode project, `pubspec.yaml` for Flutter, or `app.json` for Expo (keeping a generated `ios/` project in step). The new build number is above the current one, the highest archived here and, with an App Store Connect key, the highest uploaded build. Archives record their build number and warn on reuse. Mismatched targets and hard-coded Info.plist versions are refused.
- iOS device registration (#14, part 4, not yet verified against Apple): **MobileFlow: Register iOS Device in Apple Developer Account** registers a connected or typed iPhone or iPad, or re-enables a disabled one, after reading the account first and confirming. Already-enabled devices are never registered twice.
- Manual iOS signing (#14, part 3, not yet verified on a Mac): archives can be signed with a chosen keychain identity and installed provisioning profile. Only valid profiles of the export type that cover the bundle ID and match a local certificate are offered; reading uses `security` only and changes nothing. Projects with several bundle IDs (app extensions) are refused with guidance.
- Automatic iOS signing (#14, part 2, not yet verified on a Mac): archives can be signed with the App Store Connect key through `-allowProvisioningUpdates`, after a separate confirmation that Xcode may change the Apple Developer account. The key is written to a private temporary file only for the build and always deleted afterwards. Not offered for Flutter.
- iOS signing check (#14, part 1, not yet verified against Apple): **MobileFlow: Manage App Store Connect Access** keeps a team API key (issuer ID, key ID, `.p8`) in VS Code SecretStorage, and **Check iOS signing (App Store Connect)…** reads certificates, bundle IDs, devices and provisioning profiles (GET only) and reports expired or expiring items, profiles with only dead certificates, unregistered bundle IDs and missing development, ad hoc or App Store profiles for the app. Privacy: MobileFlow now contacts Apple, only when you run this check.
- iOS builds on macOS (#13): **Build iOS · Simulator** and **Build iOS · Archive and IPA…** for Xcode projects and workspaces, Flutter, React Native and Expo apps with `ios/`, and Simulator builds of Swift packages. Schemes come from `xcodebuild -list`, archives are exported with a development, ad hoc or App Store `ExportOptions.plist` (or the project's own), `pod install` runs only after its own confirmation, and `.app`, `.xcarchive` and `.ipa` outputs are listed. On Windows and Linux the tree says native builds need macOS and Expo apps can use EAS. Not yet qualified on a real Mac.
- Google Play store listing (#12, not yet verified against Play): **Update Google Play store listing…** uploads title, short and full description, video URL, icon, feature graphic, TV banner and screenshots from the fastlane *supply* layout in `fastlane/metadata/android/<language>/`. Text and image limits are checked before any request, fields missing locally keep their Play Console value, only image types present locally are replaced, and everything runs in one edit after a confirmation that lists each language.

- Expo EAS build profiles: choose development clients, internal previews, production or custom profiles for Android and iOS cloud builds. Create a new `eas.json` without overwriting existing configuration, resolve inherited settings, check development-client prerequisites, and confirm before uploading source. Uses an installed EAS CLI, waits for completion, and freezes signing credentials; remote builds may continue after local cancellation. Real EAS account-backed builds remain unqualified.
- Updated packaging-tool authentication dependencies to clear the high-severity MSAL advisory.

- Exported GitHub Actions workflows now verify AAB signature integrity and reject tampered or partially signed bundles before artifact upload, while accepting normal self-signed Android upload certificates.

- GitHub Actions export (#17): **Export Release Pipeline to GitHub Actions** writes a CI workflow that builds with the Gradle wrapper, signs with the upload key from repository secrets, verifies signatures (fingerprint-checked when a MobileFlow upload key is set up) and uploads the outputs. It never overwrites a file, commits or pushes. `npm run compile` now clears `out/`, so stale compiled files cannot be packaged.
- Release pipelines (#17): project-level pipelines (schema version 3) that bump the version, build a release APK/AAB and verify signatures after one confirmation listing every step, stopping at the first failure. Built-ins: Release AAB for Google Play, Release APK, Patch release (APK + AAB). Custom pipelines import as JSON and are stored apart from device workflows, which are unchanged.
- Release pipelines in the workflow builder (#17): choose **Release pipeline · project** as the platform to build pipelines visually, with templates, dropdowns for bump type and output, validation that names the out-of-order step, save/update/duplicate/import/export, and runs whose step results appear in the builder.
- Release readiness check (#11): each project shows its version, versionCode and release signing status (release key, debug key, unsigned or not generated), with issues such as debug-signed release builds or missing `key.properties` and keystore files. Available in the Build Projects tree, through **MobileFlow: Check Android Release Setup**, and in the release-build confirmation. Read-only; passwords are never shown.
- Signature verification (#11): release builds now check each APK (`apksigner`) and AAB (`keytool`) and show release key, debug key, unsigned or invalid, with the certificate SHA-256 fingerprint. **MobileFlow: Verify APK/AAB Signature** checks any file. Missing Java or Build-Tools skips the check without failing the build.
- Version bumps (#11): **Bump version…** raises the versionCode and optionally the patch, minor or major version in `pubspec.yaml`, `app.json` (with a generated Gradle file kept in step) or the app Gradle script, changing only the version lines after a confirmation. Successful release builds record their versionCode; bumps never reuse it, and the release-build confirmation warns when a versionCode was already used.
- Upload key signing (#11): **Set up release signing…** selects or creates an upload keystore, keeps its passwords in VS Code SecretStorage, and signs release builds with it through Android Gradle Plugin's injected signing properties passed in the task environment. Build files are not edited and no password appears on a command line. Keyed Flutter releases run the Android Gradle wrapper, because `flutter build` does not forward these variables. Outputs are checked against the key's SHA-256, and the upload certificate fingerprint can be copied for Play App Signing.
- Google Play publishing (#12, not yet verified against a real Play Console account): **Publish to Google Play…** uploads a signed release AAB to the internal, closed, open or production track through the Android Publisher API, with release notes, staged production rollouts and drafts. Signature, versionCode and the track's existing versionCodes are checked before upload, the edit is discarded on any failure, and production needs a second confirmation. A service-account key is kept in VS Code SecretStorage (**MobileFlow: Manage Google Play Access**). Privacy: MobileFlow now contacts Google, only when you publish or manage a rollout.
- Google Play rollouts (#12, not yet verified against Play): **Manage Google Play rollout…** lists staged releases on every track (read-only) and increases, halts, resumes or completes one after a confirmation. The release is re-read before changing, so changes made in Play Console in the meantime are not overwritten.

## 0.5.1 (pre-release)

- Removed automatic centering of the Android emulator window on Windows. It relied on a PowerShell helper that called Windows window APIs. Emulators still launch normally; position the window yourself if needed.
- Added a Privacy section to the listing: MobileFlow collects no data and makes no network requests of its own.

## 0.5.0 (pre-release)

- First Marketplace pre-release candidate, published as `kennbuilds.mobileflow`. Earlier local builds used `jenga.mobileflow` or `mobileflow-local.mobileflow`. Export saved workflows before switching, because each ID has its own storage.
- Pre-releases now use odd minor versions (0.5.x) and stable releases even ones, following the Marketplace convention.
- New extension icon and a user-focused Marketplace listing page.
- Includes everything from 0.4.0-preview.1 below.

## 0.4.0-preview.1 (local preview)

- Optional xtool 1.21.0 USB discovery with machine-scoped settings, discovery-only iPhone entries and explicit authorization-unknown status. Windows uses a dedicated WSL distribution; iOS remains disabled by default.
- Bounded Python process supervisor with cancellation, owned process-group cleanup and actionable missing-runtime/USB-service errors. No trust, account, SDK or USB-forwarding setup is performed automatically.
- Platform selection and an iOS Device Identity planning template in the visual builder. Save, reopen, duplicate and validated JSON import/export are available; iOS execution, deployment and signing remain disabled.
- Preserve Android version 1 workflows and storage. Store iOS version 2 plans separately; protect cross-platform identities, update conflicts and legacy Android drafts.
- Android command capability guards and platform-scoped discovery keep optional iOS failures isolated from Android operations.
- This local preview is not a qualified iOS automation release. Physical iPhone, native Linux/macOS and earlier Android hardware gates remain open.

## 0.3.0

- Isolate draft recovery in an extension-owned file; serialize workflow and selected-device profile writes to protect saved workflows during rapid editing.

- Visual workflow builder with approved step catalog, parameter forms, add/remove/reorder, templates and actionable validation.
- Profile-backed create/edit/reopen/duplicate with explicit update confirmation and conflict detection; original create-only import behavior remains intact.
- Existing serial-bound workflow engine powers editor progress, errors and scoped cancellation.
- Restrictive webview CSP, validated typed host messages, local assets, bounded JSON import and non-overwriting export.
- Separate draft recovery, panel lifecycle cleanup and preserved v0.1/v0.2 VSIX baselines.

## 0.2.0

- Three sequential Android workflows: Install & Launch, Restart & Inspect, and Debug Snapshot.
- Native Workflows sidebar with step previews, input prompts, target confirmation, progress, cancellation and summaries.
- Validated version 1 JSON workflows can be imported and saved in the current VS Code profile. No automatic execution, arbitrary commands, scripts or workflow data clearing.
- Each run binds one serial, stops on failure or disconnect, and prevents overlapping device operations. Cancellation reaches owned ADB commands and releases the device for retry.
- Android launch/stop, metadata and bounded log actions reuse the existing ADB client. Launch uses the app launcher or an optional explicit activity class.
- Screenshot, metadata and log artifacts use unique run folders in extension storage and never overwrite existing files. Interactive Logcat remains separate.
- Reset & Reinstall is deferred. Physical-device workflow regression and a real unauthorized-device scenario remain unverified; see the project verification report.

## 0.1.0

- Stability and UX: cancellable command progress, operation stages, duplicate-action protection, actionable Android errors, and full diagnostics in Output.
- Connection checks every five seconds while a MobileFlow view or Logcat is active; quiet retries and safe handling of temporary discovery failures and reconnection.
- Windows emulator centering now shows the owned phone window, which could remain hidden when launched by a background process.

- Emulators launched on Windows open centered in the usable screen area.

- Initial Android support: discovery, active-device selection, screenshot capture, APK installation, confirmed application-data clearing, Logcat, and emulator management.
- Windows SDK discovery, configurable SDK/executable paths, VS Code sidebar, F5 debugging, automated tests, and local VSIX packaging.
- Hardware verification fix: Windows cleanup terminates the owned emulator process tree so QEMU does not survive extension deactivation.
