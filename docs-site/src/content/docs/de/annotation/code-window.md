---
title: 'Das Code Window'
description: 'Das schaltflächenbasierte Annotationsfenster, seine zwei Modi und der Import eines Kodierschemas.'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

Das Code Window ist ein **eigenständiges Fenster**, das eine visuelle, schaltflächenbasierte Annotationsoberfläche bereitstellt. Es dient als zentrales Datenmodell des Annotationssystems — alle Kategorien, Unterkategorien, Beschriftungen und Tastenkürzel für Annotationen werden über die Schaltflächen des Code Window definiert.

## Das Code Window öffnen

Klicke auf die Schaltfläche **Code Window** in der App-Kopfzeile, um das eigenständige Fenster zu öffnen.

## Zwei Modi

### Edit Mode

Dient zum Erstellen und Konfigurieren von Schaltflächenlayouts:

- **Schaltfläche hinzufügen**: Klicke in der Symbolleiste auf `Add`, um eine neue Schaltfläche zu erstellen
- **Vorlage laden**: Klicke auf `Template`, um ein Standardlayout zu laden. Es stehen zwei Standardlayouts zur Verfügung:
  - **Tactical Phase Layout**: Ein strukturiertes dreistufiges Fußball-Layout, das zentrale Spielphasen auf Unterphasen und detaillierte Optionen abbildet (z. B. Build up, Progression, Creation, Counterpressing, Low Block, Mid Block, High Block usw.).
  - **Event Template**: Ein flaches Layout mit Fokus auf allgemeine Spielereignisse (z. B. Pass, Shot, Dribble, Tackle) mit vordefinierten Tastenkürzeln (früher „Classic Layout“).
- **Schaltflächeneigenschaften bearbeiten**: Wähle eine Schaltfläche aus, um sie im Eigenschaftenbereich zu bearbeiten:
  - **Label**: Anzeigetext (entspricht auch dem `label` der Annotation)
  - **Category**: Klassifikation (entspricht der `category` der Annotation, z. B. „Attack“, „Defense“)
  - **Subcategory**: Unterklassifikation (optional)
  - **Color**: Schaltflächenfarbe
  - **Shortcut**: Tastenkürzel (einzelner Buchstabe oder Ziffer)
  - **Size & Position**: Größe und Position der Schaltfläche (prozentual, auflösungsunabhängig)
- **Schaltflächen löschen/duplizieren**
- **Schaltflächen per Drag & Drop verschieben**

### Use Mode

Dient zur Durchführung von Annotationsvorgängen:

- **Klicke auf eine Schaltfläche**, um eine Annotation zu starten — die Schaltfläche wird als „aufnehmend“ hervorgehoben
- **Klicke erneut auf dieselbe Schaltfläche**, um die Annotation zu beenden
- **Klicke auf eine andere Schaltfläche**, um die aktuelle Annotation automatisch zu beenden und eine neue zu starten
- Annotationen benachrichtigen automatisch das Hauptfenster, um die Zeitleiste zu aktualisieren

## Tastatursteuerung im Code Window

Im Code Window stehen folgende Tastenkürzel zur Steuerung des Hauptfensters zur Verfügung:

| Tastenkürzel | Funktion                                               |
| ------------ | ------------------------------------------------------ |
| `Space`      | Wiedergabe/Pause des Videos im Hauptfenster umschalten |
| `←`          | Ein Bild im Hauptfenster zurückspringen                |
| `→`          | Ein Bild im Hauptfenster vorwärtsspringen              |

Diese Tastenkürzel funktionieren über das fensterübergreifende Ereignissystem und ermöglichen die Videosteuerung, ohne das Fenster wechseln zu müssen.

## Import aus einem Kodierschema

Du kannst eine JSON-Datei mit einem Kodierschema importieren, die automatisch in Code-Window-Schaltflächen umgewandelt wird:

1. Öffne im Hauptfenster den Dialog **Import Scheme**
2. Wähle eine `.json`-Schemadatei aus
3. Nach dem Import wird automatisch das entsprechende Schaltflächenlayout erzeugt
