---
title: 'Importing Tracking Data'
description: 'The files you need, how to import them, and how to synchronize them with the video.'
---

<!-- TODO(screenshot): Import dialog showing recognised provider data and its teams -->

You can import tracking data from these sources:

| Source                                    | Files                                                                               | Frames per second |
| ----------------------------------------- | ----------------------------------------------------------------------------------- | ----------------- |
| [CSV](/DataballPro/reference/csv-format/) | One `.csv`                                                                          | Any               |
| Opta F24/F7 + TRACAB                      | F24 events, F7 players and TRACAB metadata, all `.xml`, and TRACAB tracking, `.dat` | 25                |
| Opta Match XML + TGV                      | The match, `.xml`, and TGV tracking, `.txt`                                         | 10 or 25          |
| FIFA EFI                                  | The events file, the metadata file and the `.zip` with the tracking                 | 50                |

1. In the empty Pitch panel, click **Import Tracking Data** and select all files of the match
   together. Or drop the files, or the folder that holds them, on the panel. Keep the file
   names the provider gave them.
2. Check the teams. For a CSV, click the names to type them.
3. If the dialog asks you to **Confirm player matches**, choose who each player is, or
   **Leave unmatched**.
4. Click **Import Data**. Afterwards, **Import Data Quality** shows gaps and other problems in
   the data.
5. [Synchronize](#synchronize-with-the-video) the data with the video.

To replace the data, drop the new files on the panel and click **Replace Tracking**. The old
data stays until the new data is ready. Annotations and drawings do not change.

## Synchronize with the video

The video and the tracking data run on different clocks. The Sync controls appear at the
bottom of the Pitch panel when you move the mouse over it.

![The Sync controls with the data time, the offset and the drift](../../../assets/sync_controls.png)

1. Pause the video at the moment where the data begins, for example the kick-off, and click
   the crosshair, **Align data start with the current video time**.
2. Compare the pitch with the video. If the players are early or late, change the **Offset**.
   It is in seconds.
3. Compare again near the end of the match. If the two have drifted apart, change the
   **Drift**, then check the beginning once more.
4. Click **Save synchronization**.

**Reset** sets the offset to 0 and the drift to 1.

## FIFA timelines

A FIFA delivery can also hold the timelines in which FIFA coded the match: phases of play,
events, and a row for each player. The app can import one as annotations of the coder `FIFA`.
Their times come from the synchronization, so do that first:

1. Import the tracking data, with **Do not import** under **FIFA timeline → annotations**.
2. [Synchronize](#synchronize-with-the-video) it with the video and save.
3. Drop the same files on the panel again. Choose the timeline, the **Rows** and the
   **Teams**, and check which team is home. Of a full and a lite timeline, the full one is
   preselected.

If you change the synchronization later, import the files again. The annotations stay where
they were placed.

| Row         | Becomes                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------- |
| **Phases**  | In Possession or Out of Possession, with the phase as subcategory, such as BUILD UP            |
| **Events**  | The type of the event, such as THROW IN                                                        |
| **Players** | The team, with number and name, such as `10 Ana Lopez`. Each action is a point on the timeline |

FIFA's labels become [qualifiers](/DataballPro/annotation/code-window/#qualifiers). To correct
the annotations or add to them, use the
[FIFA templates](/DataballPro/annotation/code-window/#fifa-templates).

A new import replaces the earlier FIFA annotations and no others. `Cmd/Ctrl + Z` takes it back.
The import stops if fewer than 90 % of the player labels match an event in the data, because
the files then probably do not belong together.

### FIFA events and event data

The delivery describes the match twice, and the app keeps the two apart:

|                           | FIFA events                                                                                           | Event data                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Content                   | What FIFA coded: phases, events and player rows, with labels                                          | One record per action, such as a pass, with player, position and outcome                |
| Where you see it          | Timeline, Matrix, and **FIFA phases**, **FIFA events** and **FIFA players** in Descriptive Statistics | Event Explorer, **Event data** in Descriptive Statistics, and the **Event Data** export |
| Can you edit it?          | Yes, like your own annotations                                                                        | No                                                                                      |
| After you change the sync | Stays where it is                                                                                     | Moves along                                                                             |

The same pass can be in both. The app does not match them, so count them separately.
