---
title: 'Exporting Data'
description: 'Export data as CSV or JSON, or cut your annotations into a video, and what each output contains.'
---

## Export Options

Click the **Export** button in the App Header and choose **Data Export** or
**Video Export**.

![The Export menu in the App Header with Video Export and Data Export](../../../assets/export_menu.png)

## Data Export

**Fused Data** and **Annotations Only** are always available. **Event Data**
appears as a third format when the tracking data came from a provider bundle
that includes events.

![The Export Data dialog with Fused Data selected and the CSV and JSON file types listed](../../../assets/export_data.png)

### 1. Fused Data

Merges tracking data and annotation data into a single file. Each row represents one tracking data frame with the corresponding annotation information for that frame.

**Column structure:**

| Column                              | Description                                       |
| ----------------------------------- | ------------------------------------------------- |
| Frame                               | Frame ID                                          |
| Timestamp_Absolute                  | The frame's UTC time, when the source records one |
| Timestamp                           | Stored relative timestamp                         |
| Ball_X, Ball_Y, Ball_Z              | Ball coordinates                                  |
| {Player}\_X, {Player}\_Y            | Player coordinates                                |
| {Attribute}                         | Custom attributes                                 |
| Category, Subcategory, Label, Notes | Annotations active at this frame                  |
| Team                                | Their teams: `home`, `away`, or empty             |
| Qualifier\_{Group}, Qualifier       | Their qualifiers (see below)                      |

**Annotation matching logic:**

1. Convert the tracking frame's timestamp to a video frame number using the sync formula
2. Check which annotations' `[startFrame, endFrame]` range includes that video frame number
3. Output the matching annotation information

**Qualifier columns** come last, in this export and in Annotations Only: one
`Qualifier_{Group}` column for each group used in the project, in order of
group name, then `Qualifier` for qualifiers without a group. A project without
qualifiers has none. Like the other annotation columns, a cell holds one part
per annotation active on the frame, separated by `; `; each part lists that
annotation's qualifiers of the group, separated by `|`.

The **Team** column (`Annotation_Team`) follows Notes, in this export and in
Annotations Only. Each annotation's part is `home`, `away`, or empty when it
has no team; which club is home comes from the tracking data. For example, a
frame with a home team's annotation and one without a team reads `home; `.

If some annotations lie outside the time covered by the tracking data, they
cannot be attached to any row. The export still completes and tells you how
many annotations were left out of the file.

### 2. Event Data

Exports the events that came with a provider bundle — passes, shots, fouls and
so on, as the provider recorded them. It is offered only when the imported
bundle actually contains events.

### 3. Annotations Only

Exports one row per video frame with the annotations active on it, without
tracking data. If the tracking data has a ball status, a `ball_status` column
says whether the ball is `alive` or `dead` on that frame, so that the
[reliability analysis](/DataballPro/analysis/tools/) can leave out unannotated dead
ball. Half-time and the time before and after the match count as `dead`.

### File Formats

Every data export supports **CSV** and **JSON**.

An export never leaves a half-written file behind. If it fails part-way — a
full disk, a drive that was unplugged — a file you exported earlier to the same
location is left exactly as it was.

## Video Export

Cuts one clip for each annotation and joins them into a single video — a
highlight reel of everything you coded.

1. Choose **Export > Video Export**.
2. Narrow the selection with the **Category** and **Subcategory** filters, or
   leave both on _All_. The list shows which annotations will be included.
3. Click **Merge & Export** and choose where to save the file.

Only annotations with a duration can be cut. Point events — a start with no end
— are listed as left out. If some clips cannot be generated, the export finishes
with the rest and tells you how many are missing.

**Stop** ends the export after the clip currently being cut. The dialog stays
open while clips are being generated or merged.

To export a single clip instead, see
[Annotating](/DataballPro/annotation/annotating/). To export video with your
drawings burned in, see
[Freeze-Frame Drawing](/DataballPro/telestration/freeze-frame/).
