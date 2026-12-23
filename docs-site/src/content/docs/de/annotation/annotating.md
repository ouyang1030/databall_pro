---
title: 'Annotieren'
description: 'Annotationen mit Schaltflächen oder Tasten aufzeichnen, korrigieren und als Videoclips speichern.'
---

Eine Annotation versieht einen Abschnitt des Spiels mit einem Tag: einer Kategorie, einer
Unterkategorie und einem Label, etwa Angriff, Spielaufbau, Links. Die Tags sind
Schaltflächen im [Code Window](/DataballPro/de/annotation/code-window/), und jede kann ihre
eigene Taste haben.

## Aufzeichnen

1. Spiele das Video ab, während das Code Window im Modus **Verwenden** ist.
2. Klicke auf einen Tag oder drücke seine Taste. Die Annotation beginnt beim aktuellen
   Bild.
3. Klicke noch einmal auf denselben Tag, um sie zu beenden. Ein anderer Tag beendet sie
   auch und beginnt seine eigene.

[Zusatzmerkmal- und Team-Schaltflächen](/DataballPro/de/annotation/code-window/#die-schaltflächen-verwenden)
ergänzen Angaben wie das Ergebnis oder das Team.

## Korrigieren

Wähle die Annotation auf der Zeitleiste aus. Unter **Details** kannst du ändern:

| Feld               | So geht es                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| **Team**           | Wähle Heim, Auswärts oder **Kein Team**                                                                       |
| **Zusatzmerkmale** | × entfernt eines, ein Klick auf ein gestricheltes fügt es hinzu, mit **Hinzufügen** tippst du ein eigenes ein |
| **Notizen**        | Beliebigen Text eingeben                                                                                      |

Tag, Anfang und Ende änderst du
[auf der Zeitleiste](/DataballPro/de/annotation/timeline/#einen-clip-ändern).

Um genaue Bildnummern einzugeben, doppelklicke auf der Zeitleiste auf die Annotation und
klicke auf **Edit**. Ändere **Start Frame** und **End Frame** und klicke auf **Save
Frames**.

![Das Fenster Clip Preview mit den Feldern Start Frame und End Frame zum Bearbeiten](../../../../assets/edit_frame_range.png)

`Cmd/Strg + Z` nimmt jede Änderung zurück, `Cmd/Strg + Umschalt + Z` stellt sie wieder
her.

## Einen Videoclip erstellen

**Clip erstellen**, das Filmsymbol unter Details, speichert die Annotation als MP4 im
Ordner `clips` des Projekts. Danach wird das Symbol zu **Clip vorschau**. Du brauchst einen
Clip, um [darauf zu zeichnen](/DataballPro/de/telestration/effects/).

Änderst du später die Bildnummern, erneuert **Save & Regenerate** im Fenster oben auch den
Clip.
