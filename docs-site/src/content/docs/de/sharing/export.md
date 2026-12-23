---
title: 'Daten exportieren'
description: 'Annotationen, Ereignisse und Tracking-Daten als CSV oder JSON exportieren oder die Annotationen zu einem Video schneiden.'
---

**Exportieren** in der Titelleiste bietet **Video-Export** und **Daten-Export**.

![Das Menü Exportieren in der Titelleiste mit Video-Export und Daten-Export](../../../../assets/export_menu.png)

## Daten-Export

Wähle den Inhalt, dann CSV oder JSON, und klicke auf **Exportieren …**.

| Datei                          | Eine Zeile pro | Wofür                                                                                           |
| ------------------------------ | -------------- | ----------------------------------------------------------------------------------------------- |
| **Annotationsliste**           | Annotation     | Zählen und Vergleichen in Tabellen oder Statistikprogrammen                                     |
| **Annotationen Bild für Bild** | Videobild      | [Reliabilitätsanalyse](/DataballPro/de/analysis/tools/#reliabilitätsanalyse)                    |
| **Ereignisdaten**              | Ereignis       | Die Ereignisse des Anbieters, wie erfasst. Nur aufgeführt, wenn die Tracking-Daten welche haben |
| **Fusionierte Daten**          | Tracking-Frame | Positionen zusammen mit den Annotationen dieses Moments                                         |

<!-- TODO(screenshot): Data Export dialog with the choice of annotations -->

### Annotationen auswählen

Bei der Annotationsliste und beim Video-Export wählst du die Annotationen aus. Die anderen
Dateien enthalten immer alles.

- **Alle Annotationen**: deine und importierte FIFA-Annotationen.
- **Zeitleistenfilter**: was
  [der Filter der Zeitleiste](/DataballPro/de/annotation/timeline/#suchen-und-filtern)
  durchlässt. Du kannst ihn hier ändern.
- **Wiedergabeliste**: die Annotationen der Matrixzahl, die du gerade abspielst.

Nimm bei einzelnen Annotationen oder ganzen Quellen das Häkchen weg, um sie auszulassen. Eine
Annotation, die in der gefilterten Zeit beginnt, wird ganz exportiert. Die laufende Aufnahme
ist nicht dabei.

### Spalten der Annotationsliste

| Spalte                                              | Inhalt                                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `project_id`, `annotation_id`                       | Kennzeichnen die Zeile                                                                               |
| `source`                                            | `my_annotations`, `fifa_phase`, `fifa_event`, `fifa_player`, oder `fifa_legacy` bei alten Importen   |
| `coder_id`, `scheme_version`                        | Wer codiert hat, und mit welchem Schema                                                              |
| `team`, `team_name`                                 | `home`, `away` oder leer, und der Name des Teams                                                     |
| `category`, `subcategory`, `label`                  | Der Tag                                                                                              |
| `action`                                            | Was ein FIFA-Spieler getan hat, etwa `PASS`                                                          |
| `kind`                                              | `interval`, `point` für einen Moment, oder `open` ohne Endframe                                      |
| `start_frame`, `end_frame`                          | Videobilder                                                                                          |
| `start_s`, `end_s`, `duration_s`                    | Sekunden des Videos                                                                                  |
| `notes`                                             | Deine Notizen                                                                                        |
| `Qualifier_{Group}`, `Qualifier`, `qualifiers_json` | Eine Spalte je Gruppe von Zusatzmerkmalen, eine für Merkmale ohne Gruppe, und alle zusammen als JSON |

### Spalten der Bild-für-Bild-Dateien

Annotationen Bild für Bild:

| Spalte                                                                                  | Inhalt                                                                                                  |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Frame`, `Timestamp`                                                                    | Videobild und seine Zeit in Sekunden                                                                    |
| `Annotation_Category`, `Annotation_Subcategory`, `Annotation_Label`, `Annotation_Notes` | Die Annotationen auf diesem Bild                                                                        |
| `Annotation_Team`                                                                       | Ihre Teams: `home`, `away` oder leer                                                                    |
| `ball_status`                                                                           | `alive` oder `dead`, wenn die Tracking-Daten einen Ballstatus haben. Die Halbzeitpause zählt als `dead` |
| `Qualifier_{Group}`, `Qualifier`                                                        | Ihre Zusatzmerkmale                                                                                     |

Mehrere Annotationen auf einem Bild trennt `; `, mehrere Zusatzmerkmale einer Gruppe `|`.

Fusionierte Daten haben dieselben Annotationsspalten, ihre Bilder und Zeiten sind aber die der
Tracking-Daten. Dazu kommen die UTC-Zeit, falls die Quelle sie hat, die Positionen von Ball und
Spielern (`Ball_X`, `{Player}_X` und so weiter) und alles Übrige aus den Tracking-Daten.
Annotationen außerhalb der Tracking-Daten haben dort keine Zeile; der Export nennt ihre Anzahl.

## Video-Export

Schneidet die gewählten Annotationen aus dem Video und verbindet sie zu einem MP4.

1. Wähle die Annotationen wie [oben](#annotationen-auswählen). Ein Klick auf eine zeigt in der
   Vorschau genau das, was geschnitten wird.
2. Lege die Sekunden um Zeitpunkte fest und was mit Überschneidungen geschieht.
3. Klicke auf **Exportieren …**.

**Sekunden um Zeitpunkte.** Ein Moment, etwa ein Einwurf der FIFA, hat keine Länge. Deshalb
bleiben 3 Sekunden davor und danach erhalten. Deine Annotationen ohne Endframe zählen ebenfalls
als Momente, sobald du sie ankreuzt.

**Überschneidungen.** **Einzeln behalten** macht aus jeder Annotation einen eigenen Clip.
**Zusammenfassen** verbindet Clips, die sich überlappen oder berühren, in der Reihenfolge des
Videos. Momente bei 1:40 und 1:44 ergeben zum Beispiel die Clips 1:37–1:43 und 1:41–1:47, oder
einen Clip, 1:37–1:47.

Lässt sich ein Clip nicht schneiden, entsteht keine Datei, und der Dialog bietet an, ihn
auszulassen.

Einen einzelnen Clip exportierst du unter
[Annotieren](/DataballPro/de/annotation/annotating/), ein Video mit deinen Zeichnungen unter
[Freeze-Frame-Zeichnung](/DataballPro/de/telestration/freeze-frame/).
