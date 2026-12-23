# Native Menus

`buildAppMenu()` in `src/lib/menu.ts` builds the menus with Tauri's JavaScript API, so
that they are translated. Only the main window builds them. They are built again when
the language changes (`setupMenuLanguageListener`).

## Structure

| Menu         | Items                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| DataballPro  | About, Check for Updates, Settings (Preferences, Theme, Language); on macOS also Hide, Hide Others, Show All, Quit |
| File         | New Project, Open Project, Close Project                                                                           |
| Code         | Open Code Window, Open Matrix                                                                                      |
| Telestration | Open Telestration                                                                                                  |
| Edit         | Undo, Redo, Cut, Copy, Paste, Select All                                                                           |
| Window       | Minimize, Zoom, Enter Fullscreen, Close                                                                            |
| Help         | Website, Documentation, Report an Issue                                                                            |

The panels have no menu, only shortcuts and palette commands. For the keys, see
[keyboard-shortcuts.md](./keyboard-shortcuts.md).

## Add an item

1. Add the text to every file in `/locales/`: `"menu.myAction": "My Action"`.
2. Add the item to its submenu:

   ```typescript
   await MenuItem.new({
     id: 'my-action',
     text: t('menu.myAction'),
     accelerator: 'CmdOrCtrl+Shift+M',
     action: () => useUIStore.getState().openMyDialog(),
   })
   ```

Check that no other item and no shortcut uses the same keys.

An action calls a store or a function in `src/lib/`. Theme and Language are different:
they send a DOM event (`app:set-theme`, `app:set-language`), and the React side applies
**and saves** the choice. Calling `i18n.changeLanguage()` from the menu would lose it at
the next start.

`PredefinedMenuItem` gives the system's own items, such as Copy, Quit or a separator.

## Which window an item acts on

The menu is built in the main window's page, so `getCurrentWindow()` in an action is always
the main window. On macOS all windows share the menu. There the Window menu consists of
`PredefinedMenuItem`s, which act on the window in front.

## On Windows and Linux

- **Windows:** the main window has no native title bar, and the page covers the menu bar.
  `WindowsMenu` (`src/components/titlebar/`) shows the entries of DataballPro, File and Help
  in the title bar instead. Add a new entry there too.
- Every new window takes over the app's menu as a menu bar. The windows other than the main
  one call `removeInheritedMenu()` when they start, in `src/App.tsx`. Without it, `Ctrl + W`
  there closes the main window. A new window has to do the same.
- Do not add Hide or Quit there. On Windows, Hide leaves no way back to the window, and Quit
  ends the app without saving first.
