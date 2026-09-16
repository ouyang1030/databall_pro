---
title: 'Die Zeitleiste'
description: 'Annotationsspuren, Bildbereiche bearbeiten und Tag-Änderungen als Vorschau speichern.'
---

<!-- TODO(screenshot): Timeline with several annotation tracks and a selected clip -->

## Funktionen der Zeitleiste

- **Playhead**: Eine rote vertikale Linie, die die aktuelle Bildposition anzeigt
- **Annotationsspuren**: Annotationsclips werden standardmäßig nach Category gruppiert.
  Für ein Code-Window-Schema mit echten Tag-Schaltflächen, die Category-,
  Subcategory- und Label-Werte besitzen, kann über den Umschalter oberhalb der
  linken Spurliste zwischen Category- und Subcategory-Zeilen gewechselt werden.
  Reine Text-Layout-Überschriften aktivieren diesen Umschalter nicht, und
  Category + Label-Schemata behalten die normale Category-Ansicht bei. Das
  Wechseln der Zeilenansicht ändert weder das Annotationslabel noch den
  Bildbereich.
- **Lineal**: Anzeige der Bildnummer-/Zeitskala
- **Zoom**: Anpassung der Zoomstufe der Zeitleiste
- **Lückenebene**: Zeigt Lücken in den Tracking-Daten an (gelbe Markierungen)

## Interaktionen

- Klick auf die Zeitleiste, um zu einem bestimmten Bild zu springen
- Annotationsclips per Drag & Drop ziehen, um ihren Zeitbereich anzupassen
- Klick auf einen Annotationsclip, um ihn auszuwählen und im Details Panel anzuzeigen

## Den Tag eines Labels ändern

1. Ein abgeschlossenes Label in der Zeitleiste auswählen (Code Window im
   **Use**-Modus).
2. Auf das Tauschsymbol unmittelbar links vom Zoom klicken. Beim Überfahren
   oder Fokussieren erscheint **Tag ändern**. Bei Bedarf wird Code Window im
   Arbeitsbereich eingeblendet.
3. Einen Code-Window-Tag anklicken oder sein Tastenkürzel drücken. Mehrere
   Auswahlen sind möglich; die letzte erscheint als ungespeicherte Vorschau.
4. Dasselbe Symbol erneut anklicken oder **Enter** drücken, um zu speichern.
   **Esc** bricht ab.

ID, Bildbereich, Notizen und Clip bleiben erhalten. Erst nach dem Speichern
wechselt die Spur; das Label bleibt ausgewählt. Die Änderung ist ein einzelner
Undo-Schritt. Ohne Auswahl oder mit dem ursprünglichen Tag wird nur der Modus
beendet. Vor dem Auswählen eines anderen Labels speichern oder abbrechen;
Ziehen, Größenänderung, Löschen und Annotations-Undo sind währenddessen gesperrt.
Der Wechsel in Edit oder das Schließen von Code Window verwirft die Vorschau.
Danach funktionieren normale Annotationen wieder. Im unabhängigen Fenster sind
Klicks und Tastenkürzel ebenfalls verfügbar; bei Verbindungsproblemen warten
oder **Erneut versuchen** anklicken.

Schlägt das Speichern fehl, bleibt die ungespeicherte Auswahl verfügbar.
Folge der Meldung, um erneut zu speichern, einen Tag zu wählen oder abzubrechen
und das Label erneut auszuwählen.
Textfelder, Dialoge und die Befehlspalette behalten ihre Tastatursteuerung;
außerhalb dieser Elemente speichert Enter ohne Zusatztasten die Änderung.
