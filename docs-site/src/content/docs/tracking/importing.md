---
title: 'Importing Tracking Data'
description: 'The files you need, how to import them, and how to synchronize them with the video.'
---

<!-- TODO(screenshot): Import dialog showing recognised provider data and its teams -->

| Source                                    | Files                                                                               | Frames per second |
| ----------------------------------------- | ----------------------------------------------------------------------------------- | ----------------- |
| [CSV](/DataballPro/reference/csv-format/) | One `.csv`                                                                          | Any               |
| Opta F24/F7 + TRACAB                      | F24 events, F7 players and TRACAB metadata, all `.xml`, and TRACAB tracking, `.dat` | 25                |
| Opta Match XML + TGV                      | The match, `.xml`, and TGV tracking, `.txt`                                         | 10 or 25          |
| FIFA EFI                                  | The events file, the metadata file and the `.zip` with the tracking                 | 50                |

1. In the empty Pitch panel, click **Import Tracking Data** and select all files of the match
   together. You can also drop the files or their folder on the panel. Do not rename the files.
2. Check the teams. For a CSV, click the names to type them.
3. If the dialog asks you to **Confirm player matches**, choose who each player is, or
   **Leave unmatched**.
4. Click **Import Data**. Afterwards, **Import Data Quality** lists gaps and other problems in
   the data.
5. [Synchronize](#synchronize-with-the-video) the data with the video.

To replace the data, drop the new files on the panel and click **Replace Tracking**.
Annotations and drawings do not change.

## Synchronize with the video

Point at the Pitch panel to see the Sync controls at the bottom.

![The Sync controls with the data time, the offset and the drift](../../../assets/sync_controls.png)

1. Pause the video at the moment where the data begins, for example the kick-off, and click
   the crosshair, **Align data start with the current video time**.
2. Compare the pitch with the video. If the players are early or late, change the **Offset**,
   in seconds.
3. Compare again near the end of the match. If the two have drifted apart, change the
   **Drift**, then check the beginning once more.
4. Click **Save synchronization**.

## FIFA timelines

FIFA's files can also hold the timelines in which FIFA coded the match. The app can import one
as annotations of the coder `FIFA`. Synchronize first, because their times depend on it:

1. Import the tracking data, with **Do not import** under **FIFA timeline → annotations**.
2. [Synchronize](#synchronize-with-the-video) it with the video and save.
3. Drop the same files on the panel again. Choose the timeline, the **Rows** and the
   **Teams**, and check which team is home.

If you change the synchronization later, import the files again. Otherwise the annotations stay
at their old times.

| Row         | Becomes                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------- |
| **Phases**  | In Possession or Out of Possession, with the phase as subcategory, such as BUILD UP            |
| **Events**  | The type of the event, such as THROW IN                                                        |
| **Players** | The team, with number and name, such as `10 Ana Lopez`. Each action is a point on the timeline |

FIFA's labels become [qualifiers](/DataballPro/annotation/code-window/#qualifiers). To correct
or complete the annotations, use the
[FIFA templates](/DataballPro/annotation/code-window/#fifa-templates).

A new import replaces only the earlier FIFA annotations. `Cmd/Ctrl + Z` undoes it. The import
stops if fewer than 90 % of the player labels match an event in the data. The files are then
probably not from the same match.

### FIFA events and event data

FIFA's files describe the match twice. The app does not match the two, so count them
separately: the same pass can be in both.

|                           | FIFA events                                                                                           | Event data                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Content                   | Phases, events and player rows, with labels                                                           | One record per action, such as a pass, with player, position and outcome       |
| Where you see it          | Timeline, Matrix, and **FIFA phases**, **FIFA events** and **FIFA players** in Descriptive Statistics | Event Explorer, and **Event Data** in Descriptive Statistics and in the export |
| Can you edit it?          | Yes                                                                                                   | No                                                                             |
| After you change the sync | Stays where it is                                                                                     | Moves along                                                                    |
