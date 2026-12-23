# UI Patterns

The interface is built with Tailwind CSS v4 and [shadcn/ui](https://ui.shadcn.com/).

## Colours

`src/theme-variables.css` defines every colour for Light and Dark and gives it a Tailwind
name. All windows share it. To add one:

```css
@theme inline {
  --color-success: var(--success);
}
:root {
  --success: oklch(0.7 0.15 145);
}
.dark {
  --success: oklch(0.6 0.15 145);
}
```

Then write `bg-success`. Use a colour for its role, not for its shade. A test refuses
`zinc-*`, `gray-*`, `slate-*` and `neutral-*` in components.

shadcn's names (`background`, `card`, `popover`, `muted`, `accent`, `border`) keep their
usual roles. The app adds these for its dense panels:

| Name                                        | For                                             |
| ------------------------------------------- | ----------------------------------------------- |
| `app-chrome`                                | Title bar and frame of the app                  |
| `workspace`                                 | The dark ground of editor and Timeline          |
| `panel`, `panel-raised`                     | Panels, menus and dialogs; a surface on them    |
| `panel-hover`, `panel-active`               | A neutral control under the pointer, or pressed |
| `divider-strong`                            | A line that needs more contrast than `border`   |
| `foreground-subtle`                         | Quiet labels                                    |
| `media-overlay`, `media-overlay-foreground` | Controls and hints on the video                 |

Fixed colours stay right for the video, drawings, the pitch, teams and warnings. The pitch
has its own palettes in `src/features/pitch/pitchPalette.ts`, because its look is a
separate preference that Light and Dark do not change.

## Light and dark

The preferences hold the choice: `light`, `dark` or `system`. `ThemeProvider` puts `.light`
or `.dark` on `<html>`, sets the native title bar, and tells the other windows through
`theme-changed`. `localStorage["ui-theme"]` is only a copy, so that a window starts in the
right colours. In a component, use `useTheme()`.

## Behaviour of a desktop app

`src/App.css` sets these for the whole app:

- Text cannot be selected, except in fields.
- The pointer stays an arrow. Add `cursor-pointer` only where it helps.
- The page itself never scrolls. Give each scrolling area its own `overflow-auto`.
- `data-tauri-drag-region` makes an area move the window. Buttons and fields inside it
  still work.

## Components

| Folder                               | Holds                                                          |
| ------------------------------------ | -------------------------------------------------------------- |
| `src/components/ui/`                 | shadcn's components. They are ours: change them where they are |
| `src/components/layout/`             | `MainWindow`, `AppHeader`, `WorkspaceLayout`                   |
| `src/components/titlebar/`           | The menu and the window buttons on Windows                     |
| `src/shared/components/`             | Used by several features                                       |
| `src/features/<feature>/components/` | Everything that belongs to one feature                         |

Add a shadcn component with `npx shadcn@latest add <name>`. Join classes with `cn()` from
`@/lib/utils`, and accept a `className` where the parent places the component. Margins
belong to the parent.

**Panels** stay mounted, so that they keep their state. Pitch and Details are `collapsible`
with `collapsedSize={0}`; `usePanelCollapse` in `WorkspaceLayout.tsx` follows the flags in
`uiStore`.

### Dialogs

Settings and analysis dialogs use `AdaptiveDialogContent`:

```tsx
<Dialog open={open} onOpenChange={onOpenChange}>
  <AdaptiveDialogContent
    preferredWidth={600}
    header={<DialogHeader>…</DialogHeader>}
    footer={<Button onClick={handleSave}>{t('calibration.save')}</Button>}
  >
    …
  </AdaptiveDialogContent>
</Dialog>
```

`preferredWidth` is the least width; the analysis dialogs share `ANALYSIS_WIDTH`. The dialog
grows with its content up to the window. Then the body scrolls, and header and footer stay.
Let long labels wrap, put `min-w-0` on flex and grid children, and give a wide table or chart
its own scrolling area.

Long calculations must not block the dialog. Reliability runs its own in a Web Worker
(`reliabilityWorkerClient.ts`) and stops it when the input changes or the dialog closes.

## Timeline

### Snapping

A clip that is moved or resized snaps to the paused playhead: from 8 px away, until it is
12 px away. `Alt` turns this off, `Esc` cancels, and releasing saves once, with undo. The
code is in `useClipDrag` and `playheadSnap.ts`.

- Distances come from the real times of the frames, so they hold for variable-rate video.
  The snapped edge takes the playhead's frame itself, not one computed from its time.
- Moving keeps the number of frames. Rounding both ends from seconds lost a frame in about
  4 % of moves.
- Both edges can snap when a clip moves. The one already snapped goes first, then the nearer.
- The released range stays on screen until it is saved, and the clip cannot be dragged again
  until then. Otherwise the old range would flash, and the next drag would start from it.
- The playhead can be anywhere up to the length of the frame index. Duration × frame rate can
  be too short.

### Overlaps

`detectSourceOverlaps` compares only annotations of the same coder and team, because the
phases of two teams run at the same time. It counts what the filter lets through, not a
selected clip that shows in spite of it. Clips that only touch do not overlap, and clips
without an end do not count.

The result comes from the annotations each time and is stored nowhere. A marker in the ruler
is at least 3 px wide and can be clicked over 12 px; markers that come closer share one list.
Tooltip and list are rendered elsewhere in the page, but React still passes their events to
the ruler, so both stop `mousedown`.
