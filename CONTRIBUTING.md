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

For the site, run `npm run website:serve`. Update `website/content.js` for guides and `website/progress.json` for the reviewed release snapshot. Dashboard notes are local plans, not verification results. Follow the site README and retain accessibility, offline assets and privacy protections.

Packaging requires a new, unique filename: `npm run package -- mobileflow-YOUR-NEW-NAME.vsix`. The packaging script refuses overwrites. Do not tag, publish or distribute a package without release-owner approval.
