# Releases

Release process, version management, and auto-update system.

## Overview

The release system provides:

- Automated GitHub Actions workflow for building releases
- Version management script for updating all version files
- Auto-updater for seamless user updates
- Cross-platform builds (macOS, Windows, Linux)

## Two-repository layout

The source repo is **private**, but the updater endpoint must be readable by
every installed client with no credentials. Artifacts therefore go to a separate
**public** repo:

| Repo                      | Visibility | Holds                                           |
| ------------------------- | ---------- | ----------------------------------------------- |
| `ouyang1030/databall_pro` | private    | Source, CI, this documentation                  |
| `ouyang1030/DataballPro`  | public     | Release tags, installers, `latest.json`, `.sig` |

`release.yml` builds in the private repo and publishes to the public one via
`tauri-action`'s `owner` / `repo` inputs. Two consequences worth remembering:

- The default `GITHUB_TOKEN` is scoped to the private repo and **cannot** write
  there. A PAT (`RELEASE_REPO_TOKEN`) is required.
- The build commit does not exist in the releases repo, so `releaseCommitish`
  must name a branch in _that_ repo (`main`), not a SHA.

## Initial Setup

### 1. Signing keys

```bash
npx tauri signer generate -w ~/.tauri/databallpro.key
```

The public key goes in `tauri.conf.json` → `plugins.updater.pubkey`; the private
key goes in the `TAURI_SIGNING_PRIVATE_KEY` secret.

**Never rotate these keys once a version has shipped.** The public key is
compiled into every installed client, and a client only accepts updates signed
by the key it was built with. Rotating strands every existing install on its
current version — they can only move forward by reinstalling manually.

To check which key a build was signed with, decode the `.sig` and compare its
minisign key ID against the one in the `pubkey` comment.

### 2. Secrets on the private repo

Settings → Secrets and variables → Actions:

| Secret                                   | Required | Purpose                                     |
| ---------------------------------------- | -------- | ------------------------------------------- |
| `RELEASE_REPO_TOKEN`                     | yes      | PAT with `contents: write` on `DataballPro` |
| `TAURI_SIGNING_PRIVATE_KEY`              | yes      | Updater signing key                         |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`     | yes      | Its password, if one was set                |
| `APPLE_CERTIFICATE` + password           | no       | macOS code signing                          |
| `APPLE_SIGNING_IDENTITY`                 | no       | Developer ID Application identity           |
| `KEYCHAIN_PASSWORD`                      | no       | Temporary CI signing-keychain password      |
| `APPLE_ID` / `APPLE_PASSWORD`            | no       | Apple notarization credentials              |
| `APPLE_TEAM_ID`                          | no       | Apple Developer team used for notarization  |
| `WINDOWS_SIGNING_CERTIFICATE` + password | no       | Windows code signing                        |

### 2a. Code signing is optional

Only the first three secrets are required. The workflow's `Detect code-signing
secrets` step decides per platform what it can do, and skips the rest:

- **macOS signing** needs all four of `APPLE_CERTIFICATE`,
  `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` and
  `KEYCHAIN_PASSWORD`. Miss any one and the `.app` and the bundled `ffmpeg`
  ship unsigned, and users have to run `xattr -cr /Applications/DataballPro.app`
  before macOS will open it.
- **macOS notarization** additionally needs `APPLE_ID`, `APPLE_PASSWORD` and
  `APPLE_TEAM_ID`. These are exported from the certificate-import step rather
  than declared on the build step, because the bundler reads them as plain
  environment variables and an empty value makes it notarize with no
  credentials and fail the build. Never re-add them to the build step's `env:`.
- **Windows signing** needs `WINDOWS_SIGNING_CERTIFICATE` and
  `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`. Without them the installers and
  `ffmpeg.exe` ship unsigned and SmartScreen warns on first run.

Each skipped platform emits a `::warning::` on the run's summary, so an
unintentionally unsigned release is visible rather than silent. Updater
signing (`TAURI_SIGNING_PRIVATE_KEY`) is unrelated to OS code signing and
always runs.

### 3. Configuration

`src-tauri/tauri.conf.json` → `plugins.updater.endpoints` must point at the
**public** repo:

```
https://github.com/ouyang1030/DataballPro/releases/latest/download/latest.json
```

Pointing it at the private repo returns 404 for every client — the update check
fails silently, with no signature error to hint at the cause.

## Release Process

### Simple Method

```bash
npm run release:prepare v1.0.0
```

This will:

1. Check git status is clean
2. Run all quality checks (`npm run check:all`)
3. Update versions in `package.json`, `Cargo.toml`, `tauri.conf.json`
4. Ask if you want to commit and push

Then GitHub Actions will:

1. Build FFmpeg 9.0 from pinned source on macOS arm64, Windows x64 and Linux x64.
2. Verify each binary's architecture, dynamic linkage, platform target and
   required FFmpeg capabilities, then run native/media tests against it.
3. Download and reverify the matching artifact before installing it in the
   Tauri resource directory.
4. Sign the embedded macOS FFmpeg executable, then sign and notarize the app.
5. Create a draft release, upload installers, updater signatures, licenses and
   exact corresponding FFmpeg/x264/OpenSSL sources.
6. Publish the draft only after every platform and the source upload succeed.

### Manual Method

```bash
# Update versions in package.json, Cargo.toml, tauri.conf.json
npm run check:all
git add .
git commit -m "chore: release v1.0.0"
git tag v1.0.0
git push origin main --tags
```

## Version Strategy

Semantic versioning (`v1.0.0`):

- **Major** (1.x.x): Breaking changes
- **Minor** (x.1.x): New features, backwards compatible
- **Patch** (x.x.1): Bug fixes

All three files must have matching versions:

- `package.json` → `"version": "1.0.0"`
- `src-tauri/Cargo.toml` → `version = "1.0.0"`
- `src-tauri/tauri.conf.json` → `"version": "1.0.0"`

## Auto-Update System

### Behavior

- Checks for updates 5 seconds after app launch
- Shows confirmation dialog when update is available
- Downloads and installs in background
- Offers to restart when complete
- Fails silently on network issues

### Update Flow

```
App Launch → (5s delay) → Check GitHub → Show Dialog → Download → Install → Restart
```

### Implementation

```typescript
// src/App.tsx
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

