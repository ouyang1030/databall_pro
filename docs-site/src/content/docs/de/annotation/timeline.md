---
title: 'Die Zeitleiste'
description: 'Zeilen gruppieren, FIFA-Zeilen filtern, Tags ändern, Bildgrenzen am Playhead einrasten und überlappende Labels in allen Zeilen prüfen.'
---

## Funktionen der Zeitleiste

- **Playhead**: Eine rote vertikale Linie, die die aktuelle Bildposition anzeigt
- **Annotationsspuren**: Annotationsclips werden standardmäßig nach Kategorie
  gruppiert. Die Überschrift über der linken Spurliste nennt die Gruppierung.
  Ein Klick wechselt zwischen Kategorie- und Unterkategorie-Zeilen, wenn dein
  Schema Unterkategorien hat: wenn das Code-Fenster Tag-Schaltflächen mit
  Kategorie und Unterkategorie hat oder Annotationen des Projekts schon eine
  Unterkategorie haben, etwa nachdem ein Layout mit nur einer Ebene geladen
  wurde. Jedes Projekt merkt sich seine Wahl. Mit nur einer Ebene zeigt die
  Überschrift **Kategorie** und wechselt nicht. Das Wechseln der Zeilenansicht
  ändert weder das Annotationslabel noch den Bildbereich. Ein Projekt mit einer
  importierten FIFA-Zeitleiste zeigt dort stattdessen den FIFA-Filter (siehe
  „FIFA-Zeilen“ unten).
- **Lineal**: Anzeige der Bildnummer-/Zeitskala
- **Zoom**: Anpassung der Zoomstufe der Zeitleiste
- **Lückenebene**: Zeigt Lücken in den Tracking-Daten an (gelbe Markierungen)
- **Überlappungserkennung**: Optionale blaue Balken markieren zeitliche
  Überlappungen innerhalb einer Zeile und zwischen verschiedenen Zeilen.

Die Clip-Namen sind in diesem Screenshot ausgeblendet:

![Die Zeitleiste mit vier Annotationsspuren, dem roten Playhead und einem weiß umrandeten ausgewählten Clip](../../../../assets/timeline.png)

## Interaktionen

- Klick auf die Zeitleiste, um zu einem bestimmten Bild zu springen
- Annotationsclips per Drag & Drop ziehen, um ihren Zeitbereich anzupassen
- Klick auf einen Annotationsclip, um ihn auszuwählen und im Details Panel anzuzeigen

## FIFA-Zeilen

Enthält das Projekt eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/), filtert die Überschrift
über der Spurliste die FIFA-Zeilen:

- **Phasen**, **Ereignisse** oder **Spieler** zeigt jeweils eine Art von
  FIFA-Zeilen. Eine Art ohne Zeilen ist ausgegraut.
- Die Teamliste zeigt die Zeilen eines Teams, benannt nach den Teams der
  Tracking-Daten, oder **Beide Teams**. Eine Zeile ohne Teamkürzel, etwa ein
  Anstoß, erscheint bei beiden Teams.

Jedes Projekt merkt sich die Wahl. Deine eigenen Annotationen erscheinen immer,
nach Kategorie, in Zeilen vor denen der FIFA. Die Phasen der FIFA haben je eine
Zeile in der Reihenfolge der FIFA: zuerst die fünf mit Ball (BUILD UP,
PROGRESSION, FINAL THIRD, COUNTER ATTACK, ATTACKING TRANSITION), dann die fünf
ohne Ball (PRESS, BLOCK, COUNTER PRESS, DEFENSIVE TRANSITION, RECOVERY). Werden
beide Teams gezeigt, nimmt ein FIFA-Clip die Farbe seines Teams an, Rot für Heim
und Blau für Auswärts, wie auf dem Spielfeld.

### Warum sich die Phasen eines Teams überlappen

Die Phasen eines Teams können sich über Zeilen hinweg überlappen, weil die FIFA
sie so kodiert. Nach einem Ballverlust ist ein Team oft zugleich in DEFENSIVE
TRANSITION und COUNTER PRESS, und eine Phase kann über einige Sekunden in die
nächste übergehen, etwa von PROGRESSION zu FINAL THIRD. Außerdem lässt die FIFA
vor und nach jeder Phase zwei Sekunden Puffer, die der Import entfernt; die
verbleibenden Überlappungen sind die Kodierung der FIFA und bleiben wie
geliefert. Die **Überlappungserkennung** findet sie.

## Eine Kante am Playhead einrasten lassen

