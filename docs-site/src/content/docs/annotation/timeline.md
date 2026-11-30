---
title: 'The Timeline'
description: 'Change annotation tags, snap frame boundaries, and inspect overlapping labels across all rows.'
---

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
- **Overlap detection**: Optional blue bars above the time scale identify
  overlapping annotations in the same or different rows.

The clip names are hidden in this screenshot:

![The timeline with four annotation tracks, the red playhead and a selected clip outlined in white](../../../assets/timeline.png)

## Interactions

- Click on the timeline to jump to a specific frame
- Drag annotation clips to adjust their time range
- Click an annotation clip to select it and view it in the Details Panel

## Snap an edge to the playhead

Pause on the target frame, then drag either edge of a completed annotation.
Within 8 px of the red playhead, the edge snaps and shows **Snapped to frame N**.
Drag the right edge towards a later frame to extend the tag, or towards a frame
inside it to shorten it. The left edge works the same way; the other edge stays fixed.

Drag more than 12 px away to detach, or hold **Alt / Option** to temporarily
bypass snapping. Release the pointer to save one undoable change, or press
**Esc** to cancel. The range keeps at least one frame. Dragging during
playback does not snap.

Drag the middle of a tag to move it without changing its length. When its start
or end comes within 8 px of the paused playhead, that edge snaps and the whole
tag follows: a tag spanning frames 100–200 becomes 260–360 when its start snaps
to frame 260, or 160–260 when its end does. A point annotation snaps onto the
playhead frame. An edge does not snap if the moved tag would start before the
first frame or end after the last.

If the playhead changes frames or playback starts during a drag, that gesture
continues without snapping. Start another drag to use the new paused frame.
Horizontal scrolling is supported while dragging; changing zoom cancels the
unsaved adjustment.

## Change a label's tag

Use **Change tag** to correct an existing annotation's Category, Subcategory and
Label together, using the actual tags in the [Code Window](/DataballPro/annotation/code-window/).
The swap icon appears after selecting a label. It is disabled for an unfinished
label, in Edit mode, or when no usable tag is available.

1. Select a completed timeline label in Code Window **Use** mode.
2. Click the swap icon left of the zoom controls. Hover or focus it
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

## Find overlapping annotations

Enable **Overlap detection** with the layers icon between **Change tag** and the
zoom controls; it appears once the project has at least one label. Blue bars at the top of the
ruler show overlapping saved ranges across all rows, including Attack and
Defence. Changing Category/Subcategory grouping does not change the results.
Touching endpoints, point annotations and unfinished recordings do not count.
While detection is on, a badge at the icon's top-right corner shows the number of
overlap regions (`0` when none are found). Click the badge to jump to the next
overlap after the playhead; after the last one it wraps to the first.

Hover or focus a blue bar to inspect its time, frame range and tags. Click it
to seek to the overlap start and open the participant list; selecting a tag
reveals its row and selects the clip. At low zoom, nearby short bars share a
list: select a range there to seek to it. During tag replacement, finish or
cancel the replacement before selecting another annotation.

Results refresh after a successful save, deletion, undo, redo or Code Window
update. Unsaved drag and tag previews do not change them. Detection is off by
default and resets when another project is opened. It only highlights overlaps;
it does not change annotations or prevent saving.

For example, an Attack label from 12–26 seconds and a Defence label from
23–37 seconds produce a blue bar from 23–26 seconds. The list shows each label's
full path and current row. A tag replacement can move a label to another row,
but the overlap interval stays the same because its frame range is unchanged.
The bars flag simultaneous annotations for review; they do not declare them errors.
