# Windows stabilization and tracking — 19 October 2026

Scope: implement the Windows assertion/installer fixes and requalify the local build. No phone operations, trust changes, global dependencies, tags or publication. Existing untracked `docs/vercel-hosting.md` was left untouched.

## Local changes

- `test/buildTasks.test.ts`: compare the exact Gradle argument values after normalizing string and quoted Windows arguments. Separate approval checks and the dedicated strong-quoting regression test remain.
- `scripts/install-local.cjs`: resolve a versioned CLI from a single literal official Stable/Insiders launcher line. Keep fixed-layout compatibility and explicit paths. Execute only the resolved Code executable and CLI with an argument array, not batch text. Reject ambiguous, missing, nonliteral and escaping targets when no known layout is available.
- `test/localInstall.test.ts`: add versioned Stable/Insiders, stale-path precedence, explicit launcher/executable and malformed/oversized/ambiguous target coverage.

## Executed verification

| Check | Outcome |
| --- | --- |
| Host and webview TypeScript compilation | PASS |
| Full Windows unit suite | 155 passed, 0 failed, 3 skipped; 158 total |
| Skips | Symlink/cycle test and two POSIX installer fixture cases are platform-skipped; they are not counted as passing |
| Actual local VS Code resolution | PASS; official versioned CLI reports VS Code 1.142.0 |
| Repaired install helper | PASS; creates a unique local pre-release VSIX and installs/verifies jenga.mobileflow 0.4.0 in isolated user-data/extensions directories |
| Actual installed Windows VS Code host | 12 checks PASS: activation, 26 registered commands, sidebar, multi-project persistence/scoped actions, synthetic debug APK/release APK/AAB tasks, failure, cancellation and APK identity safety |
| Compiled workflow browser fixtures | 14 assertions at each of two widths PASS; mocked host protocol |
| Installed runtime matching | All 60 runtime files matched the tested compiled source/resources |
| Existing VSIX preservation | All seven pre-existing packages retained with unchanged SHA-256 values; one new non-overwriting package created |
| Diff and targeted GitHub candidate scan | PASS; targeted privacy scan is not a general security audit |

The installed host used a new isolated workspace and explicit automation shell. Build outputs were synthetic, not real Android builds or store-ready APKs/AABs. Local AAPT2 read an existing fixture file only; no app was installed or changed. iOS execution stays disabled. No normal-profile reinstall was needed for these script/test-only fixes.

Private raw evidence is retained under `artifacts/stability-20261019/`, including automated/install/host/browser logs and package hashes. Existing historical evidence was not overwritten.

## GitHub tracking

| Issue | Priority / state |
| --- | --- |
| [#1 Windows Expo assertion](https://github.com/Kennjenga/Mobileflow/issues/1) | P0; implemented and verified locally, awaiting review/landing |
| [#2 Versioned Windows CLI discovery](https://github.com/Kennjenga/Mobileflow/issues/2) | P0; implemented and verified locally, awaiting review/landing |
| [#3 Regression qualification](https://github.com/Kennjenga/Mobileflow/issues/3) | P1; local verification complete, awaiting review/landing |
| [#4 Real Android builds and recovery](https://github.com/Kennjenga/Mobileflow/issues/4) | P1; pending exact project/device selection and separately approved hardware/trust actions |
| [#5 iPhone ownership and recovery](https://github.com/Kennjenga/Mobileflow/issues/5) | P1; diagnose Windows handle ownership before more cable tests |
| [#6 Native Linux/macOS and release review](https://github.com/Kennjenga/Mobileflow/issues/6) | P2; native environments and release-owner decisions required |

Issues #1–#3 are addressed by this stabilization change and remain open pending review and merge. A passing Windows regression does not close hardware, native-host or final release gates. Review and land issues #1–#3 before scheduling #4; keep iPhone recovery behind the ownership investigation.
