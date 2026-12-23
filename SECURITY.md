# Security policy

MobileFlow is a local development preview. On macOS it can build iOS Simulator apps and IPAs with the signing already set up in Xcode; it cannot install, launch or run workflows on an iPhone.

MobileFlow contacts external services only when you start an action that needs them: Google (`oauth2.googleapis.com`, `androidpublisher.googleapis.com`) to publish to Google Play or manage rollouts and listings, and Apple (`api.appstoreconnect.apple.com`) to check iOS signing or register a device. The Google service-account key and the App Store Connect API key are kept only in VS Code SecretStorage, and the short-lived access tokens made from them are never stored or logged.

Do not post credentials, Apple account details, device pairing records, physical serials, private screenshots, APKs or unredacted logs in public issues. Use GitHub's private vulnerability reporting when the repository owner enables it. If unavailable, ask the repository maintainer for a private reporting channel without disclosing the vulnerability publicly. No reporting address is configured yet.

Security-sensitive boundaries include fixed executable argument lists, validated workflow/message schemas, restrictive webview CSP, explicit serial targeting, bounded process execution, owned-process cleanup, profile storage and native confirmations. Opening/importing a workflow must never execute it.

The public website is static documentation and a browser-local planning dashboard. It has no ADB bridge, account system, telemetry or device credentials. Notes remain in the current browser unless exported; avoid putting private device details in notes intended for sharing.

This repository contains no bundled Apple SDK, runtime binary, phone driver or signing credential. xtool and Apple development tooling have separate installation, licensing and provisioning requirements.
