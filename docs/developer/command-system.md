# Command System

A command is a named action with a translated label. The command palette (`Cmd/Ctrl +
K`), `Cmd/Ctrl + D` and the title-bar buttons on Windows run commands. Native menu
items do not: they call stores directly, see [menus.md](./menus.md).

The code is in `src/lib/commands/`, one file per group.

## Add a command

1. Add the texts to every file in `/locales/`. Keys are flat:

   ```json
   "commands.myAction.label": "My Action",
   "commands.myAction.description": "What it does"
   ```

2. Add the command to the file of its group:

   ```typescript
   // src/lib/commands/layout-commands.ts
   {
     id: 'my-action',
     labelKey: 'commands.myAction.label',
     descriptionKey: 'commands.myAction.description',
     icon: SomeIcon,
     group: 'layout',
     shortcut: '⌘+3', // only shown; bind the key yourself
     isAvailable: context => context.hasTrackingData(),
     execute: () => useUIStore.getState().toggleMyPanel(),
   }
   ```

3. Register a new file in `initializeCommandSystem()` (`src/lib/commands/index.ts`).

Read stores with `getState()` in `execute` and `isAvailable`; both run outside React.

The groups are `settings`, `project`, `analysis`, `layout` and, in development builds
only, `debug`. Window commands have no group and appear under `other`. The heading of a
group is `commands.group.<group>`.

## Context

`execute` and `isAvailable` receive a `CommandContext` with `openPreferences`,
`openDataQuality`, `hasTrackingData` and `showToast`. To add something, extend the type
in `types.ts` and the object in `src/hooks/use-command-context.ts`. A command that only
needs a store does not need the context.

## Run a command from code

```typescript
const result = await executeCommand('window-toggle-maximize', context)
```

`executeCommand` never throws. It returns `{ success, error }`.
