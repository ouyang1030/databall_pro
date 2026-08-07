---
title: 'Annotieren'
description: 'Annotationsmethoden, die Datenstruktur hinter jeder Annotation, Bearbeitung sowie Rückgängig/Wiederholen.'
---

<!-- TODO(screenshot): Details panel showing an annotation being edited -->

## Annotationsmethoden

Es gibt zwei Annotationsmethoden, die beide `CodeButton` als einheitliches Datenmodell verwenden:

1. **Klick auf eine Code-Window-Schaltfläche**: Klicke im Use Mode des Code Window auf eine Schaltfläche
2. **Tastenkürzel**: Drücke das einer Schaltfläche im Hauptfenster zugewiesene Tastenkürzel

## Datenstruktur einer Annotation

Jede Annotation enthält:

| Feld           | Beschreibung                                                 |
| -------------- | ------------------------------------------------------------ |
| Category       | Klassifikation (aus der `category` der Schaltfläche)         |
| Subcategory    | Unterklassifikation (aus der `subcategory` der Schaltfläche) |
| Label          | Beschriftungstext (aus dem `label` der Schaltfläche)         |
| Start Frame    | Startbild                                                    |
| End Frame      | Endbild                                                      |
| Coder ID       | Kennung des Annotierenden                                    |
| Scheme Version | Version des Kodierschemas                                    |
| Notes          | Notizen (optional)                                           |
| Tags           | Tag-Liste (optional)                                         |

## Annotations-Ablauf

1. **Annotation beginnen**: Klicke auf eine Schaltfläche oder drücke ein Tastenkürzel — das aktuelle Bild wird als `startFrame` erfasst
2. **Annotation beenden**: Klicke erneut auf dieselbe Schaltfläche/drücke dasselbe Tastenkürzel — das aktuelle Bild wird als `endFrame` erfasst
3. **Annotation wechseln**: Klicke auf eine andere Schaltfläche/drücke ein anderes Tastenkürzel — die aktuelle Annotation wird automatisch beendet und eine neue beginnt

## Annotationen bearbeiten

Im Details Panel kannst du:

- Kategorie, Beschriftung, Notizen usw. der Annotation ändern
- Start- und Endbild anpassen
- Annotationen löschen
- Videoclips erzeugen

## Rückgängig/Wiederholen

Rückgängig (`Cmd+Z` / `Ctrl+Z`) und Wiederholen (`Cmd+Shift+Z` / `Ctrl+Shift+Z`) werden für Annotationsvorgänge unterstützt.

---
