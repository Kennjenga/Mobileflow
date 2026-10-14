# Prepare and push to GitHub

This checkout is prepared for publication, with origin configured to https://github.com/Kennjenga/Mobileflow.git. No commit, push, tag, extension publication or site deployment was performed. The initial repository was unborn: all project files were untracked. Public repository access returned 404 during preparation, so authenticate with your own GitHub account and verify access before pushing.

## Review before the first push

```sh
npm test
npm run website:check
npm run github:check
git status --short
git add .
git diff --cached --stat
git diff --cached
```

Review the staged content. `.gitignore` preserves but excludes VSIX packages, local test profiles/WSL files, artifacts, private handoffs, historical hardware reports and machine-specific hardware harnesses. It also excludes common credential files. Automated scans are targeted checks, not a guarantee that every possible secret has been detected. If private files were already staged, unstage them explicitly before committing; ignore rules do not remove tracked files.

The intended repository is Kennjenga/Mobileflow. If it does not yet exist, create it under your account without initializing a conflicting README. If it has existing history, inspect that history before pushing; do not force-push. Review the configured remote:

```sh
git commit -m "Prepare MobileFlow extension and documentation site"
git branch -M main
git remote -v
git push -u origin main
```

Origin is already configured for this checkout. A different checkout can add it only if absent. Do not embed tokens in remote URLs. Authenticate using your own GitHub credential manager or GitHub CLI. The repository owner should enable private vulnerability reporting, require the CI checks and review contributions before merging.

## Configure the website repository link

The actual repository URL is configured in `website/progress.json`. Update it if the project moves. No fictional owner or unsupported download link is used.

## Local website

```sh
npm run website:serve
```

Open `http://127.0.0.1:4173`. The server binds loopback and serves only the website folder. It exposes no ADB, shell execution or private local reports. Stop with Ctrl+C. The site also works on static hosting under a repository subpath because all asset URLs are relative.

## Optional GitHub Pages deployment

After pushing and reviewing the site, choose **Settings → Pages → Build and deployment → GitHub Actions**. Run **Publish documentation site (manual)** from Actions. This workflow is manual-only; ordinary pushes do not deploy the website. No workflow was dispatched during local preparation.

The published URL is normally `https://OWNER.github.io/REPOSITORY/`. The deployment contains only `website/`, not raw reports, APKs, VSIX packages or device tooling. Attach packages to a future approved GitHub release separately; the website currently guides users to install an existing local VSIX or build a unique development package.

## Maintain progress honestly

Update `website/progress.json` only after reviewing actual evidence. Preserve the tested version, date, limitations and evidence descriptions. A local dashboard planning note is not a passing release gate. Native Linux/macOS CI results and physical hardware qualification are different checks.
