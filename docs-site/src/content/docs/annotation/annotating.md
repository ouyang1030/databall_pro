---
title: 'Annotating'
description: 'Annotation methods, the data structure behind each annotation, editing, and undo/redo.'
---

## Annotation Methods

There are two annotation methods, both using `CodeButton` as the unified data model:

1. **Code Window button click**: Click buttons in Code Window Use Mode
2. **Keyboard shortcuts**: Press the shortcut key assigned to a button in the main window

## Annotation Data Structure

Each annotation contains:

| Field          | Description                                          |
| -------------- | ---------------------------------------------------- |
| Category       | Classification (from the button's `category`)        |
| Subcategory    | Sub-classification (from the button's `subcategory`) |
| Label          | Label text (from the button's `label`)               |
| Start Frame    | Starting frame                                       |
| End Frame      | Ending frame                                         |
| Coder ID       | Coder identifier                                     |
| Scheme Version | Coding scheme version                                |
| Notes          | Notes (optional)                                     |
| Qualifiers     | Qualifiers, each a text with an optional group       |

## Annotation Workflow

1. **Start annotation**: Click a button or press a shortcut key — the current frame is recorded as `startFrame`
2. **End annotation**: Click the same button/press the same key again — the current frame is recorded as `endFrame`
3. **Switch annotation**: Click a different button/press a different key — the current annotation is automatically ended and a new one begins

## Editing Annotations

In the Details Panel you can:

- View the selected annotation's label, subcategory and start/end frames
- Edit notes
- Delete annotations
- Generate video clips

### Qualifiers

The Details panel lists the selected annotation's qualifiers, one line per
group, qualifiers without a group last. Click × on one to remove it. The Code
Window's qualifier buttons the annotation does not have yet appear in their
group's line as dashed chips: click one to add it, as its button would. A
single-choice group is marked **single**. **Add** opens a form for any other
qualifier: type its text and, if it has one, its group, which stays filled in
for the next one. Each change is one undo step. To add qualifiers while coding,
use [qualifier buttons](/DataballPro/annotation/code-window/).

### Tags, timing and frames

To change a completed annotation's category, subcategory or label, select it in
the timeline and use **Change tag**, then choose a Code Window tag. The timeline
previews your choice; click **Change tag** again or press **Enter** to save,
or **Esc** to cancel. This keeps the frame range, notes and clip association.
The saved change is one undo step.

To adjust timing, drag the clip or either edge in the timeline. To check for
simultaneous annotations, enable **Overlap detection** immediately right of
**Change tag**. It compares annotations of one coder, in the same row or
across rows, such as Attack and Defence. Blue bars let you inspect and select
the involved annotations.
See the [Timeline guide](/DataballPro/annotation/timeline/) for the full workflows.

To enter exact frame numbers, double-click the annotation in the timeline and
click **Edit** in the preview window. Change **Start Frame** and **End Frame**,
then click **Save Frames**. If the annotation already has a video clip, the
button is **Save & Regenerate** and also generates the clip again.

![The Clip Preview window with the Start Frame and End Frame fields open for editing](../../../assets/edit_frame_range.png)

## Undo/Redo

Undo (`Cmd+Z` / `Ctrl+Z`) and redo (`Cmd+Shift+Z` / `Ctrl+Shift+Z`) are supported for annotation operations.

---