Das Video am gewünschten Bild pausieren und die linke oder rechte Kante einer
abgeschlossenen Annotation ziehen. Innerhalb von 8 px zur roten Linie rastet
die Kante ein; **An Bild N eingerastet** erscheint. Die rechte Kante nach rechts
ziehen, um das Label zu verlängern, oder zu einem Bild innerhalb des Labels,
um es zu verkürzen. Die linke Kante funktioniert entsprechend; die andere bleibt fest.

Mehr als 12 px von der Linie wegziehen, um die Kante zu lösen, oder **Alt / Option**
gedrückt halten, um das Einrasten vorübergehend auszusetzen. Loslassen speichert
einen einzelnen Undo-Schritt; **Esc** bricht ab. Mindestens ein Bild bleibt erhalten.
Während der Wiedergabe rastet nichts ein.

Wird die Mitte eines Labels gezogen, verschiebt sich das ganze Label bei gleicher
Länge. Kommt sein Anfang oder Ende der pausierten roten Linie auf 8 px nahe,
rastet diese Kante ein und das Label folgt: Ein Label über die Bilder 100–200
wird zu 260–360, wenn sein Anfang an Bild 260 einrastet, oder zu 160–260, wenn
sein Ende einrastet. Eine Punktannotation rastet direkt auf dem Bild ein. Eine
Kante rastet nicht ein, wenn das verschobene Label vor dem ersten Bild beginnen
oder nach dem letzten enden würde.

Wechselt der Playhead das Bild oder beginnt die Wiedergabe während des Ziehens,
wird ohne Einrasten weitergearbeitet. Eine neue Ziehbewegung verwendet das neue
pausierte Bild. Horizontales Scrollen ist beim Ziehen möglich; eine Zoomänderung
verwirft die ungespeicherte Anpassung.

## Den Tag eines Labels ändern

**Tag ändern** korrigiert Kategorie, Unterkategorie und Label gemeinsam anhand
der vorhandenen Tags im [Code Window](/DataballPro/de/annotation/code-window/).
Das Tauschsymbol erscheint nach der Auswahl eines Labels. Bei laufenden
Annotationen, im Edit-Modus oder ohne verwendbaren Tag ist es deaktiviert.

1. Ein abgeschlossenes Label in der Zeitleiste auswählen (Code Window im
   **Use**-Modus).
2. Auf das Tauschsymbol links vom Zoom klicken. Beim Überfahren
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

## Überlappende Annotationen finden

**Überlappungserkennung** über das Ebenensymbol zwischen **Tag ändern** und dem
Zoom einschalten; es erscheint, sobald das Projekt mindestens ein Label enthält. Blaue Balken oben am
Lineal zeigen überlappende gespeicherte Bereiche in allen Zeilen, auch zwischen
Angriff und Verteidigung. Category/Subcategory ändert nur die Darstellung.
Sich berührende Endpunkte, Punktannotationen und laufende Aufnahmen zählen nicht.
Solange die Erkennung aktiv ist, zeigt ein Zähler oben rechts am Symbol die Anzahl
der Überlappungsbereiche (`0`, wenn keine gefunden wurden). Ein Klick auf den
Zähler springt zur nächsten Überlappung nach dem Playhead und beginnt nach der
letzten wieder bei der ersten.

Überfahren oder Fokussieren zeigt Zeit, Bildbereich und Tags. Ein Klick springt
zum Beginn der Überlappung und öffnet die Liste beteiligter Annotationen.
Eine Annotation auswählen, um ihre Zeile einzublenden und den Clip auszuwählen.
Nahe kurze Balken teilen sich bei geringer Vergrößerung eine Liste; dort den
gewünschten Bereich zum Anspringen wählen. Vor der Auswahl eines anderen Labels
eine laufende Tag-Änderung speichern oder abbrechen.

Die Anzeige aktualisiert sich nach erfolgreichem Speichern, Löschen, Undo,
Redo und Code-Window-Aktualisierungen. Ungespeicherte Vorschauen ändern sie nicht.
Die Erkennung ist standardmäßig aus und wird beim Projektwechsel zurückgesetzt.
Sie verändert keine Annotationen und verhindert kein Speichern.

Beispiel: Ein Angriffslabel von 12–26 Sekunden und ein Verteidigungslabel von
23–37 Sekunden erzeugen einen blauen Balken von 23–26 Sekunden. Die Liste zeigt
den vollständigen Tag-Pfad und die aktuelle Zeile. Eine Tag-Änderung kann das
Label in eine andere Zeile verschieben; der Überlappungsbereich bleibt gleich,
weil der Bildbereich erhalten bleibt. Die Balken kennzeichnen gleichzeitige
Annotationen zur Prüfung, nicht automatisch einen Fehler.
