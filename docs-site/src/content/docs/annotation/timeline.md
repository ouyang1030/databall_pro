---
title: 'The Timeline'
description: 'Edit, filter and replay annotations on the timeline.'
---

Every annotation is a clip, in one row per category. Click the time scale to move the
playhead there. Click a clip to select it and open it in Details.

![The timeline with four rows; the clip names are hidden](../../../assets/timeline.png)

If there are subcategories, the header above the row names switches between **Category** and
**Subcategory** rows. While both teams are shown, clips of the home team are red and those of
the away team blue. Yellow and red marks behind the rows show missing tracking data: yellow up
to half a second, red for longer.

## Edit a clip

| To                  | Do this                                                       |
| ------------------- | ------------------------------------------------------------- |
| Move it             | Drag its middle                                               |
| Change start or end | Drag that edge, or press `[` or `]` to set it at the playhead |
| Change its tag      | See [Change an annotation's tag](#change-an-annotations-tag)  |
| Delete it           | Press `Delete` or `Backspace`                                 |
| Undo                | Press `Cmd/Ctrl + Z`                                          |

While the video is paused, an edge that comes close to the playhead snaps to it. Hold
**Alt / Option** to turn snapping off, and press **Esc** to cancel the drag.

### Change an annotation's tag

1. With the Code Window in **Use** mode, select a finished annotation.
2. Click **Change tag**, the swap icon in the toolbar.
3. Click the right tag or press its key. The clip previews it, and you can choose again.
4. Click the icon again or press **Enter** to save. **Esc** cancels.

Category, subcategory and label change together, and the team too if the new tag has one.
The times, notes and qualifiers stay.

## Find and filter

**Find and filter** in the toolbar goes to a frame number and chooses which annotations you
see.

| Filter                                   | Keeps                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Sources**                              | Your annotations, FIFA phases, events or players. Only with an imported FIFA timeline          |
| **Team**                                 | One team's annotations and those without a team. Only if an annotation has a team              |
| **Time Filter**                          | Annotations that start in a half or a quarter of an hour. Needs tracking data with both halves |
| **Annotations**                          | Categories, subcategories and labels, each with everything below it                            |
| **Qualifiers**                           | The values of a group, or **(None)** for annotations without one                               |
| **With notes**, **Without an end frame** | Annotations with notes, or without an end                                                      |

Several choices in **Annotations**, or in one qualifier group, show more clips. All other
conditions must match at once.

A line above the rows lists your choices. Remove one with its ×, or all with **Clear filter**
in **Find and filter**. The selected clip stays visible even if it does not match.

The matrix, the analysis tools and the exports use the same filter. Each project remembers
its own.

## Play clips from the matrix

![The Matrix window](../../../assets/matrix_window.png)

**Open Matrix**, in the toolbar or the **Code** menu, counts the qualifiers of each row. Click
a number to play the clips it counts in the main window. The bar there has arrows for the next
and previous clip, and × to stop. Moving the playhead away from the clip stops it too.

An annotation can count in several columns, but only once in **Total**. Your annotations and
FIFA's have separate totals. **Groups** hides columns, and **Copy** puts the table on the
clipboard.

An annotation without an end plays from 3 seconds before to 3 seconds after. The clip playing
is selected, so you can correct its qualifiers while you watch.

## FIFA rows

An imported [FIFA timeline](/DataballPro/tracking/importing/#fifa-timelines) has its own rows
below yours: one per phase, one per type of event, such as THROW IN, and one per player, the
home team first. Phases and events of both teams share a row.

Only the phases show at first. Choose the others under **Sources** in
[Find and filter](#find-and-filter).

Phases of one team can overlap, because FIFA codes them that way.

An amber **i** marks FIFA annotations from an older version of the app. Import the FIFA
timeline again to replace them.

## Find overlapping annotations

Turn on **Overlap detection**, the layers icon. Blue bars above the time scale then show where
annotations of one coder overlap, in the same or in different rows. Click the number at the
icon to jump to the next one. Click a bar to list its annotations, and one of them to select
it.

Your annotations are not compared with FIFA's, nor one team's with the other's.
