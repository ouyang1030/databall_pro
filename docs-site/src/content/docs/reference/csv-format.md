---
title: 'CSV Format'
description: 'The columns of a CSV file with tracking data.'
---

One row per frame, with commas between the values. The import finds the columns by name, in
any order. See [Importing Tracking Data](/DataballPro/tracking/importing/) for the steps.

```csv
frame,datetime,ball_x,ball_y,ball_z,home_1_x,home_1_y,home_2_x,home_2_y,away_1_x,away_1_y
0,2023-11-11 19:00:09.040000+01:00,0.11,0.16,0.0,-46.01,1.15,-30.5,12.3,13.65,4.11
1,2023-11-11 19:00:09.080000+01:00,0.15,0.18,0.1,-45.98,1.20,-30.4,12.4,13.70,4.15
```

## Columns

| Column                               | Content                                                |
| ------------------------------------ | ------------------------------------------------------ |
| `frame` or `frame_id`                | Frame number, a whole number. Required                 |
| A [time column](#time)               | When the frame was recorded                            |
| `ball_x`, `ball_y`, `ball_z`         | Position of the ball                                   |
| `home_7_x`, `home_7_y`, `away_16_x`… | Position of each player: team, shirt number and axis   |
| `period_id`                          | Number of the period                                   |
| `ball_status`                        | `alive` or `dead`                                      |
| `team_possession`                    | The team on the ball: `home` or `away`                 |
| `databallpy_event`                   | Events at this frame, such as `pass`, separated by `;` |

Positions are in metres from the centre of the pitch: `x` from −52.5 to 52.5, `y` from −34
to 34. The app ignores other columns, except the event
columns of its own exports.

## Time

The file needs one of these columns. If it has several, the first in this table counts.

| Column                           | Content                                                   |
| -------------------------------- | --------------------------------------------------------- |
| `datetime`                       | Date and time, such as `2023-11-11 19:00:09.040000+01:00` |
| `timestamp_ms`, `period_time_ms` | Milliseconds                                              |
| `timestamp`, `time`              | Seconds, or date and time                                 |
| `gametime_td`                    | Match time, such as `0 days 00:00:00.040000`              |

A file without one can still be imported if its name says how many frames a second has:
`10fps`, `10hz`, `25fps` or `25hz`.

## Gaps and errors

- An empty position or `NaN` means that the player or the ball is missing in this frame.
- Of several rows with the same frame number, the first counts.
- The import stops if a time cannot be read, if a position is not a number, or if frame
  numbers or times run backwards.
