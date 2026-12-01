---
title: 'The Pitch Panel'
description: 'The synchronised 2D tactical view and the advanced overlays available on it.'
---

<!-- TODO(screenshot): Formation and marking overlays enabled -->

The Pitch Panel displays real-time tracking data positions on the field, along with advanced tactical overlays:

The Pitch Panel requires imported provider tracking data, including canonical
CSV, Opta F24/F7 + TRACAB, and Opta Match XML + TGV. Video AI Tracking is
intentionally kept separate for telestration and does not populate the Pitch's
players or ball. If no provider data is loaded, use **Import Tracking Data** in
the Pitch empty state or drop a provider file onto Pitch. To correct an
incorrect import, drop the replacement data onto a populated Pitch Panel and
confirm **Replace Tracking**. Pitch remains visible behind an import-status
overlay until the replacement frames are ready.

- **Player Positions**: Color-coded by team (Home: Red, Away: Blue), updating dynamically in sync with video playback. Each player dot displays its jersey number when the imported data provides a trustworthy number. Native TRACAB and TGV imports use their roster metadata; canonical CSV imports use player labels such as `Home_7` and `Away_16`. If a number is missing, invalid, or cannot be identified safely, the dot remains unlabelled.
- **Ball Position**: A yellow circular indicator tracked across coordinates.
- **Pitch Flip**: Press the circular **Flip/Rotate** button in the top-right corner to rotate the 2D schematic pitch view by 180 degrees.
- **Pitch Appearance**: Press the **Palette** button in the top-right corner to switch directly between **Schematic** (the default white analytical view) and **Grass** (a green field with white markings). This choice is saved independently from the app's Light/Dark/System theme.
- **Interactive Controls**: Toggle buttons fade in on hover in the top-left and top-right corners of the panel to maintain a clean layout.
- **Copy and Export**: Right-click the panel to copy the current pitch as a 300-DPI PNG, quickly export the saved time range as an H.264 MP4, or adjust the before/after range and 15/20/30 FPS setting. Tactical animation export is MP4-only; playback pauses during rendering and resumes automatically afterward.

![The Pitch Panel in the Grass appearance, with numbered red and blue players and the yellow ball](../../../assets/pitch_panel.png)

## Advanced Tactical Overlays

Hover your mouse over the Pitch Panel to reveal toggle buttons in the top-left corner:

### 1. Player Velocity Trails (Zap Icon)

- Displays a tapering, fading trail behind moving players to represent their **running direction** and **speed**.
- Long trails indicate high-speed sprints, while short trails indicate slower jogging or walking.
- Stationary players (moving slower than $0.8\text{ m/s}$) will have their trails hidden to avoid clutter.
- The trail curves smoothly along the player's actual running path over the past $0.50$ seconds.

### 2. Voronoi Diagram (LayoutGrid Icon)

- Segments the pitch into **Voronoi Cells** representing the space closest to each player (including goalkeepers).
- Cells are filled with semi-transparent team colors with thin black borders.
- All cells are dynamically clipped to the field boundaries ($105\text{m} \times 68\text{m}$).

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/voronoi.webp" src="/DataballPro/videos/voronoi.mp4"
  aria-label="Animated pitch view in which the Voronoi cells change as the players move"></video>

### 3. Convex Hull (Hexagon Icon)

- Displays the **Tactical Shape** (convex hull) of each team, excluding goalkeepers.
- Renders as a semi-transparent shaded polygon in the team's color.
- Displays the **Real-Time Area** (in square meters, $m^2$) of both teams' hulls, centered at the top of the pitch.
- Draws **Team Dimension Lines** (length and width in meters) aligned to the outermost field player coordinates of each team.

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/convex-hull.webp" src="/DataballPro/videos/convex-hull.mp4"
  aria-label="Animated pitch view of both teams' convex hulls with their area, length and width"></video>

### 4. Tactical Formation (Network Icon)

