# Databallpro — User Guide

## Overview

Databallpro is a desktop video annotation tool designed for sports analysis, behavioral coding, and research data processing. It supports macOS, Windows, and Linux.

Core features:

- Video playback with frame-by-frame navigation
- Code Window: visual button-based annotation system
- Keyboard shortcut annotations
- Tracking data import and synchronization
- Timeline editing and management
- Data export (fused data / annotations only)
- Analysis tools (reliability analysis, heatmaps, physical metrics)

---

## Getting Started

### Creating a Project

1. Launch the app to see the Welcome screen
2. Click **New Project** or use `Cmd+N` / `Ctrl+N`
3. Enter a project name
4. Select a video file (supports MP4, MOV, AVI, and other formats)
5. Choose a directory to save the project
6. Click **Create**

A project folder will be created in the chosen directory, containing `project.sqlite` (annotation database) and configuration files.

### Creating a Live Capture Project

1. Launch the app and click **Live Capture** from the Welcome screen
2. Enter a project name and select a base directory
3. Select your video source:
   - **Network**: Enter a stream URL (e.g., RTSP, HTTP) to capture a live broadcast or IP camera
   - **Device**: Select a locally connected camera or capture card
4. (Optional) Toggle **Preview** to verify the feed before starting
5. Click **Start Capture & Create** to begin recording the stream directly into your new project directory and open the workspace

### Opening an Existing Project

- Click a project from the **Recent Projects** list on the Welcome screen
- Or click **Open Project** and select a project folder

If the video file path has changed, the system will prompt you to relink the video file.

### Project Folder Naming

For maximum cross-platform reliability — especially on Windows, where downstream tools such as FFmpeg, SQLite, and DuckDB can behave inconsistently with non-standard paths — follow the conventions below when choosing a project folder name.

**Recommended characters**: ASCII letters (`A–Z`, `a–z`), digits (`0–9`), underscore (`_`), and hyphen (`-`).

#### Recommended naming patterns

| Example                   | Pattern                       |
| ------------------------- | ----------------------------- |
| `2026-05-08_BVB_vs_FCB`   | Date + team abbreviations     |
| `season_2025_26_match_12` | Season + match number         |
| `u17_training_session_03` | Squad + activity type + index |

#### Practical tips

