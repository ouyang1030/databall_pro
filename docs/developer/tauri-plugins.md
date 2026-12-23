# Tauri Plugins

Plugins are registered in `src-tauri/src/lib.rs`, in this order:

| Plugin                  | Used for                                                                  |
| ----------------------- | ------------------------------------------------------------------------- |
| `updater`               | Updates, from the About dialog                                            |
| `single-instance`       | A second start brings the running app to the front, or its window back    |
| `window-state`          | Position and size of every window, saved between starts                   |
| `process`               | Restart after an update                                                   |
| `notification`          | System notifications, see [notifications.md](./notifications.md)          |
| `log`                   | See [logging.md](./logging.md)                                            |
| `tauri-nspanel` (macOS) | Registered, but nothing uses it                                           |
| `fs`                    | Files that a window reads or writes itself                                |
| `asset-scope-reset`     | Our own: removes access to files that an older version granted too widely |
| `persisted-scope`       | Remembers which files the user has opened                                 |
| `dialog`                | Open and save dialogs                                                     |
| `clipboard-manager`     | Copies tables and pictures                                                |
| `opener`                | Opens links in the browser                                                |
| `os`                    | Platform and system language                                              |

`asset-scope-reset` must stay before `persisted-scope`, which reads the file that it
cleans up.

Menus need no plugin. `src/lib/menu.ts` builds the menu bar, `src/lib/context-menu.ts`
native context menus.

## Permissions

Each window has a capability file in `src-tauri/capabilities/`. A plugin call that is not
allowed there compiles and fails when it runs. Give a window only what it uses. The main
window can write to the clipboard and open web links; reading the clipboard
(`clipboard-manager:allow-read-text`) and opening files (`opener:allow-open-path`) are not
allowed today.

The app's own commands are listed separately, see
[tauri-commands.md](./tauri-commands.md#add-a-command).

## Add a plugin

1. `npm run tauri add <name>`
2. Check where it was put in `lib.rs`, and wrap a desktop-only plugin in
   `#[cfg(desktop)]`.
3. Add its permissions to the capability of each window that needs it.

See Tauri's [plugin documentation](https://v2.tauri.app/plugin/).
