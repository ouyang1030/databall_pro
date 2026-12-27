---
title: 'The Timeline'
description: 'Edit, filter and replay annotations on the timeline.'
---

Every annotation is a clip on the timeline, in one row per category. Click the time
scale to move the playhead there. Click a clip to select it and open it in Details.

![The timeline with four annotation tracks, the red playhead and a selected clip outlined in white; the clip names are hidden](../../../assets/timeline.png)

The header above the row names switches between **Category** and **Subcategory**
rows, once your buttons or annotations have subcategories. Marks behind the rows show
where tracking data is missing: yellow for up to half a second, red for longer.

## Edit a clip

| To                  | Do this                                                       |
| ------------------- | ------------------------------------------------------------- |
| Move it             | Drag its middle                                               |
| Change start or end | Drag that edge, or press `[` or `]` to set it at the playhead |
| Change its tag      | See [Change an annotation's tag](#change-an-annotations-tag)  |
| Delete it           | Press `Delete` or `Backspace`                                 |
| Take a change back  | Press `Cmd/Ctrl + Z`                                          |

While the video is paused, an edge that comes close to the playhead snaps to it, so
a clip can end on exactly the frame you see. Moving a whole clip snaps its start or
its end. Hold **Alt / Option** to turn snapping off, and press **Esc** to cancel the
drag.

### Change an annotation's tag

1. With the Code Window in **Use** mode, select a finished annotation.
2. Click **Change tag**, the swap icon in the toolbar. The Code Window opens if
   needed.
3. Click the right tag or press its shortcut. The clip previews it, and you can
   choose again.
4. Click the icon again or press **Enter** to save. **Esc** cancels.

Category, subcategory and label change together, and the team too if the new button
records one. The times, notes and qualifiers stay.

## Find and filter

**Find and filter** in the toolbar goes to a frame number and chooses which
annotations you see.

| Filter                                   | Keeps                                                                                          |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Sources**                              | Your annotations, FIFA phases, events or players. Appears with an imported FIFA timeline       |
| **Team**                                 | One team's annotations and those without a team. Appears once an annotation has a team         |
| **Time Filter**                          | Annotations that start in a half or a quarter of an hour. Needs tracking data with both halves |
| **Annotations**                          | Categories, subcategories and labels. A choice includes everything below it                    |
| **Qualifiers**                           | The values of a group, or **(None)** for annotations without one                               |
| **With notes**, **Without an end frame** | Annotations you commented on or did not close                                                  |

Choices in **Annotations**, or in one qualifier group, add up; everything else must
match as well. For example, **Build up**, with **Left** and **Right** under Side and
**Successful** under Outcome, gives the successful build-ups on either side.

A line above the rows names your choices. Remove one with its ×, or all with **Clear
filter** in **Find and filter**. The selected clip stays visible even if it does not match.

The project has only this one filter. The matrix, the analysis tools and the exports
use it too, and each project remembers it.

## Play clips from the matrix

![The Matrix window counting match phase categories against qualifier columns, with filter, Groups, and Copy controls](../../../assets/matrix_window.png)

**Open Matrix**, in the toolbar or the **Code** menu, counts the qualifiers of every
row in a window of its own.

- **Click a number** to play the clips it counts in the main player. The bar shows
  where you are, such as 2 / 7, with arrows to move and × to stop.
- An annotation can count in several columns, but only once in **Total**. Your
  annotations and FIFA's have separate totals.
- **Groups** hides columns, and **Copy** puts the table on the clipboard.

An annotation without an end plays from 3 seconds before to 3 seconds after. The clip
playing is selected, so you can correct its qualifiers while you watch. Moving the
playhead away from the clip ends the list.

## Teams

An annotation can belong to the home team, the away team, or neither. Yours get a
team from a [Code Window button](/DataballPro/annotation/code-window/#teams) or in the
Details Panel, FIFA's when you import them.

While both teams are shown, their clips are red for home and blue for away, as on the
Pitch. Point at a clip to see its team.

## FIFA rows

An imported
[FIFA timeline](/DataballPro/tracking/importing/#fifa-events-and-event-data) has its
own rows below yours. Each holds one type for both teams:

- **Phases**: BUILD UP, PROGRESSION, FINAL THIRD, COUNTER ATTACK and ATTACKING
  TRANSITION with the ball; PRESS, BLOCK, COUNTER PRESS, DEFENSIVE TRANSITION and
  RECOVERY without it.
- **Events**: one row per type, such as THROW IN.
- **Players**: one row per player, such as `10 Ana`, home team first.

Only the phases show at first. Choose the others under **Sources** in
[Find and filter](#find-and-filter).

One team's phases can overlap, because FIFA codes them that way: after losing the
ball, a team is often in DEFENSIVE TRANSITION and COUNTER PRESS at once.

An amber **i** marks FIFA annotations of an older import, whose rows still carry the
team code, such as `AAA_BUILD UP`. Import the FIFA timeline again to replace them.

## Find overlapping annotations

Turn on **Overlap detection**, the layers icon, to see a blue bar above the time
scale wherever annotations of one coder overlap, in the same or in different rows.
The badge counts them; click it to jump to the next one. Click a bar to list its
annotations, and one of them to select it.

Your annotations are not compared with FIFA's, nor one team's with the other's. The
bars change nothing and are not errors: overlaps can be intended.
