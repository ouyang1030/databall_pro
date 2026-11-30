---
title: 'The Effect Library'
description: 'Every telestration effect, grouped by category, plus the on-screen timer.'
---

<!-- TODO(screenshot): Video frame with an arrow, a halo and a zone drawn on it -->

Draw broadcast-style analysis effects directly over a clip. Effects are saved
per clip, follow players when tracking is available, and are burned into the
video on export so the output matches what you see in the preview.

## The effect library

The right-hand panel groups effects into three sections. Pick a tile, then click or
drag on the video to place the effect; use **Select** to move or edit it, and
each effect's floating toolbar / properties panel exposes its settings.

![The effect library with its Basic, Common and Tactics sections](../../../assets/effect_library.png)

- **Basic**
  - **Arrow** — a solid or dashed line with a single arrowhead (or none) and
    thin / medium / thick width; drag its bend handle to curve it. An optional
    travelling **Shine** highlight rides along the path. Enable **Show
    distance** in the property popover to add the calibrated endpoint distance
    in a black pill above the path midpoint; a diagonal white shine sweeps
    across the pill during preview, freezes and export.
  - **Dribble** — a separate tile that draws a dribble-style arrow path.
  - **Lob arrow (3D arc)** — an arc that rises over the pitch for aerial passes
    and crosses (always single-headed), with an adjustable shaft width in metres
    (uses calibration).
  - **Free form** — hold and drag to draw a freehand stroke; its popover sets the
    colour and stroke width used by new strokes.
- **Common**
  - **Halo** / **Spotlight** — a highlight ring (Halo) or ring-plus-beam
    (Spotlight) on a player; it can sit statically or follow a clicked player.
  - **Linked rings** — connected player rings for marking a group or line.
    Enable **Show distance** to label every visible consecutive connector; if
    the rings follow players, the calibrated values update continuously.
  - **Magnifier** — a zoom lens with adjustable zoom factor and radius.
- **Tactics** (shown in the following order)
  - **Zone** — a filled polygon with independent fill, border and clockwise
    Shine colours and a fixed 40% fill opacity. Enable **Show distance** to
    measure every closed perimeter edge, including the last point back to the
    first. Each distance pill appears outside its matching edge, so the bottom
    edge's pill is below that edge. Nearby pills make only a small adjustment
    along or outside their own edge; they do not jump across the picture.
    Clicking inside a detected player snaps that vertex to the detection-box
    bottom centre and shows a ground Halo. Activate follow to bind every such
    vertex independently; the closed area then moves and changes shape with the
    players. Every border edge carries its own simultaneous clockwise Shine.
    Enable **Show area** to add a concise interior value such as `123 m²`; it
    updates continuously as tracked players reshape the Zone. Distance and area
    pills are slightly smaller while their effect follows players.
  - **Formation area** — an area highlighting a block of the formation. Its
    fill also uses the fixed 40% opacity. Its optional distance display labels
    the N−1 visible connector edges, not the invisible closing edge of the
    filled polygon.
  - **Man-marking** — links a marker to the player being marked. Enable **Show
    distance** before creating it to add a calibrated defender-to-attacker
    measurement. A new pair starts as a static snapshot with the same four
    confirm, follow, duration and delete actions as other freeze effects.
    Activate follow to track both players dynamically.
  - **Move player** — drag a detected player to a proposed position (see below).
  - **Vision cone** — a player's field-of-view cone with fine boundary lines.
    On confirmation it fans out from its apex over about 450 ms, then its
    scanning shine continues. Select it afterwards to drag any of its three
    compact circular vertex handles.
  - **Terrain line** — a thin line drawn along the pitch surface; its property
    popover sets the colour. On confirmation the line grows from the first
    endpoint to the second, followed by the shaded veil expanding away from it.
  - **Text** — a text label; its property popover sets an independent colour and
    16 / 24 / 32 px Small / Medium / Large size. Type the label and press Enter
    to save.
  - **Timer** — a stopwatch placed on the video with the same
    16 / 24 / 32 px size choices (see below).

Zone, Formation area, Vision cone and Terrain line are projected onto the pitch
and therefore require clip calibration.

Arrow, Lob arrow, Vision cone and Terrain line adjustment handles use the same
compact circular style. Their visible dots stay small while retaining a larger
invisible grab area.

Confirming an effect with the check button returns the canvas to Select mode
and closes its floating operation row. After the first Zone, Linked Rings,
Formation Area or Man Marking selection, the same hint appears above the video:
Enter closes and Esc cancels. The Objects timeline keeps a slight 6 px leading
gutter so drawings authored at 0:00 remain aligned and visible. The enlarged
dot-arrow buttons beside Zoom jump directly to the previous or next blue
drawing marker without changing zoom; an unavailable direction is disabled,
and an off-screen target is scrolled into view automatically. The timeline
header contains only the implemented **Objects** and **AI Tracking** modes;
unimplemented Masking, Keying and Appearance placeholders are not shown.
Header **Clear**
deletes every effect in the current cut, as stated by its confirmation message.

The Vision cone and Terrain line generation reveals are editor feedback only:
they replay when the effect becomes visible in preview, but are not stored as
extra timeline animation. Burn-in export currently draws their complete static
geometry from its first visible frame.

## The Timer

In **Tactics**, choose **Timer** and click the video to place a stopwatch. Select
it and use its tracking button to start or pause recording; pressing it again
resumes from the previous value. The Timer popover sets the label colour and
size. Its `00:00` label shows elapsed seconds and hundredths without a minute
field. The timer measures source-video time, so time spent on freeze-frame
drawings is not included.
