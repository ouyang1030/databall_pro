---
title: 'Tastenkürzel'
description: 'Alle Tastenkürzel im Hauptfenster und im Code Window.'
---

## Hauptfenster

| Tastenkürzel             | Mac                            | Windows/Linux  | Aktion                                        |
| ------------------------ | ------------------------------ | -------------- | --------------------------------------------- |
| Abspielen/Pause          | `Space`                        | `Space`        | Videowiedergabe umschalten                    |
| Ein Bild vorwärts        | `→`                            | `→`            | Ein Bild weiter                               |
| Ein Bild zurück          | `←`                            | `←`            | Ein Bild zurück                               |
| Befehlspalette           | `Cmd+K`                        | `Ctrl+K`       | Befehlspalette öffnen                         |
| Präferenzen              | `Cmd+,`                        | `Ctrl+,`       | Präferenzen öffnen                            |
| Rückgängig               | `Cmd+Z`                        | `Ctrl+Z`       | Annotationsaktion rückgängig machen           |
| Wiederholen              | `Cmd+Shift+Z`                  | `Ctrl+Shift+Z` | Annotationsaktion wiederholen                 |
| Annotations-Tastenkürzel | Individueller Buchstabe/Ziffer | Gleich         | An Code-Window-Schaltflächen gebundene Kürzel |

Beim Ziehen einer Annotation oder ihrer Kante in der Zeitleiste setzt **Alt / Option**
das Einrasten am Playhead vorübergehend aus; **Esc** verwirft die Anpassung.

## Code Window

| Tastenkürzel                   | Aktion                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `Space`                        | Wiedergabe/Pause des Videos im Hauptfenster umschalten                            |
| `←`                            | Ein Bild im Hauptfenster zurückspringen                                           |
| `→`                            | Ein Bild im Hauptfenster vorwärtsspringen                                         |
| Tag-Tastenkürzel               | Annotation im Use-Modus starten/beenden; während einer Änderung einen Tag wählen  |
| `Enter`                        | Tag-Änderung speichern (Hauptfenster oder eigenständiges Fenster)                 |
| `Esc`                          | Tag-Änderung abbrechen (Hauptfenster oder eigenständiges Fenster)                 |
| `Delete` / `Backspace`         | Ausgewählte Layout-Schaltflächen oder Überschriften im Edit-Modus löschen         |
| `Cmd+Z` / `Ctrl+Z`             | Layout-Änderung im Edit-Modus rückgängig machen                                   |
| `Cmd+Shift+Z` / `Ctrl+Shift+Z` | Layout-Änderung im Edit-Modus wiederholen                                         |
| `Cmd+C` / `Ctrl+C`             | Ausgewählte Layout-Elemente im Edit-Modus kopieren                                |
| `Cmd+V` / `Ctrl+V`             | Kopierte Layout-Elemente im Edit-Modus einfügen                                   |
| `←` `→` `↑` `↓`                | Ausgewählte Layout-Elemente im Edit-Modus verschieben (`Shift`: größere Schritte) |

Im Modus **Bearbeiten (Edit)** sind Annotationskürzel, das Löschen in der
Zeitleiste und Bildbereichskürzel gesperrt, auch wenn dort ein Label ausgewählt
bleibt. Im Modus **Verwenden (Use)** stehen sie wieder zur Verfügung.

Während einer Tag-Änderung speichert **Enter** ohne Zusatztasten; **Esc** bricht
ab. An Tags gebundene Tasten wählen zuerst den jeweiligen Kandidaten. Bis zum
Speichern oder Abbrechen sind Annotations-Rückgängig/Wiederholen,
Delete/Backspace und Bildbereichsänderungen gesperrt. Textfelder, offene Dialoge
und die Befehlspalette behalten ihre eigene Tastatursteuerung.

## Überlappungen prüfen

Für die Erkennung gibt es kein globales Tastenkürzel. Mit **Tab** den Schalter
oder einen blauen Balken fokussieren; **Enter** oder **Leertaste** aktiviert ihn.
In der Liste wechselt **Tab** zwischen Bereichen und Annotationen, **Enter**
aktiviert die Auswahl, **Esc** schließt die Liste. Solange sie geöffnet ist,
bedienen Enter/Esc die Liste, statt eine Tag-Änderung zu speichern oder abzubrechen.
Siehe [Die Zeitleiste](/DataballPro/de/annotation/timeline/).
