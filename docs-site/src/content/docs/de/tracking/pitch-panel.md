---
title: 'Das Pitch-Panel'
description: 'Spieler und Ball auf einem 2D-Spielfeld, synchron zum Video.'
---

<!-- TODO(screenshot): Formation and marking overlays enabled -->

Das Pitch-Panel zeigt, wo Spieler und Ball im aktuellen Moment des Videos sind. Es braucht
[Tracking-Daten](/DataballPro/de/tracking/importing/). Die Spieler, die
[Telestration](/DataballPro/de/telestration/player-tracking/) in einem Clip findet, erscheinen
hier nicht.

Das Heimteam ist rot, das Auswärtsteam blau, die Torhüter sind heller. Der Ball ist gelb.

Die Teams stehen auf derselben Seite wie im Video und wechseln zur Halbzeit die Seiten. Stand die
Kamera auf der anderen Seite des Spielfelds und ist alles seitenverkehrt, klicke auf
**Spielfeld drehen (180°)**. Daten aus einer CSV-Datei werden so gezeigt, wie sie in der Datei
stehen.

![Das Pitch-Panel in der Rasen-Ansicht](../../../../assets/pitch_panel.png)

Zeige auf das Panel, um seine Schaltflächen zu sehen: links die Einblendungen, rechts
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
  aria-label="Das Voronoi-Diagramm, während sich die Spieler bewegen"></video>

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/convex-hull.webp" src="/DataballPro/videos/convex-hull.mp4"
  aria-label="Die konvexen Hüllen beider Teams, während sich die Spieler bewegen"></video>

### Formation

Linien verbinden die Spieler einer Reihe. Über dem Spielfeld stehen die Formation, etwa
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

Formation und Deckung verschwinden, solange der Ball nicht im Spiel ist. Steht nicht in den Daten,
welches Team den Ball hat, entscheiden die Spieler, die dem Ball am nächsten sind.

## Kopieren und exportieren

Klicke mit der rechten Maustaste auf das Spielfeld:

- **Spielfeldbild kopieren** kopiert es als Bild.
- **Animation schnell exportieren** speichert die Sekunden vor und nach dem aktuellen Moment als
  MP4, mit den eingeschalteten Einblendungen.
- **Animationsexport einstellen...** legt die Sekunden fest, bis zu 15 auf jeder Seite, und die
  Bilder pro Sekunde.
