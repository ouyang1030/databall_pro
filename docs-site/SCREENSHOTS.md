# Screenshot checklist

Each item below is marked in its page with a `<!-- TODO(screenshot): ... -->` comment.
Capture at 2x (Retina), crop to the relevant panel, save as PNG under
`docs-site/src/assets/`, then replace the comment with an image embed:

```md
![Alt text describing what the reader should look at](../../../assets/name.png)
```

Videos go in `docs-site/public/videos/` as H.264 MP4, each with a WebP poster of
its first frame. Embed them with a `<video>` element, as in `tracking/pitch-panel.md`.
Their URLs start with `/DataballPro/`.

Everything here becomes public. Don't show broadcast footage, league or club
logos, or real players' names. Crop out anything that isn't part of the app, such
as the desktop or other apps' icons, and remove image metadata.

### `fundamentals/getting-started.md` — Getting Started

- [ ] Welcome screen with the Recent Projects list
- [x] New Project dialog
- [ ] Live Capture dialog showing the source picker and preview toggle

### `fundamentals/workspace.md` — The Workspace

- [x] All four zones (two screenshots, footage blurred)
- [ ] App header close-up showing the action buttons

### `fundamentals/video-playback.md` — Video Playback

- [x] Video panel with the playback bar (footage blurred)

### `annotation/code-window.md` — The Code Window

- [ ] Code Window in Edit mode with buttons being arranged
- [ ] Code Window in Coding mode during playback
- [ ] Coding scheme import dialog
- [x] Button properties panel (cropped, no formations shown)

### `annotation/annotating.md` — Annotating

- [x] Clip Preview window with an annotation's frames being edited

### `annotation/timeline.md` — The Timeline

- [x] Timeline with several annotation tracks and a selected clip (clip names hidden)
- [ ] Matrix window with a filter, a highlighted number and the playlist bar

### `telestration/effects.md` — The Effect Library

- [x] Effect library panel open, showing the categorised presets
- [ ] Video frame with an arrow, a halo and a zone drawn on it

### `telestration/player-tracking.md` — Player Tracking

- [ ] Effect bound to a player, shown across two frames of movement

### `telestration/freeze-frame.md` — Freeze-Frame Drawing

- [ ] Timeline showing an inserted hold segment
- [ ] The frozen frame with drawings on it

### `tracking/importing.md` — Importing Tracking Data

- [ ] Import dialog showing a detected provider bundle and its teams
- [x] Sync controls with the offset and drift rate fields

### `tracking/pitch-panel.md` — The Pitch Panel

- [x] Pitch panel with players and the ball in a live phase
- [x] Voronoi overlay (video)
- [x] Convex hull overlay (video)
- [ ] Formation and marking overlays enabled

### `analysis/tools.md` — Analysis Tools

- [ ] Reliability analysis result with the confusion matrix
- [x] Sunburst chart of match labels
- [x] Sankey diagram of phase transitions
- [x] Event distribution
- [x] Player heatmap with the bandwidth control visible

### `sharing/export.md` — Exporting Data

- [x] Export menu
- [x] Export dialog with the fused-data option selected

### `reference/preferences.md` — Preferences & Updates

- [x] Language menu on macOS
