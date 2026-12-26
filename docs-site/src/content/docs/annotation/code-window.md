---
title: 'The Code Window'
description: 'Use your buttons, arrange them, load a template, and give annotations qualifiers and a team.'
---

![The Code Window in Edit mode with arranged phase buttons, qualifiers, team buttons, and the Button Properties panel](../../../assets/code_window_edit.png)

<!-- TODO(screenshot): Code Window in Coding mode during playback -->

The Code Window holds the buttons you annotate with. On macOS, open it from the **Code**
menu; on Windows and Linux, with its button in the title bar. The first button in its
toolbar switches between **Use**, for annotating, and **Edit**, for changing the buttons.

In **Use** mode, **Embed into Pitch Panel** moves the buttons into the main window, and
**Detach to Separate Window** moves them out again. The app remembers your choice.
**Pin Window** keeps the separate window in front.

## Use the buttons

| Button        | A click                                         | A second click |
| ------------- | ----------------------------------------------- | -------------- |
| **Tag**       | Starts an annotation and ends the one before it | Ends it        |
| **Qualifier** | Adds a detail, such as the outcome              | Takes it off   |
| **Team**      | Gives the annotation a team                     | Takes it off   |

Qualifier and team buttons act on the annotation you are recording, else on the one
selected on the timeline, else on the last one you recorded. They light up while it has
their qualifier or team.

A button's key does the same as a click, in the main window and in the separate Code
Window. `Space`, `←` and `→` control the video from both.

To give an existing annotation another tag, see
[Change an annotation's tag](/DataballPro/annotation/timeline/#change-an-annotations-tag).

## Arrange the buttons

In **Edit** mode:

- **Add** makes a tag, a qualifier, a pair of team buttons or a group header.
- Drag a button to move it, or its right or bottom edge to resize it.
- Click with `Shift` held, or drag a box, to select several. **Align / Tidy** lines them
  up.
- `Cmd/Ctrl + Z` takes a change back. See also the
  [keys for Edit mode](/DataballPro/reference/keyboard-shortcuts/#code-window).

Select a button to see its properties:

![The button properties panel with the button type, color, category, subcategory and shortcut, and the Duplicate and Delete buttons](../../../assets/button_properties.png)

| Property                                 | Meaning                                                      |
| ---------------------------------------- | ------------------------------------------------------------ |
| **Button Type**                          | **Tag**, **Qualifier**, **Team** or **Text Header**          |
| **Label**, **Category**, **Subcategory** | What a tag records                                           |
| **Color**                                | The colour of the button and of its clips on the timeline    |
| **Shortcut**                             | One key. Avoid `J`, `K` and `L`: they also control the video |
| **Team**                                 | The [team](#teams) of everything the tag records             |

Do not use `;` in tags and qualifiers, or `|` in qualifiers. Exports separate entries with
them, so the layout is not saved until you remove them.

The app saves the layout by itself, as `code-window.json` in the project folder. To use it
in another project, choose this file when you
[create the project](/DataballPro/fundamentals/getting-started/#create-a-project), or later
with **Import Code Window Layout**, the file icon at the top of Details. It replaces the
buttons there.

## Qualifiers

**Group** puts qualifiers together, such as Won and Lost under Outcome. With **Single
choice in this group**, a new value replaces the old one.

**Show only for codes** hides a qualifier button, or the header of its group, until it is
useful. Pick or type codes and press `Enter` after each. The button then shows only while
the annotation it acts on has one of them as its category, subcategory or label. The
scorers, for example, can wait for a goal.

A hidden button's key does nothing. In **Edit** mode, select a tag to see the qualifiers
that show for it.

## Teams

An annotation belongs to the home team, the away team or neither. The tracking data says
which club is at home. You can set the team in three ways:

- **In a tag's properties.** Everything the tag records then belongs to that team. A red
  dot on the button means home, a blue one away.
- **With a team button**, while you record or afterwards.
- **In Details**, under **Team**.

An annotation that you change to a tag with a team takes that team.

## Templates

**Template**, in **Edit** mode, replaces your buttons with a ready-made layout:

| Template                   | Buttons                                                      |
| -------------------------- | ------------------------------------------------------------ |
| **Event Template**         | Match events with keys, such as Short Pass or Corner Kick    |
| **Tactical Phases Layout** | Phases of play, with subphases and formations                |
| **FIFA phases**            | FIFA's ten phases of play with their qualifiers              |
| **FIFA events**            | FIFA's events, such as CORNER or GOAL, with their qualifiers |
| **FIFA players**           | The players of both teams by shirt number                    |

`Cmd/Ctrl + Z` brings your own buttons back. After a FIFA template, **Restore my layout** in
the same menu does so later, too.

### FIFA templates

Their buttons record the same categories, labels and teams as an imported
[FIFA timeline](/DataballPro/tracking/importing/#fifa-events-and-event-data), so you can
correct or complete one with them.

- The players come from the project's tracking data. Without it, the buttons are `home1` to
  `away12`.
- If the project has a FIFA timeline, the events and qualifiers come from it. Load the
  template again after you import another one.
- The qualifiers of an event, and those of the goalkeepers, show only when they apply.
- There is no button for passes. FIFA records them in the row of the player, with the
  qualifier `DISTRIBUTION - TYPE: Pass`.
