# Native Menu System

Cross-platform native menu system built with JavaScript for i18n support, integrating with keyboard shortcuts and the command system.

## Overview

This app builds menus from **JavaScript** using Tauri's JS Menu API (`@tauri-apps/api/menu`). This enables:

- Runtime translation via react-i18next
- Dynamic menu rebuilding when language changes
- Direct integration with React state (Zustand)

## Current Menu Structure

Seven submenus, built in `buildAppMenu()` (`src/lib/menu.ts`):

```
App Name                     File              Code
├── About App Name           ├── New Project   └── Code Window
├── ──────────────           ├── Open Project
├── Check for Updates...     ├── Close Project  Telestration
├── ──────────────           └── Close Window   └── Open Telestration
├── Settings ▸
│   ├── Settings...  (Cmd+,) Edit              Window
│   ├── Theme ▸              ├── Undo          ├── Minimize
│   │   ├── Light            ├── Redo          ├── Zoom
│   │   ├── Dark             ├── ──────        ├── Enter Fullscreen
│   │   └── System           ├── Cut           └── Close      (Cmd+W)
│   └── Language ▸           ├── Copy
│       └── (per locale)     ├── Paste         Help
├── ──────────────           └── Select All    ├── Official Website
├── Hide App Name  (Cmd+H)                     ├── Documentation
├── Hide Others (Cmd+Alt+H)                    └── Report an Issue
├── Show All
├── ──────────────
└── Quit App Name  (Cmd+Q)
```

Note that **Preferences lives under App ▸ Settings**, alongside the Theme and
Language submenus — not directly under the App menu.

Panel toggles (Cmd+1 Pitch, Cmd+2 Details) are keyboard- and palette-only —
there is no View menu. See [Keyboard Shortcuts](./keyboard-shortcuts.md).

## Architecture

### Menu Builder (`src/lib/menu.ts`)

Menus are built using translated labels and direct action handlers:

```typescript
import {
  Menu,
  MenuItem,
  Submenu,
  PredefinedMenuItem,
} from '@tauri-apps/api/menu'
import i18n from '@/i18n/config'
import { useUIStore } from '@/shared/stores/uiStore'

export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)

  const appSubmenu = await Submenu.new({
    text: APP_NAME,
    items: [
      await MenuItem.new({
        id: 'preferences',
        text: t('menu.preferences'),
        accelerator: 'CmdOrCtrl+,',
        action: handleOpenPreferences,
      }),
      // ... more items
    ],
  })

  const menu = await Menu.new({
    items: [appSubmenu, viewSubmenu],
  })

  await menu.setAsAppMenu()
  return menu
}

function handleOpenPreferences(): void {
  useUIStore.getState().setPreferencesOpen(true)
}
```

### Language Change Handling

Menus are automatically rebuilt when the language changes:

```typescript
/** Returns an unsubscribe function — call it when the listener should stop. */
export function setupMenuLanguageListener(): () => void {
  const rebuild = () => void buildAppMenu()
  i18n.on('languageChanged', rebuild)
  return () => i18n.off('languageChanged', rebuild)
}
```

The return value is a teardown function. Dropping it leaks the listener; see
the cleanup pattern in
[Cross-Window Sync](./cross-window-sync.md#listener-cleanup-pattern).

## Menu Item Types

### Custom Menu Items

```typescript
await MenuItem.new({
  id: 'my-action',
  text: t('menu.myAction'),
  accelerator: 'CmdOrCtrl+M',
  action: handleMyAction,
})
```

### Predefined Items

Tauri provides common system menu items:

```typescript
await PredefinedMenuItem.new({ item: 'Separator' })
await PredefinedMenuItem.new({ item: 'Hide', text: t('menu.hide') })
await PredefinedMenuItem.new({ item: 'Quit', text: t('menu.quit') })
await PredefinedMenuItem.new({ item: 'Copy' })
await PredefinedMenuItem.new({ item: 'Paste' })
```

### Submenus

```typescript
const viewSubmenu = await Submenu.new({
  text: t('menu.view'),
  items: [
    await MenuItem.new({ id: 'toggle-pitch-panel', text: t('menu.togglePitchPanel'), ... }),
  ],
})
```

## Adding New Menu Items

### Step 1: Add Translation Key

```json
// locales/en.json
{
  "menu.myNewAction": "My New Action"
}
```

### Step 2: Add to Menu Builder

```typescript
// src/lib/menu.ts
await MenuItem.new({
  id: 'my-new-action',
  text: t('menu.myNewAction'),
  accelerator: 'CmdOrCtrl+N',
  action: handleMyNewAction,
})

function handleMyNewAction(): void {
  // Use getState() for current store values
  const { someValue } = useUIStore.getState()
  // Perform action
}
```

### Step 3: Add to Other Languages

Add the same key to all language files in `/locales/`.

## Action Handlers

Menu actions use Zustand's `getState()` pattern for accessing current state:

```typescript
function handleTogglePitchPanel(): void {
  useUIStore.getState().togglePitchPanel()
}
```

This ensures handlers always have access to current state values.

## Platform Differences

| Platform      | Menu Location    | Modifier Key |
| ------------- | ---------------- | ------------ |
| macOS         | System menu bar  | Cmd          |
| Windows/Linux | Window title bar | Ctrl         |

The `CmdOrCtrl` accelerator automatically uses the correct modifier per platform.

## Troubleshooting

| Issue                     | Solution                                                    |
| ------------------------- | ----------------------------------------------------------- |
| Menu not appearing        | Ensure `buildAppMenu()` is called during app initialization |
| Translations not updating | Verify `setupMenuLanguageListener()` is called              |
| Action not working        | Check handler uses `getState()` for current values          |
| Accelerator conflicts     | Verify shortcut isn't used elsewhere in the app             |
