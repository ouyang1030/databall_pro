# UI Patterns

## Overview

This app uses a modern CSS stack optimized for Tauri desktop applications:

- **Tailwind CSS v4** with CSS-based configuration
- **shadcn/ui v4** component library
- **OKLCH color space** for perceptually uniform colors
- **Desktop-specific defaults** for native app feel

## Tailwind v4 Configuration

Tailwind v4 uses CSS-based configuration instead of `tailwind.config.js`.

### File Structure

```
src/
├── App.css              # Main window styles + Tailwind imports
└── theme-variables.css  # Shared theme variables (colors, radii)
```

**Multi-window theming**: `theme-variables.css` holds the tokens every window shares, and `App.css` imports it. Auxiliary windows (Code Window, Telestration) render from the same bundle, so they inherit it. When adding new color variables, add them to `theme-variables.css`.

### Structure

```css
@import 'tailwindcss'; /* Core Tailwind */
@import 'tw-animate-css'; /* Animation utilities */

@custom-variant dark (&:is(.dark *)); /* Dark mode variant */

@theme inline {
  /* Map CSS variables to Tailwind tokens */
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  /* ... */
}

:root {
  /* Light mode values */
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
}

.dark {
  /* Dark mode overrides */
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
}

@layer base {
  /* Global base styles */
}
```

### Key Concepts

| Directive              | Purpose                                              |
| ---------------------- | ---------------------------------------------------- |
| `@theme inline`        | Maps CSS variables to Tailwind's design token system |
| `@custom-variant dark` | Enables `dark:` prefix based on `.dark` class        |
| `@layer base`          | Base styles that apply globally                      |

### Adding Custom Colors

To add a new semantic color:

```css
@theme inline {
  --color-success: var(--success);
  --color-success-foreground: var(--success-foreground);
}

:root {
  --success: oklch(0.7 0.15 145);
  --success-foreground: oklch(1 0 0);
}

.dark {
  --success: oklch(0.6 0.15 145);
  --success-foreground: oklch(1 0 0);
}
```

Then use with Tailwind: `bg-success text-success-foreground`

### Desktop Surface Tokens

Dense editing surfaces use role-based tokens rather than fixed Zinc shades:

| Token                      | Use                                            |
| -------------------------- | ---------------------------------------------- |
| `app-chrome`               | Native-feeling application chrome              |
| `workspace`                | Deep editor/timeline workspace                 |
| `panel`                    | Standard sidebar, menu and dialog surface      |
| `panel-raised`             | Nested or elevated surface                     |
| `panel-hover`              | Hovered neutral control                        |
| `panel-active`             | Selected/pressed neutral control               |
| `divider-strong`           | Divider that needs more contrast than `border` |
| `foreground-subtle`        | Low-emphasis labels and metadata               |
| `media-overlay`            | Dark controls or hints over video              |
| `media-overlay-foreground` | Text/icons on `media-overlay`                  |

Use shadcn tokens (`background`, `card`, `popover`, `muted`, `accent`,
`border`, `foreground`) for their normal component roles. Do not translate
palette numbers mechanically; choose the token that describes the UI role.

Fixed colours remain valid for video/image stages, Canvas/VFX output, pitch
graphics, team colours and semantic status/accent states. A neutral application
surface in production TSX must not use `zinc-*`, `gray-*`, `slate-*` or
`neutral-*`.

## Application Themes

### How It Works

1. **Persistent preferences** are the canonical Light/Dark/System choice.
2. `localStorage["ui-theme"]` caches that choice for the first paint and
   auxiliary-window startup; it is not a second source of truth.
3. **ThemeProvider** resolves System with
   `matchMedia("(prefers-color-scheme: dark)")`, adds exactly one `.light` or
   `.dark` class to `<html>`, and sets CSS `color-scheme`.
4. Each WebView calls Tauri v2 `getCurrentWindow().setTheme(...)` so native
   title bars and controls match. System passes `null` to follow the OS.
5. A `theme-changed` Tauri event carries the preference to Code Window,
   and Telestration; System remains live in every window.

### Theme Options

- `light` - Force light mode
- `dark` - Force dark mode
- `system` - Follow OS preference

### Using in Components

```tsx
// Access theme in components
import { useTheme } from '@/hooks/use-theme'

function MyComponent() {
  const { theme, setTheme } = useTheme()

  return <button onClick={() => setTheme('dark')}>Current: {theme}</button>
}
```

