---
title: 'Die Effektbibliothek'
description: 'Jeder Telestration-Effekt, nach Kategorie gruppiert, sowie der Bildschirmtimer.'
---

<!-- TODO(screenshot): Video frame with an arrow, a halo and a zone drawn on it -->

Zeichne Analyse-Effekte im Übertragungsstil direkt über einen Clip. Effekte werden pro Clip gespeichert, folgen Spielern, wenn Tracking verfügbar ist, und werden beim Export fest ins Video eingebrannt, sodass die Ausgabe exakt der Vorschau entspricht.

## Die Effektbibliothek

Das rechte Panel gruppiert Effekte in drei Abschnitte. Wähle eine Kachel aus und klicke oder ziehe dann auf dem Video, um den Effekt zu platzieren; verwende **Select**, um ihn zu verschieben oder zu bearbeiten, und die schwebende Symbolleiste bzw. das Eigenschaften-Panel jedes Effekts bietet Zugriff auf dessen Einstellungen.

![Die Effektbibliothek mit den Abschnitten Basic, Common und Tactics](../../../../assets/effect_library.png)

- **Basic**
  - **Arrow** — eine durchgezogene oder gestrichelte Linie mit einer einzelnen Pfeilspitze (oder ohne) und dünner/mittlerer/dicker Strichstärke; ziehe den Biegepunkt, um sie zu krümmen. Ein optionaler wandernder **Shine**-Glanzeffekt läuft entlang des Pfades. Aktiviere **Show distance** im Eigenschaften-Popover, um die kalibrierte Endpunktdistanz als schwarze Pille über der Pfadmitte anzuzeigen; ein diagonaler weißer Glanz läuft während Vorschau, eingefrorenem Bild und Export über die Pille.
  - **Dribble** — eine eigene Kachel, die einen Dribbling-artigen Pfeilpfad zeichnet.
  - **Lob arrow (3D arc)** — ein Bogen, der sich über den Platz erhebt, für hohe Pässe und Flanken (immer mit einer Pfeilspitze), mit einstellbarer Schaftbreite in Metern (nutzt die Kalibrierung).
  - **Free form** — halten und ziehen, um einen Freihandstrich zu zeichnen; das Popover legt Farbe und Strichstärke für neue Striche fest.
- **Common**
  - **Halo** / **Spotlight** — ein Leuchtring (Halo) oder Ring plus Lichtkegel (Spotlight) auf einem Spieler; kann statisch platziert werden oder einem angeklickten Spieler folgen.
  - **Linked rings** — verbundene Spielerringe zur Markierung einer Gruppe oder Linie. Aktiviere **Show distance**, um jede sichtbare aufeinanderfolgende Verbindung zu beschriften; folgen die Ringe Spielern, werden die kalibrierten Werte fortlaufend aktualisiert.
  - **Magnifier** — eine Zoomlupe mit einstellbarem Zoomfaktor und Radius.
