# Architecture

MobileFlow runs as a VS Code UI-host extension. `src/extension.ts` registers commands, sidebar views, device providers, storage and cleanup. Local APKs and executables must be on that UI host even when the workspace is remote.

`src/core` models devices, capabilities, selection and connection monitoring. Android discovery uses ADB; optional iOS discovery uses the xtool adapter. iOS entries remain authorization-unknown and cannot be selected for execution. Optional iOS failures remain isolated from Android.

`src/platforms/android` owns tool resolution, ADB arguments, emulator processes, workflow actions and Logcat. `src/platforms/ios` owns fixed xtool operations and transport. Windows uses an explicitly configured dedicated WSL distribution and the bundled Python supervisor. MobileFlow never configures USB forwarding or trust automatically.

`src/workflows` validates approved schemas, stores workflows separately by platform, coordinates device leases and executes sequential steps on one serial. Failure, cancellation or disconnect stops remaining steps. Completed Android-side actions cannot be rolled back. Run artifacts are retained in extension global storage.

`src/editor` validates the typed message protocol, controls persistence/import/export and panel lifecycle. `src/webview` supplies the visual editor. ADB and filesystem access stay in the host, behind a restrictive webview CSP.

`website/` is a separate, dependency-free static site. Its knowledge base uses reviewed source content. Its release dashboard reads a versioned public JSON snapshot; personal planning notes use browser-local storage with validated import/export. It does not connect to devices or claim live test results.