### Why `.dark` Class (Not `light-dark()`)

This app uses the `.dark` class approach rather than CSS `light-dark()` because:

- Standard pattern for shadcn/ui ecosystem
- JavaScript control over theme switching
- Supports "system" preference detection
- Compatible with all shadcn components

## OKLCH Colors

All colors use the OKLCH color space for perceptual uniformity.

### Format

```css
oklch(lightness chroma hue)
oklch(0.7 0.15 250)  /* L: 0-1, C: 0-0.4, H: 0-360 */
```

### Why OKLCH

- **Perceptually uniform** - Equal steps in values = equal perceived change
- **Wide gamut** - Access to P3 display colors
- **Intuitive** - Lightness is predictable (unlike HSL)

### Color Palette Structure

| Token                                    | Purpose                   |
| ---------------------------------------- | ------------------------- |
| `--background` / `--foreground`          | Page background and text  |
| `--card` / `--card-foreground`           | Card surfaces             |
| `--primary` / `--primary-foreground`     | Primary actions           |
| `--secondary` / `--secondary-foreground` | Secondary actions         |
| `--muted` / `--muted-foreground`         | Subdued elements          |
| `--accent` / `--accent-foreground`       | Highlights                |
| `--destructive`                          | Destructive actions (red) |
| `--border` / `--input` / `--ring`        | Borders and focus rings   |

## Desktop-Specific Styles

The `@layer base` section includes styles that make the app feel native on desktop.

### Text Selection

```css
body {
  user-select: none; /* Disable by default */
}

input,
textarea,
[contenteditable='true'] {
  user-select: text !important; /* Enable in editable areas */
}
```

**Why:** Desktop apps typically don't allow selecting UI text, only content.

### Cursor

```css
* {
  cursor: default; /* Arrow cursor everywhere */
}

input,
textarea {
  cursor: text !important;
}

.cursor-pointer {
  cursor: pointer !important;
}
```

**Why:** Native apps use arrow cursor, not text cursor on labels.

### Scroll Behavior

```css
body {
  overscroll-behavior: none; /* Prevent bounce/refresh */
  overflow: hidden; /* Prevent body scroll */
}
```

**Why:** Prevents pull-to-refresh and elastic scrolling that feels wrong in desktop apps.

### Drag Regions

```css
*[data-tauri-drag-region] {
  -webkit-app-region: drag;
  app-region: drag;
}
```

Apply `data-tauri-drag-region` to elements that should drag the window (like title bars).

## Component Organization

```
src/components/
├── layout/           # App structure
│   ├── MainWindow.tsx
│   ├── LeftSideBar.tsx
│   ├── RightSideBar.tsx
│   └── MainWindowContent.tsx
├── titlebar/         # Window chrome
│   ├── TitleBar.tsx
│   ├── MacOSWindowControls.tsx
│   └── WindowsWindowControls.tsx
├── ui/               # shadcn primitives
│   ├── button.tsx
│   ├── dialog.tsx
│   └── ...
├── command-palette/  # Command palette feature
├── preferences/      # Preferences dialog
├── ThemeProvider.tsx
└── ErrorBoundary.tsx
```

### Conventions

- **layout/** - Structural components that define app regions
- **titlebar/** - Platform-specific window controls
- **ui/** - shadcn/ui primitives (don't modify directly)
- **Feature folders** - Group related components together

### Content-Adaptive Tool Dialogs

Settings and analysis tools compose the Radix-backed `Dialog` with
`AdaptiveDialogContent` from `src/shared/components/AdaptiveDialog.tsx`:

```tsx
<Dialog open={open} onOpenChange={onOpenChange}>
  <AdaptiveDialogContent
    preferredWidth={600}
    header={<DialogHeader>{/* title and description */}</DialogHeader>}
    footer={<Button onClick={handleSave}>{t('save')}</Button>}
  >
    {/* responsive form and results */}
  </AdaptiveDialogContent>
