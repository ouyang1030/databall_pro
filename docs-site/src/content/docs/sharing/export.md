---
title: 'Exporting Data'
description: 'Export annotations, events and tracking data as CSV or JSON, or cut your annotations into one video.'
---

**Export** in the title bar offers **Video Export** and **Data Export**.

![The Export menu in the title bar with Video Export and Data Export](../../../assets/export_menu.png)

## Data Export

Choose what to export, then CSV or JSON, and click **Export…**.

| File                           | One row per    | For                                                                              |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------- |
| **Annotation List**            | Annotation     | Counting and comparing in a spreadsheet or statistics software                   |
| **Frame-by-frame Annotations** | Video frame    | [Reliability Analysis](/DataballPro/analysis/tools/#reliability-analysis)        |
| **Event Data**                 | Event          | The provider's own events, as recorded. Listed when the tracking data has events |
| **Fused Data**                 | Tracking frame | Positions together with the annotations active at that moment                    |

<!-- TODO(screenshot): Data Export dialog with the choice of annotations -->

### Choosing the annotations

The Annotation List and Video Export let you choose the annotations. The other files
always hold everything.

- **All annotations**: yours and imported FIFA annotations.
- **Timeline filter**: what
  [the timeline's filter](/DataballPro/annotation/timeline/#find-and-filter) lets
  through. You can change it here.
- **Playing list**: the annotations of the matrix number you are playing.

Untick single annotations or a whole source to leave them out. An annotation that
starts in the filtered time is exported whole. The one you are recording is not
included.

### Columns of the Annotation List

| Column                                              | Content                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `project_id`, `annotation_id`                       | Identify the row                                                                              |
| `source`                                            | `my_annotations`, `fifa_phase`, `fifa_event`, `fifa_player`, or `fifa_legacy` for old imports |
| `coder_id`, `scheme_version`                        | Who coded it, and with which scheme                                                           |
| `team`, `team_name`                                 | `home`, `away` or empty, and the team's name                                                  |
| `category`, `subcategory`, `label`                  | The tag                                                                                       |
| `action`                                            | What a FIFA player did, such as `PASS`                                                        |
| `kind`                                              | `interval`, `point` for a moment, or `open` without an end frame                              |
| `start_frame`, `end_frame`                          | Video frames                                                                                  |
| `start_s`, `end_s`, `duration_s`                    | Seconds of the video                                                                          |
| `notes`                                             | Your notes                                                                                    |
| `Qualifier_{Group}`, `Qualifier`, `qualifiers_json` | One column per qualifier group, one for qualifiers without a group, and all of them as JSON   |

### Columns of the frame files

Frame-by-frame Annotations:

| Column                                                                                  | Content                                                                             |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `Frame`, `Timestamp`                                                                    | Video frame and its time in seconds                                                 |
| `Annotation_Category`, `Annotation_Subcategory`, `Annotation_Label`, `Annotation_Notes` | The annotations on this frame                                                       |
| `Annotation_Team`                                                                       | Their teams: `home`, `away` or empty                                                |
| `ball_status`                                                                           | `alive` or `dead`, if the tracking data has a ball status. Half-time counts as dead |
| `Qualifier_{Group}`, `Qualifier`                                                        | Their qualifiers                                                                    |

Several annotations on one frame are separated by `; `, several qualifiers of one
group by `|`.

Fused Data has the same annotation columns, but its frames and times are those of the
tracking data. It adds the UTC time if the source has one, the positions of the ball
and the players (`Ball_X`, `{Player}_X` and so on), and whatever else the tracking data
holds. Annotations outside the tracking data have no row there; the export tells you
how many.

## Video Export

Cuts the annotations you choose out of the video and joins them into one MP4.

1. Choose the annotations as [above](#choosing-the-annotations). Click one to preview
   exactly what will be cut.
2. Set the seconds around moments and what to do with overlaps.
3. Click **Export…**.

**Seconds around moments.** A moment, such as a FIFA throw-in, has no length, so 3
seconds before and after it are kept. Your annotations without an end frame count as
moments too, once you tick them.

**Overlaps.** **Keep each** makes every annotation a clip of its own. **Merge** joins
clips that overlap or touch, in the order of the video. For example, moments at 1:40
and 1:44 give the clips 1:37–1:43 and 1:41–1:47, or one clip, 1:37–1:47.

If a clip cannot be cut, no file is written, and the dialog offers to leave it out.

To export a single clip, see [Annotating](/DataballPro/annotation/annotating/). For
video with your drawings, see
[Freeze-Frame Drawing](/DataballPro/telestration/freeze-frame/).
