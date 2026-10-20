# MobileFlow web interface

Dependency-free landing page, searchable knowledge base and release-progress dashboard. All assets are local; no analytics, account, shell bridge or device access.

From the repository root:

```sh
npm run website:serve
npm run website:check
```

Open http://127.0.0.1:4173 and enter the username and password saved in `~/.config/mobileflow/login.txt`. This local installation requires HTTP Basic authentication for every request, including assets. The server refuses to start without a valid private authentication configuration in `~/.config/mobileflow/site-auth.json` (permissions `600`); only a salted password hash is stored there. `MOBILEFLOW_SITE_AUTH_FILE` can override that location. Keep both files outside the repository.

The installed user service starts automatically at login. Use `systemctl --user status mobileflow-website`, `systemctl --user restart mobileflow-website`, or `systemctl --user stop mobileflow-website` to manage it. Stop the service before running `npm run website:serve` manually on the same port. For a manually started server, use Ctrl+C to stop it.

The server binds only to `127.0.0.1` and serves only this folder. Password protection applies to the website; the VS Code extension and source files use your operating-system account permissions. Do not expose HTTP Basic authentication over a public unencrypted HTTP connection. The site must be served over HTTP for its JSON snapshot and clipboard features; opening the HTML file directly is not supported.

## Content and progress

- `content.js`: reviewed knowledge-base articles and illustrative workflow presets.
- `progress.json`: preserved historical sanitized snapshot. Its reported physical and installed-host counts require the original raw evidence before reconfirmation.
- `progress-20261020-kennbuilds-0.5.1-review.json`: current reviewed snapshot loaded by the dashboard, with the 0.5.1 remediation for Marketplace review.
- `progress-20261020-kennbuilds-0.5.0-review.json`: earlier snapshot with the kennbuilds publisher, 0.5.0 version and first Marketplace upload status.
- `progress-20261015-jenga-0.4.0-review.json`: earlier snapshot with native iPhone results, the observed daemon failure and remaining gates. Preserve earlier snapshots when adding a versioned assessment; update the fetch in `app.js` and the snapshot checked by `scripts/check-website.cjs` together. Statuses are not live device monitoring, and a failed daemon health check does not change the release version or recommendation.
- Dashboard notes: stored only in this browser under `mobileflow-planning-v1`. Export/import transfers a validated planning-note file; it cannot alter verified gates. Another browser or computer does not automatically see these notes. Clearing browser storage loses unexported notes.

The interactive landing-page workflow is an illustration. It does not run devices. Actual workflows execute through the VS Code extension with native target confirmation.

All routes use hashes and assets use relative URLs, supporting GitHub Pages repository subpaths without a router or server fallback. The manual Pages workflow deploys only this directory after an administrator explicitly dispatches it; no deployment happens automatically on push.

The public snapshot intentionally omits phone identities, personal paths and raw diagnostic evidence. Preserve the local reports outside this website. For publishing steps, see `docs/github-setup.md`.
