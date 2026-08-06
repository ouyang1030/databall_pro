---
title: 'Exporting Data'
description: 'Export fused data or annotations only, and what each output format contains.'
---

<!-- TODO(screenshot): Export dialog with the fused-data option selected -->

## Export Options

Click the **Export** button in the App Header. Two export formats are available:

### 1. Fused Data

Merges tracking data and annotation data into a single file. Each row represents one tracking data frame with the corresponding annotation information for that frame.

**Column structure:**

| Column                              | Description                                           |
| ----------------------------------- | ----------------------------------------------------- |
| Frame                               | Frame ID                                              |
| Timestamp_Absolute                  | The source's own wall-clock time, when it records one |
| Timestamp                           | Stored relative timestamp                             |
| Ball_X, Ball_Y, Ball_Z              | Ball coordinates                                      |
| {Player}\_X, {Player}\_Y            | Player coordinates                                    |
| {Attribute}                         | Custom attributes                                     |
| Category, Subcategory, Label, Notes | Annotations active at this frame                      |

**Annotation matching logic:**

1. Convert the tracking frame's timestamp to a video frame number using the sync formula
2. Check which annotations' `[startFrame, endFrame]` range includes that video frame number
3. Output the matching annotation information

### 2. Annotations Only

Exports only annotation data, without tracking data.

## File Formats

Both export formats support **CSV** and **JSON** file types.
