---
title: 'The Pitch Panel'
description: 'The players and the ball on a 2D pitch, in time with the video.'
---

<!-- TODO(screenshot): Formation and marking overlays enabled -->

The Pitch panel shows where the players and the ball are at the current moment of the video. It
needs [tracking data](/DataballPro/tracking/importing/). The players that
[Telestration](/DataballPro/telestration/player-tracking/) finds in a clip do not appear here.

The home team is red and the away team blue, with lighter goalkeepers. The ball is yellow.

The teams are on the same side as in the video, and change ends at half-time. If the camera was on
the other side of the pitch and everything is the wrong way round, click **Flip Pitch (180°)**. Data
from a CSV file is shown the way the file has it.

![The Pitch panel in the Grass appearance](../../../assets/pitch_panel.png)

Point at the panel to see its buttons: the overlays on the left, the look of the pitch and
**Flip Pitch (180°)** on the right, and the
[Sync controls](/DataballPro/tracking/importing/#synchronize-with-the-video) at the bottom.

## Overlays

| Button                   | What it shows                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| **Show Player Trails**   | Where a moving player was in the last half second, and an arrow that grows with their speed |
| **Show Voronoi Diagram** | The part of the pitch to which each player is closest                                       |
| **Show Convex Hull**     | The area each team takes up without its goalkeeper, with its size, length and width         |
| **Detect Formation**     | [Each team's formation](#formation)                                                         |
| **Show Marking Network** | [Who marks whom](#marking)                                                                  |
| **Show Team Center**     | Each team's average position along the pitch, below it, and dashed lines between the thirds |

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/voronoi.webp" src="/DataballPro/videos/voronoi.mp4"
  aria-label="The Voronoi diagram while the players move"></video>

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/convex-hull.webp" src="/DataballPro/videos/convex-hull.mp4"
  aria-label="The convex hulls of both teams while the players move"></video>

### Formation

Lines join the players of each row. Above the pitch you see the formation, such as 4-3-3,
whether the team has the ball, and how certain the app is.

The settings open when you turn the overlay on. Later, hold the mouse over the button.

| Setting                     | Meaning                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Possession Phase**        | **Auto** follows the match. **IP** shows both teams in possession, **OOP** shows them out of possession, and **All** ignores possession |
| **Analysis Window**         | How many seconds around the current moment count                                                                                        |
| **Show average role slots** | The average position of each role                                                                                                       |

The formation is an estimate, so check it against the video. It is least certain at set pieces
and when a team stands close together.

### Marking

| Sign                        | The defender        |
| --------------------------- | ------------------- |
| A solid line to an opponent | Marks this opponent |
| A dashed ring               | Covers a space      |
| None                        | Is free             |

This is an estimate too, from the positions of the players without the goalkeepers.

Formation and marking disappear while the ball is out of play. If the data does not say who has
the ball, the players nearest to it decide.

## Copy and export

Right-click the pitch:

- **Copy Pitch image** copies it as a picture.
- **Quick Export Animation** saves the seconds before and after the current moment as an MP4,
  with the overlays you turned on.
- **Animation Export Settings...** sets the seconds, up to 15 on each side, and the frames per
  second.
