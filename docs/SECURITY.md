# Security

## Report a vulnerability

Do not describe it in a public issue. Open an
[issue](https://github.com/ouyang1030/DataballPro/issues) that only asks for a private
contact, and send the details there: the version, the steps, and what an attacker could
do.

Fixes go into the next release. Older versions do not get them.

## How the app protects the user

| Area         | Protection                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Commands     | Each window may call only what `src-tauri/capabilities/` and `src-tauri/permissions/` allow                                                                                                                                    |
| Web Player   | Shows arbitrary websites, so it may call one command: report a detected stream                                                                                                                                                 |
| File paths   | Rust resolves every path from a window and refuses `..`, but accepts any folder. The windows themselves reach only the home folder, the app's own folders and what the user opened. A local server never leaves its own folder |
| Page content | The content security policy in `tauri.conf.json` allows only the app itself and local addresses                                                                                                                                |
| Logs         | Credentials in addresses, and the user's name in home folders, are removed                                                                                                                                                     |
| Updates      | Signed. The app installs only what matches its built-in public key                                                                                                                                                             |

Details are in [Architecture](./developer/architecture-guide.md#security-architecture),
[Tauri Commands](./developer/tauri-commands.md),
[Network Access](./developer/external-apis.md) and [Releases](./developer/releases.md).

Never commit secrets. The release keys are GitHub Actions secrets.
