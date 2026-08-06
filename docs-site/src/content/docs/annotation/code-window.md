---
title: 'The Code Window'
description: 'The button-based annotation window, its two modes, and importing a coding scheme.'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

The Code Window is an **independent window** that provides a visual button-based annotation interface. It serves as the core data model for the annotation system — all annotation categories, subcategories, labels, and keyboard shortcuts are defined by Code Window buttons.

## Opening the Code Window

Click the **Code Window** button in the App Header to open the independent window.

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
- **Drag to move buttons**

### Use Mode

Used for annotation operations:

- **Click a button** to start an annotation — the button highlights as "recording"
- **Click the same button again** to end the annotation
- **Click a different button** to automatically end the current annotation and start a new one
- Annotations automatically notify the main window to update the timeline

## Code Window Keyboard Controls

The following keyboard controls are available in the Code Window to control the main window:

| Shortcut | Function                               |
| -------- | -------------------------------------- |
| `Space`  | Toggle video play/pause in main window |
| `←`      | Step backward one frame in main window |
| `→`      | Step forward one frame in main window  |

These shortcuts work via the cross-window event system, allowing video control without switching windows.

## Importing from a Coding Scheme

You can import a JSON Coding Scheme file, which is automatically converted into Code Window buttons:

1. Open the **Import Scheme** dialog in the main window
2. Select a `.json` scheme file
3. After import, the corresponding button layout is automatically generated