1. **Keep the UI in your preferred language** (German, French, Spanish, Chinese, etc.) — only the project folder name needs to be ASCII. Localised UI strings and annotation content are unaffected.
2. **Keep folder depth shallow.** Place projects under a short root such as `E:\Research\` or `~/Research/`. This leaves headroom for long video filenames within the project.
3. **Use ASCII for video filenames as well.** Some FFmpeg builds on Windows handle non-ASCII filenames unreliably; sticking to ASCII removes a common source of capture and playback failures.

---

## Workspace Layout

After opening a project, the workspace is divided into four resizable zones:

```
┌──────────────────────────────────────────────┐
│                  App Header                  │
├─────────────────────┬────────────────────────┤
│                     │                        │
│    Video Panel      │     Pitch Panel        │
│   (Video Player)    │  (Field Visualization) │
│                     │                        │
├─────────────────────┴────────────────────────┤
│              Timeline Panel                  │
│          (Timeline + Annotation Tracks)      │
├──────────────────────────────────────────────┤
│              Details Panel                   │
│       (Annotation Detail Editing,            │
│        Collapsible)                          │
├──────────────────────────────────────────────┤
│               Status Bar                     │
└──────────────────────────────────────────────┘
```

- **Dividers** can be dragged to resize each zone; sizes are saved automatically
- The Details Panel can be collapsed

### App Header (Title Bar)

The title bar contains the following action buttons:

| Button      | Function                                    |
| ----------- | ------------------------------------------- |
| Settings    | Project settings, preferences               |
| Export      | Data export (fused data / annotations only) |
| Code Window | Open the independent Code Window            |
| About       | About dialog                                |

**macOS**: Window controls (traffic lights) on the left, action buttons on the right
**Windows/Linux**: Action buttons on the left, window controls on the right

---

## Video Playback

### Basic Controls

| Action                  | Shortcut                          |
| ----------------------- | --------------------------------- |
| Play/Pause              | `Space`                           |
| Step forward one frame  | `→` (Right arrow)                 |
| Step backward one frame | `←` (Left arrow)                  |
| Adjust playback speed   | Speed controls in the Video Panel |

### Video Panel Features

- Video time and frame number display
- Back button and forward button
- Playback speed adjustment (0.25x – 2x)
- Progress bar scrubbing
- Click on the timeline to jump to a specific position

---

## Code Window

The Code Window is an **independent window** that provides a visual button-based annotation interface. It serves as the core data model for the annotation system — all annotation categories, subcategories, labels, and keyboard shortcuts are defined by Code Window buttons.

### Opening the Code Window

Click the **Code Window** button in the App Header to open the independent window.

### Two Modes

#### Edit Mode

Used to create and configure button layouts:

- **Add button**: Click `Add` in the toolbar to create a new button
- **Load template**: Click `Template` to load a default layout. Two default layouts are available:
  - **Tactical Phase Layout**: A structured 3-level football layout mapping core match phases to subphases and detailed choices (e.g. Build up, Progression, Creation, Counterpressing, Low Block, Mid Block, High Block, etc.).
  - **Event Template**: A flat layout focusing on general match events (e.g. Pass, Shot, Dribble, Tackle) with predefined shortcuts (formerly "Classic Layout").
- **Edit button properties**: Select a button to modify in the properties panel:
  - **Label**: Display text (also the annotation `label`)
  - **Category**: Classification (maps to annotation `category`, e.g., "Attack", "Defense")
  - **Subcategory**: Sub-classification (optional)
  - **Color**: Button color
  - **Shortcut**: Keyboard shortcut (single letter or number)
  - **Size & Position**: Button dimensions and position (percentage-based, resolution-independent)
- **Delete/Duplicate buttons**
- **Drag to move buttons**

#### Use Mode

Used for annotation operations:

- **Click a button** to start an annotation — the button highlights as "recording"
- **Click the same button again** to end the annotation
- **Click a different button** to automatically end the current annotation and start a new one
- Annotations automatically notify the main window to update the timeline

### Code Window Keyboard Controls

The following keyboard controls are available in the Code Window to control the main window:

| Shortcut | Function                               |
| -------- | -------------------------------------- |
| `Space`  | Toggle video play/pause in main window |
| `←`      | Step backward one frame in main window |
| `→`      | Step forward one frame in main window  |

These shortcuts work via the cross-window event system, allowing video control without switching windows.

### Importing from a Coding Scheme

You can import a JSON Coding Scheme file, which is automatically converted into Code Window buttons:

1. Open the **Import Scheme** dialog in the main window
2. Select a `.json` scheme file
3. After import, the corresponding button layout is automatically generated

---

## Annotation System

### Annotation Methods

There are two annotation methods, both using `CodeButton` as the unified data model:

1. **Code Window button click**: Click buttons in Code Window Use Mode
2. **Keyboard shortcuts**: Press the shortcut key assigned to a button in the main window

### Annotation Data Structure

Each annotation contains:

| Field          | Description                                          |
| -------------- | ---------------------------------------------------- |
| Category       | Classification (from the button's `category`)        |
| Subcategory    | Sub-classification (from the button's `subcategory`) |
| Label          | Label text (from the button's `label`)               |
| Start Frame    | Starting frame                                       |
| End Frame      | Ending frame                                         |
| Coder ID       | Coder identifier                                     |
| Scheme Version | Coding scheme version                                |
| Notes          | Notes (optional)                                     |
| Tags           | Tag list (optional)                                  |

### Annotation Workflow

1. **Start annotation**: Click a button or press a shortcut key — the current frame is recorded as `startFrame`
2. **End annotation**: Click the same button/press the same key again — the current frame is recorded as `endFrame`
3. **Switch annotation**: Click a different button/press a different key — the current annotation is automatically ended and a new one begins

### Editing Annotations

In the Details Panel you can:

- Modify the annotation's category, label, notes, etc.
- Adjust start and end frames
- Delete annotations
- Generate video clips

### Undo/Redo

Undo (`Cmd+Z` / `Ctrl+Z`) and redo (`Cmd+Shift+Z` / `Ctrl+Shift+Z`) are supported for annotation operations.

---

## Timeline

### Timeline Features

- **Playhead**: A red vertical line indicating the current frame position
- **Annotation tracks**: Annotation clips are grouped by category by default.
  For a Code Window scheme containing real Tag buttons with Category,
  Subcategory, and Label values, use the selector above the left track list to
  switch between Category and Subcategory rows. Text-only layout headings do
  not enable the selector, and Category + Label schemes keep the normal
  Category view. Switching rows does not alter the annotation label or frame
  range.
- **Ruler**: Frame number/time scale display
- **Zoom**: Adjust the timeline zoom level
- **Gap layer**: Displays gaps in tracking data (yellow markers)

### Interactions

- Click on the timeline to jump to a specific frame
- Drag annotation clips to adjust their time range
- Click an annotation clip to select it and view it in the Details Panel

---

## Tracking Data

### Importing Tracking Data

The importer accepts these provider datasets:

| Dataset              | Select together                                                               | Tracking cadence  |
| -------------------- | ----------------------------------------------------------------------------- | ----------------- |
| Canonical CSV        | One processed `.csv`                                                          | Read from the CSV |
| Opta F24/F7 + TRACAB | F24 event XML, F7 roster XML, TRACAB metadata XML, and TRACAB `.dat` tracking | 25 Hz             |
| Opta Match XML + TGV | Match XML and the corresponding TGV `.txt` tracking file                      | 10 Hz or 25 Hz    |

To import:

1. In **Settings**, select **Import Tracking Data**, or use the button in an
   empty Pitch Panel.
2. Select every file belonging to the match in the same file-picker operation.
   You can instead drag all bundle files, or their containing folder, directly
   onto the **Pitch Panel**.
3. Review the detected format, teams, cadence, and file count before confirming.
   Do not mix files from different matches; incomplete or mismatched bundles are
   rejected.
4. For F24/F7 + TRACAB, review any player-identity choices. High-confidence ID
   matches are accepted automatically; for each remaining F7 player, choose the
   matching TRACAB player or explicitly leave that player unmatched.
5. Confirm the import and wait for parsing, validation, synchronization, and
   Pitch refresh to finish. You can cancel while the import is still staged.

For Match XML + TGV, cadence is measured from the tracking clocks rather than
assumed from the filename. Both 100 ms (10 Hz) and 40 ms (25 Hz) intervals are
supported. If the TGV filename includes a 10/25 FPS hint, it must agree with the
measured cadence.

When tracking data is already loaded, Pitch asks for confirmation before
replacing it. The existing provider dataset remains available if preflight,
validation, import, or cancellation prevents activation. Video AI tracking and
telestration effects are not replaced. After activation, review the sync offset
if the new provider bundle uses a different timeline.

If the same canonical CSV (identified by SHA-256 hash) is already loaded and its
stored data passes integrity checks, re-import is skipped to avoid duplicate
work.

### CSV Format Specification (databallpy format)

The tracking data CSV uses a **wide format** — one row per frame, with columns for every coordinate. The parser auto-detects columns by name pattern.

#### Required Column

| Column Name           | Description                             |
| --------------------- | --------------------------------------- |
| `frame` or `frame_id` | Frame number (integer). **Must exist.** |

#### Timestamp Column (optional but recommended)

One of the following column names is recognized as the timestamp:

| Column Name | Description                                                       |
| ----------- | ----------------------------------------------------------------- |
| `datetime`  | ISO 8601 datetime string, e.g. `2023-11-11 19:00:09.040000+01:00` |
| `timestamp` | Float (seconds) or ISO datetime string                            |
| `time`      | Float (seconds) or ISO datetime string                            |

If no timestamp column is found, timestamps are estimated at 25 Hz (`frame_id × 0.04`).

#### Ball Columns (optional)

| Column Name | Description                  |
| ----------- | ---------------------------- |
| `ball_x`    | Ball X coordinate            |
| `ball_y`    | Ball Y coordinate            |
| `ball_z`    | Ball Z coordinate (optional) |

#### Player Columns (optional)

Player columns follow the naming pattern `{team}_{playerNumber}_{axis}`:

| Pattern      | Example     | Description                      |
| ------------ | ----------- | -------------------------------- |
| `home_{N}_x` | `home_1_x`  | Home team player N, X coordinate |
| `home_{N}_y` | `home_1_y`  | Home team player N, Y coordinate |
| `away_{N}_x` | `away_16_x` | Away team player N, X coordinate |
| `away_{N}_y` | `away_16_y` | Away team player N, Y coordinate |

- `{team}` must be `home` or `away` (case-insensitive)
- `{N}` is the player number (any integer)
- `{axis}` must be `x` or `y`

#### Additional Columns

Any column that does not match the patterns above is preserved as an **attribute** and stored alongside each frame. These attributes appear in the fused data export.

#### Example CSV

```csv
frame,datetime,ball_x,ball_y,ball_z,home_1_x,home_1_y,home_2_x,home_2_y,away_1_x,away_1_y
0,2023-11-11 19:00:09.040000+01:00,0.11,0.16,0.0,-46.01,1.15,-30.5,12.3,13.65,4.11
1,2023-11-11 19:00:09.080000+01:00,0.15,0.18,0.1,-45.98,1.20,-30.4,12.4,13.70,4.15
2,2023-11-11 19:00:09.120000+01:00,0.20,0.22,0.08,-45.90,1.25,-30.3,12.5,13.75,4.20
```

#### Parsing Notes

- `NaN` values and empty cells are skipped (players/ball missing for that frame)
- Duplicate frames (same `frame_id`) are automatically deduplicated
- Any sampling rate is supported (10 Hz, 25 Hz, etc.)
- Column order does not matter — detection is by column name only

### Data Normalization

During import, the system normalizes all timestamps against the earliest frame in the dataset:

```
stored_timestamp = original_absolute_timestamp - earliest_timestamp
```

This avoids floating-point precision issues caused by large absolute Unix timestamps.

### Sync Parameters

Tracking data and video are synchronized using two parameters:

- **Sync Offset**: Time offset between tracking data and video (in seconds)
- **Drift Rate**: Clock rate difference compensation (default 1.0)

Sync formula:

```
T_data = T_video × Drift Rate + Sync Offset
T_video = (T_data - Sync Offset) / Drift Rate
```

### Alignment

In the Sync Controls:

- Manually adjust the offset and drift rate
- Use the **Align** function to automatically align tracking data to the current video time

---

## Pitch Panel (Field Visualization)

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

### Advanced Tactical Overlays

Hover your mouse over the Pitch Panel to reveal toggle buttons in the top-left corner:

#### 1. Player Velocity Trails (Zap Icon)

- Displays a tapering, fading trail behind moving players to represent their **running direction** and **speed**.
- Long trails indicate high-speed sprints, while short trails indicate slower jogging or walking.
- Stationary players (moving slower than $0.8\text{ m/s}$) will have their trails hidden to avoid clutter.
- The trail curves smoothly along the player's actual running path over the past $0.50$ seconds.

#### 2. Voronoi Diagram (LayoutGrid Icon)

- Segments the pitch into **Voronoi Cells** representing the space closest to each player (including goalkeepers).
- Cells are filled with semi-transparent team colors with thin black borders.
- All cells are dynamically clipped to the field boundaries ($105\text{m} \times 68\text{m}$).

#### 3. Convex Hull (Hexagon Icon)

- Displays the **Tactical Shape** (convex hull) of each team, excluding goalkeepers.
- Renders as a semi-transparent shaded polygon in the team's color.
- Displays the **Real-Time Area** (in square meters, $m^2$) of both teams' hulls, centered at the top of the pitch.
- Draws **Team Dimension Lines** (length and width in meters) aligned to the outermost field player coordinates of each team.

#### 4. Tactical Formation (Network Icon)

- Detects each team's **tactical formation** (e.g., 4-3-3, 4-4-2, 4-2-3-1) from the tracking data and draws the **formation lines** connecting the outfield players (goalkeepers excluded).
- **Follows the players in real time:** the lines connect the actual live player positions and deform as the play develops — they are not a fixed template laid over the pitch.
- **Adapts to the phase of play:** the formation is re-detected over a sliding window centered on the current playhead (±10 seconds by default), so a team will read as a defensive shape (e.g., 5-4-1) while defending and a higher shape (e.g., 3-4-3) while attacking. The result updates automatically as you play or scrub the video.
- **Labels above the pitch:** each team's formation and a **confidence percentage** (how cleanly the players separate into lines) are shown in the margin above its own half — home on the left, away on the right.
- **Pauses while the ball is out of play:** when the tracking data marks the ball as dead (throw-ins, free kicks, stoppages), the formation overlay **fades out** and detection pauses — players aren't in a tactical shape then. It **fades back in** as the restart approaches. Dead phases are also ignored when averaging the shape, so a long stoppage inside the window doesn't distort the read.

> The detection is robust to players swapping positions (e.g., a full-back pushing into midfield): roles are tracked by position slot. During set pieces or when a team is heavily compressed, the formation is inherently ambiguous and the confidence drops accordingly.

#### 5. Defensive Marking Network (Shield Icon)

- Estimates and visualizes the **defensive attention / proximity-based marking network** in real time from tracking data coordinates.
- **Goalkeepers are excluded** from all assignments.
- Uses a multi-feature cost matrix to match each defender to an opponent or to a space-covering "null" slot (avoids forced links).
- **Three-way classification**:
  - **Man Marking** — Renders a solid line from the defender to the attacker, and a soft solid team-colored halo under the defender. Triggered when the defender is **goal-side** of the attacker (between the attacker and his own goal, not just level-but-wide) with a stable gap, **and** either tightly glued to him ($\le 4$m, the way a marker shadows a striker even when both are standing) or, at a looser $4$–$7$m, actively **mirroring** the attacker's run.
  - **Zonal Marking** — Renders a dashed team-colored circle/halo around the defender representing space responsibility (no line is drawn). Triggered when the defender is structurally goal-side of a nearby attacker but **holds his position** (low displacement) rather than tracking that attacker's movement.
  - **Free/Covering** — No line and no halo. Used when the defender is a spare/covering player — he has **no attacker within marking range** (or is matched to space rather than an opponent).
- **Set-Piece Crowding Handling**: Compresses the marking distance threshold (by $0.6$) and increases the temporal persistence filter in dense penalty box situations to keep the overlay clean.
- **Stable attacking/defending sides**: The defending team is read from the possession data and held steady — it only switches after the change is sustained for several frames, so a single contested touch near midfield won't briefly swap which team is highlighted.
- **Temporal smoothing**: Uses a 3-frame (or 5-frame if crowded) persistence buffer to prevent visual flickering.
- **Fades while the ball is out of play**: like the formation overlay, the marking network fades out shortly after the ball goes dead and fades back in as the restart approaches.

---

## Data Export

### Export Options

Click the **Export** button in the App Header. Two export formats are available:

#### 1. Fused Data

Merges tracking data and annotation data into a single file. Each row represents one tracking data frame with the corresponding annotation information for that frame.

**Column structure:**

| Column                              | Description                                           |
| ----------------------------------- | ----------------------------------------------------- |
| Frame                               | Frame ID                                              |
| Timestamp_Absolute                  | The source's own wall-clock time, when it records one |
| Timestamp                           | Stored relative timestamp                             |
| Ball_X, Ball_Y, Ball_Z              | Ball coordinates                                      |
| {Player}\_X, {Player}\_Y            | Player coordinates                                    |
| {Attribute}                         | Custom attributes                                     |
| Category, Subcategory, Label, Notes | Annotations active at this frame                      |

**Annotation matching logic:**

1. Convert the tracking frame's timestamp to a video frame number using the sync formula
2. Check which annotations' `[startFrame, endFrame]` range includes that video frame number
3. Output the matching annotation information

#### 2. Annotations Only

Exports only annotation data, without tracking data.

### File Formats

Both export formats support **CSV** and **JSON** file types.

---

## Analysis Tools

### Reliability Analysis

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
   band (from _poor_ to _almost perfect_).
4. For present-vs-none event coding it also shows the **event-detection**
   indices — PABAK, Prevalence, and Bias — which diagnose the "kappa paradox"
   (a high Prevalence means the background class dominates; a high Bias means
   one rater over-marks), plus **temporal overlap (IoU)** between the two
   raters' marked spans.

**Three or more raters — Fleiss' κ**

Expand **Multiple raters — Fleiss' κ** and use **Choose CSV files** to add each
rater's per-frame annotation CSV for the same video. Selected files appear as
stacked document tiles inside the box (overlapping when there are several), with
the count beside them; the **✕** on the right clears the whole selection. You
can add files one batch at a time — they accumulate and de-duplicate by name.
Once at least three files are loaded, **Compute** reports the chance-corrected
Fleiss' κ across all raters. Use the copy button on the result to place the
figures on the clipboard.

### Descriptive Statistics

Provides comprehensive visual summaries of match events:

- **Sunburst Chart**: Visualizes the hierarchical distribution of your annotations (e.g., Category → Subcategory → Label) with interactive tooltips and proportion breakdowns.
- **Sankey Diagram**: Traces chronological state transitions and event flows throughout the match to identify tactical patterns and sequential dependencies.
- Both visualizations support interactive nodes/links and can be exported as high-resolution PNG or SVG files.

### Event Distribution

Visualizes the spatial distribution of primary tracking events (`pass`, `shot`, `dribble`, `tackle`) from `databallpy_event` fields:

- **Schematic Pitch Mapping**: Draws a horizontal schematic pitch showing scatter points of events, colored by event type.
- **Frequencies**: Displays the frequency count of each of the four primary event types.
- **Interactive Tooltip**: Hovering over event points shows the event type, team, player, and time (`MM:SS`).
- **Interactive Legend**: Clicking on an event type in the legend toggles its visibility on the pitch map, dimming disabled labels.
- **Filters**: Filter events by Team, Category, Subcategory, and Label to narrow down the analysis.
- **Team attribution**: When the data names the player involved, the event is placed at and credited to that player. Otherwise it is placed at the ball and attributed to the most likely team — by **possession** for passes and dribbles, and by **attacking direction (pitch side)** for shots — then to the closest player on that team. This avoids mis-crediting an event to the nearer opponent during contested moments.

### Physical Metrics

Calculates player physical performance metrics (distance covered, speed, etc.) based on tracking data.

### Player Heatmap

Generates activity zone heatmaps for players based on tracking data.

## Telestration (Video Analysis Drawing)

Draw broadcast-style analysis effects directly over a clip. Effects are saved
per clip, follow players when tracking is available, and are burned into the
video on export so the output matches what you see in the preview.

### The effect library

The right-hand panel groups effects into three sections. Pick a tile, then click or
drag on the video to place the effect; use **Select** to move or edit it, and
each effect's floating toolbar / properties panel exposes its settings.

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

### Player tracking (follow)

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

### The Timer

In **Tactics**, choose **Timer** and click the video to place a stopwatch. Select
it and use its tracking button to start or pause recording; pressing it again
resumes from the previous value. The Timer popover sets the label colour and
size. Its `00:00` label shows elapsed seconds and hundredths without a minute
field. The timer measures source-video time, so time spent on freeze-frame
drawings is not included.

### Freeze-Frame Drawing (定格绘图)

Embed an annotated frozen frame directly into your clip's timeline:

1. **Pause** the video on the moment you want to analyse.
2. **Draw** any effect from the library. The first drawing on a paused frame
   automatically creates a _freeze_ at that frame (default 3 seconds); further
   drawings on the same frame join it.
   **Move player** (Tactics) is designed for freezes: press a detected player
   and drag to the proposed position. Releasing creates a static transparent
   copy at the target plus a red arrow from the original position. The captured
   player is stored with the effect, so it stays unchanged during playback and
   export. The capture removes connected grass and pitch markings while
   preserving and lightly sharpening white and coloured kit details on the
   video's native pixel grid, without a second smoothing pass. Its arrow uses
   the same visual treatment as Basic Arrow at a smaller width, always includes
   a compact shine that moves slowly, then quickly, then slowly, and stops just
   before the pasted player instead of covering them. The shine continues to animate
   during playback, paused editing, and export.
3. **Adjust the freeze duration** from the amber freeze block on the
   timeline, or from the _Freeze duration_ field in the effect properties.
4. **Play**: playback freezes on that frame for the chosen duration with
   your drawings shown, then resumes automatically. Press Space during a
   freeze to stop there and keep editing; scrubbing skips the freeze.
5. **Export**: burn-in export produces a video that matches the preview —
   the output is longer than the source by the total freeze time, and audio
   is silent during freezes. The save dialog suggests
   `<source-name>_databallpro.mp4` by default.

Each drawing on a freeze offers three visibility scopes in its properties:

- **This freeze only** (default) — shown only while the frame is held.
- **Freeze + afterwards** — also stays on screen for an editable time window
  after playback resumes.
- **Whole clip** — detaches the drawing from the freeze.

Clicking a freeze block on the timeline jumps back to that exact frame for
further editing. Deleting a freeze removes its drawings too (one Undo
restores everything). Clips without freezes export exactly as before.

---

## Keyboard Shortcuts

### Main Window

| Shortcut             | Mac                  | Windows/Linux  | Action                                 |
| -------------------- | -------------------- | -------------- | -------------------------------------- |
| Play/Pause           | `Space`              | `Space`        | Toggle video playback                  |
| Step forward         | `→`                  | `→`            | Advance one frame                      |
| Step backward        | `←`                  | `←`            | Go back one frame                      |
| Command palette      | `Cmd+K`              | `Ctrl+K`       | Open command palette                   |
| Preferences          | `Cmd+,`              | `Ctrl+,`       | Open preferences                       |
| Undo                 | `Cmd+Z`              | `Ctrl+Z`       | Undo annotation action                 |
| Redo                 | `Cmd+Shift+Z`        | `Ctrl+Shift+Z` | Redo annotation action                 |
| Annotation shortcuts | Custom letter/number | Same           | Shortcuts bound to Code Window buttons |

### Code Window

| Shortcut | Action                                 |
| -------- | -------------------------------------- |
| `Space`  | Toggle play/pause in main window       |
| `←`      | Step backward one frame in main window |
| `→`      | Step forward one frame in main window  |

---

## Preferences

In Settings > Preferences you can configure:

- **Theme**: Light / Dark / System
- **Language**: Language selection (English, Chinese, German, French, Spanish)

The selected theme is saved between launches and is applied to the main
window, Code Window, Telestration, Quick Pane and native window controls.
System follows operating-system appearance changes while the app is running.

---

## Auto Updates

The app automatically checks for updates:

- Manual check: App menu > Check for Updates
- Updates are downloaded from GitHub Releases
- You will be notified when updates are available
