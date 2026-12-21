---
title: 'Daten exportieren'
description: 'Daten als CSV oder JSON exportieren oder Annotationen zu einem Video schneiden – und was jede Ausgabe enthält.'
---

## Exportoptionen

Klicke auf die Schaltfläche **Export** in der App-Kopfzeile und wähle **Data Export** oder **Video Export**.

![Das Menü Export in der App-Kopfzeile mit Video Export und Data Export](../../../../assets/export_menu.png)

## Daten-Export

**Fused Data** und **Annotations Only** stehen immer zur Verfügung. **Event Data** erscheint als drittes Format, wenn die Tracking-Daten aus einem Anbieter-Paket stammen, das Ereignisse enthält.

![Der Dialog Export Data mit ausgewähltem Format Fused Data und den Dateitypen CSV und JSON](../../../../assets/export_data.png)

### 1. Fusionierte Daten (Fused Data)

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

**Zusatzmerkmal-Spalten** stehen am Ende, hier und bei „Nur Annotationen“: eine
Spalte `Qualifier_{Gruppe}` je im Projekt verwendeter Gruppe, nach Gruppenname
sortiert, dann `Qualifier` für Zusatzmerkmale ohne Gruppe. Ein Projekt ohne
Zusatzmerkmale hat keine solchen Spalten. Wie bei den anderen Annotationsspalten
enthält eine Zelle je auf dem Bild aktiver Annotation einen Teil, getrennt durch
`; `; jeder Teil listet die Zusatzmerkmale dieser Annotation in der Gruppe,
getrennt durch `|`.

Die **Team-Spalte** (`Annotation_Team`) folgt auf Notes, hier und bei „Nur
Annotationen“. Der Teil jeder Annotation ist `home`, `away` oder leer, wenn sie
kein Team hat; welcher Verein Heim ist, bestimmen die Tracking-Daten. Ein Bild
mit einer Annotation des Heimteams und einer ohne Team ergibt zum Beispiel
`home; `.

**Logik der Annotationszuordnung:**

1. Der Zeitstempel des Tracking-Bildes wird über die Sync-Formel in eine Videobildnummer umgerechnet
2. Es wird geprüft, welcher Annotationsbereich `[startFrame, endFrame]` diese Videobildnummer enthält
3. Die passenden Annotationsinformationen werden ausgegeben

Liegen einige Annotationen außerhalb des Zeitraums, den die Tracking-Daten abdecken, lassen sie sich keiner Zeile zuordnen. Der Export wird trotzdem abgeschlossen und teilt dir mit, wie viele Annotationen nicht in der Datei enthalten sind.

### 2. Ereignisdaten (Event Data)

Exportiert die Ereignisse, die mit einem Anbieter-Paket geliefert wurden – Pässe, Schüsse, Fouls und so weiter, so wie der Anbieter sie erfasst hat. Das Format wird nur angeboten, wenn das importierte Paket tatsächlich Ereignisse enthält.

### 3. Nur Annotationen (Annotations Only)

Exportiert eine Zeile pro Videobild mit den dort aktiven Annotationen, ohne Tracking-Daten. Enthalten die Tracking-Daten den Ballstatus, gibt die Spalte `ball_status` an, ob der Ball in diesem Bild im Spiel (`alive`) oder tot (`dead`) ist. So kann die [Reliabilitätsanalyse](/DataballPro/de/analysis/tools/) nicht annotierte Frames bei totem Ball ausschließen. Die Halbzeitpause und die Zeit vor und nach dem Spiel gelten als `dead`.

### Dateiformate

Jeder Daten-Export unterstützt **CSV** und **JSON**.

Ein Export hinterlässt nie eine halb geschriebene Datei. Schlägt er mittendrin fehl – volle Festplatte, abgezogenes Laufwerk –, bleibt eine Datei, die du zuvor an denselben Ort exportiert hast, unverändert erhalten.

## Video-Export

Schneidet für jede Annotation einen Clip und fügt alle zu einem einzigen Video zusammen – ein Highlight-Zusammenschnitt von allem, was du kodiert hast.

1. Wähle **Export > Video Export**.
2. Grenze die Auswahl mit den Filtern **Category** und **Subcategory** ein oder lasse beide auf _Alle_. Die Liste zeigt, welche Annotationen enthalten sein werden.
3. Klicke auf **Merge & Export** und wähle den Speicherort der Datei.

Nur Annotationen mit einer Dauer lassen sich schneiden. Punktereignisse – ein Anfang ohne Ende – werden als ausgelassen aufgeführt. Können einige Clips nicht erzeugt werden, wird der Export mit den übrigen abgeschlossen und teilt dir mit, wie viele fehlen.

**Stop** beendet den Export nach dem Clip, der gerade geschnitten wird. Der Dialog bleibt geöffnet, solange Clips erzeugt oder zusammengeführt werden.

Wie du stattdessen einen einzelnen Clip exportierst, steht unter [Annotieren](/DataballPro/de/annotation/annotating/). Wie du ein Video mit eingebrannten Zeichnungen exportierst, steht unter [Freeze-Frame-Zeichnung](/DataballPro/de/telestration/freeze-frame/).
