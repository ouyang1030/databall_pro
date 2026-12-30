# Releases

## Two repositories

The installers have a repository of their own, apart from the source. Both are public:

| Repository                | Holds                                                           |
| ------------------------- | --------------------------------------------------------------- |
| `ouyang1030/databall_pro` | Source, CI, this documentation                                  |
| `ouyang1030/DataballPro`  | Releases with installers and `latest.json`, and the help centre |

GitHub's own token cannot write to the second one, so the workflows use `RELEASE_REPO_TOKEN`.
A commit of the first does not exist in the second, so its tags are cut from its `main`. The
second has README files of its own in three languages, which no workflow updates.

## Make a release

```bash
npm run test:all
npm run release:prepare v1.0.0
```

The script needs a clean working tree. It runs `check:all` but not the tests, and sets the
version in `package.json`, `Cargo.toml`, `tauri.conf.json` and the lock files, and the year in
the installers' copyright line. Then it asks. **`y` commits, tags and pushes, and that starts
the release.** With any other answer, it prints the commands.

The tag starts `release.yml`:

1. Get FFmpeg for the three systems from the cache or build it, check it and run the tests
   with it.
2. Build the installers, and sign them if the certificates are there.
3. Put everything into a draft in the public repository.
4. Attach `ffmpeg-sources.tar.gz` and publish the draft. This happens only if every system
   succeeded.

Installed apps then find the update when the user chooses **Check for Updates...**. The app
never looks by itself.

| File                                 | For                            |
| ------------------------------------ | ------------------------------ |
| `.dmg`                               | macOS, Apple Silicon only      |
| `x64-setup.exe`                      | Windows, recommended           |
| `.msi`                               | Windows, for managed computers |
| `.AppImage`                          | Linux                          |
| `latest.json`, `.sig`, `.app.tar.gz` | The updater                    |
| `ffmpeg-sources.tar.gz`              | The GPL, see below             |

The GPL asks for the sources of the FFmpeg in the installers. The archive holds them and those
of everything built into it, with the signature, the notices, the release policy and the build
scripts. GitHub adds the two "Source code" files by itself; they hold no code of the app.

If a run fails, nothing is published. Fix the cause, move the tag to the new commit and push it
with `--force`. Once the release is published, leave its commit and tag alone: later changes are
new commits.

## Set up once

### Keys

```bash
npx tauri signer generate -w ~/.tauri/databallpro.key
```

The public key goes into `plugins.updater.pubkey` in `tauri.conf.json`, the private one into
a secret. **Never change them once a version is out.** Each installed app accepts only
updates signed with the key it was built with; with a new key, every user would have to
install by hand.

`plugins.updater.endpoints` must name `DataballPro`. With the source repository, every
update check fails with "Update failed".

### Secrets in the source repository

| Secret                                                                                           | Needed for                                                             |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `RELEASE_REPO_TOKEN`                                                                             | Every release, and the help centre. `contents: write` on `DataballPro` |
| `TAURI_SIGNING_PRIVATE_KEY`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key has one         | Every release                                                          |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `KEYCHAIN_PASSWORD` | Signing on macOS                                                       |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`                                                    | Notarizing on macOS, in addition                                       |
| `WINDOWS_SIGNING_CERTIFICATE`, `WINDOWS_SIGNING_CERTIFICATE_PASSWORD`                            | Signing on Windows                                                     |

Signing is optional. Without the certificates, the run shows a warning and the installers are
not signed: macOS calls the app damaged until the user runs
`xattr -cr /Applications/DataballPro.app`, and Windows warns at the first start.

Do not put the Apple values into the `env:` of the build step. If they are empty there, the
build tries to notarize without them and fails.

## Installers on your computer

```bash
npm run tauri:build
```

The script adds the file list of the system from `src-tauri/bundle-resources/`, as the release
does. The two models, FFmpeg and its licences must be in `src-tauri/resources/`, or the build
fails. Plain `tauri build` packs whatever is there, so do not give its result to anyone. A new
model or licence file has to be added to all three lists.

## CI and the FFmpeg cache

`ci.yml` runs the static checks and the tests on Linux, for pushes and pull requests to `main`
and `develop`. On `main` it also builds the app, so that a broken bundle shows before a
release. For another branch, start it by hand with `full_build`.

`build-ffmpeg.yml` runs on `main` when anything changes that goes into FFmpeg, and fills the
cache. A release can use what `main` cached, but not what another tag cached. So if the cache
is gone, run the workflow by hand on `main` before you push a tag; also after a change of
`bundle.macOS.minimumSystemVersion`.

The cache holds the unsigned program, its licences and sources, and its checksum. Every run
checks them again. If a check fails, delete the entry (**Actions > Caches**) and run the
workflow on `main`.

## Problems

| Problem                     | Check                                                 |
| --------------------------- | ----------------------------------------------------- |
| The workflow does not start | The tag begins with `v` and is pushed                 |
| The build fails             | The secrets, and `npm run check:all` on your computer |
| The app finds no update     | The endpoint, and that the draft was published        |
| The update is refused       | The key the installed app was built with              |
