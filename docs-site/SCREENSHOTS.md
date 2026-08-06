# Screenshot checklist

Each item below is marked in its page with a `<!-- TODO(screenshot): ... -->` comment.
Capture at 2x (Retina), crop to the relevant panel, save as PNG under
`docs-site/src/assets/`, then replace the comment with an image embed:

```md
![Alt text describing what the reader should look at](../../../assets/name.png)
```

### `fundamentals/getting-started.md` — Getting Started

- [ ] Welcome screen with the Recent Projects list
- [ ] New Project dialog with name and video file selected
- [ ] Live Capture dialog showing the source picker and preview toggle

### `fundamentals/workspace.md` — The Workspace

- [ ] Full workspace with all four zones visible, annotated with zone names
- [ ] App header close-up showing the action buttons

### `fundamentals/video-playback.md` — Video Playback

- [ ] Video panel with the playback bar in focus

### `annotation/code-window.md` — The Code Window

- [ ] Code Window in Edit mode with buttons being arranged
- [ ] Code Window in Coding mode during playback
- [ ] Coding scheme import dialog

### `annotation/annotating.md` — Annotating

- [ ] Details panel showing an annotation being edited

### `annotation/timeline.md` — The Timeline

- [ ] Timeline with several annotation tracks and a selected clip

### `telestration/effects.md` — The Effect Library

- [ ] Effect library panel open, showing the categorised presets
- [ ] Video frame with an arrow, a halo and a zone drawn on it

### `telestration/player-tracking.md` — Player Tracking

- [ ] Effect bound to a player, shown across two frames of movement

### `telestration/freeze-frame.md` — Freeze-Frame Drawing

- [ ] Timeline showing an inserted hold segment
- [ ] The frozen frame with drawings on it

### `tracking/importing.md` — Importing Tracking Data

- [ ] Import dialog showing a detected provider bundle and its teams
- [ ] Sync controls with the offset and drift rate fields

### `tracking/pitch-panel.md` — The Pitch Panel

- [ ] Pitch panel with players and the ball in a live phase
- [ ] Voronoi space control overlay enabled
- [ ] Formation and marking overlays enabled

### `analysis/tools.md` — Analysis Tools

- [ ] Reliability analysis result with the confusion matrix
- [ ] Sunburst chart of match labels
- [ ] Player heatmap with the bandwidth control visible

### `sharing/export.md` — Exporting Data

- [ ] Export dialog with the fused-data option selected
