# MobileFlow

Android device automation and visual workflows inside VS Code, with experimental iOS discovery and workflow planning.

**Current source: `0.4.0-preview.1`.** The preserved v0.3 package is the Android baseline. iOS execution is disabled. Full release sign-off remains pending; this is a supervised local development preview.

Repository: [Kennjenga/Mobileflow](https://github.com/Kennjenga/Mobileflow). Public access was not confirmed during preparation; authenticate if it is private.

## Web interface and knowledge base

```sh
npm run website:serve
```

Open **http://127.0.0.1:4173** for the landing page, 15 searchable guides and a release-progress dashboard. Start with the [UI walkthrough](http://127.0.0.1:4173/#docs/ui-guide) for the VS Code sidebar, workflow builder and external xtool build path. The website has no device bridge. Its reviewed release snapshot is separate from browser-local planning notes. Export/import notes to transfer them; they do not change verified gates or automatically sync with GitHub or VS Code.

See [website/README.md](website/README.md) for operation and content maintenance. The site uses local assets, supports GitHub Pages repository subpaths and needs no framework installation.

## What it handles

- Android discovery and explicit selection, screenshots, local APK installation, separately confirmed application-data clearing, Logcat and emulator launching.
- Sequential Install & Launch, Restart & Inspect and Debug Snapshot workflows.
- Visual builder with approved steps, forms, validation, reorder, templates, persistence, duplication and validated JSON transfer.
- Fixed serial targeting, native confirmation, progress, scoped cancellation and retained artifacts.
- Optional xtool 1.21.0 read-only iPhone discovery and iOS plans. Trust verification, signing, installation, launch, screenshots, logging and iOS execution are unavailable.

The Android device layer works independently of project framework: Flutter, React Native, Expo Android and native Android projects can use the same installed APK/device tooling. This does not promise iOS build compatibility.

## Install and first run

Use VS Code **1.95 or newer**. In Extensions, open the **…** menu, select **Install from VSIX…** and choose an existing MobileFlow package. Reload if prompted. VSIX baselines remain local and excluded from Git. A new clone contains source; create a distinct development package as described below.

```sh
code --install-extension ./mobileflow-0.4.0-preview.1.vsix
```

Install Android SDK Platform-Tools. Emulator launching additionally needs the Android Emulator tool and an AVD created in Android Studio. For a physical phone, enable USB debugging, connect USB and authorize your trusted computer. Some Windows devices require a manufacturer driver. MobileFlow does not pair automatically.

Open MobileFlow in the Activity Bar, refresh and select an online Android target. Run Debug Snapshot to capture metadata, a screenshot and recent logs without restarting an app. Review the native confirmation's target and steps. Inspect artifacts in MobileFlow Output.

## Android configuration

Resolution order: explicit executable setting, configured SDK root, ANDROID_HOME, ANDROID_SDK_ROOT, default Windows SDK location, then PATH. Invalid explicit settings fail instead of silently falling back. Example:

```json
{
  "mobileflow.sdkPath": "C:/Android/Sdk",
  "mobileflow.adbPath": "",
  "mobileflow.emulatorPath": ""
}
```

Replace the path for your machine. Settings are machine-scoped. Tooling runs on the VS Code UI host, including remote workspaces; APKs must be local to that host.

## Visual workflows

Run **MobileFlow: New Visual Workflow**. Choose Android, start with a template or add approved steps: install, launch, stop, metadata, screenshot and logs. Configure forms, reorder and save. Open saved items with Open Workflow Builder; Duplicate creates a fresh ID. Run requires exact-target confirmation.

Import validates a draft without running it. Export refuses existing destinations. Android definitions remain version 1; iOS planning uses version 2 with platform ios and separate storage. A saved platform cannot change. Opening a plan, template or draft never executes it.

Failure, cancellation or confirmed disconnect stops remaining steps. No automatic retry, resume, rollback, parallel execution, arbitrary shell/JavaScript steps or device switching. Cancellation cannot reverse device work already applied. Data clearing is a separately confirmed command and is excluded from workflows.

Artifacts remain in unique workflow-runs folders in extension global storage. Output shows full locations; there is no automatic retention cleanup. Review screenshots and logs for private information before sharing.

## iOS preview boundaries

Discovery is off by default and needs reviewed tooling: xtool 1.21.0, Python 3 and a working usbmuxd socket. Windows also requires a dedicated WSL distribution and separately configured USB forwarding. MobileFlow does not install runtimes, forward USB, pair, change trust or contact Apple accounts automatically. Do not blindly start a stock USB daemon on an untrusted phone; pairing preflight behavior needs review.

Real iPhone discovery and identity/authorization-unknown execution guards passed on the tested Windows/WSL setup. USB recovery, real authorization errors and native Linux/macOS remain unverified. Saved iOS plans cannot run. Additional iOS operations require separate assessment and qualification.

## Verification status

Recorded preview qualification: **101 automated tests, 23 isolated installed-host fixture checks and 6 restart checks**. Historical host checks are separate from current local runs and physical hardware evidence.

Remaining gates include Android physical USB recovery, mid-run authorization loss, native Cancel during a real APK install, iPhone USB recovery, real iPhone authorization errors, native Linux/macOS qualification and release-owner sign-off. Initially unauthorized Android rejection and approved physical fixture workflows passed separately.

The reviewed snapshot is [website/progress.json](website/progress.json). Raw evidence, physical identities, private handoffs and machine-specific hardware harnesses remain local and excluded from Git. Do not run destructive hardware procedures without explicit approval.

## Develop and validate

Use Node.js **22** and npm. All dependencies are local development tools; there are no runtime npm dependencies.

```sh
npm ci --ignore-scripts
npm test
npm run website:check
npm run github:check
```

Open this project in VS Code and press F5, selecting Run MobileFlow. The compile task launches an Extension Development Host. Unit tests need no physical phone.

Create a new, unique package filename:

```sh
npm run package -- mobileflow-my-development-build.vsix
```

The script refuses overwrites. No packages were rebuilt for website preparation.

## GitHub and documentation

- [Push preparation and optional manual Pages deployment](docs/github-setup.md)
- [Architecture](docs/architecture.md)
- [Workflow JSON guide](docs/workflows.html)
- [Contributing](CONTRIBUTING.md)
- [Security and private reporting](SECURITY.md)

Prepared CI checks Windows, Linux and macOS; those jobs have not run on GitHub yet. Pages deployment is manual-only. No push, tag, publication or deployment is performed during preparation.

MIT license. See [LICENSE](LICENSE).
