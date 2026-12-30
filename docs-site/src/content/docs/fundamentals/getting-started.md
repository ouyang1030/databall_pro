---
title: 'Getting Started'
description: 'Create a project from a video or a live source, open it again, and move it to another computer.'
---

![The Welcome screen](../../../assets/welcome_screen.png)

A project is a folder with your annotations, clips and tracking data. It remembers where the
match video is.

## Create a project

1. Click **New Project**, or press `Cmd/Ctrl + N`.
2. Choose the **Video File** (MP4, MOV, AVI, MKV, WebM or M4V) and enter a **Project
   Name**.
3. To reuse the buttons of another project, choose the `code-window.json` in its folder
   as the **Code Window Layout**.
4. Choose a **Project Location**. The project gets its own folder there, named after it.
5. Click **Create Project**.

![The New Project dialog](../../../assets/new_project.png)

In names, use only letters without accents, digits, `_` and `-`, such as
`2026-05-08_home_vs_away`, and choose a folder with a short path. Other names can cause
problems when recording or playing, above all on Windows.

## Record a live match

![The New Live Project dialog](../../../assets/live_capture.png)

1. Click **New Project**, then **Live**.
2. Enter a name and a location as above, and choose the source:

   | Source             | What to do                                                                                                |
   | ------------------ | --------------------------------------------------------------------------------------------------------- |
   | **Web Player**     | Enter the **Page URL** and click **Open Browser**. Sign in there and press play; the app finds the stream |
   | **Stream URL**     | Enter an RTSP, RTMP or HTTP (HLS) address, for example of an IP camera                                    |
   | **Capture Device** | Choose a camera or a capture card connected to this computer                                              |

3. For a stream URL or a device, turn on **Preview** to check the picture.
4. Click **Start Capture & Create Project**.

You can annotate while it records. Go back to see something again, and click **LIVE** to
return to the current moment. The recording is an MP4 in the project folder and ends when
you close the project or the app.

If the connection drops, the app tries three times to reconnect. The time in between is
missing from the recording. If it cannot reconnect, click **Stop recording** to finish the
file.

YouTube streams also need [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your computer.

## Open a project

On the Welcome screen, click it under **Recent Projects**, or click **Open Project** and
choose its folder. If the video has moved, click **Locate Video** and choose it.

## Move a project to another computer

The other computer should run the same operating system, and the same or a newer version
of the app.

1. Open the project once with the current version, then quit the app. Closing the project
   is not enough.
2. Copy the whole folder, best as a ZIP file so that hidden files come along. Copy the
   match video too if it is outside the folder.
3. On the other computer, click **Open Project** and choose the folder.

These are not moved: the list of recent projects, the timeline's filter, the order of the
clips in the Telestration window, and drawings, calibrations and tracked players on clips
from outside the project.
