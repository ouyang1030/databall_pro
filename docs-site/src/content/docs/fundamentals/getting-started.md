---
title: 'Getting Started'
description: 'Create a project from a video file or a live capture source, and reopen existing projects.'
---

<!-- TODO(screenshot): Welcome screen with the Recent Projects list -->
<!-- TODO(screenshot): Live Capture dialog showing the source picker and preview toggle -->

## Creating a Project

1. Launch the app to see the Welcome screen
2. Click **New Project** or use `Cmd+N` / `Ctrl+N`
3. Enter a project name
4. Select a video file (supports MP4, MOV, AVI, and other formats)
5. (Optional) Select a Code Window layout file
6. Choose a directory to save the project
7. Click **Create Project**

![The New Project dialog with fields for the project name, video file, Code Window layout and project location](../../../assets/new_project.png)

A project folder will be created in the chosen directory, containing `project.sqlite` (annotation database) and configuration files.

## Creating a Live Capture Project

1. Launch the app and click **Live Capture** from the Welcome screen
2. Enter a project name and select a base directory
3. Select your video source:
   - **Network**: Enter a stream URL (e.g., RTSP, HTTP) to capture a live broadcast or IP camera
   - **Device**: Select a locally connected camera or capture card
4. (Optional) Toggle **Preview** to verify the feed before starting
5. Click **Start Capture & Create** to begin recording the stream directly into your new project directory and open the workspace

## Opening an Existing Project

- Click a project from the **Recent Projects** list on the Welcome screen
- Or click **Open Project** and select a project folder

If the video file path has changed, the system will prompt you to relink the video file.

## Moving a Project to Another Computer

A project is one folder. To continue working on another computer running the same operating system:

1. Open the project once with the current version, in its original location, so that older file paths are updated. Then quit the application; closing the project is not enough, because its databases stay open.
2. Copy the **whole** project folder — compress it first so hidden files come along.
3. If the match video is outside the project folder, copy it as well. Live recordings are saved inside the folder.
4. On the other computer, click **Open Project** on the Welcome screen and select the folder. A linked video inside the folder is found automatically; if you are prompted, relink the video.

To avoid relinking on future moves, place the video inside the project folder before you relink it.

What comes with the folder: annotations and their clips, provider tracking and events, AI tracking and pitch calibration, and the telestration effects and freeze frames drawn on clips in the project's `clips` folder.

What stays behind: the Recent Projects list, the manual order of clips in the telestration list, and effects drawn on clips opened from a folder outside the project.

The other computer needs the same application version or a newer one.

## Project Folder Naming

For maximum cross-platform reliability — especially on Windows, where downstream tools such as FFmpeg, SQLite, and DuckDB can behave inconsistently with non-standard paths — follow the conventions below when choosing a project folder name.

**Recommended characters**: ASCII letters (`A–Z`, `a–z`), digits (`0–9`), underscore (`_`), and hyphen (`-`).

### Recommended naming patterns

| Example                   | Pattern                       |
| ------------------------- | ----------------------------- |
| `2026-05-08_BVB_vs_FCB`   | Date + team abbreviations     |
| `season_2025_26_match_12` | Season + match number         |
| `u17_training_session_03` | Squad + activity type + index |

### Practical tips

1. **Keep the UI in your preferred language** (German, French, Spanish, Chinese, etc.) — only the project folder name needs to be ASCII. Localised UI strings and annotation content are unaffected.
2. **Keep folder depth shallow.** Place projects under a short root such as `E:\databallpro\` or `~/databallpro/`. This leaves headroom for long video filenames within the project.
3. **Use ASCII for video filenames as well.** Some FFmpeg builds on Windows handle non-ASCII filenames unreliably; sticking to ASCII removes a common source of capture and playback failures.
