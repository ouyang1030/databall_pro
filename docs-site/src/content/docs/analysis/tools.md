---
title: 'Analysis Tools'
description: 'Reliability analysis, descriptive statistics, event explorer, physical metrics and heatmaps.'
---

Descriptive Statistics, Event Explorer, Physical Metrics, Player Heatmap and Reliability Analysis are under **Settings & Tools** in the title bar.

<!-- TODO(screenshot): Reliability analysis result with the confusion matrix -->

## Reliability Analysis

Evaluates inter-rater agreement between coders who annotated the same video.
Export each rater's work via **Data Export (annotations)** and load the CSVs
here.

**Two raters — Cohen's κ**

1. Drop each rater's CSV onto the **Rater A** / **Rater B** card. A loaded card
   shows a spreadsheet icon and the file name; hover it and click the **✕** in
   the corner to clear a mistakenly-chosen file.
2. Pick the **target column** used for agreement (label, category, or
   subcategory).
3. **Analyze agreement** reports Cohen's κ with a bootstrap 95 % confidence
   interval, the observed agreement, a confusion matrix, and an interpretation
   band (from _poor_ to _almost perfect_). Frames that neither rater annotated
   in the target column count as agreement on the background, but are left out
   while the ball is dead. A frame only one rater annotated counts as a
   disagreement, even while the ball is dead.
4. For present-vs-none event coding it also shows the **event-detection**
   indices — PABAK, Prevalence, and Bias — which diagnose the "kappa paradox"
   (a high Prevalence means the background class dominates; a high Bias means
   one rater over-marks). They use the same frames as κ. It also shows the
   **temporal overlap (IoU)** between the two raters' marked spans.

Dead ball, including half-time and the time before and after the match, is
recognised from the `ball_status` column of the exported CSVs. The column is
there when the project's tracking data has a ball status, and it relies on the
project's video sync. Files exported by older versions may not have it, so
export them again. The result shows how many frames were left out. It warns you
if no file has the column, or if the files disagree; in that case, check that
every project uses the same tracking data and sync.

**Three or more raters — Fleiss' κ**

Expand **Multiple raters — Fleiss' κ** and use **Choose CSV files** to add each
rater's per-frame annotation CSV for the same video. Selected files appear as
stacked document tiles inside the box (overlapping when there are several), with
the count beside them; the **✕** on the right clears the whole selection. You
can add files one batch at a time — they accumulate and de-duplicate by name.
Once at least three files are loaded, **Compute** reports the chance-corrected
Fleiss' κ across all raters, leaving out dead-ball frames that nobody annotated.
Use the copy button on the result to place the
figures on the clipboard.

## Descriptive Statistics

