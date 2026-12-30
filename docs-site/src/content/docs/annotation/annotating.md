---
title: 'Annotating'
description: 'Record annotations with buttons or keys, correct them, and turn them into video clips.'
---

An annotation marks a stretch of the match with a tag. A tag has a category, a subcategory
and a label, such as Attack, Build up, Left. You find the tags as buttons in the
[Code Window](/DataballPro/annotation/code-window/), and each can have its own key.

## Record

1. With the Code Window in **Use** mode, play the video.
2. Click a tag or press its key. The annotation starts at the current frame.
3. Click the same tag again to end it. Another tag ends it too and starts its own.

[Qualifier and team buttons](/DataballPro/annotation/code-window/#use-the-buttons) add the
outcome, the team or other details.

## Correct

Select the annotation on the timeline. In **Details**, you can change:

| Field          | How                                                                        |
| -------------- | -------------------------------------------------------------------------- |
| **Team**       | Choose Home, Away or **None**                                              |
| **Qualifiers** | Click × to remove one, a dashed one to add it, or **Add** to type your own |
| **Notes**      | Type any text                                                              |

You change the tag, the start and the end
[on the timeline](/DataballPro/annotation/timeline/#edit-a-clip).

To type exact frame numbers, double-click the annotation on the timeline and click
**Edit**. Change **Start Frame** and **End Frame**, then click **Save Frames**.

![The Clip Preview window with the frame numbers open for editing](../../../assets/edit_frame_range.png)

`Cmd/Ctrl + Z` undoes a change, and `Cmd/Ctrl + Shift + Z` redoes it.

## Make a video clip

Click **Generate Clip**, the film icon in Details. It saves the annotation as an MP4 in the
project's `clips` folder. You need a clip to [draw on it](/DataballPro/telestration/effects/).
Afterwards the icon opens the clip.

If the annotation already has a clip, the button for new frame numbers is **Save &
Regenerate** and renews the clip as well.
