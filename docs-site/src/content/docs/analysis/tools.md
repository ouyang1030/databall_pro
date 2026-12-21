---
title: 'Analysis Tools'
description: 'Reliability analysis, descriptive statistics, event distribution, physical metrics and heatmaps.'
---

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

Summarises the timeline's annotations or the bundle's event data. Choose a
**Data source**: **My annotations**, **FIFA phases**, **FIFA events** or **FIFA
players** under **Timeline annotations**, or **Event data** under **Bundle
data**. See
[FIFA events and event data](/DataballPro/tracking/importing/#fifa-events-and-event-data).

- **Sunburst Chart**: Visualizes the hierarchical distribution of your annotations (e.g., Category → Subcategory → Label) with interactive tooltips and proportion breakdowns.
- **Sankey Diagram**: Traces chronological state transitions and event flows throughout the match to identify tactical patterns and sequential dependencies.
- Both visualizations support interactive nodes/links and can be exported as high-resolution PNG or SVG files.

![A sunburst chart of match annotations, with categories inside and labels outside](../../../assets/sunburst.png)

![A Sankey diagram of the transitions between the four match phases](../../../assets/transition_sankey.png)

## Event Distribution

Visualizes the spatial distribution of primary tracking events (`pass`, `shot`, `dribble`, `tackle`) from `databallpy_event` fields:

- **Schematic Pitch Mapping**: Draws a horizontal schematic pitch showing scatter points of events, colored by event type.
- **Frequencies**: Displays the frequency count of each of the four primary event types.
- **Interactive Tooltip**: Hovering over event points shows the event type, team, player, and time (`MM:SS`).
- **Interactive Legend**: Clicking on an event type in the legend toggles its visibility on the pitch map, dimming disabled labels.
- **Filters**: Filter events by Team, Category, Subcategory, and Label to narrow down the analysis.
- **Team attribution**: When the data names the player involved, the event is placed at and credited to that player. Otherwise it is placed at the ball and attributed to the most likely team — by **possession** for passes and dribbles, and by **attacking direction (pitch side)** for shots — then to the closest player on that team. This avoids mis-crediting an event to the nearer opponent during contested moments.

![Event Distribution with passes, shots, dribbles and tackles on the pitch, and their counts above](../../../assets/event_distribution.png)

## Physical Metrics

Calculates player physical performance metrics (distance covered, speed, etc.) based on tracking data.

## Player Heatmap

Generates activity zone heatmaps for players based on tracking data.

![A player heatmap, with the Bandwidth slider at the top right](../../../assets/player_heatmap.png)
