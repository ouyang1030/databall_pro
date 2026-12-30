---
title: 'Analysis Tools'
description: 'Descriptive statistics, event explorer, physical metrics, heatmaps and reliability analysis.'
---

The tools are under **Settings & Tools** in the title bar. All except Reliability Analysis use
[the timeline's filter](/DataballPro/annotation/timeline/#find-and-filter). **Change filter**
opens it and changes the timeline too. A condition with a dashed outline does not affect the result you see.

## Descriptive Statistics

Counts annotations or the provider's events. Choose a **Data source** first.

- **Distribution** shows the share of each category, subcategory and label. Click one to go
  into it, and the path above the list to go back.
- **Transitions** shows what follows what. The shares from one state add up to 100%. The gap
  button sets the longest gap between two states, how many transitions are drawn, and whether
  repeated states are merged.

Once you see single clips, **Play continuously** plays them in turn, and **Go to timeline**
shows the moment in the main video.

![Descriptive Statistics, Distribution](../../../assets/descriptive_stats.png)

![Transitions between the four match phases](../../../assets/transition_sankey.png)

**Event data** uses only the team and the time of the filter. Do not add it to **FIFA events**:
[the same action can be in both](/DataballPro/tracking/importing/#fifa-events-and-event-data).

## Event Explorer

Shows where passes, shots, dribbles and tackles happened. The tracking data must have events.

Click a count above the pitch to hide or show its type. Click a point, or a row of the list, to
watch the event with up to 3 seconds before and after.

![Passes, shots, dribbles and tackles on the pitch](../../../assets/event_distribution.png)

### Passes

1. Choose **Passes**, then their starts, ends or routes. Both teams attack to the right.
2. Set **From** and **To**: a third, a channel, a penalty area, coordinates, or an area you
   draw. **Outside** reverses the choice.
3. Click a number in the table to see only those passes, and a pass to watch it.

![The Passes view with routes, table and pass list](../../../assets/event_passes.png)

| Measure               | Meaning                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Completion**        | Completed passes out of those with a known outcome, dimmed below 10. Offside passes count as failed here, but not in the other tools or exports |
| **Time covered**      | Playing time of the chosen range, without half-time                                                                                             |
| **Passes per minute** | All passes divided by the time covered                                                                                                          |
| **Gain towards goal** | How many metres closer to the opponent's goal line a pass brought the ball                                                                      |

**Compare** keeps the present conditions as A. What you change next is B, and the last column
is B − A.

### Only during annotations

If the filter contains an annotation or a qualifier, **Matching annotations only** keeps the
events that happened during those annotations. Choose whose annotations count: those of the team
that plays the ball (**Own team**), of the other team (**Opponent**), or both. The home team
with BLOCK and **Opponent**, for example, shows how it passes against the other team's block.

### Outcomes and ends by source

| Data               | Outcomes                                   | Ends                            |
| ------------------ | ------------------------------------------ | ------------------------------- |
| Opta F24, FIFA     | completed, failed, unknown                 | yes, where recorded             |
| Match XML with TGV | received or blocked only, so no completion | received passes only            |
| CSV                | none                                       | none; only start areas you draw |

A CSV names no team for an event. For passes and dribbles it is taken from the possession, for
shots from the attacking direction.

## Physical Metrics

![Physical Metrics, Players](../../../assets/physical_metrics.png)

| View                        | Shows                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| **Players**                 | Distance in total and per speed zone, top and average speed. Click a header to sort          |
| **Speed zones**             | The zones as a chart. Click a bar to see that player over the match                          |
| **Most demanding passages** | The hardest 1, 3, 5 and 10 minutes of each player. Not for annotations                       |
| **Distance difference**     | Which team ran more, over the match and every 5 minutes. Needs both teams and the full match |

The zones are walk (0–7 km/h), jog (7–14), run (14–20), high-speed running (20–25) and sprint
(above 25). The top speed is the highest one held for half a second. Half-time and other time
outside the match do not count where the provider marks them. Gaps in the data add no distance.

With a player open, and under **Most demanding passages**, the numbers and row names you can
click play the clips behind them. This also works in the heatmap and in comparisons.

### Speed zones over the match

<!-- TODO(screenshot): Speed zones view with a player's areas over the match -->

Click a player's bar or name under **Speed zones**. Every point of the chart is five minutes in
a row, one every 10 seconds. The chart does not work for
annotations.

- The first and last 2.5 minutes of a half, or of a player's time on the pitch, are flat. They
  show the first or last full five minutes.
- A dashed line marks half-time. A CSV names no halves, so it has none.
- The chart has a gap where the player was tracked for less than 95% of the five minutes.

### Most demanding passages

<!-- TODO(screenshot): Most demanding passages table with a passage open -->

The most distance, and the most distance above 20 km/h, that a player covered in any 1, 3, 5
and 10 minutes in a row, in metres per minute.

- The player has to be tracked for at least 95% of the passage. A dash means there is no such
  passage, for example for a late substitute.
- No passage runs across half-time. If half-time was cut out of a CSV, a passage can join the
  two halves.
- Peaks vary from match to match, above 20 km/h most of all. Do not take one match as a training
  target, and do not compare providers.

### One player

Click a player's name. Tick **Matching annotations only** to count only the time of the
annotations in the filter, with a row for each category or subcategory. An annotation with a
team counts for that team's players only.

- **Valid time** is how long the player was tracked.
- **Per valid minute** compares intensity, **Total** compares volume. 120 m of sprinting in 8
  minutes is 15 m/min; 60 m in 2 minutes is 30 m/min.
- The total counts time shared by several rows once, so it can be less than their sum.

### Accelerations, decelerations and changes of direction

| Count   | Definition                                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ACC** | The speed rises by more than 3 m/s² for at least 0.5 s                                                                                                                             |
| **DEC** | The speed falls by more than 3 m/s² for at least 0.5 s                                                                                                                             |
| **COD** | The direction turns by more than 45° within about 2 seconds, entering at 3 m/s or more and leaving at 2 m/s or more. It can include curved runs and miss a stop followed by a turn |

They are calculated from the player's positions, brought to 10 per second. For ACC and DEC the
positions are smoothed (Gaussian, σ = 60 ms) and the speed is averaged over 0.3 seconds. COD
compares the second before a turn with the second after it, without smoothing.

These counts have not been checked against an independent measurement. Confirm them on video,
and do not compare providers or devices with them.

A dash means that the data does not allow the count, with the reason beside it. For a CSV, first
confirm that its positions are in metres.

## Player Heatmap

Choose a player on the left. Both teams attack to the right.

- **Heatmap** shows where the player was. **Smoothing** sets how fine the map is.
- **Areas** shows how much of the valid time the player spent in an area. Click the channels, or
  drag your own areas on the pitch. Where areas overlap, time counts once. **Exact range** takes coordinates and video frames.

![Player Heatmap, Heatmap](../../../assets/player_heatmap.png)

![Player Heatmap, Areas](../../../assets/player_areas.png)

## Compare periods or players

With a player open in Physical Metrics or Player Heatmap, choose at the top right:

- **Compare periods**: the same player in two periods, at first the two halves.
- **Compare players**: two players of either team in the same period. Each counts in their own
  team's annotations.

Click a name or a period above the result to change it. A period is a time, such as the first
half or 15′ – 30′, an annotation such as Build-up, or both. The timeline's filter stays as it is.

The last column is the second side minus the first. In Physical Metrics, the higher distance or
count of each row is **bold**. A count is bold only if that side also has more per minute.

A dash stands where one side cannot be measured, with the reason. Two heatmaps show no
difference if the data does not give the attacking direction.

## Reliability Analysis

<!-- TODO(screenshot): Reliability analysis result with the confusion matrix -->

Measures how far coders of the same video agree.

1. Let each coder export [Frame-by-frame Annotations](/DataballPro/sharing/export/) as CSV.
2. Choose what to compare: label, category or subcategory.
3. For two coders, add the files as **Rater A** and **Rater B** and click **Analyze
   agreement**. For three or more, open **Multiple raters — Fleiss' κ**, add all files and click
   **Compute**.

| Result                     | Meaning                                                                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Kappa**                  | Agreement beyond chance: Cohen's κ for two coders, with a 95% confidence interval, or Fleiss' κ for more                                                                         |
| **Confusion matrix**       | Which codes the two coders mix up                                                                                                                                                |
| **Event detection**        | Agreement on whether anything was annotated, whatever the code. PABAK, Prevalence and Bias explain a low κ despite high agreement: a dominant class, or one coder who marks more |
| **Temporal overlap (IoU)** | How well the two coders' spans coincide                                                                                                                                          |

A frame that nobody annotated counts as agreement, except while the ball is dead. This comes
from the `ball_status` column, which the export adds when the tracking data has a ball status.
If a file lacks it, export it again. If the files disagree on it, check that all projects use
the same tracking data and sync.
