# Security policy

MobileFlow is a local development preview. iOS is discovery and planning only; it cannot install, launch, sign or run workflows on an iPhone.

Do not post credentials, Apple account details, device pairing records, physical serials, private screenshots, APKs or unredacted logs in public issues. Use GitHub's private vulnerability reporting when the repository owner enables it. If unavailable, ask the repository maintainer for a private reporting channel without disclosing the vulnerability publicly. No reporting address is configured yet.

Security-sensitive boundaries include fixed executable argument lists, validated workflow/message schemas, restrictive webview CSP, explicit serial targeting, bounded process execution, owned-process cleanup, profile storage and native confirmations. Opening/importing a workflow must never execute it.

The public website is static documentation and a browser-local planning dashboard. It has no ADB bridge, account system, telemetry or device credentials. Notes remain in the current browser unless exported; avoid putting private device details in notes intended for sharing.

This repository contains no bundled Apple SDK, runtime binary, phone driver or signing credential. xtool and Apple development tooling have separate installation, licensing and provisioning requirements.