- Detects each team's **tactical formation** (e.g., 4-3-3, 4-4-2, 4-2-3-1) from the tracking data and draws the **formation lines** connecting the outfield players (goalkeepers excluded).
- **Follows the players in real time:** the lines connect the actual live player positions and deform as the play develops — they are not a fixed template laid over the pitch.
- **Adapts to the phase of play:** the formation is re-detected over a sliding window centered on the current playhead (±10 seconds by default), and shapes with and without the ball are kept apart, so a team can read as a defensive shape (e.g., 5-4-1) out of possession and a higher shape (e.g., 3-4-3) in possession. The result updates automatically as you play or scrub the video. After a jump, the formation appears once the tracking data there has loaded.
- **Settings:** turning the overlay on opens its settings. To reopen them later, hover over the button while the overlay is on. They also list each team's current formation.
  - **Possession Phase:** **Auto** shows each team in the phase it is in at the playhead, **IP** shows both teams in possession, **OOP** shows both out of possession, and **All** ignores possession. If the window holds less than 3 seconds of play in that phase, detection looks further from the playhead. If there is still too little, it uses all play in the window and shows no phase tag.
  - **Analysis Window:** 10, 20, 30 or 60 seconds in total, centered on the playhead. The default is 20 seconds.
  - **Show average role slots:** adds dashed rings at each role's average position, with lines joining the roles in the same line.
- **Uses recorded possession:** the possession in the tracking data comes first. If there is none, it is estimated from the players nearest the ball. If that isn't possible either, possession is ignored.
- **Steady labels:** a clearly better match changes the label at once. A close alternative must stay ahead for 1.5 seconds of play, so a brief change doesn't make the label flicker.
- **Labels above the pitch:** each team's formation, its phase (**IP** or **OOP**) when one applies, and a **confidence percentage** are shown in the margin above its own half — home on the left, away on the right. Confidence reflects how well the average positions match a known formation, how steadily players hold their roles and how close the next-best formation is. It is lower when less than 3 seconds of play was available.
- **Pauses while the ball is out of play:** when the tracking data marks the ball as dead (throw-ins, free kicks, stoppages), the formation overlay **fades out** and detection pauses — players aren't in a tactical shape then. It **fades back in** as the restart approaches. Dead phases are also ignored when averaging the shape, so a long stoppage inside the window doesn't distort the read.
- **Included in MP4 export:** the formation is re-detected every 2 seconds along the exported clip, independently of the live panel.

> The label is an automatic estimate, so check it against the video before relying on it. The detection is robust to players swapping positions (e.g., a full-back pushing into midfield): roles are tracked by position slot. During set pieces or when a team is heavily compressed, the formation is inherently ambiguous, so the label may be less reliable.

### 5. Defensive Marking Network (Shield Icon)

- Estimates and visualizes the **defensive attention / proximity-based marking network** in real time from tracking data coordinates.
- **Goalkeepers are excluded** from all assignments.
- Uses a multi-feature cost matrix to match each defender to an opponent or to a space-covering "null" slot (avoids forced links).
- **Three-way classification**:
  - **Man Marking** — Renders a solid line from the defender to the attacker, and a soft solid team-colored halo under the defender. Triggered when the defender is **goal-side** of the attacker (between the attacker and his own goal, not just level-but-wide) with a stable gap, **and** either tightly glued to him ($\le 4$m, the way a marker shadows a striker even when both are standing) or, at a looser $4$–$7$m, actively **mirroring** the attacker's run.
  - **Zonal Marking** — Renders a dashed team-colored circle/halo around the defender representing space responsibility (no line is drawn). Triggered when the defender is structurally goal-side of a nearby attacker but **holds his position** (low displacement) rather than tracking that attacker's movement.
  - **Free/Covering** — No line and no halo. Used when the defender is a spare/covering player — he has **no attacker within marking range** (or is matched to space rather than an opponent).
- **Set-Piece Crowding Handling**: Compresses the marking distance threshold (by $0.6$) and increases the temporal persistence filter in dense penalty box situations to keep the overlay clean.
- **Stable attacking/defending sides**: The defending team is read from the possession data, or estimated from the players nearest the ball when there is none, and held steady — it only switches after the change is sustained for several frames, so a single contested touch near midfield won't briefly swap which team is highlighted.
- **Temporal smoothing**: Uses a 3-frame (or 5-frame if crowded) persistence buffer to prevent visual flickering.
- **Fades while the ball is out of play**: like the formation overlay, the marking network fades out shortly after the ball goes dead and fades back in as the restart approaches.
