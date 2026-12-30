---
title: 'Freeze-Frame Drawing'
description: 'Stop the video on a frame and draw on it.'
---

<!-- TODO(screenshot): The frozen frame with drawings on it -->

1. Pause the clip on the frame you want to explain.
2. [Draw](/DataballPro/telestration/effects/) on it. The first drawing makes a freeze of
   3 seconds. Further drawings on this frame join it.
3. Play the clip. It stops on the frame, shows the drawings, and then goes on. Press `Space`
   during the freeze to stay there.

To remove the freeze, delete its drawings. Blue dots on the timeline mark drawings. Click one
to go to its frame.

A drawing that [follows a player](/DataballPro/telestration/player-tracking/#let-a-drawing-follow-a-player)
leaves the freeze and moves with the video. A **Timer** and a **Player tag** never belong to a
freeze, and the timer does not count it.

The exported video is longer than the clip by its freezes. They have no sound.

## Choose when a drawing shows

Select a drawing and click the clock, **Display time**:

| Setting                 | Effect                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------- |
| **This freeze only**    | The drawing disappears at the end of the freeze                                        |
| **Freeze + afterwards** | It stays for the seconds in **After the freeze (s)** while the video goes on           |
| **Whole clip**          | It leaves the freeze and shows in the whole clip, or from **Start (s)** to **End (s)** |
| **Freeze duration (s)** | The length of the freeze, for all its drawings                                         |
| **Current time**        | Fills in the time of the frame on screen                                               |

## Show drawings one after another

The drawings of a freeze appear in the order you drew them, 0.3 seconds apart. To change
this, select a drawing and click the sparkles, **Entrance**:

| Setting                   | Effect                                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Style**                 | **Generate** draws it step by step, such as an arrow from tail to tip. **Fade** fades it in. **None** shows it at once |
| **Entrance duration (s)** | How long that takes                                                                                                    |
| **Delay (s)**             | How long the drawing waits after the freeze begins                                                                     |
| **Replay entrance**       | Shows it again while the video is paused                                                                               |

If the entrance does not fit into the freeze, it runs faster.

## Move a player

**Move player** shows where a player should have been. Drag a player to the better position. A
copy of the player appears there, with a red arrow from the old position.
