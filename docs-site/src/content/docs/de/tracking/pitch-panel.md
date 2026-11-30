---
title: 'Das Pitch Panel'
description: 'Die mit dem Video synchronisierte 2D-Taktikansicht und die darin verfügbaren erweiterten Overlays.'
---

<!-- TODO(screenshot): Formation and marking overlays enabled -->

Das Pitch Panel zeigt Echtzeit-Tracking-Positionen auf dem Feld an, zusammen mit erweiterten taktischen Overlays:

Das Pitch Panel benötigt importierte Anbieter-Trackingdaten, darunter canonical CSV, Opta F24/F7 + TRACAB und Opta Match XML + TGV. Video-KI-Tracking ist bewusst getrennt gehalten und dient der Telestration; es füllt weder die Spieler noch den Ball im Pitch. Sind keine Anbieterdaten geladen, verwende **Import Tracking Data** im leeren Zustand von Pitch oder ziehe eine Anbieterdatei auf Pitch. Um einen fehlerhaften Import zu korrigieren, ziehe die Ersatzdaten auf ein bereits befülltes Pitch Panel und bestätige **Replace Tracking**. Pitch bleibt hinter einer Import-Status-Überlagerung sichtbar, bis die Ersatzbilder bereit sind.

- **Spielerpositionen**: Farblich nach Mannschaft codiert (Heim: Rot, Auswärts: Blau), dynamisch synchron zur Videowiedergabe aktualisiert. Jeder Spielerpunkt zeigt die Trikotnummer an, sofern die importierten Daten eine vertrauenswürdige Nummer liefern. Native TRACAB- und TGV-Importe verwenden ihre Kadermetadaten; canonical-CSV-Importe verwenden Spielerbezeichnungen wie `Home_7` und `Away_16`. Fehlt eine Nummer, ist sie ungültig oder kann sie nicht sicher identifiziert werden, bleibt der Punkt unbeschriftet.
- **Ballposition**: Eine gelbe kreisförmige Anzeige, die über die Koordinaten verfolgt wird.
- **Pitch Flip**: Drücke die runde Schaltfläche **Flip/Rotate** oben rechts, um die schematische 2D-Platzansicht um 180 Grad zu drehen.
- **Pitch Appearance**: Drücke die Schaltfläche **Palette** oben rechts, um direkt zwischen **Schematic** (der standardmäßigen weißen analytischen Ansicht) und **Grass** (ein grünes Feld mit weißen Markierungen) zu wechseln. Diese Wahl wird unabhängig vom Light-/Dark-/System-Theme der App gespeichert.
- **Interaktive Steuerelemente**: Umschaltflächen oben links und oben rechts im Panel blenden beim Hover ein, um ein aufgeräumtes Layout zu bewahren.
- **Kopieren und Exportieren**: Rechtsklick auf das Panel, um die aktuelle Platzansicht als 300-DPI-PNG zu kopieren, den gespeicherten Zeitbereich schnell als H.264-MP4 zu exportieren oder den Vorher-/Nachher-Bereich sowie die Bildrate (15/20/30 FPS) anzupassen. Der Export taktischer Animationen erfolgt ausschließlich als MP4; die Wiedergabe pausiert während des Renderns und wird danach automatisch fortgesetzt.

![Das Pitch Panel in der Ansicht Grass mit nummerierten roten und blauen Spielern und dem gelben Ball](../../../../assets/pitch_panel.png)

## Erweiterte taktische Overlays

Bewege die Maus über das Pitch Panel, um Umschaltflächen oben links einzublenden:

### 1. Spieler-Geschwindigkeitsspuren (Blitz-Symbol)

- Zeigt eine sich verjüngende, ausblendende Spur hinter sich bewegenden Spielern, die deren **Laufrichtung** und **Geschwindigkeit** darstellt.
- Lange Spuren zeigen schnelle Sprints an, kurze Spuren langsameres Joggen oder Gehen.
- Bei stehenden Spielern (Bewegung langsamer als $0.8\text{ m/s}$) werden die Spuren ausgeblendet, um Unübersichtlichkeit zu vermeiden.
- Die Spur folgt in sanfter Krümmung dem tatsächlichen Laufweg des Spielers der letzten $0.50$ Sekunden.

### 2. Voronoi-Diagramm (Raster-Symbol)

- Unterteilt den Platz in **Voronoi-Zellen**, die den jeweils nächstgelegenen Raum für jeden Spieler (einschließlich Torhüter) darstellen.
- Zellen werden mit halbtransparenten Mannschaftsfarben und dünnen schwarzen Rändern gefüllt.
- Alle Zellen werden dynamisch auf die Feldgrenzen zugeschnitten ($105\text{m} \times 68\text{m}$).

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/voronoi.webp" src="/DataballPro/videos/voronoi.mp4"
  aria-label="Animierte Spielfeldansicht, in der sich die Voronoi-Zellen mit den Spielern verändern"></video>

### 3. Konvexe Hülle (Sechseck-Symbol)

- Zeigt die **taktische Form** (konvexe Hülle) jeder Mannschaft, Torhüter ausgeschlossen.
- Wird als halbtransparentes, schattiertes Polygon in der Mannschaftsfarbe dargestellt.
- Zeigt die **Echtzeitfläche** (in Quadratmetern, $m^2$) beider Mannschaftshüllen, zentriert am oberen Rand des Platzes.
- Zeichnet **Team-Dimensionslinien** (Länge und Breite in Metern), ausgerichtet an den äußersten Feldspielerkoordinaten jeder Mannschaft.