Summarises the timeline's annotations or the provider's event data. Choose a
**Data source**: **My annotations**, **FIFA phases**, **FIFA events** or **FIFA
players** under **Timeline annotations**, or **Event data** under **Provider
data**. See
[FIFA events and event data](/DataballPro/tracking/importing/#fifa-events-and-event-data).

The charts count the annotations that pass the timeline's filter; **Change
filter** opens it, and every change applies to the timeline too. The list offers
only the annotation sources chosen there. Event data uses the filter's team and
time period only; the other conditions get a dashed outline, which means that they
do not affect this result. See
[Find and filter](/DataballPro/annotation/timeline/#find-and-filter).

- **Distribution** (a sunburst) shows how much each group takes, for example Category → Subcategory → Label. The list beside it is ranked. Click a group to go into it; the path above gives the count of every level, and the last one is what the shares are of. Click the path or the centre to go back.
- **Transitions** (a Sankey diagram) shows what follows what. The list is grouped by origin, and the shares of each origin add up to 100%. It is always complete, while the chart draws the most common ones. The gap button holds their number, the longest gap, and whether repeated states are merged.
- Once you reach single clips, they play below the list while the chart stays.

![A sunburst chart of match annotations, with categories inside and labels outside](../../../assets/sunburst.png)

![A Sankey diagram of the transitions between the four match phases](../../../assets/transition_sankey.png)

## Event Explorer

Shows where passes, shots, dribbles and tackles happen, and lets you ask which passes reach their target. It uses the events of your tracking data.

The first view draws the four types in their own colours. The counts above are also switches: click one to hide or show its type. The list on the right holds every event, also those without a position, whose number is below the pitch.

Click a point on the pitch or a row of the list to watch that event with up to 3 seconds before and after. This works for all four types.

![Event Distribution with passes, shots, dribbles and tackles on the pitch, and their counts above](../../../assets/event_distribution.png)

**Change filter** chooses the team, the time, annotations or qualifiers. This is the project's one filter, so the timeline changes with it.

### Whose annotations count

Tick **Matching annotations only** to keep the events that happen during those annotations. It is there once the filter names an annotation or a qualifier. Until you tick it, those conditions have a dashed outline and do not affect the result. Then choose whose annotations count:

- **Own team**: the annotations of the team that plays the ball, and those without a team.
- **Opponent**: only the other team's annotations. For example, choose the home team and the opponent's block to see how the home team passes against it.
- **Either team**: all of them.

The number after each choice says how many annotations it takes. With an opponent's annotation in the filter, the timeline can say that nothing matches, because it shows only the chosen team's.

### Passes

Switch to **Passes** to see where passes start, where they end, or their routes. Both teams attack to the right.

1. The **From** and **To** buttons state their current condition. Open them to choose a third, a channel or a penalty area, to type coordinates, or to draw an area on the pitch. **Outside** reverses the choice. The buttons below hold common questions, such as passes into the attacking third; they set From and To, and a second click takes them back.
2. The table counts completed, failed and unknown passes. **Completion** is the completed share of the passes with a known outcome. Offside passes count as failed here; Descriptive Statistics and the exports keep the provider's own value. With fewer than 10 known outcomes the completion is dimmed. **Time covered** is the playing time of the chosen range without half-time, and **Passes per minute** divides all passes by it, those of both teams while no team is chosen. Both are missing when the data does not say when the halves begin and end.
3. Click a number to show only those passes on the map, in the list and in the review. The counts stay the same.
4. Click a pass in the list or on the map to watch it with up to 3 seconds before and after. **Gain towards goal** is how many metres it brought the ball closer to the opponent's goal line; a minus is a pass back.

### Compare

Click **Compare** to keep the current conditions as row A. The filter opens, and what you change there is B. The passer and the areas apply to both, and the last column shows B − A. **Replace with B** moves the present conditions to A. The × of row A ends the comparison and keeps the conditions of B.

### What your data can answer

| Data               | Outcomes                                   | Ends                            |
| ------------------ | ------------------------------------------ | ------------------------------- |
| Opta F24, FIFA     | completed, failed, unknown                 | yes, where recorded             |
| Match XML with TGV | received or blocked only, so no completion | received passes only            |
| CSV                | none                                       | none; only start areas you draw |

A CSV names no team for a pass. The team comes from **possession** for passes and dribbles and from the **attacking direction** for shots.

## Physical Metrics

Calculates player physical performance metrics (distance covered, speed, etc.) based on tracking data. **Players** gives each player's total distance, the distance in five speed zones, and the top and average speed in km/h. The top speed is the highest one held for half a second, so that a position corrected from one frame to the next does not count as a sprint. It starts with the longest total distance; click a header to sort by it. **Speed zones** compares the zones in a chart, and **Distance difference** shows which team ran more and by how much, over the match and in every 5 minutes. It needs both teams and the full match.
Only match time counts: half-time and the time before and after the match are left out where the provider data marks them. No distance is filled in where the data has a gap.

### One player by match context

Click a player's name in the table. You can switch to another player beside the title, and **‹ Physical Metrics** leads back to the table as it was.

1. The range starts as the whole match. Click **Change filter** to choose the team, the time, annotations or qualifiers. This is the project's one filter, so the timeline changes with it.
2. Tick **Matching annotations only** to count only the time of those annotations, with a row for each category or subcategory. It is there once the filter names an annotation or a qualifier. An annotation with a team counts for that team's players only.
3. **Valid time** is how long the player was actually tracked. Distances switch between metres per valid minute (m/min) and total metres. For example, 120 m of HSR and sprinting in 8 minutes is 15 m/min, and 60 m in 2 minutes is 30 m/min.
4. Rows can overlap in time. The total counts shared time once, so the rows do not add up to it.
5. To compare with another time or another player, see [Compare periods or players](#compare-periods-or-players).

Click a row's name to see the clips it is made of, or a count to review each effort. A preview adds up to 3 seconds before and after the peak.

### Compare periods or players

Once a player is open, **Compare periods** and **Compare players** are at the top right, in the Player Heatmap too. The result is there as soon as you choose; Esc cancels.

- **Compare periods** sets two times, or two kinds of annotation, of the same player side by side. **First half vs second half** also sets the timeline to the second half. **Another time or annotation…** keeps the current conditions and opens **Change filter** for the other side, which the timeline follows. For annotations, tick **Matching annotations only** to count only their time.
- **Compare players** lists the players of the match; search by name or number. Both players share one filter, and choosing one never changes the timeline. While the filter names one team, click **Show both teams** at the end of the list to reach an opponent; the timeline then shows both teams too.

Each row of the result is one measure. The last column is the second side minus the first, and its heading says so, for example Wu Chen − Lin Yuan. **Per valid minute** compares intensity, **Total** compares volume. For example, Lin Yuan covers 4,600 m in 40 minutes and Wu Chen 3,600 m in 30: Wu Chen runs 1,000 m less in all, but 5 m more per valid minute.

- Click the name of the second side to change the player or the time. **Use as baseline…** turns the second side into the first and lets you choose another.
- Click a valid time or a count to watch the clips of that side. The rows by annotation are below the table, one list for each side.
- Where one side cannot be measured, a dash and the reason stand in its place, and there is no difference.
- Two players of different teams compared by annotations each use those of their own team and those without a team. A note tells you when the times differ.
- **End comparison** returns to the first player and keeps the filter as it is. Closing the window or changing the tracking data ends the comparison too.

### Accelerations, decelerations and changes of direction

These three counts are **experimental** and have not been checked against an independent measurement. Confirm them on video, and do not use them to compare providers or devices.

- **ACC / DEC**: the running speed changes by more than +3 or less than −3 m/s² for at least 0.5 s. A steady curve does not count.
- **COD candidates**: the running direction turns by more than 45° over about 2 seconds, with entry speed ≥3 m/s and exit speed ≥2 m/s. Version 1.1 refines the angle and time using one second of tracking on each side. Recalculated counts may increase. Curved runs can be included, and a stop followed by a turn can be missed.

Hover over **Experimental** for the method and the cadence, and over a count for the time that could be searched. A dash means no search was possible, and the reason follows it: no valid tracking, a cadence that is too low (at least 10 Hz is needed), or too short a time. A 0 means the search found none.

CSV files carry no unit, so each time you open this view you first confirm that positions are in metres.

## Player Heatmap

The players are listed by team on the left. Click one to see their heatmap, or use the up and down arrows. Both teams attack to the right. **Smoothing** sets how fine the map is, and **Copy** and **Save** export the picture.

**Areas** measures how long a player stays in an area. It opens on the channel where the player spends most time. Click channels beside or on the pitch, and drag to add areas of your own; without any, it is the whole pitch. The large share is of the player's valid time in all of them together, and time in two overlapping areas counts once. Below it is the share of each. Click the large share to watch each stay; × takes an area away. Type coordinates and video frames under **Exact range**.

**Compare periods** and **Compare players** work in **Heatmap** and in **Areas**; see [Compare periods or players](#compare-periods-or-players). Here they compare the share of time in an area. Both maps have the same areas, smoothing and colours. See them side by side or as their difference, whose legend says which colour means more of whom. In **Areas** you can also compare two ranges of video frames. If the data does not give a player's attacking direction, the map cannot be aligned with another player's: you see both maps, without shares or a difference.

![A player heatmap, with the Bandwidth slider at the top right](../../../assets/player_heatmap.png)