</Dialog>
```

`preferredWidth` is a comfortable minimum, clamped to the current WebView width.
Intrinsic content can expand the dialog further, up to the viewport minus a
16px margin on each side. Height follows content until it reaches the viewport
minus the same margin. The body then scrolls; the header, close button and
optional action footer stay visible. Use `footer` for actions already located at
the bottom of the dialog; keep inline actions in their existing form positions.

Use `min-w-0` on grid/flex children, wrap long labels, and put wide tables in
their own `overflow-auto` region with readable minimum cell widths. Bound long
table regions with a viewport-relative maximum height. Use auto-fit filter grids
and scale displayed SVG/canvas dimensions without changing their data or export
resolution. A chart requiring a readable minimum width, such as a Sankey with
node labels, can scroll locally.

Reliability keeps its original vertical order: target column, rater files,
calculation button, Cohen results, then the optional Fleiss section. Its
preferred width stays at 600px; intrinsic content can expand it within the
viewport bounds. It does not switch to columns or move the calculation button
into a footer when results appear.
Its header description fills the available header width as results expand the
dialog, overriding the shared prose-width limit for this dialog only.

The confusion matrix uses Rater A for rows and Rater B for columns. Keep its
column headings and row labels sticky inside the table's own scroll region,
using `scope="col"`/`scope="row"` and logical positioning for RTL. Changing the
target column clears existing Cohen and Fleiss results before recalculation.
Each calculation runs in a short-lived Web Worker so the button spinner remains
responsive. The button keeps its label and is disabled while busy. File or
target-column changes and dialog closure cancel in-flight calculations;
completed workers terminate after delivering their result.

## shadcn/ui Usage

### Adding Components

```bash
npx shadcn@latest add button
npx shadcn@latest add dialog
```

Components are copied to `src/components/ui/` and can be customized.

### Customizing Components

shadcn components are yours to modify. Common customizations:

```tsx
// src/components/ui/button.tsx
const buttonVariants = cva('...', {
  variants: {
    variant: {
      default: 'bg-primary text-primary-foreground',
      // Add custom variant
      success: 'bg-success text-success-foreground',
    },
  },
})
```

### Available Components

This app includes commonly needed components. Run `npx shadcn@latest add [component]` to add more from [ui.shadcn.com](https://ui.shadcn.com/docs/components).

## The `cn()` Utility

All components use the `cn()` utility for conditional classes:

```tsx
import { cn } from '@/lib/utils'

function MyComponent({ className, disabled }) {
  return (
    <div
      className={cn(
        'base-styles here',
        disabled && 'opacity-50',
        className // Allow overrides
      )}
    >
      ...
    </div>
  )
}
```

**Pattern:** Always accept `className` prop and merge with `cn()` for flexibility.

## Component Patterns

### Layout Components

Layout components should:

- Accept `children` and `className` props
- Use flexbox with `overflow-hidden` to prevent content bleed
- Not set external margins (let parent control spacing)

```tsx
interface SideBarProps {
  children?: React.ReactNode
  className?: string
}

export function LeftSideBar({ children, className }: SideBarProps) {
  return (
    <div className={cn('flex flex-col h-full overflow-hidden', className)}>
      {children}
    </div>
  )
}
```

### Visibility with CSS

For panels that toggle visibility, prefer CSS over conditional rendering:

```tsx
// Good: Preserves component state
;<ResizablePanel className={cn(!visible && 'hidden')}>
  <SideBar />
</ResizablePanel>