<video controls loop muted playsinline preload="none" width="1356" height="912"
  poster="/DataballPro/videos/convex-hull.webp" src="/DataballPro/videos/convex-hull.mp4"
  aria-label="Animierte Spielfeldansicht mit den konvexen Hüllen beider Mannschaften samt Fläche, Länge und Breite"></video>

### 4. Taktische Formation (Netzwerk-Symbol)

- Erkennt aus den Tracking-Daten die **taktische Formation** jeder Mannschaft (z. B. 4-3-3, 4-4-2, 4-2-3-1) und zeichnet die **Formationslinien**, die die Feldspieler verbinden (Torhüter ausgeschlossen).
- **Folgt den Spielern in Echtzeit:** Die Linien verbinden die tatsächlichen Live-Spielerpositionen und verformen sich mit dem Spielverlauf — sie sind keine feste Vorlage über dem Platz.
- **Passt sich der Spielphase an:** Die Formation wird über ein gleitendes Zeitfenster um die aktuelle Wiedergabeposition (standardmäßig ±10 Sekunden) neu erkannt, sodass eine Mannschaft in der Verteidigung als defensive Formation (z. B. 5-4-1) und im Angriff als höher stehende Formation (z. B. 3-4-3) erscheint. Das Ergebnis aktualisiert sich automatisch beim Abspielen oder Scrubben des Videos.
- **Beschriftungen über dem Platz:** Die Formation jeder Mannschaft sowie ein **Konfidenzwert in Prozent** (wie sauber sich die Spieler in Linien trennen) werden im Rand über der jeweiligen Hälfte angezeigt — Heim links, Auswärts rechts.
- **Pausiert bei unterbrochenem Spiel:** Markieren die Tracking-Daten den Ball als tot (Einwürfe, Freistöße, Unterbrechungen), **blendet sich das Formations-Overlay aus** und die Erkennung pausiert — Spieler befinden sich dann nicht in einer taktischen Formation. Es **blendet sich wieder ein**, sobald der Wiederanpfiff näher rückt. Unterbrechungsphasen werden auch bei der Mittelung der Form ignoriert, sodass eine lange Unterbrechung innerhalb des Zeitfensters das Ergebnis nicht verfälscht.

> Die Erkennung ist robust gegenüber Positionswechseln zwischen Spielern (z. B. ein Außenverteidiger, der ins Mittelfeld vorstößt): Rollen werden anhand von Positionsslots verfolgt. Bei Standardsituationen oder wenn eine Mannschaft stark verdichtet ist, ist die Formation naturgemäß mehrdeutig, und die Konfidenz sinkt entsprechend.

### 5. Defensives Deckungsnetzwerk (Schild-Symbol)

- Schätzt und visualisiert in Echtzeit das **defensive Aufmerksamkeits-/nähebasierte Deckungsnetzwerk** anhand der Tracking-Koordinaten.
- **Torhüter sind von allen Zuordnungen ausgeschlossen**.
- Verwendet eine mehrmerkmalige Kostenmatrix, um jeden Verteidiger entweder einem Gegenspieler oder einem raumdeckenden „Null“-Slot zuzuordnen (vermeidet erzwungene Verbindungen).
- **Dreiteilige Klassifikation**:
  - **Man Marking** — Zeichnet eine durchgezogene Linie vom Verteidiger zum Angreifer sowie ein weiches, durchgezogenes, mannschaftsfarbenes Halo unter dem Verteidiger. Ausgelöst, wenn der Verteidiger **torseitig** vom Angreifer steht (zwischen dem Angreifer und dem eigenen Tor, nicht nur auf gleicher Höhe, aber breiter positioniert), mit stabilem Abstand, **und** entweder eng am Angreifer klebt ($\le 4$ m, so wie ein Manndecker einen Stürmer auch dann verschattet, wenn beide stehen) oder in einem lockereren Bereich von $4$–$7$ m aktiv den Lauf des Angreifers **spiegelt**.
  - **Zonal Marking** — Zeichnet einen gestrichelten, mannschaftsfarbenen Kreis/Halo um den Verteidiger, der Raumverantwortung darstellt (keine Linie wird gezeichnet). Ausgelöst, wenn der Verteidiger strukturell torseitig eines nahen Angreifers steht, aber **seine Position hält** (geringe Bewegung), statt dessen Bewegung zu verfolgen.
  - **Free/Covering** — Weder Linie noch Halo. Wird verwendet, wenn der Verteidiger ein überzähliger/absichernder Spieler ist — er hat **keinen Angreifer in Deckungsreichweite** (oder ist eher einem Raum als einem Gegner zugeordnet).
- **Umgang mit Gedränge bei Standardsituationen**: Verringert den Deckungsabstands-Schwellenwert (um den Faktor $0.6$) und erhöht den zeitlichen Persistenzfilter in dichten Strafraumsituationen, um das Overlay übersichtlich zu halten.
- **Stabile Angriffs-/Verteidigungsseiten**: Die verteidigende Mannschaft wird aus den Ballbesitzdaten gelesen und stabil gehalten — sie wechselt erst, nachdem die Änderung über mehrere Bilder anhält, sodass eine einzelne umkämpfte Ballberührung nahe der Mittellinie nicht kurzzeitig die hervorgehobene Mannschaft vertauscht.
- **Zeitliche Glättung**: Verwendet einen Persistenzpuffer von 3 Bildern (bei Gedränge 5 Bildern), um visuelles Flackern zu vermeiden.
- **Blendet bei unterbrochenem Spiel aus**: Wie das Formations-Overlay blendet das Deckungsnetzwerk kurz nach dem Aus des Balls aus und wieder ein, sobald der Wiederanpfiff näher rückt.
