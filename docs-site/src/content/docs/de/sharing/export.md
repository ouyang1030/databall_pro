---
title: 'Daten exportieren'
description: 'Daten als CSV oder JSON exportieren oder Annotationen zu einem Video schneiden – und was jede Ausgabe enthält.'
---

## Exportoptionen

Klicke auf die Schaltfläche **Export** in der App-Kopfzeile und wähle **Data Export** oder **Video Export**.

![Das Menü Export in der App-Kopfzeile mit Video Export und Data Export](../../../../assets/export_menu.png)

## Daten-Export

Wähle, welche Daten du exportierst, dann CSV oder JSON. Zeige mit der Maus auf eine Datei, um zu sehen, wofür eine Zeile steht, wie viele Zeilen sie hat oder warum sie sich nicht exportieren lässt. **Exportieren …** fragt nach dem Speicherort.

| Datei                                                       | Eine Zeile pro              | Wofür                                                             |
| ----------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------- |
| **Annotationsliste** (Annotation List)                      | Annotation                  | Annotationen in Tabellen oder Statistik zählen und vergleichen    |
| **Annotationen Bild für Bild** (Frame-by-frame Annotations) | Videobild                   | [Reliabilitätsanalyse](/DataballPro/de/analysis/tools/)           |
| **Ereignisdaten** (Event Data)                              | Ereignis der Anbieter-Datei | Die Ereignisse des Anbieters. Nur aufgeführt, wenn es welche gibt |
| **Fusionierte Daten** (Fused Data)                          | Tracking-Bild               | Positionen zusammen mit den in diesem Moment aktiven Annotationen |

Nur bei der Annotationsliste wählst du Annotationen aus. Die anderen Dateien enthalten immer alles, unabhängig davon, was die Zeitleiste zeigt.

![Der Dialog Export Data mit ausgewähltem Format Fused Data und den Dateitypen CSV und JSON](../../../../assets/export_data.png)

### 1. Annotationsliste (Annotation List)

#### Annotationen auswählen

- **Alle Annotationen** nimmt alles im Projekt: deine Annotationen und importierte FIFA-Annotationen.
- **Zeitleistenfilter** nimmt, was der [Filter der Zeitleiste](/DataballPro/de/annotation/timeline/) durchlässt. Ist ein Filter gesetzt, beginnt der Dialog hier, und du kannst den Filter im Dialog ändern.
- **Wiedergabeliste** nimmt die Annotationen hinter der Matrix-Zahl, die du gerade abspielst, in derselben Reihenfolge. Sie erscheint nur, solange eine Liste läuft.

Die Liste darunter zeigt die Annotationen nach Quelle, mit Zeiten und Teams. Entferne das Häkchen bei einzelnen Annotationen oder einer ganzen Quelle, um sie auszulassen. Die Annotation, die du gerade aufzeichnest, ist nie enthalten.

Filterst du nach einem Zeitraum, zählt eine Annotation, wenn sie in diesem Zeitraum **beginnt**, und sie wird vollständig exportiert. Eine, die in der ersten Halbzeit beginnt und danach endet, behält ihre volle Länge.

#### Spalten

| Spalte                                          | Beschreibung                                                                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| project_id, annotation_id                       | Kennzeichnen die Zeile                                                                                   |
| source                                          | `my_annotations`, `fifa_phase`, `fifa_event`, `fifa_player` oder `fifa_legacy` für alte Importe          |
| coder_id, scheme_version                        | Wer kodiert hat und mit welchem Schema                                                                   |
| team, team_name                                 | `home`, `away` oder leer, und der Teamname aus den Tracking-Daten                                        |
| category, subcategory, label                    | Die Annotation                                                                                           |
| action                                          | Was ein FIFA-Spieler getan hat, etwa `PASS`. Bei anderen Quellen leer                                    |
| kind                                            | `interval`, `point` für einen Zeitpunkt oder `open` für eine deiner Annotationen ohne Endbild            |
| start_frame, end_frame                          | Videobilder                                                                                              |
| start_s, end_s, duration_s                      | Sekunden des Videos. Eine `open`-Annotation hat weder Ende noch Dauer                                    |
| notes                                           | Deine Notizen                                                                                            |
| Qualifier\_{Gruppe}, Qualifier, qualifiers_json | Die Zusatzmerkmale, eine Spalte je Gruppe, und alle noch einmal als JSON. Eine JSON-Datei hat eine Liste |

### 2. Fusionierte Daten (Fused Data)

Führt Tracking-Daten und Annotationsdaten in einer einzigen Datei zusammen. Jede Zeile stellt ein Tracking-Datenbild mit den zugehörigen Annotationsinformationen für dieses Bild dar.

**Spaltenstruktur:**

| Spalte                              | Beschreibung                                                      |
| ----------------------------------- | ----------------------------------------------------------------- |
| Frame                               | Bild-ID                                                           |
| Timestamp_Absolute                  | Der UTC-Zeitpunkt des Frames, sofern die Quelle einen aufzeichnet |
| Timestamp                           | Gespeicherter relativer Zeitstempel                               |
| Ball_X, Ball_Y, Ball_Z              | Ballkoordinaten                                                   |
| {Player}\_X, {Player}\_Y            | Spielerkoordinaten                                                |
| {Attribute}                         | Benutzerdefinierte Attribute                                      |
| Category, Subcategory, Label, Notes | Für dieses Bild aktive Annotationen                               |
| Team                                | Ihre Teams: `home`, `away` oder leer                              |
| Qualifier\_{Gruppe}, Qualifier      | Ihre Zusatzmerkmale (siehe unten)                                 |

