---
title: 'The Code Window'
description: 'Annotate and change tags, add qualifiers, edit layouts and load templates, and remember Code Window placement.'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

The Code Window provides a visual button-based annotation interface, either in
an **independent window** or embedded in the **Pitch panel**. All annotation
categories, subcategories, labels, and keyboard shortcuts are defined by its buttons.

## Opening the Code Window

Click the **Code Window** button in the App Header to open the independent window.

In **Use** mode, select **Embed into Pitch Panel** in its toolbar to move it
into the workspace. The app remembers this choice and restores it when you
open a project in the next session. **Detach to Separate Window** switches
back to the independent window and updates the saved choice.

The placement choice applies across projects. After restarting, open a project
to see the embedded Code Window again. Use the header button to open a standalone
window when you need one.

### Closing the independent window

Click the operating system's close button to close Code Window. The main project
and saved timeline labels stay open. Reopen it from the App Header to continue.
Closing during a tag change cancels the unsaved choice.

## Two Modes

### Edit Mode

Used to create and configure button layouts:

- **Add button**: Click `Add` in the toolbar to create a new button
- **Add qualifier**: Click `Add Qualifier` to create a
  [qualifier button](#qualifier-buttons)
- **Add team buttons**: Click `Add Team Buttons` for a Home and an Away
  [team button](#teams)
- **Load template**: Click `Template` to replace the layout with a ready-made one:
  - **Tactical Phases Layout**: a three-level football layout, from core phase
    to subphase to formation (e.g. Build up, Progression, Counterpressing, Low
    Block, Mid Block, High Block).
  - **Event Template**: general match events (e.g. Short Pass, Dribble, Tackle,
    Corner Kick) with predefined shortcuts, each filed under a phase as
    category and subcategory. Possession is spelled as FIFA spells it: In
    Possession and Out of Possession. Annotations recorded with an earlier
    version keep the spelling In-Possession, in a row of their own.
  - **FIFA phases**, **FIFA events** and **FIFA players**: FIFA's coding
    scheme with its qualifiers. See [FIFA templates](#fifa-templates).
- **Edit button properties**: Select a button to modify in the properties panel:
  - **Button Type**: **Tag** records an annotation, **Text Header** is a
    heading, **Qualifier** adds a qualifier to an annotation, **Team** gives an
    annotation a team
  - **Label**: Display text (also the annotation `label`)
  - **Category**: Classification (maps to annotation `category`, e.g., "Attack", "Defense")
  - **Subcategory**: Sub-classification (optional)
  - **Color**: Button color
  - **Shortcut**: Keyboard shortcut (single letter or number)
  - **Team**: The team a tag button's annotations belong to (optional), or the
    team a team button gives. See [Teams](#teams)
  - **Size & Position**: Button dimensions and position (percentage-based, resolution-independent)
- **Delete/Duplicate buttons**
- **Drag to move buttons**, or select them and use the arrow keys to nudge
  (hold `Shift` for bigger steps)

The lower part of the properties panel, below **Label**:

![The button properties panel with the button type, color, category, subcategory and shortcut, and the Duplicate and Delete buttons](../../../assets/button_properties.png)

`Delete` or `Backspace` removes the selected tag buttons or group headers in Edit
mode. An annotation that remains selected in the timeline is preserved. Undo/Redo
operates on the layout in this mode. When a text field has focus, keyboard input
edits that field. Switch back to **Use** mode to resume annotation shortcuts.

### Use Mode

Used for annotation operations:

- **Click a button** to start an annotation — the button highlights as "recording"
- **Click the same button again** to end the annotation
- **Click a different button** to automatically end the current annotation and start a new one
- Annotations automatically notify the main window to update the timeline

### Change an existing annotation's tag

Select a completed annotation on the timeline, then click **Change tag** (the swap icon left
of the timeline zoom controls). Code Window tag clicks or shortcuts now choose
a replacement. You can change your choice repeatedly; the timeline previews the
latest tag without saving. Click the swap icon again or press **Enter** to save,
or press **Esc** to cancel. The annotation's frame range and notes stay the same, and
the saved replacement can be undone in one step.

If the independent window shows **Connecting to the main window…**, wait for
connection or click **Retry** before choosing a tag.

The neighbouring **Overlap detection** control checks where saved annotations
of one coder overlap, across all timeline rows. Changing a tag updates its path in the overlap list without
changing the overlap interval. See the
[Timeline guide](/DataballPro/annotation/timeline/) for replacement restrictions,
overlap inspection and selecting an annotation hidden behind another clip.

## Qualifier buttons

A qualifier describes an annotation further, such as its outcome, the player
involved or the area, without changing its tag. An annotation can carry any
number of qualifiers, each a text with an optional group, such as
`Outcome: Won`.

Click **Add Qualifier** in Edit mode, or set a button's **Button Type** to
**Qualifier**. Its label is the qualifier's text, and **Group** names its group
if it has one. Tick **Single choice in this group** when an annotation should
keep one value of the group: a new value then replaces the old one. This is a
setting of the group, so it applies to all of its buttons.

In Use mode, a qualifier button acts on the first of these:

1. the annotation being recorded;
2. the annotation selected on the timeline;
3. the annotation you last recorded with a tag button.

Pressing the button or its shortcut adds the qualifier, and pressing it again
removes it. The button is highlighted while that annotation has its qualifier.
With no annotation to act on, nothing changes and a message says so. Qualifier
buttons never start or end a recording, and do nothing in Edit mode or while
you change a tag. Every change can be undone.

To see only the annotations with some qualifiers,
[filter the Timeline by them](/DataballPro/annotation/timeline/#filter-by-qualifiers).
To count them row by row and play what you counted,
[open the Matrix](/DataballPro/annotation/timeline/#play-clips-from-the-matrix).

### Show qualifiers only for some codes

A qualifier button, or the text header naming its group, can show only for
some codes. Select it in Edit mode and add codes under **Show only for codes**:
pick one of the layout's codes from the list or type one, then press Enter.
Click × on a code to remove it. Leave the list empty to show the button always.
Select several buttons to change them together in one undo step.

- In Use mode, the button shows only while the annotation it would act on has
  one of these codes as its category, subcategory or label. While it is
  hidden, its shortcut does nothing.
- In Edit mode, select a tag button to see the qualifier buttons shown for it,
  and edit them.
- The Details panel offers the selected annotation only the qualifier buttons
  shown for it.

For example, link the `GOALSCORER` buttons and their header to `GOAL`: they
appear while you record or select a goal, and leave the space to other groups
the rest of the time.

## Teams

An annotation can belong to the home team, the away team or neither. Which
club is home comes from the project's tracking data: buttons and lists name a
team by it, such as **Home (Ajax)**, or plainly Home and Away without tracking
data. There are three ways to give an annotation a team:

- **A tag button that records a team.** Select a tag button in Edit mode and
  choose **Home** or **Away** under **Team**. Every annotation it records then
  belongs to that team, and the button shows a dot of the team's colour, red
  for home and blue for away. Choose **None** to record without a team.
- **Team buttons.** Click **Add Team Buttons** in Edit mode for a Home and an
  Away button. In Use mode, a team button gives its team to the annotation a
  qualifier button would act on: the one being recorded, else the one selected
  on the timeline, else the one you last recorded. Press it again to take the
  team off. The button is highlighted while that annotation has its team.
  Like qualifier buttons, team buttons never start or end a recording, can
  [show only for some codes](#show-qualifiers-only-for-some-codes), and do
  nothing in Edit mode or while you change a tag.
- **The Details Panel.** Select an annotation and choose its team under
  **Team**, or **None**.

Every change can be undone. When you
[change an annotation's tag](#change-an-existing-annotations-tag) to a button
that records a team, the annotation takes that team; a button without one
keeps the annotation's team.

On the timeline, the **Team** list shows one team's annotations or both; see
[Teams on the Timeline](/DataballPro/annotation/timeline/#teams). Exports
write the team in the `Annotation_Team` column.

## FIFA templates

**Template** offers three templates of FIFA's coding scheme in every project.
The first one you load sets your own layout aside, and **Restore my layout** in
the same menu brings it back.

- **FIFA phases**: the ten phases in two columns, In Possession and Out of
  Possession, each beside its qualifiers. A phase button records the
  possession as category and the phase as subcategory, as an imported FIFA
  timeline does. Below them, a Home and an Away [team button](#teams) give a
  phase its team.
- **FIFA events**: FIFA's event types, such as THROW IN, CORNER or GOAL,
  followed by a Home and an Away team button. Each event's qualifiers show
  only for it: record or select a goal to see `GOALSCORER` and the other
  groups of a goal.
- **FIFA players**: the match's players who appeared, by shirt number under
  their team's name. A player button records the team's name as category, the
  number and name as subcategory, and the team. The goalkeepers' qualifier
  groups show only for the goalkeepers.

The players come from the project's tracking data: everyone with tracking
samples played. The event groups that name a player, such as `GOALSCORER`,
list the same players, each team on rows of its own. Without tracking data, the
players template has the places `home1` to `away12` instead, and the event
groups naming a player are left out.

When the project holds an imported
[FIFA timeline](/DataballPro/tracking/importing/), the templates take their
events and qualifiers from it, keeping FIFA's spelling of player names;
otherwise they use FIFA's own scheme. An imported FIFA annotation has the
category, subcategory, label and team its template button records, so the
qualifier buttons and **Change tag** treat it as one you recorded. A loaded
template is a copy of the layout: load it again after importing another
timeline or other tracking data.

FIFA codes passes on the player rows rather than as events: a pass is a moment
on the passer's row with the qualifier `DISTRIBUTION - TYPE: Pass`. That is
why the **FIFA events** template has no PASS button.

## Code Window Keyboard Controls

The following keyboard controls are available in the Code Window to control the main window:

| Shortcut     | Function                                                             |
| ------------ | -------------------------------------------------------------------- |
| `Space`      | Toggle video play/pause in main window                               |
| `←`          | Step backward one frame in main window                               |
| `→`          | Step forward one frame in main window                                |
| Tag shortcut | Start/end an annotation in Use mode; choose a tag during replacement |
| `Enter`      | Save the current tag replacement                                     |
| `Esc`        | Cancel the current tag replacement                                   |

These shortcuts work via the cross-window event system, allowing video control without switching windows.
During tag replacement, a shortcut bound to a tag chooses that tag. Text fields,
dialogs and the command palette keep their own keyboard controls.

## Importing from a Coding Scheme

You can import a JSON Coding Scheme file, which is automatically converted into Code Window buttons:

1. Open the **Import Scheme** dialog in the main window
2. Select a `.json` scheme file
3. After import, the corresponding button layout is automatically generated
