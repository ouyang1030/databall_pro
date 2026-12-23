---
title: 'The Timeline'
description: 'Filter by source, team, time and qualifiers, play clips from the matrix or a chart, edit tags and check overlaps.'
---

## Timeline Features

- **Playhead**: A red vertical line indicating the current frame position
- **Annotation tracks**: Annotation clips are grouped by category by default.
  The header above the left track list names the grouping. Click it to switch
  between Category and Subcategory rows when your scheme has subcategories:
  when the Code Window has tag buttons with a Category and a Subcategory, or
  when annotations of the project already have a subcategory, for example
  after loading a layout with one level only. Each project remembers its
  choice. With one level only, the header shows **Category** and does not
  switch. Switching rows does not alter the annotation label or frame range.
  An imported FIFA timeline adds [rows of its own](#fifa-rows), which stay as
  they are.
- **Ruler**: Frame number/time scale display
- **Zoom**: Adjust the timeline zoom level
- **Gap layer**: Displays gaps in tracking data (yellow markers)
- **Overlap detection**: Optional blue bars above the time scale identify
  overlapping annotations of one coder, in the same or different rows.
- **Find and filter**: Goes to a frame by its number, and shows only the
  annotations you choose. See [Find and filter](#find-and-filter).
- **Matrix**: Counts the qualifiers of each row in a window of its own and
  plays the annotations behind a number. See
  [Play clips from the matrix](#play-clips-from-the-matrix).

The clip names are hidden in this screenshot:

![The timeline with four annotation tracks, the red playhead and a selected clip outlined in white](../../../assets/timeline.png)

## Interactions

- Click on the timeline to jump to a specific frame, or type its number in
  **Find and filter**
- Drag annotation clips to adjust their time range
- Click an annotation clip to select it and view it in the Details Panel

## FIFA rows

When the project holds an imported
[FIFA timeline](/DataballPro/tracking/importing/), its phases show in rows below
your own annotations. FIFA's events and players start hidden: choose them, or
several at once, under **Sources** in [Find and filter](#find-and-filter).

A FIFA row holds one type for both teams:

- each phase has a row, in FIFA's order: the five with the ball (BUILD UP,
  PROGRESSION, FINAL THIRD, COUNTER ATTACK, ATTACKING TRANSITION), then the
  five without (PRESS, BLOCK, COUNTER PRESS, DEFENSIVE TRANSITION, RECOVERY);
- each event type has a row, such as THROW IN;
- each player has a row, named by shirt number and name, such as `10 Ana`: the
  home team's players come first, by number, then the away team's.

Phases come first, then events, then players. The grouping header switches your
own rows only.

### Why one team's phases overlap

One team's phases can overlap across rows, because FIFA codes them that way.
After losing the ball, a team is often in DEFENSIVE TRANSITION and COUNTER
PRESS at once, and one phase can hand over to the next over a few seconds, for
example from PROGRESSION to FINAL THIRD. FIFA also leaves two seconds before
and after each phase, which the import takes off; the overlaps that remain are
FIFA's coding and are kept as delivered. **Overlap detection** finds them: it
compares one team's phases with each other, not with the other team's or with
your own annotations.

### FIFA annotations in the old format

FIFA annotations imported by an earlier version of Databallpro keep their team
code in the row name, such as `AAA_BUILD UP`. They show as ordinary rows, and an amber **i**
next to the header says so. Import the tracking data with the FIFA timeline
again: the new import replaces them, and you can filter them by source
and team.

## Teams

An annotation can belong to the home team, the away team, or neither. FIFA's
annotations get their team when you import them. Your own get one from a Code
Window button that records a team, from a team button, or in the Details Panel;
see [Teams in the Code Window](/DataballPro/annotation/code-window/#teams).

When an annotation of the project has a team, [Find and filter](#find-and-filter)
has a **Team** list:

- choose a team to see its annotations, named by the team names of the
  tracking data, such as **Home (Ajax)**, or choose **Both teams**;
- an annotation without a team, such as FIFA's kick-off or one of yours
  recorded without a team, shows for either team.

With both teams shown, a clip with a team takes its team's colour, red for
home and blue for away, as on the Pitch; a clip without one keeps its tag's
colour. One row can hold both teams' clips, so hover over a clip to see its
team.

## Find and filter

Choose **Find and filter** in the timeline toolbar.

**Go to a frame**: type its number and press **Enter**. This needs a loaded
video.

**Filter annotations**: type to search the list, or choose from it directly.
At the top you choose what to look at, as far as the project has it:

- **Sources**, in a project with an imported FIFA timeline: **My annotations**,
  **FIFA phases**, **FIFA events** and **FIFA players**. Choose one or several;
  your annotations and FIFA's phases show to begin with.
- **Team**, when annotations have a team; see [Teams](#teams).
- **Time Filter**, when the tracking data has the start of both halves: a half
  or a quarter of an hour. An annotation belongs to the period it starts in.

The lists below cover the remaining annotations:

- **Annotations** lists the categories, subcategories and labels in use.
  Only the categories show at first: click the arrow at the end of a line, or
  press the right arrow key, to open one. A search looks inside closed ones too.
  Choosing a category or subcategory includes everything below it. With FIFA
  rows, your annotations and FIFA's have separate lists.
- **Qualifiers** follow the order of the Code Window's qualifier buttons.
  Select **(None)** to find annotations with no value in that group.
- **With notes** and **Without an end frame** find annotations you commented on
  or did not close.

An annotation needs to match only one of the chosen categories, subcategories
and labels, and one value in each qualifier group you chose from. Everything
else must match together. For example, select **Build up**, then **Left** and
**Right** under **Side** and **Successful** under **Outcome**: you get the
successful build-ups on either side.

While a filter is on, a badge on the icon shows how many choices you made, and a
line above the rows names them. Remove one with its ×, or choose **Clear all**.

The matrix and overlap markers use the filtered results. A selected clip or
one you are recording can stay visible even when it fails the filter. Rows
without a matching clip are hidden, and when no clip matches, the track list
says so. Each project remembers its filter.

## Play clips from the matrix

<!-- TODO(screenshot): Matrix window with a filter, a highlighted number and the playlist bar -->

1. Click the grid icon (**Open Matrix**) on the timeline toolbar or choose
   **Code → Open Matrix**. The matrix opens in a window of its own, which you
   can keep on a second screen. It shares the timeline's grouping and
   filter: change either in the matrix, with the header in its top-left corner
   or with **Find and filter**, and the timeline changes too.
2. Read across a row to see how many annotations carry each qualifier.
   Columns stand under their group, in the Code Window's order, and an empty
   cell means none. One clip can count in several columns, but it counts
   only once in the row's **Total**; the bottom row adds up each column. With
   FIFA rows beside yours, your annotations and FIFA's each end in a total row
   of their own, named after them, and are never added together.
   **Groups** hides or restores columns, and each project remembers the
   choice. **Copy** puts the visible table on the clipboard for pasting into
   a spreadsheet. The matrix updates as you annotate.
3. Click a number to play the clips it counts in time order in the main
   player; the number playing is highlighted. Click a row total to review
   the whole row, or a number in a total row to review a qualifier across
   the rows it adds up. The playlist bar in either window shows where you are, such as
   2 / 7; its arrows move back and forward, and × closes the list.

Each clip plays from its start to its end. An annotation without an end
plays from three seconds before it to three seconds after. The clip playing
is selected, so the Details Panel shows it and the qualifier buttons act on
it: you can correct its qualifiers while you watch. The list keeps the clips
it started with; the numbers update.

Playback pauses after the last clip. Pausing keeps the list. Moving the
playhead more than a second away from the clip, starting a tag change or
opening another project ends it. If a number is disabled, check that the
video is loaded and finish any tag change in progress.

## Jump from a chart to the timeline

Open **Settings & Tools → Descriptive Statistics**. The charts follow the
timeline's filter, and **Change filter** opens the same choices. Choose one
**Data source**. The list groups them: **Timeline annotations** holds the
sources chosen in the filter, such as **My annotations** or **FIFA phases**, and
**Provider data** holds **Event data**. Only the team and the time
period of the filter apply to event data. **Event data** and **FIFA events** can describe the same play, so keep
their counts separate; see
[FIFA events and event data](/DataballPro/tracking/importing/#fifa-events-and-event-data).

- In **Distribution** (the sunburst), choose up to three levels. For example, set
  **Outcome → Player → Event type** and click a player's successful
  clearances to list just those clips.
- In **Transitions** (the Sankey diagram), choose a level and click a link.
  Each clip covers one occurrence of the transition, from the first action
  through the second.

Click a clip to preview it. Turn on **Play continuously** to advance through
the list. Point events include up to three seconds on each side. **Go to
timeline** closes the chart and pauses the main video at the event itself,
the start of the annotation or the first action of the transition. This
also ends any matrix playlist.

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

## Change an annotation's tag

Use **Change tag** to correct an existing annotation's Category, Subcategory and
Label together, using the actual tags in the [Code Window](/DataballPro/annotation/code-window/).
The swap icon appears after selecting an annotation. It is disabled for an
unfinished annotation, in Edit mode, or when no usable tag is available.

1. Select a completed annotation on the timeline in Code Window **Use** mode.
2. Click the swap icon left of the zoom controls. Hover or focus it
   to see **Change tag**. If needed, the Code Window opens in the workspace.
3. Click a Code Window tag or press its shortcut. You can choose repeatedly;
   the annotation previews the last choice with an unsaved indicator.
4. Click the same swap icon again or press **Enter** to save. Press **Esc** to cancel instead.

The annotation keeps its ID, frame range, notes and clip. Its track changes
after saving, with the selection retained. The saved change is one Undo step. Choosing
the original tag, or saving without a choice, closes the mode without a change.
While choosing, finish or cancel before selecting another annotation; dragging,
resizing, deletion and annotation Undo are suspended. Entering layout Edit mode
or closing Code Window cancels an unsaved choice. Recording resumes afterwards.
The standalone Code Window supports the same clicks and shortcuts; if it shows
**Connecting to the main window**, wait for connection or click **Retry**.

If saving fails, the unsaved choice remains available. Follow the displayed
message to retry, choose a tag again, or cancel and reselect the annotation. Text
fields, dialogs and the
command palette keep their keyboard controls; use plain Enter outside these
controls to save the replacement.

## Find overlapping annotations

Enable **Overlap detection** with the layers icon between **Change tag** and the
zoom controls; it appears once the project has at least one annotation. Blue
bars at the top of the ruler show where saved annotations of one coder overlap,
across the filtered rows, including Attack and Defence. Your annotations are
not compared with FIFA's, and one team's annotations are not compared with the
other team's; when two coders' overlaps fall at the same time, each has its
own bar. Changing
Category/Subcategory grouping does not change the results.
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

For example, an Attack annotation from 12–26 seconds and a Defence annotation
from 23–37 seconds produce a blue bar from 23–26 seconds. The list shows each
annotation's full path and current row. A tag replacement can move an
annotation to another row,
but the overlap interval stays the same because its frame range is unchanged.
The bars flag simultaneous annotations for review; they do not declare them errors.
