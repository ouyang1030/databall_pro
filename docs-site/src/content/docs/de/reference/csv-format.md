---
title: 'CSV-Format'
description: 'Die Spalten einer CSV-Datei mit Tracking-Daten.'
---

Eine Zeile pro Bild, die Werte durch Kommas getrennt. Der Import erkennt die Spalten am
Namen, die Reihenfolge ist egal. Die Schritte stehen unter
[Tracking-Daten importieren](/DataballPro/de/tracking/importing/).

```csv
frame,datetime,ball_x,ball_y,ball_z,home_1_x,home_1_y,home_2_x,home_2_y,away_1_x,away_1_y
0,2023-11-11 19:00:09.040000+01:00,0.11,0.16,0.0,-46.01,1.15,-30.5,12.3,13.65,4.11
1,2023-11-11 19:00:09.080000+01:00,0.15,0.18,0.1,-45.98,1.20,-30.4,12.4,13.70,4.15
```

## Spalten

| Spalte                               | Inhalt                                                     |
| ------------------------------------ | ---------------------------------------------------------- |
| `frame` oder `frame_id`              | Bildnummer, eine ganze Zahl. Erforderlich                  |
| Eine [Zeitspalte](#zeit)             | Wann das Bild aufgenommen wurde                            |
| `ball_x`, `ball_y`, `ball_z`         | Position des Balls                                         |
| `home_7_x`, `home_7_y`, `away_16_x`… | Position jedes Spielers: Team, Rückennummer und Achse      |
| `period_id`                          | Nummer der Spielhälfte                                     |
| `ball_status`                        | `alive` (im Spiel) oder `dead` (nicht im Spiel)            |
| `team_possession`                    | Das Team am Ball: `home` oder `away`                       |
| `databallpy_event`                   | Ereignisse in diesem Bild, etwa `pass`, durch `;` getrennt |

Positionen stehen in Metern vom Mittelpunkt des Spielfelds: `x` von −52,5 bis 52,5, `y` von
−34 bis 34. Andere Spalten übergeht die App, außer den
Ereignisspalten ihrer eigenen Exporte.

## Zeit

Die Datei braucht eine dieser Spalten. Hat sie mehrere, zählt die oberste in dieser Tabelle.

| Spalte                           | Inhalt                                                     |
| -------------------------------- | ---------------------------------------------------------- |
| `datetime`                       | Datum und Uhrzeit, etwa `2023-11-11 19:00:09.040000+01:00` |
| `timestamp_ms`, `period_time_ms` | Millisekunden                                              |
| `timestamp`, `time`              | Sekunden, oder Datum und Uhrzeit                           |
| `gametime_td`                    | Spielzeit, etwa `0 days 00:00:00.040000`                   |

Eine Datei ohne sie lässt sich trotzdem importieren, wenn ihr Name die Bilder pro Sekunde
nennt: `10fps`, `10hz`, `25fps` oder `25hz`.

## Lücken und Fehler

- Eine leere Position oder `NaN` heißt, dass der Spieler oder der Ball in diesem Bild fehlt.
- Von mehreren Zeilen mit derselben Bildnummer zählt die erste.
- Der Import bricht ab, wenn eine Zeit nicht lesbar ist, eine Position keine Zahl ist oder
  Bildnummern oder Zeiten rückwärts laufen.
