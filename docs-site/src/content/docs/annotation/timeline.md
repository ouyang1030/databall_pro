---
title: 'The Timeline'
description: 'Annotation tracks, frame-range editing, and previewing and saving a tag replacement.'
---

<!-- TODO(screenshot): Timeline with several annotation tracks and a selected clip -->

## Timeline Features

- **Playhead**: A red vertical line indicating the current frame position
- **Annotation tracks**: Annotation clips are grouped by category by default.
  For a Code Window scheme containing real Tag buttons with Category,
  Subcategory, and Label values, use the selector above the left track list to
  switch between Category and Subcategory rows. Text-only layout headings do
  not enable the selector, and Category + Label schemes keep the normal
  Category view. Switching rows does not alter the annotation label or frame
  range.
- **Ruler**: Frame number/time scale display
- **Zoom**: Adjust the timeline zoom level
- **Gap layer**: Displays gaps in tracking data (yellow markers)

## Interactions

- Click on the timeline to jump to a specific frame
- Drag annotation clips to adjust their time range
- Click an annotation clip to select it and view it in the Details Panel

## Change a label's tag

1. Select a completed timeline label in Code Window **Use** mode.
2. Click the swap icon immediately left of the zoom controls. Hover or focus it
   to see **Change tag**. If needed, the Code Window opens in the workspace.
3. Click a Code Window tag or press its shortcut. You can choose repeatedly;
   the label previews the last choice with an unsaved indicator.
4. Click the same swap icon again or press **Enter** to save. Press **Esc** to cancel instead.

The label keeps its ID, frame range, notes and clip. Its track changes after
saving, with the selection retained. The saved change is one Undo step. Choosing
the original tag, or saving without a choice, closes the mode without a change.
While choosing, finish or cancel before selecting another label; dragging,
resizing, deletion and annotation Undo are suspended. Entering layout Edit mode
or closing Code Window cancels an unsaved choice. Recording resumes afterwards.
The standalone Code Window supports the same clicks and shortcuts; if it shows
**Connecting to the main window**, wait for connection or click **Retry**.

If saving fails, the unsaved choice remains available. Follow the displayed
message to retry, choose a tag again, or cancel and reselect the label. Text
fields, dialogs and the
command palette keep their keyboard controls; use plain Enter outside these
controls to save the replacement.
