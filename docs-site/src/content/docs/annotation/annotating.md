---
title: 'Annotating'
description: 'Annotation methods, the data structure behind each annotation, editing, and undo/redo.'
---

<!-- TODO(screenshot): Details panel showing an annotation being edited -->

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
| Tags           | Tag list (optional)                                  |

## Annotation Workflow

1. **Start annotation**: Click a button or press a shortcut key — the current frame is recorded as `startFrame`
2. **End annotation**: Click the same button/press the same key again — the current frame is recorded as `endFrame`
3. **Switch annotation**: Click a different button/press a different key — the current annotation is automatically ended and a new one begins

## Editing Annotations

In the Details Panel you can:

- Modify the annotation's category, label, notes, etc.
- Adjust start and end frames
- Delete annotations
- Generate video clips

## Undo/Redo

Undo (`Cmd+Z` / `Ctrl+Z`) and redo (`Cmd+Shift+Z` / `Ctrl+Shift+Z`) are supported for annotation operations.

---
