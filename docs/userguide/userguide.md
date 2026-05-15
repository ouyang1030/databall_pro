# Databallpro — User Guide

## Overview

Databallpro is a Tauri-based desktop video annotation tool designed for sports analysis, behavioral coding, and research data processing. It supports macOS, Windows, and Linux.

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
- **Load template**: Click `Template` to load a default layout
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
- **Annotation tracks**: Annotation clips grouped by category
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

1. In Settings, select **Import Tracking Data**
2. Choose a CSV file
3. The system automatically parses and stores the data in DuckDB

If the same file (identified by SHA-256 hash) has been imported before, re-import is skipped to avoid duplicates.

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

During import, the system calculates the `tracking_epoch` (the earliest timestamp in the dataset) and normalizes all timestamps to relative values:

```
stored_timestamp = original_absolute_timestamp - tracking_epoch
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

The Pitch Panel displays real-time tracking data positions on the field:

- Player positions (color-coded by team)
- Ball position
- Updates in real time as the video plays

Data is converted from the current video time to tracking data time using the sync formula, then interpolated for precise positioning.

---

## Data Export

### Export Options

Click the **Export** button in the App Header. Two export formats are available:

#### 1. Fused Data

Merges tracking data and annotation data into a single file. Each row represents one tracking data frame with the corresponding annotation information for that frame.

**Column structure:**

| Column                              | Description                                                       |
| ----------------------------------- | ----------------------------------------------------------------- |
| Frame                               | Frame ID                                                          |
| Timestamp_Absolute                  | Original absolute timestamp (= stored timestamp + tracking_epoch) |
| Timestamp                           | Stored relative timestamp                                         |
| Ball_X, Ball_Y, Ball_Z              | Ball coordinates                                                  |
| {Player}\_X, {Player}\_Y            | Player coordinates                                                |
| {Attribute}                         | Custom attributes                                                 |
| Category, Subcategory, Label, Notes | Annotations active at this frame                                  |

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

Evaluates inter-coder agreement:

- Compare annotation results from different coders
- Calculate agreement metrics

### Descriptive Statistics

Provides comprehensive visual summaries of match events:

- **Sunburst Chart**: Visualizes the hierarchical distribution of your annotations (e.g., Category → Subcategory → Label) with interactive tooltips and proportion breakdowns.
- **Sankey Diagram**: Traces chronological state transitions and event flows throughout the match to identify tactical patterns and sequential dependencies.
- Both visualizations support interactive nodes/links and can be exported as high-resolution PNG or SVG files.

### Player Heatmap

Generates activity zone heatmaps for players based on tracking data.

### Physical Metrics

Calculates player physical performance metrics (distance covered, speed, etc.) based on tracking data.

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

---

## Auto Updates

The app automatically checks for updates:

- Manual check: App menu > Check for Updates
- Updates are downloaded from GitHub Releases
- You will be notified when updates are available
