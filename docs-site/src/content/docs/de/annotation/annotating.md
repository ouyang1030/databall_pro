---
title: 'Annotieren'
description: 'Annotationen mit Schaltflächen oder Tasten aufzeichnen, korrigieren und als Videoclips speichern.'
---

Eine Annotation versieht einen Abschnitt des Spiels mit einem Tag. Ein Tag hat eine Kategorie,
eine Unterkategorie und ein Label, etwa Angriff, Spielaufbau, Links. Du findest die Tags als
Schaltflächen im [Code Window](/DataballPro/de/annotation/code-window/), und jeder kann eine
eigene Taste haben.

## Aufzeichnen

1. Spiele das Video ab, während das Code Window im Modus **Verwenden** ist.
2. Klicke auf einen Tag oder drücke seine Taste. Die Annotation beginnt beim aktuellen
   Bild.
3. Klicke noch einmal auf denselben Tag, um sie zu beenden. Ein anderer Tag beendet sie
   auch und beginnt seine eigene.

[Zusatzmerkmal- und Team-Schaltflächen](/DataballPro/de/annotation/code-window/#die-schaltflächen-verwenden)
ergänzen das Ergebnis, das Team oder andere Angaben.

## Korrigieren

Wähle die Annotation auf der Zeitleiste aus. Unter **Details** kannst du ändern:

| Feld               | So geht es                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| **Team**           | Heim, Auswärts oder **Kein Team** wählen                                                                      |
| **Zusatzmerkmale** | × entfernt eines, ein Klick auf ein gestricheltes fügt es hinzu, mit **Hinzufügen** tippst du ein eigenes ein |
| **Notizen**        | Beliebigen Text eingeben                                                                                      |

Tag, Anfang und Ende änderst du
[auf der Zeitleiste](/DataballPro/de/annotation/timeline/#einen-clip-ändern).

Um genaue Bildnummern einzugeben, doppelklicke auf der Zeitleiste auf die Annotation und
klicke auf **Edit**. Ändere **Start Frame** und **End Frame** und klicke auf **Save
Frames**.

![Das Fenster Clip Preview beim Ändern der Bildnummern](../../../../assets/edit_frame_range.png)

`Cmd/Strg + Z` macht eine Änderung rückgängig, `Cmd/Strg + Umschalt + Z` stellt sie wieder
her.

## Einen Videoclip erstellen

Klicke auf **Clip erstellen**, das Filmsymbol unter Details. Das speichert die Annotation als
MP4 im Ordner `clips` des Projekts. Danach öffnet das Symbol den Clip. Du brauchst einen Clip,
um [darauf zu zeichnen](/DataballPro/de/telestration/effects/).

Hat die Annotation schon einen Clip, heißt die Schaltfläche für neue Bildnummern **Save &
Regenerate** und erneuert auch den Clip.
