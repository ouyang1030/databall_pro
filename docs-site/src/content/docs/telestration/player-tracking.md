---
title: 'Player Tracking'
description: 'Bind an effect to an AI-tracked player so it follows them through the clip.'
---

<!-- TODO(screenshot): Effect bound to a player, shown across two frames of movement -->

## Player tracking (follow)

When a selected effect is bound to one or more players while the video is
paused, a small editor-only white dot appears at each tracked player's feet. It
follows the same interpolated track and brief-loss fade as the effect and is
not included in burn-in export. Successful tracking starts playback
automatically, and the dots disappear immediately once playback begins.

Effects that support following expose a **tracking button** in their floating
toolbar. If the clip has not been tracked yet, pressing it starts AI tracking
and shows frame progress over the video. When it finishes, click the player to
bind the effect; it then interpolates between tracking frames and holds brief
detection gaps for up to 500 ms instead of flickering. Pressing the tracking
button again removes the binding. Pitch-projected effects and every numeric
distance label require the clip to be calibrated first.
