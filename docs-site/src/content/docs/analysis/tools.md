---
title: 'Analysis Tools'
description: 'Descriptive statistics, event explorer, physical metrics, heatmaps and reliability analysis.'
---

Open the tools under **Settings & Tools** in the title bar. All except Reliability
Analysis follow
[the timeline's filter](/DataballPro/annotation/timeline/#find-and-filter):
**Change filter** opens it, and the timeline changes too. A condition with a dashed
outline does not affect the result you see.

## Descriptive Statistics

Counts annotations or the provider's events. Choose one **Data source**.

- **Distribution** shows the share of each group, such as Category → Subcategory →
  Label. Click a group to go into it, and the path above the list to go back.
- **Transitions** shows what follows what. The shares of one origin add up to 100%.
  The gap button sets the longest gap between two states, how many transitions the
  chart draws, and whether repeated states are merged.

Click down to single clips to watch them. **Play continuously** plays them one after
another; **Go to timeline** shows the moment in the main video.

![Descriptive Statistics Distribution view showing phase duration breakdown, clip list, and video preview](../../../assets/descriptive_stats.png)

![A Sankey diagram of the transitions between the four match phases](../../../assets/transition_sankey.png)

Of the filter, **Event data** uses only the team and the time. It can describe the
same play as **FIFA events**, so do not add the two up; see
[FIFA events and event data](/DataballPro/tracking/importing/#fifa-events-and-event-data).

## Event Explorer

Shows where passes, shots, dribbles and tackles happened. It needs tracking data with
events.

Click a count above the pitch to hide or show its type. Click a point, or a row of
the list, to watch the event with up to 3 seconds before and after.

![Passes, shots, dribbles and tackles on the pitch, with their counts above](../../../assets/event_distribution.png)

### Passes

1. Choose **Passes**, then their starts, ends or routes. Both teams attack to the
   right.
2. Set **From** and **To**: a third, a channel, a penalty area, coordinates, or an
   area you draw. **Outside** reverses the choice. The buttons below hold common
   questions, such as passes into the attacking third.
3. Click a number in the table to see only those passes, and a pass to watch it.

![Event Explorer Passes view showing pass routes on the pitch, completion statistics, pass list, and clip preview](../../../assets/event_passes.png)

| Measure               | Meaning                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Completion**        | Completed passes among those with a known outcome. Dimmed below 10 of them. Offside passes count as failed here, but not in the other tools or exports |
| **Time covered**      | Playing time of the chosen range, without half-time                                                                                                    |
| **Passes per minute** | All passes divided by the time covered                                                                                                                 |
| **Gain towards goal** | How many metres a pass brought the ball closer to the opponent's goal line                                                                             |

**Compare** keeps the present conditions as A. What you change next is B, and the
last column shows B − A.

### Only during annotations

Once the filter names an annotation or a qualifier, tick **Matching annotations
only** to keep the events that happened during those annotations. Then choose whose
annotations count: those of the team that plays the ball (**Own team**), the other
team's (**Opponent**), or both. For example, the home team, BLOCK and **Opponent**
show how the home team passes against the other team's block.

### What your data can answer

| Data               | Outcomes                                   | Ends                            |
| ------------------ | ------------------------------------------ | ------------------------------- |
| Opta F24, FIFA     | completed, failed, unknown                 | yes, where recorded             |
| Match XML with TGV | received or blocked only, so no completion | received passes only            |
| CSV                | none                                       | none; only start areas you draw |

A CSV names no team for an event. Passes and dribbles take it from the possession,
shots from the attacking direction.

## Physical Metrics

![Physical Metrics Players table showing total distance, speed-zone distances, and max and average speed](../../../assets/physical_metrics.png)

| View                        | Shows                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Players**                 | Distance in total and per speed zone, top and average speed. Click a header to sort                    |
| **Speed zones**             | The zones as a chart. Click a bar to see that player over the match                                    |
| **Most demanding passages** | The hardest 1, 3, 5 and 10 minutes of each player. Not for annotations, since it needs continuous time |
| **Distance difference**     | Which team ran more, over the match and every 5 minutes. Needs both teams and the full match           |

The zones are walk (0–7 km/h), jog (7–14), run (14–20), high-speed running (20–25)
and sprint (above 25). The top speed is the highest one held for half a second, so a
corrected position does not count as a sprint. Half-time and other time outside the
match do not count where the provider marks them, and gaps in the data add no
distance.

### Speed zones over the match

<!-- TODO(screenshot): Speed zones view with a player's areas over the match -->

Click a player's bar or name under **Speed zones**. Every point of the chart below is
five minutes in a row, one every 10 seconds, and the zones are stacked from slow to
fast. Point at it to read the five minutes. Click the bar again to close it.

- **Absolute distance (m)** shows when the player ran more or less: the outline is the
  distance in those five minutes.
- **Relative share (%)** shows how the running was made up. Its outline is always 100%,
  so a fall in distance only shows in metres.
- In the first and last 2.5 minutes of a half, or of a player's time on the pitch, the
  chart runs level: it shows the first or last full five minutes. A dashed line marks
  half-time. A CSV names no periods, so it has no line.
- The player has to be tracked for at least 95% of the five minutes. Otherwise the chart
  has a gap.
- Not for annotations, since it needs continuous time.

### Most demanding passages

<!-- TODO(screenshot): Most demanding passages table with a passage open -->

The most distance, and the most distance above 20 km/h, that a player covered in any
1, 3, 5 and 10 minutes in a row, in metres per minute. A passage can start at any
moment, not only at a full minute. The two often peak at different times. Click a
number to watch the passage.

- The player has to be tracked for at least 95% of the passage. A dash means there is
  no such stretch, for example for a late substitute.
- No passage runs across half-time. A CSV names no periods: if half-time was cut out
  of the file, a passage can join the two halves.
- Peaks differ from match to match, above 20 km/h most of all. Do not take one match
  as a training target, and do not compare providers.

### One player

Click a player's name. Tick **Matching annotations only** to count only the time of
the annotations in the filter, with a row for each category or subcategory. An
annotation with a team counts for that team's players only.

- **Valid time** is how long the player was tracked.
- **Per valid minute** compares intensity, **Total** compares volume: 120 m of
  sprinting is 15 m/min in 8 minutes, but 60 m in 2 minutes is 30 m/min.
- Rows can overlap in time. The total counts shared time once, so it can be less than
  their sum.
- Click a row's name to watch its clips, or a count to watch each effort.

### Accelerations, decelerations and changes of direction

They are calculated from the player's positions, brought to 10 per second. For ACC
and DEC the positions are smoothed (Gaussian, σ = 60 ms) and the speed is averaged
over 0.3 seconds. COD compares the second before a turn with the second after it,
without smoothing.

| Count   | Definition                                                                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ACC** | The speed rises by more than 3 m/s² for at least 0.5 s                                                                                                                             |
| **DEC** | The speed falls by more than 3 m/s² for at least 0.5 s                                                                                                                             |
| **COD** | The direction turns by more than 45° within about 2 seconds, entering at 3 m/s or more and leaving at 2 m/s or more. It can include curved runs and miss a stop followed by a turn |

These counts have not been checked against an independent measurement. Confirm them
on video, and do not compare providers or devices with them.

A dash means that the data does not allow the count, and the reason stands beside it:
for example, it needs at least 10 positions per second. A CSV carries no unit, so
first confirm that its positions are in metres.

## Player Heatmap

Choose a player on the left. Both teams attack to the right.

- **Heatmap** shows where the player was. **Smoothing** sets how fine the map is.
- **Areas** shows how much of the valid time the player spent in an area. Click the
  channels, or drag your own areas on the pitch; where areas overlap, time counts
  once. Click the large share to watch each stay. **Exact range** takes coordinates
  and video frames.

The two buttons above the map copy the picture or save it as a PNG file.

![A player heatmap on the pitch with the player list and smoothing slider](../../../assets/player_heatmap.png)

![Player Heatmap Areas view highlighting the right wing occupancy share and duration](../../../assets/player_areas.png)

## Compare periods or players

With a player open in Physical Metrics or Player Heatmap, choose at the top right:

- **Compare periods** shows the same player in two periods. It begins with the two
  halves.
- **Compare players** shows two players in the same period. They may be of either
  team; each counts in their own team's annotations.
- **Single** returns to one player.

Click a name or a period above the result to change it. A period is a time, such as
the first half or 15′ – 30′, an annotation such as Build-up, or both. The arrow
beside an annotation opens what is below it. The timeline's filter stays as it is.

The last column is the second side minus the first. For example, Lin Yuan covers
4,600 m in 40 minutes and Wu Chen 3,600 m in 30: Wu Chen runs 1,000 m less in total,
but 5 m more per valid minute.

In Physical Metrics the better value of each row is **bold**: the higher one, for
distances, accelerations, decelerations and changes of direction. A count is bold only
if that side also has more per minute, so a longer time on the pitch alone does not
decide it.

A dash stands where one side cannot be measured, with the reason. Two heatmaps show
no difference if the data does not give the attacking direction. Click a time or a
count to watch its clips.

## Reliability Analysis

<!-- TODO(screenshot): Reliability analysis result with the confusion matrix -->

Measures how far coders of the same video agree.

1. Let each coder export [Frame-by-frame Annotations](/DataballPro/sharing/export/)
   as CSV.
2. Choose what to compare: label, category or subcategory.
3. For two coders, add the files as **Rater A** and **Rater B** and click **Analyze
   agreement**. For three or more, open **Multiple raters — Fleiss' κ**, add all files
   and click **Compute**.

| Result                     | Meaning                                                                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Kappa**                  | Agreement beyond chance: Cohen's κ for two coders, with a 95% confidence interval, or Fleiss' κ for more                                                                         |
| **Confusion matrix**       | Which codes the two coders mix up                                                                                                                                                |
| **Event detection**        | Agreement on whether anything was annotated, whatever the code. PABAK, Prevalence and Bias explain a low κ despite high agreement: a dominant class, or one coder who marks more |
| **Temporal overlap (IoU)** | How well the two coders' spans coincide                                                                                                                                          |

A frame that nobody annotated counts as agreement, unless the ball is dead: then it
is left out. The files know this from the `ball_status` column, which the export adds
when the tracking data has a ball status. If a file lacks it, export it again. If the
files disagree on it, check that all projects use the same tracking data and sync.
