---
title: 'Importing Tracking Data'
description: 'Supported provider data, the import flow, FIFA coded timelines, and how tracking time is synced to video time.'
---

<!-- TODO(screenshot): Import dialog showing detected provider data and its teams -->

## Importing Tracking Data

The importer accepts these provider datasets:

| Dataset              | Select together                                                                                                            | Tracking cadence  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Canonical CSV        | One processed `.csv`                                                                                                       | Read from the CSV |
| Opta F24/F7 + TRACAB | F24 event XML, F7 roster XML, TRACAB metadata XML, and TRACAB `.dat` tracking                                              | 25 Hz             |
| Opta Match XML + TGV | Match XML and the corresponding TGV `.txt` tracking file                                                                   | 10 Hz or 25 Hz    |
| FIFA EFI             | The events file, the metadata file and the zip of tracking documents, or the delivery folder that holds them in subfolders | 50 Hz             |

To import:

1. In **Settings**, select **Import Tracking Data**, or use the button in an
   empty Pitch Panel.
2. Select every file belonging to the match in the same file-picker operation.
   You can instead drag all of these files, or their containing folder, directly
   onto the **Pitch Panel**.
3. Review the detected format, teams, cadence, and file count before confirming.
   Do not mix files from different matches; incomplete or mismatched files are
   rejected.
4. For F24/F7 + TRACAB, review any player-identity choices. High-confidence ID
   matches are accepted automatically; for each remaining F7 player, choose the
   matching TRACAB player or explicitly leave that player unmatched.
5. Confirm the import and wait for parsing, validation, synchronization, and
   Pitch refresh to finish. You can cancel while the import is still staged.

For Match XML + TGV, cadence is measured from the tracking clocks rather than
assumed from the filename. Both 100 ms (10 Hz) and 40 ms (25 Hz) intervals are
supported. If the TGV filename includes a 10/25 FPS hint, it must agree with the
measured cadence.

When tracking data is already loaded, Pitch asks for confirmation before
replacing it. The existing provider dataset remains available if preflight,
validation, import, or cancellation prevents activation. Video AI tracking and
telestration effects are not replaced. After activation, review the sync offset
if the new provider data uses a different timeline.

If the same canonical CSV (identified by SHA-256 hash) is already loaded and its
stored data passes integrity checks, re-import is skipped to avoid duplicate
work.

## FIFA coded timelines

A FIFA delivery can also hold the timelines FIFA coded the match video with:
phases of play, events and a row for each player, with their labels. When the import
dialog finds them, its **FIFA timeline → annotations** section lets you choose:

- the timeline: FIFA delivers a full and a lite one, which differ only in how
  many label attributes they keep, and the one with the most is preselected;
- the **Rows**: **Phases**, **Events** and **Players**. Rows without a team
  code, such as kick-offs, count as events;
- the **Teams**: each team code FIFA uses, with its side, home or away, named
  by the tracking data's teams, such as **Home (Ajax)**. The dialog sets each
  side from the players the code's rows name; check it and change it if
  needed. Two codes cannot have the same side, and you cannot import while a
  ticked code has none.

The timeline is imported after the tracking data, as annotations of the coder
`FIFA`. Each one has its team, and looks as if a
[FIFA template](/DataballPro/annotation/code-window/#fifa-templates) button had
recorded it:

- a phase is filed under In Possession or Out of Possession, with the phase,
  such as BUILD UP, as subcategory;
- an event is filed under its type, such as THROW IN; one without a team code,
  such as a kick-off, has no team;
- a player is filed under the team's name, with the shirt number and name as
  the tracking data spells them, such as `10 Ana Lopez`;
- FIFA's labels and their attributes become
  [qualifiers](/DataballPro/annotation/annotating/);
- each moment FIFA labelled in a player or event row becomes one point
  annotation;
- FIFA leaves two seconds before and after each phase, and the import takes
  them off.

FIFA's times are on the clock of the video FIFA coded, which need not be your
video. The import places them through the data: it matches the player labels
to the players' events, then follows your video synchronization. So import the
tracking data and [align the video](#alignment) first; until then the dialog
preselects **Do not import** and says why. Then drop the provider files again to
import the timeline. The annotations do not follow a later change of the
synchronization: import the files again to place them anew. When you save a
changed synchronization, a message reminds you of this.

A message then reports how many annotations came in, how many player labels
matched an event, and how many moments fell outside the video. The import is
refused when fewer than 90% of the player labels match an event. Importing
again replaces the earlier FIFA annotations, those of an earlier version of
Databallpro included, and leaves every other coder's alone, and one undo
removes the import. On the [timeline](/DataballPro/annotation/timeline/), you
can filter FIFA's rows by source and team.

### FIFA events and event data

The delivery records the match twice, and the software keeps the two apart:

|                  | FIFA events                                                                                                   | Event data                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Source           | the coded timeline                                                                                            | the event file of the tracking data                                                                      |
| What it holds    | FIFA's coding of its video: rows of phases, event types and players, with labels                              | one record per action, such as a pass, shot or tackle, with team, player, receiver, position and outcome |
| In the software  | annotations of the coder `FIFA`, which you can edit like your own                                             | read-only data of the dataset                                                                            |
| Clock            | placed once, at import, through the synchronization                                                           | follows the synchronization as you change it                                                             |
| Where it appears | the Timeline, the Matrix, and Descriptive Statistics as **FIFA phases**, **FIFA events** and **FIFA players** | the Pitch, the Event Explorer, Descriptive Statistics as **Event data**, and the **Event Data** export   |

The import uses the event data only to place FIFA's times on your video. The
same action can appear in both, for example a pass in the event data and the
passer's label on FIFA's player row. The software does not pair them, so
count them separately.

## Data Normalization

During import, the system normalizes all timestamps against the earliest frame in the dataset:

```
stored_timestamp = original_absolute_timestamp - earliest_timestamp
```

This avoids floating-point precision issues caused by large absolute Unix timestamps.

## Sync Parameters

Tracking data and video are synchronized using two parameters:

- **Sync Offset**: Time offset between tracking data and video (in seconds)
- **Drift Rate**: Clock rate difference compensation (default 1.0)

Sync formula:

```
T_data = T_video × Drift Rate + Sync Offset
T_video = (T_data - Sync Offset) / Drift Rate
```

## Alignment

In the Sync Controls:

- Manually adjust the offset and drift rate
- Use the **Align** function to automatically align tracking data to the current video time

![The Sync Controls with the data time, the offset and the drift rate](../../../assets/sync_controls.png)
