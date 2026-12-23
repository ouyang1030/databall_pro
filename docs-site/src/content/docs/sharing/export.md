---
title: 'Exporting Data'
description: 'Export data as CSV or JSON, or cut your annotations into a video, and what each output contains.'
---

## Export Options

Click the **Export** button in the App Header and choose **Data Export** or
**Video Export**.

![The Export menu in the App Header with Video Export and Data Export](../../../assets/export_menu.png)

## Data Export

Choose which data to export, then CSV or JSON. Point at a file to see what one
row of it is, how many rows it has, or why it cannot be exported. **Export…**
asks where to save it.

| File                           | One row per                | What it is for                                                    |
| ------------------------------ | -------------------------- | ----------------------------------------------------------------- |
| **Annotation List**            | Annotation                 | Counting and comparing annotations in a spreadsheet or statistics |
| **Frame-by-frame Annotations** | Video frame                | [Reliability analysis](/DataballPro/analysis/tools/)              |
| **Event Data**                 | Event of the provider file | The provider's own events. Only listed when there are any         |
| **Fused Data**                 | Tracking frame             | Positions together with the annotations active at that moment     |

Only the Annotation List lets you choose annotations. The other files always
hold everything, whatever the Timeline shows.

![The Export Data dialog with Fused Data selected and the CSV and JSON file types listed](../../../assets/export_data.png)

### 1. Annotation List

#### Choosing the annotations

- **All annotations** takes everything in the project: yours and imported FIFA
  annotations.
- **Timeline filter** takes what the
  [Timeline's filter](/DataballPro/annotation/timeline/) lets through. The dialog
  starts here when a filter is set, and you can change the filter in the dialog.
- **Playing list** takes the annotations behind the matrix number you are
  playing, in the same order. It only appears while a list plays.

The list below shows the annotations by source, with their times and teams.
Untick single annotations or a whole source to leave them out. The annotation
you are recording is never included.

If you filter by a time span, an annotation counts when it **starts** in the
span, and it is exported whole. One that starts in the first half and ends after
it keeps its full length.

#### Columns

| Column                                         | Description                                                                                       |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| project_id, annotation_id                      | Identify the row                                                                                  |
| source                                         | `my_annotations`, `fifa_phase`, `fifa_event`, `fifa_player`, or `fifa_legacy` for old imports     |
| coder_id, scheme_version                       | Who coded it, and with which scheme                                                               |
| team, team_name                                | `home`, `away` or empty, and the team's name from the tracking data                               |
| category, subcategory, label                   | The annotation                                                                                    |
| action                                         | What a FIFA player did, such as `PASS`. Empty for other sources                                   |
| kind                                           | `interval`, `point` for a moment, or `open` for one of yours without an end frame                 |
| start_frame, end_frame                         | Video frames                                                                                      |
| start_s, end_s, duration_s                     | Seconds of the video. An `open` annotation has no end and no duration                             |
| notes                                          | Your notes                                                                                        |
| Qualifier\_{Group}, Qualifier, qualifiers_json | The qualifiers, one column per group, and all of them once more as JSON. A JSON file has one list |

### 2. Fused Data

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

**Qualifier columns** come last, in this export and in Frame-by-frame
Annotations: one `Qualifier_{Group}` column for each group used in the project, in order of
group name, then `Qualifier` for qualifiers without a group. A project without
qualifiers has none. Like the other annotation columns, a cell holds one part
per annotation active on the frame, separated by `; `; each part lists that
annotation's qualifiers of the group, separated by `|`.

The **Team** column (`Annotation_Team`) follows Notes, in this export and in
Frame-by-frame Annotations. Each annotation's part is `home`, `away`, or empty when it
has no team; which club is home comes from the tracking data. For example, a
frame with a home team's annotation and one without a team reads `home; `.

If some annotations lie outside the time covered by the tracking data, they
cannot be attached to any row. The export still completes and tells you how
many annotations were left out of the file.

### 3. Event Data

Exports the events in the provider's data — passes, shots, fouls and
so on, as the provider recorded them. It is offered only when the imported
data actually contains events.

### 4. Frame-by-frame Annotations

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

Cuts the annotations you choose out of the video and joins them into one MP4.

1. Choose **Export > Video Export**.
2. Choose the annotations, in the same way as for the
   [Annotation List](#choosing-the-annotations). Click one to see its clip in the
   preview, which plays exactly what will be cut.
3. Set how many seconds to keep around moments, and what to do with overlaps.
4. Click **Export…** and choose where to save the file.

**Moments.** An annotation with a start and an end is cut from one to the other.
A moment, such as a FIFA throw-in, has no length, so 3 seconds before and after
it are kept. You can change both. Your own annotations without an end frame are
listed apart and are not included until you tick them; they are cut like moments.

**Overlaps.** With **Keep each**, every annotation is a clip of its
own, and the dialog tells you how many seconds are shown more than once. With
**Merge**, clips that overlap or touch become one, in the order of the video.

For example, moments at 1:40 and 1:44 give two clips, 1:37 – 1:43 and 1:41 –
1:47, or one merged clip, 1:37 – 1:47.

If a clip cannot be cut, no file is written. The dialog names the clips that
failed and can leave them out, so you can export the rest.

**Stop** ends the export after the clip being cut. The dialog stays open during
an export. A file already at the chosen place is only replaced when the new
video is complete.

To export a single clip instead, see
[Annotating](/DataballPro/annotation/annotating/). To export video with your
drawings burned in, see
[Freeze-Frame Drawing](/DataballPro/telestration/freeze-frame/).