- **Tactics** (in folgender Reihenfolge angezeigt)
  - **Zone** — ein gefülltes Polygon mit unabhängiger Füll-, Rand- und im Uhrzeigersinn laufender Shine-Farbe sowie einer festen Füllopazität von 40 %. Aktiviere **Show distance**, um jede geschlossene Umrisskante zu vermessen, einschließlich der Rückkehr vom letzten zum ersten Punkt. Jede Distanzpille erscheint außerhalb ihrer zugehörigen Kante, sodass die Pille der unteren Kante unterhalb dieser Kante liegt. Benachbarte Pillen passen sich nur geringfügig entlang oder außerhalb ihrer eigenen Kante an; sie springen nicht quer über das Bild. Ein Klick innerhalb eines erkannten Spielers lässt diesen Eckpunkt an der unteren Mitte der Erkennungsbox einrasten und zeigt ein bodennahes Halo. Die Aktivierung von Follow bindet jeden solchen Eckpunkt unabhängig; die geschlossene Fläche bewegt sich dann mit den Spielern und verändert ihre Form. Jede Randkante trägt ihr eigenes, gleichzeitig laufendes, im Uhrzeigersinn wanderndes Shine. Aktiviere **Show area**, um einen kompakten Flächenwert wie `123 m²` im Inneren anzuzeigen; er aktualisiert sich fortlaufend, während getrackte Spieler die Zone umformen. Distanz- und Flächenpillen sind etwas kleiner, solange ihr Effekt Spielern folgt.
  - **Formation area** — eine Fläche, die einen Block der Formation hervorhebt. Ihre Füllung nutzt ebenfalls die feste Opazität von 40 %. Die optionale Distanzanzeige beschriftet die N−1 sichtbaren Verbindungskanten, nicht die unsichtbare Schließkante des gefüllten Polygons.
  - **Man-marking** — verbindet eine Markierung mit dem bewachten Spieler. Aktiviere **Show distance** vor dem Erstellen, um eine kalibrierte Distanzmessung zwischen Verteidiger und Angreifer hinzuzufügen. Ein neues Paar startet als statische Momentaufnahme mit denselben vier Aktionen (Bestätigen, Follow, Dauer, Löschen) wie andere Freeze-Effekte. Aktiviere Follow, um beide Spieler dynamisch zu verfolgen.
  - **Move player** — ziehe einen erkannten Spieler auf eine vorgeschlagene Position (siehe unten).
  - **Vision cone** — der Sichtfeldkegel eines Spielers mit feinen Randlinien. Nach der Bestätigung fächert er sich über etwa 450 ms von seiner Spitze aus auf, danach läuft sein Scan-Glanz weiter. Wähle ihn anschließend aus, um einen seiner drei kompakten runden Eckpunkt-Griffe zu ziehen.
  - **Terrain line** — eine dünne, entlang der Platzoberfläche gezeichnete Linie; ihr Eigenschaften-Popover legt die Farbe fest. Nach der Bestätigung wächst die Linie vom ersten zum zweiten Endpunkt, gefolgt von einem schattierten Schleier, der sich von ihr entfernt ausbreitet.
  - **Text** — eine Textbeschriftung; ihr Eigenschaften-Popover legt eine unabhängige Farbe sowie die Größen 16/24/32 px (Small/Medium/Large) fest. Text eingeben und mit Enter speichern.
  - **Timer** — eine im Video platzierte Stoppuhr mit denselben Größenoptionen 16/24/32 px (siehe unten).

Zone, Formation area, Vision cone und Terrain line werden auf den Platz projiziert und erfordern daher eine Kalibrierung des Clips.

Arrow, Lob arrow, Vision cone und Terrain line verwenden für ihre Anpassungsgriffe denselben kompakten runden Stil. Ihre sichtbaren Punkte bleiben klein, während ein größerer unsichtbarer Greifbereich erhalten bleibt.

Das Bestätigen eines Effekts über die Häkchen-Schaltfläche versetzt die Zeichenfläche zurück in den Select-Modus und schließt die schwebende Aktionszeile. Nach der ersten Auswahl von Zone, Linked Rings, Formation Area oder Man Marking erscheint über dem Video derselbe Hinweis: Enter schließt ab, Esc bricht ab. Die Objects-Zeitleiste behält einen leichten 6-px-Vorlaufrand bei, damit bei 0:00 erstellte Zeichnungen ausgerichtet und sichtbar bleiben. Die vergrößerten Punkt-Pfeil-Schaltflächen neben Zoom springen direkt zur vorherigen oder nächsten blauen Zeichenmarkierung, ohne den Zoom zu verändern; eine nicht verfügbare Richtung ist deaktiviert, und ein außerhalb des sichtbaren Bereichs liegendes Ziel wird automatisch ins Bild gescrollt. Die Kopfzeile der Zeitleiste enthält nur die implementierten Modi **Objects** und **AI Tracking**; die noch nicht implementierten Platzhalter Masking, Keying und Appearance werden nicht angezeigt. **Clear** in der Kopfzeile löscht alle Effekte im aktuellen Cut, wie in der Bestätigungsmeldung angegeben.

Die Entstehungsanimationen von Vision cone und Terrain line sind reines Editor-Feedback: Sie werden erneut abgespielt, sobald der Effekt in der Vorschau sichtbar wird, werden aber nicht als zusätzliche Zeitleisten-Animation gespeichert. Der Brennschnitt-Export zeichnet derzeit ab ihrem ersten sichtbaren Bild direkt die vollständige statische Geometrie.

## Der Timer

Wähle unter **Tactics** **Timer** aus und klicke auf das Video, um eine Stoppuhr zu platzieren. Wähle sie aus und nutze ihre Tracking-Schaltfläche, um die Aufzeichnung zu starten oder zu pausieren; erneutes Drücken setzt sie beim vorherigen Wert fort. Das Timer-Popover legt Beschriftungsfarbe und Größe fest. Die Anzeige `00:00` zeigt verstrichene Sekunden und Hundertstel ohne Minutenfeld. Der Timer misst die Zeit des Quellvideos, sodass die für Freeze-Frame-Zeichnungen aufgewendete Zeit nicht mitgezählt wird.