**Zusatzmerkmal-Spalten** stehen am Ende, hier und bei „Annotationen Bild
für Bild“: eine Spalte `Qualifier_{Gruppe}` je im Projekt verwendeter Gruppe, nach Gruppenname
sortiert, dann `Qualifier` für Zusatzmerkmale ohne Gruppe. Ein Projekt ohne
Zusatzmerkmale hat keine solchen Spalten. Wie bei den anderen Annotationsspalten
enthält eine Zelle je auf dem Bild aktiver Annotation einen Teil, getrennt durch
`; `; jeder Teil listet die Zusatzmerkmale dieser Annotation in der Gruppe,
getrennt durch `|`.

Die **Team-Spalte** (`Annotation_Team`) folgt auf Notes, hier und bei
„Annotationen Bild für Bild“. Der Teil jeder Annotation ist `home`, `away` oder leer, wenn sie
kein Team hat; welcher Verein Heim ist, bestimmen die Tracking-Daten. Ein Bild
mit einer Annotation des Heimteams und einer ohne Team ergibt zum Beispiel
`home; `.

**Logik der Annotationszuordnung:**

1. Der Zeitstempel des Tracking-Bildes wird über die Sync-Formel in eine Videobildnummer umgerechnet
2. Es wird geprüft, welcher Annotationsbereich `[startFrame, endFrame]` diese Videobildnummer enthält
3. Die passenden Annotationsinformationen werden ausgegeben

Liegen einige Annotationen außerhalb des Zeitraums, den die Tracking-Daten abdecken, lassen sie sich keiner Zeile zuordnen. Der Export wird trotzdem abgeschlossen und teilt dir mit, wie viele Annotationen nicht in der Datei enthalten sind.

### 3. Ereignisdaten (Event Data)

Exportiert die Ereignisse, die in den Anbieter-Daten stehen – Pässe, Schüsse, Fouls und so weiter, so wie der Anbieter sie erfasst hat. Das Format wird nur angeboten, wenn die importierten Daten tatsächlich Ereignisse enthalten.

### 4. Annotationen Bild für Bild (Frame-by-frame Annotations)

Exportiert eine Zeile pro Videobild mit den dort aktiven Annotationen, ohne Tracking-Daten. Enthalten die Tracking-Daten den Ballstatus, gibt die Spalte `ball_status` an, ob der Ball in diesem Bild im Spiel (`alive`) oder tot (`dead`) ist. So kann die [Reliabilitätsanalyse](/DataballPro/de/analysis/tools/) nicht annotierte Frames bei totem Ball ausschließen. Die Halbzeitpause und die Zeit vor und nach dem Spiel gelten als `dead`.

### Dateiformate

Jeder Daten-Export unterstützt **CSV** und **JSON**.

Ein Export hinterlässt nie eine halb geschriebene Datei. Schlägt er mittendrin fehl – volle Festplatte, abgezogenes Laufwerk –, bleibt eine Datei, die du zuvor an denselben Ort exportiert hast, unverändert erhalten.

## Video-Export

Schneidet die gewählten Annotationen aus dem Video und fügt sie zu einer MP4-Datei zusammen.

1. Wähle **Export > Video Export**.
2. Wähle die Annotationen, genau wie bei der [Annotationsliste](#annotationen-auswählen). Klicke auf eine, um ihren Clip in der Vorschau zu sehen. Die Vorschau spielt genau das, was geschnitten wird.
3. Lege fest, wie viele Sekunden um Zeitpunkte herum bleiben und was mit Überschneidungen geschieht.
4. Klicke auf **Exportieren …** und wähle den Speicherort.

**Zeitpunkte.** Eine Annotation mit Anfang und Ende wird vom einen zum anderen geschnitten. Ein Zeitpunkt, etwa ein FIFA-Einwurf, hat keine Länge, daher bleiben 3 Sekunden davor und danach. Beides lässt sich ändern. Deine eigenen Annotationen ohne Endbild stehen in einer eigenen Gruppe und sind erst enthalten, wenn du sie anhakst; sie werden wie Zeitpunkte geschnitten.

**Überschneidungen.** Mit **Einzeln behalten** wird jede Annotation ein eigener Clip, und der Dialog nennt, wie viele Sekunden mehrfach zu sehen sind. Mit **Zusammenfassen** werden Clips, die sich überschneiden oder berühren, zu einem, in der Reihenfolge des Videos.

Zeitpunkte bei 1:40 und 1:44 ergeben zum Beispiel zwei Clips, 1:37 – 1:43 und 1:41 – 1:47, oder einen zusammengefassten, 1:37 – 1:47.

Lässt sich ein Clip nicht schneiden, wird keine Datei geschrieben. Der Dialog nennt die betroffenen Clips und kann sie auslassen, damit du den Rest exportieren kannst.

**Stoppen** beendet den Export nach dem Clip, der gerade geschnitten wird. Der Dialog bleibt während des Exports geöffnet. Eine Datei am gewählten Ort wird erst ersetzt, wenn das neue Video vollständig ist.

Wie du stattdessen einen einzelnen Clip exportierst, steht unter [Annotieren](/DataballPro/de/annotation/annotating/). Wie du ein Video mit eingebrannten Zeichnungen exportierst, steht unter [Freeze-Frame-Zeichnung](/DataballPro/de/telestration/freeze-frame/).