useEffect(() => {
  const checkForUpdates = async () => {
    try {
      const update = await check()
      if (update) {
        const shouldUpdate = confirm(`Update available: ${update.version}...`)
        if (shouldUpdate) {
          await update.downloadAndInstall()
          if (confirm('Restart to apply update?')) {
            await relaunch()
          }
        }
      }
    } catch {
      // Silent fail - don't bother user with network issues
    }
  }

  const timer = setTimeout(checkForUpdates, 5000)
  return () => clearTimeout(timer)
}, [])
```

### Manual Update Check

Users can manually check via:

- **Menu**: App → Check for Updates
- **Command Palette**: Cmd+K → "Check for Updates"

## Release Artifacts

Each release creates:

- **macOS**: `.dmg` installer
- **Windows**: `.msi` installer (when configured)
- **Linux**: `.deb` and `.AppImage` (when configured)
- **Auto-updater**: `latest.json` manifest and `.sig` signature files

### FFmpeg sidecar

Each desktop target receives the repository-built FFmpeg sidecar from the
reusable `build-ffmpeg.yml` workflow. `release.yml` directly verifies the
downloaded executable's version, build configuration, architecture, platform
compatibility, dynamic dependencies, and functional components before copying
it and the notices into `resources/bin`. macOS verifies the embedded executable
again after signing. See [FFmpeg Runtime](./ffmpeg-runtime.md) and
`src-tauri/resources/bin/README.md`.

## Security

All updates are cryptographically signed:

1. Private key signs releases during build
2. Public key in config verifies downloads
3. Invalid signatures are automatically rejected

## Troubleshooting

| Issue                    | Solution                                              |
| ------------------------ | ----------------------------------------------------- |
| Workflow doesn't trigger | Ensure tag starts with `v` and is pushed              |
| Build fails              | Check GitHub secrets, run `npm run check:all` locally |
| Updates not detected     | Verify endpoint URL and public key match              |
| Download fails           | Check signatures, file permissions, disk space        |
