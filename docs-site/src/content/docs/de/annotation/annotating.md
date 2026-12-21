---
title: 'Annotieren'
description: 'Annotationsmethoden, die Datenstruktur hinter jeder Annotation, Bearbeitung sowie Rückgängig/Wiederholen.'
---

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
| Zusatzmerkmale | Zusatzmerkmale, jedes ein Text mit optionaler Gruppe         |

## Annotations-Ablauf

1. **Annotation beginnen**: Klicke auf eine Schaltfläche oder drücke ein Tastenkürzel — das aktuelle Bild wird als `startFrame` erfasst
2. **Annotation beenden**: Klicke erneut auf dieselbe Schaltfläche/drücke dasselbe Tastenkürzel — das aktuelle Bild wird als `endFrame` erfasst
3. **Annotation wechseln**: Klicke auf eine andere Schaltfläche/drücke ein anderes Tastenkürzel — die aktuelle Annotation wird automatisch beendet und eine neue beginnt

## Annotationen bearbeiten

Im Details Panel kannst du:

- Beschriftung, Unterkategorie und Start-/Endbild der Auswahl ansehen
- Notizen bearbeiten
- Annotationen löschen
- Videoclips erzeugen

### Zusatzmerkmale

Der Detailbereich listet die Zusatzmerkmale der ausgewählten Annotation auf, eine
Zeile je Gruppe, Zusatzmerkmale ohne Gruppe zuletzt. Ein Klick auf × entfernt
eines. Die Zusatzmerkmal-Schaltflächen des Code Windows, die die Annotation noch
nicht hat, erscheinen gestrichelt in der Zeile ihrer Gruppe: Ein Klick fügt eines
hinzu, wie seine Schaltfläche. Eine Gruppe mit Einfachauswahl ist mit **einfach**
markiert. **Hinzufügen** öffnet ein Formular für jedes andere Zusatzmerkmal: Text
und gegebenenfalls Gruppe eintippen; die Gruppe bleibt für das nächste stehen.
Jede Änderung ist ein Rückgängig-Schritt. Beim Kodieren vergibst du
Zusatzmerkmale mit
[Zusatzmerkmal-Schaltflächen](/DataballPro/de/annotation/code-window/).

### Tags, Zeiten und Bilder

Um Kategorie, Unterkategorie oder Label einer abgeschlossenen Annotation zu
ändern, diese in der Zeitleiste auswählen, **Tag ändern** aktivieren und einen
Code-Window-Tag wählen. Die Zeitleiste zeigt zunächst die Vorschau. Erneut
**Tag ändern** anklicken oder **Enter** drücken, um zu speichern; **Esc** bricht
ab. Bildbereich, Notizen und Clip-Zuordnung bleiben erhalten. Die gespeicherte
Änderung entspricht einem Undo-Schritt.

Den Clip oder seine Kanten in der Zeitleiste ziehen, um den Bildbereich zu
ändern. **Überlappungserkennung** direkt rechts von **Tag ändern** zeigt
gleichzeitige Annotationen eines Codierers innerhalb einer Zeile und
zeilenübergreifend, etwa Angriff und Verteidigung. Über die blauen Balken
lassen sich beteiligte Annotationen prüfen und auswählen. Details stehen im
[Zeitleisten-Leitfaden](/DataballPro/de/annotation/timeline/).

Um genaue Bildnummern einzugeben, doppelklicke in der Zeitleiste auf die
Annotation und klicke im Vorschaufenster auf **Edit**. Ändere **Start Frame**
und **End Frame** und klicke dann auf **Save Frames**. Hat die Annotation
bereits einen Videoclip, heißt die Schaltfläche **Save & Regenerate** und
erzeugt den Clip zugleich neu.

![Das Fenster Clip Preview mit den Feldern Start Frame und End Frame zum Bearbeiten](../../../../assets/edit_frame_range.png)

## Rückgängig/Wiederholen

Rückgängig (`Cmd+Z` / `Ctrl+Z`) und Wiederholen (`Cmd+Shift+Z` / `Ctrl+Shift+Z`) werden für Annotationsvorgänge unterstützt.

---
