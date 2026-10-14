# MobileFlow web interface

Dependency-free landing page, searchable knowledge base and release-progress dashboard. All assets are local; no analytics, account, shell bridge or device access.

From the repository root:

```sh
npm run website:serve
npm run website:check
```

Open http://127.0.0.1:4173. Stop the loopback-only server with Ctrl+C. It serves only this folder. The site must be served over HTTP for its JSON snapshot and clipboard features; opening the HTML file directly is not supported.

## Content and progress

- `content.js`: reviewed knowledge-base articles and illustrative workflow presets.
- `progress.json`: sanitized evidence snapshot with dates, version, gates and repository URL. Update only from actual verification evidence; statuses are not live device monitoring.
- Dashboard notes: stored only in this browser under `mobileflow-planning-v1`. Export/import transfers a validated planning-note file; it cannot alter verified gates. Another browser or computer does not automatically see these notes. Clearing browser storage loses unexported notes.

The interactive landing-page workflow is an illustration. It does not run devices. Actual workflows execute through the VS Code extension with native target confirmation.

All routes use hashes and assets use relative URLs, supporting GitHub Pages repository subpaths without a router or server fallback. The manual Pages workflow deploys only this directory after an administrator explicitly dispatches it; no deployment happens automatically on push.

The public snapshot intentionally omits phone identities, personal paths and raw diagnostic evidence. Preserve the local reports outside this website. For publishing steps, see `docs/github-setup.md`.
