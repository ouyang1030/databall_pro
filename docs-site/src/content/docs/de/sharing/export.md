---
title: 'Daten exportieren'
description: 'Fusionierte Daten oder nur Annotationen exportieren, und was jedes Ausgabeformat enthält.'
---

<!-- TODO(screenshot): Export dialog with the fused-data option selected -->

## Exportoptionen

Klicke auf die Schaltfläche **Export** in der App-Kopfzeile. Zwei Exportformate stehen zur Verfügung:

### 1. Fusionierte Daten (Fused Data)

Führt Tracking-Daten und Annotationsdaten in einer einzigen Datei zusammen. Jede Zeile stellt ein Tracking-Datenbild mit den zugehörigen Annotationsinformationen für dieses Bild dar.

**Spaltenstruktur:**

| Spalte                              | Beschreibung                                             |
| ----------------------------------- | -------------------------------------------------------- |
| Frame                               | Bild-ID                                                  |
| Timestamp_Absolute                  | Die eigene Echtzeit-Uhrzeit der Quelle, sofern vorhanden |
| Timestamp                           | Gespeicherter relativer Zeitstempel                      |
| Ball_X, Ball_Y, Ball_Z              | Ballkoordinaten                                          |
| {Player}\_X, {Player}\_Y            | Spielerkoordinaten                                       |
| {Attribute}                         | Benutzerdefinierte Attribute                             |
| Category, Subcategory, Label, Notes | Für dieses Bild aktive Annotationen                      |

**Logik der Annotationszuordnung:**

1. Der Zeitstempel des Tracking-Bildes wird über die Sync-Formel in eine Videobildnummer umgerechnet
2. Es wird geprüft, welcher Annotationsbereich `[startFrame, endFrame]` diese Videobildnummer enthält
3. Die passenden Annotationsinformationen werden ausgegeben

### 2. Nur Annotationen (Annotations Only)

Exportiert ausschließlich Annotationsdaten, ohne Tracking-Daten.

## Dateiformate

Beide Exportformate unterstützen die Dateitypen **CSV** und **JSON**.
