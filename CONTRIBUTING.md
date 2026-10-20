# Contributing to MobileFlow

Use Node.js 22 and VS Code 1.95 or newer. From the repository root:

```sh
npm ci --ignore-scripts
npm test
npm run website:check
npm run github:check
```

Open this repository in VS Code, then press F5 with **Run MobileFlow** to launch an Extension Development Host. Android tools are needed for real device operations, not the automated unit suite.

Keep device operations in the extension host. Preserve explicit device identity, sequential workflows, destructive-action confirmations, cancellation and owned-process cleanup. Never add arbitrary shell or JavaScript workflow steps, automatic device switching or silent retries. iOS execution is disabled in the current preview.

Keep Android version 1 storage compatible. iOS planning uses version 2 and a separate store; opening an iOS plan must not execute it or migrate Android data.

Use focused changes and meaningful tests. Run the complete automated suite for extension changes. CI prepares Windows, Linux and macOS automated checks; a passing unit suite is not physical-host qualification. No CI hardware suite or device-mutating operations run automatically.

Historical physical test harnesses and raw evidence remain local, excluded from Git. They rely on specific devices and operator approvals. Never substitute an unrelated connected phone. Record hardware observations with the tested package, host, procedure and limitations; redact identifiers and private outputs before sharing.

Run `npm run assess` for a passive release-gate inventory on Windows, Linux or macOS. It uses the checkout containing the script rather than a fixed drive or current working directory. To inspect another MobileFlow checkout, use `npm run assess -- --root "PATH TO CHECKOUT"`. The command prints JSON, reads local evidence and package hashes, and checks tool presence on PATH. It does not write reports, execute device tools, start WSL, discover phones, or change USB state. Evidence presence is PENDING review; missing evidence is BLOCKED. File modification times are not execution timestamps, and historical dashboard claims do not establish a PASS.

The iOS runtime host verifier uses the installed extension path and configured WSL distribution on Windows, or the local runtime on Linux/macOS. It remains an operator-invoked, device-free fixture check, not part of `npm test` or `npm run assess`. Its reports use a new directory under `MOBILEFLOW_BUILDER_EVIDENCE/artifacts/ios` on every run to preserve earlier evidence. Physical recovery and authorization-loss tests still require separate operator approval. Machine-independent paths do not remove platform-specific runtime prerequisites or prove native hardware qualification.

For the site, run `npm run website:serve`. Update `website/content.js` for guides and add a dated progress snapshot for reviewed release evidence. The current snapshot is `website/progress-20261020-kennbuilds-0.5.0-review.json`; `website/progress.json` preserves the earlier summary. Keep `website/app.js` and `scripts/check-website.cjs` pointed at the same current snapshot. Dashboard notes are local plans, not verification results. Follow the site README and retain accessibility, offline assets and privacy protections.

Packaging requires a new, unique filename: `npm run package -- mobileflow-YOUR-NEW-NAME.vsix`. The packaging script refuses overwrites. Do not tag, publish or distribute a package without release-owner approval.

Marketplace preparation uses local `@vscode/vsce` 4.0.0 on Node.js 22 or newer. Run `npm audit` and `npm run marketplace:check` before proposing submission. The review check is deliberately BLOCKED while publisher ownership remains unverified; the owner approved publisher ID `jenga` and version `0.4.0`. `marketplace-review.json` records the approved metadata; publisher ownership requires account verification outside this script. `npm run package -- UNIQUE-NAME.vsix --pre-release` creates a local numeric-version review package without claiming publisher ownership. Once ownership is verified, `npm run marketplace:package -- UNIQUE-NAME.vsix` enforces all review checks and sets the pre-release flag. It never publishes. Changing publisher changes the extension identity; export existing workflows before testing migration to a new ID. Preserve previous packages and historical snapshots.

Disable `mobileflow-local.mobileflow` and any earlier `jenga.mobileflow` local build before enabling `kennbuilds.mobileflow` in the same profile: they all register the same MobileFlow commands and views. Each publisher ID has separate extension-owned storage; export/import workflows deliberately rather than clearing or moving profile data automatically.
