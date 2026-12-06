---
title: 'Das Code Window'
description: 'Annotationen und Tags ändern, Layouts bearbeiten und die Einbettung des Code-Fensters speichern.'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

Das Code-Fenster bietet eine schaltflächenbasierte Annotationsoberfläche als
**eigenständiges Fenster** oder eingebettet im **Pitch-Panel**. Seine Schaltflächen
definieren Kategorien, Unterkategorien, Beschriftungen und Tastenkürzel für Annotationen.

## Das Code Window öffnen

Klicke auf die Schaltfläche **Code Window** in der App-Kopfzeile, um das eigenständige Fenster zu öffnen.

Wähle im Modus **Verwenden (Use)** das Symbol **In Pitch-Panel einbetten**
(Embed into Pitch Panel), um das Code-Fenster in den
Arbeitsbereich einzubetten. Die App merkt sich diese Auswahl und stellt sie
beim Öffnen eines Projekts in der nächsten Sitzung wieder her.
**In separates Fenster lösen** (Detach to Separate Window) öffnet wieder das eigenständige Fenster und
aktualisiert die gespeicherte Auswahl.

Die Auswahl gilt projektübergreifend. Nach dem Neustart öffnest du ein Projekt,
um das eingebettete Code-Fenster weiterzuverwenden. Ein eigenständiges Fenster
öffnest du bei Bedarf über die App-Kopfzeile.

### Das eigenständige Fenster schließen

Klicke auf die Schließen-Schaltfläche des Betriebssystems, um das Code-Fenster
zu schließen. Das Hauptprojekt und gespeicherte Labels bleiben geöffnet.
Über die App-Kopfzeile öffnest du es erneut. Beim Schließen während einer
Tag-Änderung wird die ungespeicherte Auswahl verworfen.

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
- **Schaltflächen per Drag & Drop verschieben** oder auswählen und mit den
  Pfeiltasten fein verschieben (mit `Shift` in größeren Schritten)

Der untere Teil des Eigenschaftenbereichs, unterhalb von **Label**:

![Der Eigenschaftenbereich mit Schaltflächentyp, Farbe, Kategorie, Unterkategorie und Tastenkürzel sowie den Schaltflächen Duplicate und Delete](../../../../assets/button_properties.png)

Im Modus **Bearbeiten (Edit)** löschen `Delete` oder `Backspace` nur ausgewählte
Tag-Schaltflächen oder Gruppenüberschriften. Ein weiterhin ausgewähltes Label
in der Zeitleiste bleibt erhalten. Rückgängig/Wiederholen betrifft in diesem
Modus das Layout. Hat ein Textfeld den Fokus, bearbeiten die Tasten dessen Text.
Wechsle zurück zu **Verwenden (Use)**, um Annotationskürzel wieder zu verwenden.

### Use Mode

Dient zur Durchführung von Annotationsvorgängen:

- **Klicke auf eine Schaltfläche**, um eine Annotation zu starten — die Schaltfläche wird als „aufnehmend“ hervorgehoben
- **Klicke erneut auf dieselbe Schaltfläche**, um die Annotation zu beenden
- **Klicke auf eine andere Schaltfläche**, um die aktuelle Annotation automatisch zu beenden und eine neue zu starten
- Annotationen benachrichtigen automatisch das Hauptfenster, um die Zeitleiste zu aktualisieren

### Den Tag eines vorhandenen Labels ändern

Wähle ein abgeschlossenes Label in der Zeitleiste und klicke auf **Tag ändern**
(das Tauschsymbol links neben den Zoomtasten). Tag-Klicks oder Tastenkürzel im
Code-Fenster wählen nun einen Ersatz. Du kannst mehrfach auswählen; die letzte
Auswahl erscheint als ungespeicherte Vorschau. Klicke erneut auf das Tauschsymbol
oder drücke **Enter** zum Speichern; **Esc** bricht ab. Bildbereich und Notizen
bleiben erhalten. Die gespeicherte Änderung lässt sich in einem Schritt rückgängig machen.

Zeigt das eigenständige Fenster **Verbindung zum Hauptfenster wird hergestellt…**,
warte auf die Verbindung oder klicke auf **Erneut versuchen**, bevor du einen Tag wählst.

Die benachbarte **Überlappungserkennung** prüft gespeicherte Bereiche aller
Zeitleistenzeilen. Eine Tag-Änderung aktualisiert den Pfad in der Liste, ohne
den Überlappungsbereich zu ändern. Einschränkungen beim Ersetzen und das
Auswählen verdeckter Labels erläutert der
[Zeitleisten-Leitfaden](/DataballPro/de/annotation/timeline/).

## Tastatursteuerung im Code Window

Im Code Window stehen folgende Tastenkürzel zur Steuerung des Hauptfensters zur Verfügung:

| Tastenkürzel     | Funktion                                                                       |
| ---------------- | ------------------------------------------------------------------------------ |
| `Space`          | Wiedergabe/Pause des Videos im Hauptfenster umschalten                         |
| `←`              | Ein Bild im Hauptfenster zurückspringen                                        |
| `→`              | Ein Bild im Hauptfenster vorwärtsspringen                                      |
| Tag-Tastenkürzel | Annotation im Use-Modus starten/beenden; während einer Änderung den Tag wählen |
| `Enter`          | Aktuelle Tag-Änderung speichern                                                |
| `Esc`            | Aktuelle Tag-Änderung abbrechen                                                |

Diese Tastenkürzel funktionieren über das fensterübergreifende Ereignissystem und ermöglichen die Videosteuerung, ohne das Fenster wechseln zu müssen.
Während einer Tag-Änderung wählen an Tags gebundene Tasten den jeweiligen Tag.
Textfelder, Dialoge und die Befehlspalette behalten ihre eigene Tastatursteuerung.

## Import aus einem Kodierschema

Du kannst eine JSON-Datei mit einem Kodierschema importieren, die automatisch in Code-Window-Schaltflächen umgewandelt wird:

1. Öffne im Hauptfenster den Dialog **Import Scheme**
2. Wähle eine `.json`-Schemadatei aus
3. Nach dem Import wird automatisch das entsprechende Schaltflächenlayout erzeugt
