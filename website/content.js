'use strict';
window.MOBILEFLOW_CONTENT = {
  presets: {
    snapshot: { name: 'Debug Snapshot', caption: 'A useful starting point: inspect without restarting the app.', steps: [['01', 'Read device metadata', 'metadata', 'Collect device properties'], ['02', 'Capture a screenshot', 'screenshot', 'Save a PNG artifact'], ['03', 'Capture recent logs', 'logs', '200 lines · bounded capture']] },
    install: { name: 'Install & Launch', caption: 'From a local Android APK to an app running on your selected device.', steps: [['01', 'Install your APK', 'install', 'Choose a local .apk file'], ['02', 'Launch your app', 'launch', 'Set package ID and optional activity']] },
    inspect: { name: 'Restart & Inspect', caption: 'Restart deliberately, then collect a reproducible debugging snapshot.', steps: [['01', 'Stop the app', 'stop', 'Only the configured package'], ['02', 'Launch the app', 'launch', 'Explicit target retained'], ['03', 'Read device metadata', 'metadata', 'Collect device properties'], ['04', 'Capture a screenshot', 'screenshot', 'Save a PNG artifact'], ['05', 'Capture recent logs', 'logs', '200 lines · bounded capture']] }
  },
  articles: [
    {id:'quickstart',group:'Start here',title:'Your first five minutes',description:'Install the extension, connect Android and capture your first snapshot.',time:'5 min',body:`
      <p class="lead">One sidebar for your devices. One visual editor for the steps you repeat.</p>
      <h2>1. Install MobileFlow</h2><p>Use VS Code 1.95 or newer. Open Extensions, choose the <strong>…</strong> menu, then <strong>Install from VSIX…</strong>. Select your existing MobileFlow package and reload if prompted. The Android baseline is v0.3; the current local planning preview is <code>0.4.0-preview.1</code>. Neither is a Marketplace download.</p>
      <pre><code>code --install-extension ./mobileflow-0.4.0-preview.1.vsix</code></pre>
      <p>If you only have source, follow <a href="#docs/development">Development & packaging</a> to build a new uniquely named package. Existing local VSIX files are intentionally not committed.</p>
      <h2>2. Make Android available</h2><p>Install Android SDK Platform-Tools. For a physical phone, enable USB debugging, connect USB, unlock it and accept the RSA prompt for a computer you trust. Device manufacturers may require a Windows driver. For an emulator, create an AVD first.</p>
      <h2>3. Select the target</h2><p>Open MobileFlow in the VS Code Activity Bar. Use <strong>Refresh Devices</strong>, then select an online Android row. Confirm the <strong>Active</strong> marker. Operations target one explicit serial. A disconnected target must be explicitly selected again after it returns.</p>
      <h2>4. Capture a Debug Snapshot</h2><p>Open Workflows, choose <strong>Debug Snapshot</strong>, review the exact target and steps in the native confirmation, then run. It captures metadata, a screenshot and recent logs without restarting an app. Inspect the output and artifact paths in the MobileFlow Output channel.</p>
      <aside>Logs and screenshots can contain private data. Inspect them before sharing. The website never connects to your device or runs a workflow.</aside>
      <h2>Next</h2><p>Build your own list in the <a href="#docs/builder">visual workflow editor</a>, or check <a href="#docs/troubleshooting">troubleshooting</a> if your device does not appear.</p>`},
    {id:'setup',group:'Start here',title:'SDK, devices & emulators',description:'Tool resolution, machine settings, USB authorization and emulator behavior.',time:'6 min',body:`
      <h2>Android tooling</h2><p>ADB is supplied by Android SDK Platform-Tools. Emulator management additionally requires the Android Emulator tool and an existing AVD, usually created in Android Studio Device Manager. ADB discovery does not require emulator tooling.</p>
      <h2>Resolution order</h2><p>MobileFlow checks an explicit executable setting, configured SDK root, <code>ANDROID_HOME</code>, <code>ANDROID_SDK_ROOT</code>, the default Windows SDK location, then PATH. An invalid explicit path produces an error; it does not silently choose another executable.</p>
      <pre><code>{
  "mobileflow.sdkPath": "C:/Android/Sdk",
  "mobileflow.adbPath": "",
  "mobileflow.emulatorPath": ""
}</code></pre><p>These paths are examples. Use absolute paths for your own machine; do not add extra quotes around paths containing spaces. Settings are machine-scoped.</p>
      <h2>Remote workspaces</h2><p>The extension is a UI-host extension. ADB, emulator tooling and APK files must be local to the machine running the VS Code UI, even if your project is in a remote workspace. A remote APK URI cannot be sent to local ADB.</p>
      <h2>Physical and wireless devices</h2><p>Use an authorized USB connection. Wireless ADB targets already paired and connected through SDK tooling can appear; MobileFlow does not pair automatically. Do not revoke trust or alter authorization just to diagnose a missing row without reviewing the effect first.</p>
      <h2>Emulators</h2><p>Available Emulators lists installed AVDs. Use Launch Emulator to start one. Windows launches are centered in the primary screen's usable area. A successful startup check does not guarantee Android has finished booting. MobileFlow cleans up emulator processes it owns on deactivation; externally launched emulators are untouched.</p>`},
    {id:'commands',group:'Android',title:'Device command reference',description:'What every sidebar action does, including timeouts and confirmations.',time:'5 min',body:`
      <div class="table-wrap"><table><thead><tr><th>Command</th><th>Behavior</th></tr></thead><tbody>
      <tr><td>Refresh Devices</td><td>Discover connected Android devices and running emulators; refresh available AVDs.</td></tr>
      <tr><td>Select Active Device</td><td>Explicitly choose an online Android target. The selection is profile-backed.</td></tr>
      <tr><td>Capture Screenshot</td><td>Capture PNG bytes, choose a save location and optionally open the image.</td></tr>
      <tr><td>Install APK</td><td>Choose a local APK; install or replace it using ADB installation with cancellable progress.</td></tr>
      <tr><td>Clear Application Data</td><td>Validate the package and require a native destructive-action confirmation naming the target. This erases that app's data and is excluded from workflows.</td></tr>
      <tr><td>Start / Stop Logcat</td><td>Stream to MobileFlow Logcat or stop the owned stream. A new stream replaces the previous one.</td></tr>
      <tr><td>Launch Emulator</td><td>Launch one installed AVD and show diagnostics in MobileFlow Output.</td></tr>
      </tbody></table></div><h2>Target and timing</h2><p>ADB actions use <code>-s &lt;serial&gt;</code>. Context actions use the clicked target; palette actions use the active target or prompt. A dialog does not let a later selection redirect an operation. Ordinary commands time out after 15 seconds; APK installation uses 120 seconds. Screenshot output is limited to 64 MiB.</p>
      <h2>Monitor and cancellation</h2><p>Discovery refreshes every five seconds while a MobileFlow view is visible, Logcat is running or a workflow is active. Duplicate actions are blocked while active. Cancellation stops owned local commands, but cannot undo Android-side changes already received. Read <a href="#docs/recovery">Recovery & cancellation</a> for the full boundary.</p>`},
    {id:'builder',group:'Workflows',title:'Build a workflow visually',description:'Create, configure, reorder, save, duplicate and run without JSON.',time:'7 min',body:`
      <h2>Start a new workflow</h2><p>Run <strong>MobileFlow: New Visual Workflow</strong> or click the add button in Workflows. Choose Android, enter a name and start with a template or add approved steps. No draft or import executes automatically.</p>
      <h2>Configure your steps</h2><p>Select a step to edit its form. Installation requires an absolute local APK path; Browse APK opens the native picker. Launch and Stop require a package ID such as <code>com.example.app</code>. Launch optionally accepts an activity such as <code>.MainActivity</code>. Logs accepts 1–1000 lines. Screenshot and Metadata need no parameters.</p>
      <h2>Organize and validate</h2><p>Use Move up, Move down and Remove. Lists contain 1–20 steps. Field and step errors tell you what to fix before saving or running. There are no shell, JavaScript, reset, data-clearing, parallel or automatic retry steps.</p>
      <h2>Save and reopen</h2><p>Save creates a profile-backed workflow. Edits to an existing workflow require Save Changes; its ID remains fixed. Concurrent edits are rejected with reopen or duplicate guidance. Duplicate saves a separate copy with a fresh ID. Open Workflow Builder from a saved workflow's context menu to reopen it.</p>
      <h2>Run with intent</h2><p>Use Run workflow, review the exact target serial and step list in the native confirmation, then confirm. Progress shows each step, errors, cancellation and skipped steps. Cancel run affects that editor's run; Cancel All Workflows is the global command.</p>
      <h2>Draft recovery and transfer</h2><p>Closing the editor cancels its run and retains its draft for reopening. Draft recovery is separate from saved workflows. Import JSON loads a validated draft; it does not save or run. Export JSON creates a new file and refuses existing destinations. An imported ID collision can be resolved by Duplicate.</p>
      <p>iOS selection creates planning-only lists with one supported type, Device identity. Run stays disabled. See <a href="#docs/ios">iOS preview boundaries</a>.</p>`},
    {id:'templates',group:'Workflows',title:'Templates & step catalog',description:'Pick a starting point and understand what each approved step means.',time:'4 min',body:`
      <h2>Three Android starting points</h2><p><strong>Install & Launch</strong> installs a local APK then launches the configured app. <strong>Restart & Inspect</strong> stops and relaunches the app, then captures metadata, a screenshot and logs. <strong>Debug Snapshot</strong> captures the same diagnostics without restarting an app.</p>
      <div class="table-wrap"><table><thead><tr><th>Type</th><th>Parameters</th><th>Effect</th></tr></thead><tbody><tr><td>install</td><td>apkPath</td><td>Install/replace a local APK.</td></tr><tr><td>launch</td><td>packageId, optional activity</td><td>Launch the configured app.</td></tr><tr><td>stop</td><td>packageId</td><td>Stop only the configured app.</td></tr><tr><td>metadata</td><td>None</td><td>Capture Android properties.</td></tr><tr><td>screenshot</td><td>None</td><td>Capture a PNG.</td></tr><tr><td>logs</td><td>lines: 1–1000</td><td>One-shot recent log capture, bounded to 4 MiB.</td></tr></tbody></table></div>
      <h2>iOS planning template</h2><p>iOS Device Identity contains <code>deviceIdentity</code>. It describes discovered name, USB identity and transport. It does not establish trust, query full OS metadata or execute. Install, launch, stop, signing, screenshots and logs are unavailable for iOS.</p>`},
    {id:'json',group:'Workflows',title:'JSON import, export & schema',description:'Validated transfer, IDs, versions and safe example definitions.',time:'6 min',body:`
      <h2>Android version 1</h2><pre><code>{
  "version": 1,
  "id": "my-debug-snapshot",
  "name": "My debug snapshot",
  "steps": [
    { "type": "metadata" },
    { "type": "screenshot" },
    { "type": "logs", "lines": 200 }
  ]
}</code></pre><p>IDs contain 1–64 lowercase letters, digits or hyphens and start with a letter. Names contain 1–100 printable characters. Use 1–20 approved steps. Unknown fields and unapproved types are rejected. Install requires an absolute local <code>.apk</code> path; platform-appropriate paths must be checked on the execution host.</p>
      <h2>iOS version 2</h2><pre><code>{
  "version": 2,
  "platform": "ios",
  "id": "ios-identity-plan",
  "name": "iOS identity plan",
  "steps": [{ "type": "deviceIdentity" }]
}</code></pre><p>Version 2 requires <code>platform: "ios"</code>. Android remains version 1. A saved workflow's platform cannot change; create a new one. IDs must be unique across both stores.</p>
      <h2>Import and export behavior</h2><p>The visual editor's Import JSON validates a draft without saving or running it. The retained Import and Save Workflow command creates a saved definition without execution. Existing IDs are not silently overwritten. Export refuses an existing output path. Keep APK paths and private package details out of shared definitions.</p>`},
    {id:'recovery',group:'Android',title:'Recovery, logs & cancellation',description:'What happens when a target disconnects or a command is canceled.',time:'5 min',body:`
      <h2>One run, one serial</h2><p>A workflow holds its original target. Steps execute sequentially. Failure, disconnect or cancellation stops remaining steps. There is no automatic retry, resume, rollback or switch to another device. Ordinary commands cannot overlap a workflow's operations on the same device.</p>
      <h2>Disconnected versus temporarily undiscovered</h2><p>A temporary discovery failure hides stale rows but preserves the saved choice until discovery succeeds. A confirmed disconnect or offline/unauthorized state clears the selection. Reconnected devices can reappear automatically, but require explicit reselection before sending commands.</p>
      <h2>Logcat lifecycle</h2><p>Logcat stops when the selected target changes, becomes unavailable or the extension deactivates. It requires an explicit restart after reconnect. One-shot workflow logs are separate from streaming Logcat.</p>
      <h2>Cancel is not undo</h2><p>Cancel terminates the owned local command and releases workflow coordination. It cannot reverse an installed APK, started app or cleared data already applied by Android. Partial run outputs stay available for inspection.</p>
      <aside>Physical USB recovery, active authorization-loss recovery and a native Cancel click during a real APK installation still have verification gaps. Existing automated coverage does not close those gates. Check <a href="#progress">release progress</a>.</aside>`},
    {id:'storage',group:'Workflows',title:'Storage, artifacts & privacy',description:'Where saved workflows, drafts, screenshots and logs live.',time:'4 min',body:`
      <h2>Profile-backed definitions</h2><p>Saved workflows belong to the current VS Code profile. Android uses <code>mobileflow.workflows.v1</code>; iOS planning uses <code>mobileflow.workflows.v2</code>. The stores are separate; adding iOS plans does not migrate Android data. Older packages cannot open iOS plans but retain Android storage compatibility.</p>
      <h2>Drafts</h2><p>The preview uses <code>workflow-editor-draft-v2.json</code> in extension-owned storage. When absent, it can read the older v1 draft. The old file is preserved. Draft recovery is separate from the list of saved workflows.</p>
      <h2>Run evidence</h2><p>Workflow output is stored in unique directories under <code>workflow-runs</code> in the extension's VS Code global storage. MobileFlow Output shows full locations and step summaries. Partial outputs remain after failures and cancellation. There is no automatic retention cleanup.</p>
      <h2>Share carefully</h2><p>Screenshots, device properties and logs can contain private content. Review before export, issue filing or committing. Pairing records, credentials, private APKs and physical device identities should never enter a public repository.</p>
      <h2>This dashboard</h2><p>Website planning notes remain in this browser's local storage. Export them to transfer or back them up. Clearing browser data loses unexported notes. Notes do not update the reviewed release snapshot or trigger tests.</p>`},
    {id:'ios',group:'iOS preview',title:'iOS capabilities & boundaries',description:'What actually works, what needs WSL and what remains unverified.',time:'7 min',body:`
      <p class="lead">Discovery and planning today. Device execution is disabled.</p>
      <h2>Current evidence</h2><p>xtool 1.21.0 physically discovered the approved USB iPhone through Windows → dedicated WSL → usbmuxd. MobileFlow matched identity and kept authorization unknown. Selection and all execution paths were safely rejected. This is real discovery evidence, not trust verification.</p>
      <h2>Windows requirements</h2><p>Windows uses an explicitly configured dedicated WSL distribution, a Linux xtool executable, Python 3 and a functioning usbmuxd socket. USB forwarding is external setup requiring administrator changes and separate review. MobileFlow does not install tools, configure forwarding, pair or accept trust prompts automatically.</p>
      <pre><code>{
  "mobileflow.ios.enabled": false,
  "mobileflow.ios.xtoolPath": "/opt/your-xtool/AppRun",
  "mobileflow.ios.wslDistribution": "YourDedicatedDevelopmentDistro",
  "mobileflow.ios.pythonPath": "/usr/bin/python3"
}</code></pre><p>Example paths must be replaced with a reviewed installation. Enable discovery only after setup and in a trusted workspace. Docker internal distributions are rejected. This example does not install or start anything.</p>
      <h2>Trust protection during testing</h2><p>The physical discovery test used an explicitly owned daemon with no pairing preflight. A stock daemon may have different preflight behavior; do not blindly start it on an untrusted phone. Do not reset device trust as a troubleshooting shortcut.</p>
      <h2>What is unavailable</h2><p>iOS workflows cannot run. Installation, launch, termination, uninstallation, screenshots, logging, signing and deployment are not MobileFlow features in this preview. The extension's planning schema cannot be interpreted as evidence that a backend supports those operations.</p>
      <h2>Remaining qualification</h2><p>USB recovery is blocked by Windows forwarding/setup coordination. Real authorization errors, native Linux/macOS qualification and further iOS operations remain unverified. Do not assume SwiftPM, Xcode project, Flutter, React Native or simulator compatibility for an operation that has not been assessed and implemented. Apple signing/provisioning and tool licensing are separate future work.</p>`},
    {id:'troubleshooting',group:'Reference',title:'Troubleshooting knowledge base',description:'Actionable fixes for missing tools, offline targets and workflow errors.',time:'6 min',body:`
      <h2>ADB missing or invalid executable</h2><p>Install Platform-Tools, verify the executable exists and set the correct SDK or ADB absolute path. An explicitly invalid path takes precedence; fix or clear that setting instead of expecting PATH fallback.</p>
      <h2>Unauthorized Android device</h2><p>Unlock it, inspect the USB debugging prompt and authorize your trusted computer, then refresh. An initially unauthorized target must not be selectable for device operations. Mid-run authorization loss is a separate pending test.</p>
      <h2>Offline or no device</h2><p>Check cable and host driver, keep the phone unlocked, or wait for the emulator to boot. Refresh and explicitly reselect after confirmed disconnect. A missing row can also reflect a quiet discovery failure; inspect MobileFlow Output.</p>
      <h2>No AVDs or emulator failure</h2><p>Create an AVD in Android Studio, confirm the emulator path and the user's AVD configuration. Inspect startup diagnostics; do not wipe an existing AVD to fix a path issue.</p>
      <h2>Invalid workflow or conflicting save</h2><p>Resolve field errors: absolute local APK, valid package/activity, 1–1000 log lines, 1–20 approved steps. Reopen a workflow after another editor changed it, or Duplicate to create a distinct ID. Imported plans do not execute or silently overwrite saved definitions.</p>
      <h2>Installation timeout or canceled command</h2><p>Inspect Output and target state before retry. Cancellation may stop the host process after Android has already applied work; verify the device instead of assuming rollback. Do not clear app data as an automatic recovery step.</p>
      <h2>iOS runtime or USB service missing</h2><p>Confirm the exact xtool version, executable path, dedicated WSL distribution, Python and usbmuxd socket. A successful runtime check with an empty device list is not physical phone discovery.</p>
      <h2>Windows says the iPhone is busy</h2><p>Stop repeating cable-monitor setup. Diagnose Windows USB ownership and forwarding state first. Apple background-process presence alone does not prove who owns a vetoed handle. Review a minimal fix before stopping processes or changing drivers. Keep trust and phone data unchanged.</p>`},
    {id:'safety',group:'Reference',title:'Safety & capability model',description:'Serial targeting, confirmations, schemas, cancellation and privacy.',time:'5 min',body:`
      <h2>Approved operations only</h2><p>Workflows use a closed step catalog with strict field validation. Arbitrary shell commands, JavaScript, clearing/reset steps and parallel execution are rejected. Webview messages are typed and validated; ADB and filesystem access stay in the extension host behind a restrictive CSP.</p>
      <h2>Explicit device intent</h2><p>One run binds one serial. Native confirmation identifies the target and steps. Selection changes do not redirect active work. Reconnection does not automatically restart a run or silently choose a target.</p>
      <h2>Destructive boundaries</h2><p>Clear Application Data is a separately confirmed Android command, not a workflow step. Cancellation cannot reverse device work. Use only disposable fixtures for destructive tests, after explicit approval for the exact scope.</p>
      <h2>iOS isolation</h2><p>Optional iOS discovery remains off by default. Unknown authorization blocks selection and execution. Android-only capability guards reject iOS targets. Planning never grants execution permission.</p>
      <h2>Public repository and website</h2><p>No SDK, driver, credentials, pairing records, raw test evidence or VSIX is bundled into the website. The GitHub candidate excludes historical handoffs and local hardware reports. The static site has no device bridge, telemetry or account integration. Use private vulnerability reporting for sensitive issues when configured.</p>`},
    {id:'development',group:'Contributors',title:'Development, tests & packaging',description:'Build from source and preserve the existing release baselines.',time:'6 min',body:`
      <h2>Local toolchain</h2><p>Use Node.js 22 and npm. The extension has no runtime npm dependencies; TypeScript, types and VSCE are local development tools.</p>
      <pre><code>npm ci --ignore-scripts
npm test
npm run website:check
npm run github:check</code></pre><p>Open the project folder in VS Code and press F5, selecting Run MobileFlow. The compile task launches an Extension Development Host. Verify sidebar commands there; devices are not required for the automated unit suite.</p>
      <h2>Test evidence</h2><p>The recorded preview had 101 automated tests, 23 installed-host fixture checks and 6 restart checks. Current local verification is reported separately by the development task. Hardware tests, actual VS Code host checks and unit tests are distinct; a CI job cannot close physical-device gates by itself.</p>
      <h2>Create a new package</h2><pre><code>npm run package -- mobileflow-my-development-build.vsix</code></pre><p>Use a new filename. The script refuses existing outputs and preserves staging. Do not overwrite baseline packages, install globally, tag or publish without approval. Public repo downloads contain source and guides; existing VSIX packages remain local until an approved release distributes them.</p>
      <h2>Structure</h2><p><code>src/core</code> handles devices and selection; <code>src/platforms</code> contains Android/iOS adapters; <code>src/workflows</code> contains schema, engine and storage; <code>src/editor</code> and <code>src/webview</code> supply the builder; <code>test</code> holds automated checks; <code>website</code> is this separate static interface.</p>`},
    {id:'contributing',group:'Contributors',title:'GitHub, contributions & hosting',description:'Push the prepared project, run CI and optionally deploy the docs.',time:'7 min',body:`
      <h2>Repository</h2><p>The configured repository is <a href="https://github.com/Kennjenga/Mobileflow" target="_blank" rel="noopener noreferrer">Kennjenga/Mobileflow ↗</a>. Public access could not be confirmed during preparation. Authenticate with your own GitHub account if it is private.</p>
      <h2>Review and push</h2><p>Run the tests and GitHub readiness check, review the candidate files, then stage and inspect the exact diff. Existing VSIX files, local profiles, credentials, historical device reports and machine-specific hardware harnesses are excluded.</p>
      <pre><code>git status --short
git add .
git diff --cached --stat
git diff --cached
git commit -m "Prepare MobileFlow and documentation site"
git branch -M main
git remote -v
git push -u origin main</code></pre><p>These are manual instructions, not actions performed by this website. Origin is already configured in the prepared checkout. Inspect it first and verify authenticated repository access. If remote history exists, review it before pushing; do not force-push. Never embed a token in a URL. Scan staged files before committing; ignored files already tracked or staged still need explicit review.</p>
      <h2>CI and Pages</h2><p>The prepared CI runs compile/unit and website checks on Windows, Linux and macOS. Those jobs have not been claimed as executed. To deploy the site later, select GitHub Actions in repository Pages settings and explicitly run Publish documentation site (manual). Ordinary pushes do not deploy the site. Hosting contains only this static website.</p>
      <h2>Maintain this knowledge base</h2><p>Edit <code>website/content.js</code> for guides and <code>website/progress.json</code> for reviewed release evidence. Run the site checks. Update dates and evidence scopes; do not convert a planning note into PASS without an actual test. Keep raw evidence and identifiers private.</p>`},
    {id:'progress-guide',group:'Reference',title:'Using the progress dashboard',description:'Read verified gates, keep local notes and share planning exports.',time:'3 min',body:`
      <h2>Evidence versus planning</h2><p>The dashboard reads a versioned, sanitized snapshot from <code>website/progress.json</code>. PASS means evidence is recorded for that exact scope. BLOCKED means a prerequisite or coordination problem prevented qualification. PENDING means unverified or awaiting sign-off. FAIL is reserved for an observed acceptance failure.</p>
      <h2>Filter and inspect</h2><p>Filter by platform or status, search gates, and expand a row for its detail, date and evidence description. The date is the recorded check date, not a live test run. Counts apply only to the displayed release-gate list; automated test totals are shown separately.</p>
      <h2>Your next actions</h2><p>Add planning notes with a stage. They are saved in this browser only and never change verified release gates. Export notes before moving computers or clearing browser data. Import accepts only this dashboard's bounded planning format and merges distinct IDs; conflicting or invalid input is rejected without replacing existing notes.</p>
      <h2>Share a handoff</h2><p>Copy the sanitized release handoff to continue planning in another chat. Export planning notes separately if needed. The site has no connection to VS Code, device monitors or GitHub Issues; public progress changes require a reviewed source edit and deployment.</p>`}
  ]
};
