---
title: 'Keyboard Shortcuts'
description: 'Every shortcut in the main window and the Code Window.'
---

## Main Window

| Shortcut             | Mac                  | Windows/Linux  | Action                                 |
| -------------------- | -------------------- | -------------- | -------------------------------------- |
| Play/Pause           | `Space`              | `Space`        | Toggle video playback                  |
| Step forward         | `→`                  | `→`            | Advance one frame                      |
| Step backward        | `←`                  | `←`            | Go back one frame                      |
| Command palette      | `Cmd+K`              | `Ctrl+K`       | Open command palette                   |
| Preferences          | `Cmd+,`              | `Ctrl+,`       | Open preferences                       |
| Undo                 | `Cmd+Z`              | `Ctrl+Z`       | Undo annotation action                 |
| Redo                 | `Cmd+Shift+Z`        | `Ctrl+Shift+Z` | Redo annotation action                 |
| Annotation shortcuts | Custom letter/number | Same           | Shortcuts bound to Code Window buttons |

While dragging a timeline annotation or its edge, hold **Alt / Option** to bypass
playhead snapping, or press **Esc** to cancel the unsaved adjustment.

## Code Window

| Shortcut                       | Action                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `Space`                        | Toggle play/pause in main window                                              |
| `←`                            | Step backward one frame in main window                                        |
| `→`                            | Step forward one frame in main window                                         |
| Tag shortcut                   | Start/end recording in Use mode; choose a replacement tag during a tag change |
| `Enter`                        | Save a tag replacement (main or standalone window)                            |
| `Esc`                          | Cancel a tag replacement (main or standalone window)                          |
| `Delete` / `Backspace`         | Delete selected layout buttons or headers in Edit mode                        |
| `Cmd+Z` / `Ctrl+Z`             | Undo a layout edit in Edit mode                                               |
| `Cmd+Shift+Z` / `Ctrl+Shift+Z` | Redo a layout edit in Edit mode                                               |
| `Cmd+C` / `Ctrl+C`             | Copy selected layout items in Edit mode                                       |
| `Cmd+V` / `Ctrl+V`             | Paste copied layout items in Edit mode                                        |
| `←` `→` `↑` `↓`                | Nudge selected layout items in Edit mode (`Shift`: bigger step)               |

In Edit mode, annotation tag keys, timeline deletion and frame-edit keys are
suspended even if a timeline label remains selected. Return to Use mode to
resume annotation controls.

During a tag replacement, plain **Enter** saves and **Esc** cancels. Bound tag
keys choose a candidate before playback controls run. Annotation Undo/Redo,
Delete/Backspace and frame edits are suspended until you save or cancel. Text
fields, open dialogs and the command palette handle their own keyboard input.

## Overlap inspection

There is no global shortcut for overlap detection. Use **Tab** to focus its
toolbar toggle or a blue ruler marker, then **Enter** or **Space** to activate
it. In an overlap list, **Tab** moves between ranges and annotations; **Enter**
activates the focused item and **Esc** closes the list. While this list is open,
Enter/Esc operate on the list rather than saving or cancelling a tag replacement.
See [The Timeline](/DataballPro/annotation/timeline/).
