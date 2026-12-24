---
title: 'The Effect Library'
description: 'Open a clip, draw on it, and export the result as a video.'
---

<!-- TODO(screenshot): Video frame with an arrow, a halo and a zone drawn on it -->

In the Telestration window you draw on clips of your project. On macOS, open it from the
**Telestration** menu, on Windows and Linux with its button in the title bar.

1. In the main window, make a clip with
   [**Generate Clip**](/DataballPro/annotation/annotating/#make-a-video-clip).
2. Select the clip on the left of the Telestration window. If the window was already open,
   click **Refresh clips** first.
3. Choose an effect on the right, then click or drag on the video.
4. Click the check mark above the drawing when it is right.

When you draw on a paused video, playback later
[stops on this frame](/DataballPro/telestration/freeze-frame/) to show the drawing. When
you draw while the video plays, the drawing stays for the whole clip.

To move, change or delete a drawing, choose **Select** at the top and click it. Above it,
**Properties** changes its colour, thickness or text, and **Display time** sets when it
appears and disappears. **Clear** deletes all drawings of the clip.

## Effects

<!-- TODO(screenshot): Effect library panel again, now with the Player tag -->

![The effect library with its Basic, Common and Tactics sections](../../../assets/effect_library.png)

| Effect                 | How to draw it                               | Result                                                                           |
| ---------------------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| **Arrow**              | Drag                                         | A line you can bend by its middle handle                                         |
| **Dribble**            | Drag                                         | A wavy line for a run with the ball                                              |
| **Lob arrow (3D arc)** | Drag                                         | An arc through the air                                                           |
| **Free form**          | Drag                                         | A freehand line                                                                  |
| **Halo**               | Click a player                               | A ring on the ground                                                             |
| **Spotlight**          | Click a player                               | A ring with a beam of light                                                      |
| **Magnifier**          | Click                                        | This spot, enlarged 1.5, 2 or 3 times                                            |
| **Linked rings**       | Click two or more players, press `Enter`     | Rings joined by lines                                                            |
| **Player tag**         | Click a player                               | [Number, name and speed](/DataballPro/telestration/player-tracking/#player-tags) |
| **Zone**               | Click three or more corners, press `Enter`   | An area, plain or striped                                                        |
| **Formation area**     | Click three or more players, press `Enter`   | The area between them                                                            |
| **Man-marking**        | Click the defender, then the attacker        | Both players and the line between them                                           |
| **Move player**        | Drag a player                                | [A better position](/DataballPro/telestration/freeze-frame/#move-a-player)       |
| **Vision cone**        | Click the player, then the two outer corners | The player's field of view                                                       |
| **Terrain line**       | Drag                                         | A line on the grass, with the pitch darker beyond it                             |
| **Text**               | Click, type, press `Enter`                   | Your text                                                                        |
| **Timer**              | Click                                        | A stopwatch. The button above it starts and pauses it                            |

The settings in the right panel, such as the colour, apply to what you draw next.

- **Show distance** labels arrows, zones and the lines between players, and **Show area**
  labels a zone. Both need a
  [calibrated clip](/DataballPro/telestration/player-tracking/#calibrate-the-pitch).
- In a calibrated clip, drawings stay on the grass when the camera moves. **Text** stays on
  the screen unless you turn on **Lock to pitch** in its **Properties**. A magnifier and a
  timer cannot be locked.
- **Player tag**, **Man-marking** and **Move player** need a clip with
  [tracked players](/DataballPro/telestration/player-tracking/#track-the-players).

## Export

Choose **Fast**, **Balanced** or **High**, then click **Export Burn-in** beside it. The video
looks like the preview, in the resolution and frame rate of the clip. **Fast** halves a frame
rate of 50 or 60.

It also shows the lines of the pitch while **Show field overlay** is on, and boxes around the
players while the **AI Tracking** tab of the timeline is open.

## Large and HDR videos

If a clip is more than 1920 pixels wide or in HDR, as many phones record it, the app prepares
a lighter copy so that it plays smoothly, and shows the progress at the top. The copy takes
over at the next pause. The export uses the original.

What you cut or export from an HDR video is a normal video, which every screen can show. The
original stays in HDR.
