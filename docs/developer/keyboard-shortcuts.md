# Keyboard Shortcuts

The help centre [lists all keys](../../docs-site/src/content/docs/reference/keyboard-shortcuts.md).
Shortcuts are plain `keydown` listeners, each in the part of the app that it belongs to:

| Keys                                            | Handled in                                                                  |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| `Cmd/Ctrl` + `,` `1` `2` `D`                    | `src/hooks/use-keyboard-shortcuts.ts`                                       |
| `Cmd/Ctrl + K`                                  | `src/components/command-palette/CommandPalette.tsx`                         |
| `CmdOrCtrl` + `N` `O` `W` `M` `,`, full screen  | The menu, `src/lib/menu.ts`                                                 |
| `Space` `K` `J` `L` `←` `→`                     | `VideoPanel`                                                                |
| Keys of Code Window buttons                     | `features/annotation/hooks/useAnnotationShortcuts.ts`                       |
| `[` `]` `Delete`, undo and redo, `Enter`, `Esc` | `features/annotation/hooks/useAnnotationEditing.ts`                         |
| All keys in the Code Window                     | `CodeWindowPanel`; the separate window passes the keys on to the main one   |
| All keys in Telestration                        | `TelestrationPanel`                                                         |
| `Ctrl + Alt + P`                                | `PerfHud`, see [performance-benchmarking.md](./performance-benchmarking.md) |

## Add a shortcut

```typescript
// src/hooks/use-keyboard-shortcuts.ts
if ((e.metaKey || e.ctrlKey) && e.key === '3') {
  e.preventDefault()
  useUIStore.getState().toggleMyPanel()
}
```

Check that neither the menu nor another handler uses the key, and add it to the help
centre's page in all three languages.

Every listener sees every key press, in no fixed order. So a handler:

- ignores keys typed into a field, and all keys while the command palette or a dialog is
  open;
- for a single key, ignores presses with `Cmd`, `Ctrl` or `Alt`, or `Cmd + K` would also
  press the button bound to K;
- reads the current mode with [`getState()`](./state-management.md#read-a-store) when the
  key is pressed, because the listener can be older than the mode.

`Cmd + ,` has two handlers, the listener and the menu item. On macOS the menu usually
takes it first. The log says which one ran.

## What the keys do in each mode

| Mode                  | Tag keys                   | `Enter` / `Esc` | `Delete`                | Undo, redo         |
| --------------------- | -------------------------- | --------------- | ----------------------- | ------------------ |
| Use                   | Start or end an annotation | Nothing         | The selected annotation | Annotation history |
| While changing a tag  | Choose the new tag         | Save / cancel   | Off                     | Off                |
| Edit, the Code Window | Off                        | Nothing         | The selected buttons    | Layout history     |

**Changing a tag.** Only a plain `Enter` saves, not one with a modifier, a held key or one
that ends an IME input. The handler also stops `Enter` from clicking the focused button.
`VideoPanel` leaves `K`, `J` and `L` to a button bound to them; the other video keys keep
working. `[` and `]` are off.

**Edit mode.** Annotation keys are off even when no button is selected, so that a
selection left on the Timeline cannot change. The arrow keys move the selected buttons
(0.25 %, with `Shift` 1 %) while `layoutOwnsArrowKeys()` holds, else they step frames. One
undo takes back a whole move, however long the key was held.

**Overlap list on the Timeline.** Its button and markers handle `Enter` and `Space`
themselves, so that they do not also save a tag or start the video. While the list is
open, `Esc` closes it.
