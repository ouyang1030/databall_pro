---
title: 'Das Pitch-Panel'
description: 'Spieler und Ball auf einem 2D-Spielfeld, synchron zum Video, und was du dazu einblenden kannst.'
---

<!-- TODO(screenshot): Formation and marking overlays enabled -->

Das Pitch-Panel zeigt, wo Spieler und Ball im aktuellen Moment des Videos sind. Es braucht
[Tracking-Daten](/DataballPro/de/tracking/importing/). Die Spieler, die
[Telestration](/DataballPro/de/telestration/player-tracking/) in einem Clip findet, erscheinen
hier nicht.

Das Heimteam ist rot, das Auswärtsteam blau, die Torhüter sind heller. Der Ball ist gelb.
Rückennummern erscheinen, wenn die Daten sie enthalten.

![Das Pitch-Panel in der Rasen-Ansicht mit nummerierten roten und blauen Spielern und dem gelben Ball](../../../../assets/pitch_panel.png)

Bewege die Maus über das Panel, um seine Schaltflächen zu sehen: links die Einblendungen, rechts
das Aussehen des Spielfelds und **Spielfeld drehen (180°)**, unten die
[Sync-Steuerung](/DataballPro/de/tracking/importing/#mit-dem-video-synchronisieren).

## Einblendungen

| Schaltfläche                      | Was sie zeigt                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Spielerspuren anzeigen**        | Wo ein laufender Spieler in der letzten halben Sekunde war, und einen Pfeil, der mit dem Tempo wächst                  |
| **Voronoi-Diagramm anzeigen**     | Den Teil des Spielfelds, dem jeder Spieler am nächsten ist                                                             |
| **Convex Hull anzeigen**          | Die Fläche, die jedes Team ohne Torhüter einnimmt, mit Größe, Länge und Breite                                         |
| **Formation erkennen**            | [Die Formation jedes Teams](#formation)                                                                                |
| **Manndeckungsnetzwerk anzeigen** | [Wer wen deckt](#deckung)                                                                                              |
| **Team-Mittelpunkt anzeigen**     | Unter dem Spielfeld die mittlere Position jedes Teams in Längsrichtung, dazu gestrichelte Linien zwischen den Dritteln |

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/voronoi.webp" src="/DataballPro/videos/voronoi.mp4"
  aria-label="Animierte Spielfeldansicht, in der sich die Voronoi-Zellen mit den Spielern verändern"></video>

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/convex-hull.webp" src="/DataballPro/videos/convex-hull.mp4"
  aria-label="Animierte Spielfeldansicht mit den konvexen Hüllen beider Teams samt Fläche, Länge und Breite"></video>

### Formation

Linien verbinden die Spieler einer Reihe. Über dem Spielfeld stehen der Name der Formation, etwa
4-3-3, ob das Team den Ball hat und wie sicher die App ist.

Die Einstellungen öffnen sich, wenn du die Einblendung einschaltest. Später halte die Maus über
die Schaltfläche.

| Einstellung                            | Bedeutung                                                                                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Ballbesitzphase**                    | **Auto** folgt dem Spiel. **BB** zeigt beide Teams mit Ball, **GB** beide gegen den Ball, **Alle** lässt den Ballbesitz außer Acht |
| **Analysefenster**                     | Wie viele Sekunden um den aktuellen Moment zählen                                                                                  |
| **Durchschnittliche Rollenpositionen** | Die mittlere Position jeder Rolle                                                                                                  |

Die Formation ist eine Schätzung, prüfe sie also am Video. Am unsichersten ist sie bei Standards
und wenn ein Team eng zusammensteht.

### Deckung

| Zeichen                             | Der Verteidiger     |
| ----------------------------------- | ------------------- |
| Eine durchgezogene Linie zum Gegner | Deckt diesen Gegner |
| Ein gestrichelter Ring              | Deckt einen Raum    |
| Keins                               | Ist frei            |

Auch das ist eine Schätzung, aus den Positionen der Spieler ohne die Torhüter.

Formation und Deckung verschwinden, solange der Ball nicht im Spiel ist. Welches Team den Ball
hat, steht in den Daten. Fehlt es dort, entscheiden die Spieler, die dem Ball am nächsten sind.

## Kopieren und exportieren

Klicke mit der rechten Maustaste auf das Spielfeld:

- **Spielfeldbild kopieren** kopiert es als Bild.
- **Animation schnell exportieren** speichert die Sekunden vor und nach dem aktuellen Moment als
  MP4, mit den eingeschalteten Einblendungen.
- **Animationsexport einstellen...** legt fest, wie viele Sekunden, bis zu 15 auf jeder Seite, und
  wie viele Bilder pro Sekunde.
