---
title: 'The Workspace'
description: 'The four resizable zones of the main window and the buttons in the app header.'
---

<!-- TODO(screenshot): App header close-up showing the action buttons -->

After opening a project, the workspace is divided into four resizable zones:

```
┌──────────────────────────────────────────────┐
│                  App Header                  │
├─────────────────────┬────────────────────────┤
│                     │                        │
│    Video Panel      │     Pitch Panel        │
│   (Video Player)    │  (Field Visualization) │
│                     │                        │
├─────────────────────┴────────────────────────┤
│              Timeline Panel                  │
│          (Timeline + Annotation Tracks)      │
├──────────────────────────────────────────────┤
│              Details Panel                   │
│       (Annotation Detail Editing,            │
│        Collapsible)                          │
├──────────────────────────────────────────────┤
│               Status Bar                     │
└──────────────────────────────────────────────┘
```

The Video Panel, Pitch Panel and Timeline Panel. The match footage is blurred in this screenshot:

![The Video Panel and the Pitch Panel side by side, with the Timeline Panel below them](../../../assets/workspace.png)

Part of the Timeline Panel, with the Details Panel below it showing the selected annotation:

![The left part of the Timeline Panel, with the selected annotation's label in the Details Panel below](../../../assets/timeline_details.png)

- **Dividers** can be dragged to resize each zone; sizes are saved automatically
- The Details Panel can be collapsed

## App Header (Title Bar)

The title bar contains the following action buttons:

| Button      | Function                                    |
| ----------- | ------------------------------------------- |
| Settings    | Project settings, preferences               |
| Export      | Data export (fused data / annotations only) |
| Code Window | Open the independent Code Window            |
| About       | About dialog                                |

**macOS**: Window controls (traffic lights) on the left, action buttons on the right
**Windows/Linux**: Action buttons on the left, window controls on the right