// Avoid: Loses component state on hide/show
{
  visible && <SideBar />
}
```

This preserves scroll position, form state, and resize dimensions.

## Timeline edge snapping

`TimelineClip` uses the local `useClipDrag` hook for gesture previews and the
pure `resizeSnap` / `moveSnap` helpers in `playheadSnap.ts` for frame selection.
A completed tag's resize edge captures the paused playhead at 8 CSS px and
releases beyond 12 CSS px. Distance uses the raw endpoint and source PTS
geometry; a snap stores the playhead ordinal directly. Alt / Option bypasses
snapping, Escape cancels, and one pointer release submits one update through
`annotationStore` and its undo history.

Moving the clip body measures both edges with the same distances. The edge
already snapped keeps priority; otherwise the nearer one wins, the start on
ties, and an open-ended annotation only has its start. The snapped edge takes
the playhead ordinal. Without a snap only the start goes through `frameOfTime`
(clamped at frame 0). Either way the end is the start plus the original frame
span: flooring both edges from seconds used to drop a frame on about 4% of
drags. On variable-rate video a moved tag therefore keeps its frame count, and
its width follows the frame density where it lands. An edge is ineligible when the moved range would
start before frame 0 or end past the known frame count. The preview records
`snapEdge` (`start` / `end`) for the highlight and the hinted frame.
The released range stays on screen until that save settles, and a new gesture
on the same clip waits for it: clearing the preview first would draw the old
range for the length of the save, and a gesture started meanwhile would begin
from the range being replaced. The thresholds are `SNAP_CAPTURE_PX` /
`SNAP_RELEASE_PX` in `playheadSnap.ts` and `DRAG_THRESHOLD_PX` in the hook.

Only the active gesture subscribes to playback changes and installs keyboard
and scroll listeners. It prevents the default action of a bare Alt press, which
on Windows would move focus to the window menu and blur the gesture away. A
paused playhead is an eligible target up to the frame index's own length, not
the duration × fps estimate, which can fall short on variable-rate video. A changed playhead or frame index clears its snap target;
source, range, project, retag or zoom changes cancel the draft. The tracks
viewport ref supplies content coordinates, including scrolling during a drag.
The localized snap hint is portalled outside clip overflow; geometry transitions
are disabled during the gesture. Overlapping handles select the nearer endpoint.

Tests live in `utils/playheadSnap.test.ts` and `components/TimelineClip.test.tsx`
under `src/features/timeline`, including real annotation-store undo/redo with
mocked IPC. No new persistent state or backend command is needed.

## Best Practices

### Timeline overlap indicators

`TimelinePanel` passes the project's saved annotations through the FIFA row
and qualifier filters before calling `detectSourceOverlaps`, which runs
`detectAnnotationOverlaps` once per source — a coder, and for coder `FIFA` a
team code — and tags each range with it. A selected or pending clip kept
visible despite the qualifier filter is excluded from the count. The sweep
spans all matching rows of a source. Equal-frame events are aggregated
before counting, so boundary contact is not an overlap. Null-ended and
non-positive ranges are excluded. Continuous overlap regions are merged without
enumerating annotation pairs (`O(n log n)`); participant details are computed
only when inspecting a marker.

`TimelinePanel` owns the session-only toggle and resets it on project identity
changes. Results are derived from the existing annotation store, with no second
cache or persistence. React Compiler reuses the calculation while playback
advances; a regression test checks this. Grouping and retagging only change
participant paths and row reveal targets, not overlap geometry. Unsaved clip
drag/retag previews do not affect results.

`TimelineOverlapMarkers` uses the same source-PTS mapping as clips, inside the
synchronized ruler. Short bars retain a 3 px minimum visual width; colliding
12 px hit targets share a popover listing the distinct frame ranges. The
`timeline-overlap` theme token supplies blue in both appearances. Marker events
do not bubble into ruler seeks; ordinary ruler clicks use content-relative
client coordinates. Participant selection respects the retag lock and reveals
the existing clip without changing its data. The toggle sits between the retag
icon and the zoom controls and is not rendered while the current project has no
annotations.
While enabled, the toggle carries a region-count badge at its top-end corner
(`0` when empty, capped at `99+`) and repeats the count in its accessible name.
The badge is its own button, a sibling of the toggle: it seeks to the first
region starting after the playhead and wraps to the first. Bars are 4 px tall so
tick labels keep their position when detection is toggled.
Range text uses the ruler's `m:ss` clock with milliseconds plus the duration in
seconds. Both the hover tooltip and the popover are portalled yet still bubble
React events to the ruler, so each stops `mousedown` itself. `revealClip` in
`TimelinePanel` is the single vertical scroll-into-view helper for retag and
overlap selection.

### Pitch Canvas palettes

Pitch Canvas rendering uses the dedicated palettes in
`src/features/pitch/pitchPalette.ts`. These colors intentionally do not use the
global Light/Dark/System UI tokens: the selected `pitch_appearance` is an
independent persisted preference. Keep the pitch surface and field markings in
the static Konva layer so switching between Schematic and Grass does not
restart or add work to the live tracking animation loop.

### Do

- Use semantic color tokens (`bg-background`, `text-foreground`)
- Accept `className` prop on components
- Use `cn()` for conditional classes
- Keep desktop UX conventions (cursor, selection, scroll)
- Follow existing patterns in codebase

### Don't

- Use raw color values (`bg-white`, `text-gray-900`)
- Hardcode light/dark specific values
- Override shadcn components in place (copy and modify instead)
- Add `cursor-pointer` everywhere (only for actual clickable elements)
- Use viewport-based responsive design (this is a fixed-size desktop app)
