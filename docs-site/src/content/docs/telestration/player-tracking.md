---
title: 'Player Tracking'
description: 'Calibrate the pitch, let drawings follow players, and show player tags.'
---

<!-- TODO(screenshot): Effect bound to a player, shown across two frames of movement -->

A drawing can follow a player through the clip. For this, calibrate the pitch first. The app
then finds the players.

## Calibrate the pitch

In the panel on the right, under **Calibration**:

- If the camera moves, click **Auto map**. It finds the pitch in every frame.
- If the camera stands still, click **Manual map**. Choose a point on the diagram and click
  the same place in the picture. Do this for at least four points, then save.

Turn on **Show field overlay** to check that the lines fit the pitch. To correct a frame, pause
on it and drag the points, or choose new ones under **Pitch points**. **Camera keyframes** lists
your corrections and the frames you should check.

Calibrations and tracked players from before version 0.9 no longer load. Calibrate those clips
again; your drawings are still there.

## Track the players

Tracking starts by itself when the calibration is at least 90 % certain. Below that, improve
the calibration, or open **AI Tracking** and click **Start player detection anyway**. The
result may then be less accurate.

If you run **Auto map** again, the players are tracked again too, and drawings no longer follow
them. Click **Track player** again for each drawing.

## Let a drawing follow a player

Select the drawing and click **Track player** above it. From this frame on, it follows the
player under it. If there is none, click the player. Click the button again to stop.

This works for **Halo**, **Spotlight**, **Magnifier**, **Text**, **Zone**, **Linked rings**,
**Formation area** and **Man-marking**. If an effect has several points, each follows its own
player. **Trail** adds the last three seconds of the player's path to a halo or a spotlight.

While the video is paused, white dots mark the feet of the followed players. They are not
exported. When the app loses a player for more than half a second, the drawing fades out until
it finds the player again.

## Player tags

A **Player tag** shows a player's number, last name and speed, and follows them. Choose it and
click a player.

The app looks up the player in the tracking data of the match. This needs:

- [tracking data](/DataballPro/tracking/importing/) in your project,
  [in sync](/DataballPro/tracking/importing/#synchronize-with-the-video) with the video
- a calibrated clip that you made with **Generate Clip** and did not rename

If the data has no names, the tag shows the number and the speed. After you change the
synchronization, open the Telestration window again.
