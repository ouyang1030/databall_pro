---
title: 'Analysis Tools'
description: 'Reliability analysis, descriptive statistics, event explorer, physical metrics and heatmaps.'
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

## Event Explorer

Shows where passes, shots, dribbles and tackles happen, and lets you ask which passes reach their target. It uses the events of your tracking data.

The first view draws the four types in their own colours with their counts. Hover over a point for its team, player and match time, and click a type in the legend to hide it. Events without a position are counted below the numbers.

![Event Distribution with passes, shots, dribbles and tackles on the pitch, and their counts above](../../../assets/event_distribution.png)

**Change filter** chooses the team, the time, annotations or qualifiers. This is the project's one filter, so the timeline changes with it.

### Whose annotations count

Tick **Matching annotations only** to keep the events that happen during those annotations. It stays disabled until the filter names an annotation or a qualifier. Then choose whose annotations count:

- **Own team**: the annotations of the team that plays the ball, and those without a team.
- **Opponent**: only the other team's annotations. For example, choose the home team and the opponent's block to see how the home team passes against it.
- **Either team**: all of them.

The number after each choice says how many annotations it takes. With an opponent's annotation in the filter, the timeline can say that nothing matches, because it shows only the chosen team's.

### Analyse passes

Click **Analyse passes** to see where passes start, where they end, or their routes. Both teams attack to the right.

1. **From** and **To** take a third, a channel, a penalty area, or an area you draw on the pitch. **Outside** reverses the choice. The buttons below hold common questions, such as passes into the attacking third.
2. The table counts completed, failed and unknown passes. **Completion** is the completed share of the passes with a known outcome. Offside passes count as failed here; Descriptive Statistics and the exports keep the provider's own value.
3. Click a number to show only those passes on the map, in the list and in the review. The counts stay the same.
4. Click a pass in the list or on the map to watch it with up to 3 seconds before and after.

To compare, click **Pin current scope as A** and change the filter. A keeps its conditions and B follows the filter. The passer and the areas apply to both, and the last column shows B − A.

### What your data can answer

| Data               | Outcomes                                   | Ends                            |
| ------------------ | ------------------------------------------ | ------------------------------- |
| Opta F24, FIFA     | completed, failed, unknown                 | yes, where recorded             |
| Match XML with TGV | received or blocked only, so no completion | received passes only            |
| CSV                | none                                       | none; only start areas you draw |

A CSV names no team for a pass. The team comes from **possession** for passes and dribbles and from the **attacking direction** for shots.

## Physical Metrics

Calculates player physical performance metrics (distance covered, speed, etc.) based on tracking data.

## Player Heatmap

Generates activity zone heatmaps for players based on tracking data.

![A player heatmap, with the Bandwidth slider at the top right](../../../assets/player_heatmap.png)
