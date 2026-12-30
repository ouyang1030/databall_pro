---
title: 'The Code Window'
description: 'Use your buttons, arrange them, load a template, and give annotations qualifiers and a team.'
---

![The Code Window in Edit mode](../../../assets/code_window_edit.png)

<!-- TODO(screenshot): Code Window in Coding mode during playback -->

The Code Window holds the buttons you annotate with. On macOS, open it from the **Code**
menu; on Windows and Linux, with its button in the title bar. The first button in its
toolbar switches between **Use**, for annotating, and **Edit**, for changing the buttons.

In **Use** mode, **Embed into Pitch Panel** moves the buttons into the main window, and
**Detach to Separate Window** moves them out again. **Pin Window** keeps the separate
window in front.

## Use the buttons

| Button        | A click                                         | A second click |
| ------------- | ----------------------------------------------- | -------------- |
| **Tag**       | Starts an annotation and ends the one before it | Ends it        |
| **Qualifier** | Adds a detail, such as the outcome              | Takes it off   |
| **Team**      | Gives the annotation a team                     | Takes it off   |

Qualifier and team buttons act on the annotation you are recording. If there is none, they
act on the one selected on the timeline, or else on the last one you recorded. They light up
while it has their qualifier or team.

A button's key does the same as a click. These keys, `Space`, `←` and `→` work in the main
window and in the separate Code Window.

## Arrange the buttons

In **Edit** mode:

- **Add** makes a tag, a qualifier, a pair of team buttons or a group header.
- Drag a button to move it, or its right or bottom edge to resize it.
- To select several, click with `Shift` held or drag a box. **Align / Tidy** lines them up.

See also the [keys for Edit mode](/DataballPro/reference/keyboard-shortcuts/#code-window).

Select a button to see its properties:

![The properties of a button](../../../assets/button_properties.png)

| Property                                 | Meaning                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| **Button Type**                          | **Tag**, **Qualifier**, **Team** or **Text Header**           |
| **Label**, **Category**, **Subcategory** | What a tag records                                            |
| **Color**                                | The colour of the button and of its clips on the timeline     |
| **Shortcut**                             | One key. Avoid `J`, `K` and `L`, which also control the video |
| **Team**                                 | The [team](#teams) of everything the tag records              |

Do not use `;` in tags and qualifiers, or `|` in qualifiers. The layout is not saved until
you remove them.

The app saves the layout as `code-window.json` in the project folder. To use it in another
project, choose this file when you
[create the project](/DataballPro/fundamentals/getting-started/#create-a-project). In an
existing project, click **Import Code Window Layout**, the file icon at the top of Details. It
replaces the buttons there.

## Qualifiers

**Group** puts qualifiers together, such as Won and Lost under Outcome. With **Single
choice in this group**, a new value replaces the old one.

**Show only for codes** hides a qualifier button, or the header of its group, until the
annotation has one of the codes you enter as its category, subcategory or label. Press `Enter`
after each code. With the code Goal, for example, the scorers appear only for a goal. The key
of a hidden button does nothing.

In **Edit** mode, select a tag to see the qualifiers that show for it.

## Teams

An annotation belongs to the home team, the away team or neither. The tracking data says
which club is at home. You can set the team:

- in a tag's properties, for everything the tag records. A red dot on the button means home,
  a blue one away
- with a team button, while you record or afterwards
- in Details, under **Team**

## Templates

**Template**, in **Edit** mode, replaces your buttons with a ready-made layout:

| Template                   | Buttons                                                      |
| -------------------------- | ------------------------------------------------------------ |
| **Event Template**         | Match events with keys, such as Short Pass or Corner Kick    |
| **Tactical Phases Layout** | Phases of play, with subphases and formations                |
| **FIFA phases**            | FIFA's ten phases of play with their qualifiers              |
| **FIFA events**            | FIFA's events, such as CORNER or GOAL, with their qualifiers |
| **FIFA players**           | The players of both teams by shirt number                    |

`Cmd/Ctrl + Z` brings your own buttons back. After a FIFA template, you can also do this later
with **Restore my layout** in the same menu.

### FIFA templates

Their buttons record the same categories, labels and teams as an imported
[FIFA timeline](/DataballPro/tracking/importing/#fifa-timelines). Use them to correct or
complete one.

- The players come from the project's tracking data. Without it, the buttons are `home1` to
  `away12`.
- If the project has a FIFA timeline, the events and qualifiers come from it. Load the
  template again after you import another one.
- There is no button for passes. FIFA records them in the row of the player, with the
  qualifier `DISTRIBUTION - TYPE: Pass`.
