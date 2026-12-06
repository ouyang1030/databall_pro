---
title: 'The Code Window'
description: 'Annotate and change tags, edit layouts, and remember Code Window placement.'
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
- **Load template**: Click `Template` to load a default layout. Two default layouts are available:
  - **Tactical Phase Layout**: A structured 3-level football layout mapping core match phases to subphases and detailed choices (e.g. Build up, Progression, Creation, Counterpressing, Low Block, Mid Block, High Block, etc.).
  - **Event Template**: A flat layout focusing on general match events (e.g. Pass, Shot, Dribble, Tackle) with predefined shortcuts (formerly "Classic Layout").
- **Edit button properties**: Select a button to modify in the properties panel:
  - **Label**: Display text (also the annotation `label`)
  - **Category**: Classification (maps to annotation `category`, e.g., "Attack", "Defense")
  - **Subcategory**: Sub-classification (optional)
  - **Color**: Button color
  - **Shortcut**: Keyboard shortcut (single letter or number)
  - **Size & Position**: Button dimensions and position (percentage-based, resolution-independent)
- **Delete/Duplicate buttons**
- **Drag to move buttons**, or select them and use the arrow keys to nudge
  (hold `Shift` for bigger steps)

The lower part of the properties panel, below **Label**:

![The button properties panel with the button type, color, category, subcategory and shortcut, and the Duplicate and Delete buttons](../../../assets/button_properties.png)

`Delete` or `Backspace` removes the selected tag buttons or group headers in Edit
mode. A label that remains selected in the timeline is preserved. Undo/Redo
operates on the layout in this mode. When a text field has focus, keyboard input
edits that field. Switch back to **Use** mode to resume annotation shortcuts.

### Use Mode

Used for annotation operations:

- **Click a button** to start an annotation — the button highlights as "recording"
- **Click the same button again** to end the annotation
- **Click a different button** to automatically end the current annotation and start a new one
- Annotations automatically notify the main window to update the timeline

### Change an existing label's tag

Select a completed timeline label, then click **Change tag** (the swap icon left
of the timeline zoom controls). Code Window tag clicks or shortcuts now choose
a replacement. You can change your choice repeatedly; the timeline previews the
latest tag without saving. Click the swap icon again or press **Enter** to save,
or press **Esc** to cancel. The label's frame range and notes stay the same, and
the saved replacement can be undone in one step.

If the independent window shows **Connecting to the main window…**, wait for
connection or click **Retry** before choosing a tag.

The neighbouring **Overlap detection** control checks saved ranges across all
timeline rows. Changing a tag updates its path in the overlap list without
changing the overlap interval. See the
[Timeline guide](/DataballPro/annotation/timeline/) for replacement restrictions,
overlap inspection and selecting a label hidden behind another clip.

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
