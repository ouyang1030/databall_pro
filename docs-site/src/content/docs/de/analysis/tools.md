---
title: 'Analysewerkzeuge'
description: 'Deskriptive Statistik, Ereignis-Explorer, physische Metriken, Heatmaps und Reliabilitätsanalyse.'
---

Die Werkzeuge stehen in der Titelleiste unter **Einstellungen & Werkzeuge**. Alle außer
der Reliabilitätsanalyse folgen
[dem Filter der Zeitleiste](/DataballPro/de/annotation/timeline/#suchen-und-filtern):
**Filter ändern** öffnet ihn, und die Zeitleiste ändert sich mit. Gestrichelt umrandete
Bedingungen beeinflussen das gezeigte Ergebnis nicht.

## Deskriptive Statistik

Zählt Annotationen oder die Ereignisse des Anbieters. Wähle eine **Datenquelle**.

- **Verteilung** zeigt den Anteil jeder Gruppe, etwa Kategorie → Unterkategorie → Label.
  Ein Klick öffnet eine Gruppe, der Pfad über der Liste führt zurück.
- **Übergänge** zeigt, was worauf folgt. Die Anteile eines Ausgangspunkts ergeben 100 %.
  Die Schaltfläche mit dem Abstand legt fest, wie weit zwei Zustände auseinanderliegen
  dürfen, wie viele Übergänge das Diagramm zeichnet und ob gleiche Zustände
  zusammengefasst werden.

Bei einzelnen Clips angekommen, kannst du sie ansehen: **Fortlaufend abspielen** spielt sie
nacheinander ab, **Zur Zeitleiste** zeigt den Moment im Hauptvideo.

![Deskriptive Statistik in der Ansicht Verteilung mit Phasenanteilen, Clip-Liste und Videovorschau](../../../../assets/descriptive_stats.png)

![Ein Sankey-Diagramm der Übergänge zwischen den vier Spielphasen](../../../../assets/transition_sankey.png)

Für **Ereignisdaten** gelten nur Team und Zeit des Filters. Sie können dieselbe Aktion
beschreiben wie **FIFA-Ereignisse**; zähle beide also nicht zusammen. Siehe
[FIFA-Ereignisse und Ereignisdaten](/DataballPro/de/tracking/importing/#fifa-ereignisse-und-ereignisdaten).

## Ereignis-Explorer

Zeigt, wo Pässe, Schüsse, Dribblings und Tacklings stattfanden. Er braucht Tracking-Daten
mit Ereignissen.

Klicke auf eine Zahl über dem Spielfeld, um den Typ aus- oder einzublenden. Klicke auf einen
Punkt oder eine Zeile der Liste, um das Ereignis mit bis zu 3 Sekunden davor und danach
anzusehen.

![Pässe, Schüsse, Dribblings und Tacklings auf dem Spielfeld, darüber ihre Anzahl](../../../../assets/event_distribution.png)

### Pässe

1. Wähle **Pässe** und dann Startpunkte, Endpunkte oder Wege. Beide Teams greifen nach
   rechts an.
2. Lege **Von** und **Nach** fest: ein Drittel, einen Kanal, einen Strafraum, Koordinaten
   oder einen gezeichneten Bereich. **Außerhalb** kehrt die Auswahl um. Die Schaltflächen
   darunter enthalten häufige Fragen, etwa Pässe ins Angriffsdrittel.
3. Klicke auf eine Zahl der Tabelle, um nur diese Pässe zu sehen, und auf einen Pass, um
   ihn abzuspielen.

![Ereignis-Explorer in der Pass-Ansicht mit Passwegen auf dem Spielfeld, Passquote, Liste und Clip-Vorschau](../../../../assets/event_passes.png)

| Kennzahl                 | Bedeutung                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Passquote**            | Angekommene unter den Pässen mit bekanntem Ausgang, bei weniger als 10 davon abgeblendet. Abseitspässe gelten hier als fehlgeschlagen, in anderen Werkzeugen und Exporten nicht |
| **Abgedeckte Zeit**      | Spielzeit des gewählten Bereichs, ohne Halbzeitpause                                                                                                                            |
| **Pässe pro Minute**     | Alle Pässe geteilt durch die abgedeckte Zeit                                                                                                                                    |
| **Raumgewinn nach vorn** | Um wie viele Meter ein Pass den Ball näher an die gegnerische Torlinie brachte                                                                                                  |

**Vergleichen** behält die jetzigen Bedingungen als A. Was du danach änderst, ist B, und die
letzte Spalte zeigt B − A.

### Nur während Annotationen

Nennt der Filter eine Annotation oder ein Zusatzmerkmal, kannst du **Nur passende
Annotationen** ankreuzen. Dann bleiben nur die Ereignisse während dieser Annotationen. Wähle
dazu, wessen Annotationen zählen: die des Teams am Ball (**Eigenes Team**), die des anderen
(**Gegner**) oder **Beide Teams**. Beispiel: Das Heimteam, BLOCK und **Gegner** zeigen, wie
das Heimteam gegen den Block des anderen Teams spielt.

### Was deine Daten beantworten

| Daten             | Ausgang                                         | Endpunkte                            |
| ----------------- | ----------------------------------------------- | ------------------------------------ |
| Opta F24, FIFA    | angekommen, fehlgeschlagen, unbekannt           | ja, soweit erfasst                   |
| Match XML mit TGV | nur angenommen oder geblockt, daher keine Quote | nur bei angenommenen Pässen          |
| CSV               | keiner                                          | keine; nur gezeichnete Startbereiche |

Eine CSV nennt zu einem Ereignis kein Team. Bei Pässen und Dribblings ergibt es sich aus dem
Ballbesitz, bei Schüssen aus der Angriffsrichtung.

## Physische Metriken

![Physische Metriken in der Spieleransicht mit Gesamtdistanz, Geschwindigkeitszonen sowie Maximal- und Durchschnittsgeschwindigkeit](../../../../assets/physical_metrics.png)

| Ansicht                    | Inhalt                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Spieler**                | Distanz gesamt und je Zone, höchste und mittlere Geschwindigkeit. Ein Klick auf die Kopfzeile sortiert         |
| **Geschwindigkeitszonen**  | Die Zonen als Diagramm. Ein Klick auf einen Balken zeigt den Spieler im Spielverlauf                           |
| **Intensivste Abschnitte** | Die intensivsten 1, 3, 5 und 10 Minuten jedes Spielers. Nicht für Annotationen, da durchgehende Zeit nötig ist |
| **Distanzdifferenz**       | Welches Team mehr lief, über das Spiel und alle 5 Minuten. Nur für beide Teams und das ganze Spiel             |

Die Zonen sind Gehen (0–7 km/h), Joggen (7–14), Laufen (14–20), HSR, also schnelles Laufen
(20–25), und Sprint (über 25). Die Höchstgeschwindigkeit muss eine halbe Sekunde gehalten
werden; eine korrigierte Position zählt also nicht als Sprint. Halbzeitpause und Zeit
außerhalb des Spiels zählen nicht, wo der Anbieter sie kennzeichnet, und Lücken in den Daten
ergeben keine Distanz.

### Geschwindigkeitszonen im Spielverlauf

<!-- TODO(screenshot): Speed zones view with a player's areas over the match -->

Klicke unter **Geschwindigkeitszonen** auf den Balken oder Namen eines Spielers. Jeder Punkt im
Diagramm darunter steht für fünf Minuten am Stück, alle 10 Sekunden einer, und die Zonen sind
von langsam nach schnell gestapelt. Zeige darauf, um die fünf Minuten abzulesen. Ein weiterer
Klick auf den Balken schließt es.

- **Absolute Distanz (m)** zeigt, wann der Spieler mehr oder weniger lief: Der Umriss ist die
  Distanz in diesen fünf Minuten.
- **Relativer Anteil (%)** zeigt, woraus sie bestand. Der Umriss liegt immer bei 100 %, ein
  Rückgang der Distanz ist also nur in Metern zu sehen.
- In den ersten und letzten 2,5 Minuten einer Halbzeit oder der Einsatzzeit eines Spielers
  verläuft das Diagramm waagerecht: Es zeigt die ersten oder letzten vollen fünf Minuten. Eine
  gestrichelte Linie markiert die Halbzeitpause. Eine CSV nennt keine Halbzeiten und hat daher
  keine Linie.
- Der Spieler muss mindestens 95 % der fünf Minuten erfasst sein, sonst hat das Diagramm eine
  Lücke.
- Nicht für Annotationen, da durchgehende Zeit nötig ist.

### Intensivste Abschnitte

<!-- TODO(screenshot): Most demanding passages table with a passage open -->

Die größte Distanz und die größte Distanz über 20 km/h, die ein Spieler in beliebigen 1, 3, 5
und 10 Minuten am Stück zurücklegte, in Metern pro Minute. Ein Abschnitt kann jederzeit
beginnen, nicht nur zur vollen Minute. Die beiden Höchstwerte liegen oft zu verschiedenen
Zeiten. Ein Klick auf eine Zahl spielt den Abschnitt ab.

- Der Spieler muss mindestens 95 % des Abschnitts erfasst sein. Ein Strich heißt, dass es
  keinen solchen Abschnitt gibt, etwa bei einem späten Einwechselspieler.
- Kein Abschnitt geht über die Halbzeitpause. Eine CSV nennt keine Halbzeiten: Wurde die Pause
  aus der Datei geschnitten, kann ein Abschnitt beide Halbzeiten verbinden.
- Höchstwerte schwanken von Spiel zu Spiel, über 20 km/h am stärksten. Nimm ein einzelnes
  Spiel nicht als Trainingsziel und vergleiche keine Anbieter damit.

### Ein Spieler

Klicke auf den Namen eines Spielers. Kreuze **Nur passende Annotationen** an, um nur die Zeit
der Annotationen im Filter zu zählen, mit einer Zeile pro Kategorie oder Unterkategorie. Eine
Annotation mit Team zählt nur für die Spieler dieses Teams.

- **Gültige Zeit** ist die Zeit, in der der Spieler tatsächlich erfasst wurde.
- **Pro gültiger Minute** vergleicht die Intensität, **Gesamt** den Umfang: 120 m Sprint sind
  in 8 Minuten 15 m/min, 60 m in 2 Minuten aber 30 m/min.
- Zeilen können sich zeitlich überlappen. Die Summe zählt gemeinsame Zeit einmal und kann
  daher kleiner sein als alle Zeilen zusammen.
- Ein Klick auf den Namen einer Zeile spielt ihre Clips ab, ein Klick auf eine Anzahl jede
  einzelne Aktion.

### Beschleunigungen, Abbremsungen und Richtungswechsel

Sie werden aus den Positionen des Spielers berechnet, umgerechnet auf 10 pro Sekunde. Für ACC
und DEC werden die Positionen geglättet (Gauß, σ = 60 ms) und die Geschwindigkeit über 0,3
Sekunden gemittelt. COD vergleicht ohne Glättung die Sekunde vor einer Wende mit der danach.

| Zahl    | Definition                                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ACC** | Die Geschwindigkeit steigt mindestens 0,5 s lang um mehr als 3 m/s²                                                                                                                         |
| **DEC** | Die Geschwindigkeit fällt mindestens 0,5 s lang um mehr als 3 m/s²                                                                                                                          |
| **COD** | Die Laufrichtung dreht sich in etwa 2 Sekunden um mehr als 45°, mit mindestens 3 m/s davor und 2 m/s danach. Kurvenläufe können mitzählen, ein Stopp mit anschließender Drehung kann fehlen |

Diese Zahlen sind noch nicht mit einer unabhängigen Messung verglichen. Prüfe sie im Video und
vergleiche damit keine Anbieter oder Geräte.

Ein Strich bedeutet, dass die Daten die Zählung nicht erlauben; der Grund steht daneben, zum
Beispiel weniger als 10 Positionen pro Sekunde. Eine CSV nennt keine Einheit. Bestätige
deshalb zuerst, dass die Positionen in Metern sind.

## Spieler-Heatmap

Wähle links einen Spieler. Beide Teams greifen nach rechts an.

- **Heatmap** zeigt, wo der Spieler war. **Glättung** bestimmt, wie fein die Karte ist.
- **Bereiche** zeigt, welchen Teil der gültigen Zeit der Spieler in einem Bereich verbrachte.
  Klicke auf die Kanäle oder ziehe eigene Bereiche auf dem Spielfeld; wo sie sich überlappen,
  zählt die Zeit einmal. Ein Klick auf den großen Anteil spielt jeden Aufenthalt ab. **Genauer
  Bereich** nimmt Koordinaten und Videobilder an.

Die beiden Schaltflächen über der Karte kopieren das Bild oder speichern es als PNG-Datei.

![Spieler-Heatmap mit Spielerliste links und Glättungsregler darunter](../../../../assets/player_heatmap.png)

![Spieler-Heatmap in der Bereichsansicht mit hervorgehobenem Anteil auf dem rechten Flügel](../../../../assets/player_areas.png)

## Zeiträume oder Spieler vergleichen

Wähle bei einem geöffneten Spieler unter Physische Metriken oder Spieler-Heatmap oben rechts:

- **Zeiträume vergleichen** zeigt denselben Spieler in zwei Zeiträumen, zuerst in den beiden
  Halbzeiten.
- **Spieler vergleichen** zeigt zwei Spieler im selben Zeitraum. Sie können aus beiden Teams
  kommen und zählen jeweils in den Annotationen ihres eigenen Teams.
- **Einzeln** führt zu einem Spieler zurück.

Ein Klick auf einen Namen oder Zeitraum über dem Ergebnis ändert ihn. Ein Zeitraum ist eine
Spielzeit wie die erste Halbzeit oder 15′ – 30′, eine Annotation wie Build-up oder beides. Der
Pfeil neben einer Annotation öffnet, was darunter liegt. Der Filter der Zeitleiste bleibt, wie
er ist.

Die letzte Spalte ist die zweite Seite minus die erste. Beispiel: Lin Yuan läuft 4.600 m in 40
Minuten, Wu Chen 3.600 m in 30. Wu Chen läuft insgesamt 1.000 m weniger, aber 5 m mehr pro
gültiger Minute.

In den Physischen Metriken ist der bessere Wert jeder Zeile **fett**: der höhere, bei Distanzen,
Beschleunigungen, Abbremsungen und Richtungswechseln. Eine Anzahl ist nur fett, wenn diese
Seite auch pro Minute mehr hat; mehr Spielzeit allein genügt also nicht.

Lässt sich eine Seite nicht messen, steht dort ein Strich mit dem Grund. Zwei Heatmaps zeigen
keine Differenz, wenn die Daten die Angriffsrichtung nicht nennen. Ein Klick auf eine Zeit oder
Anzahl spielt die Clips ab.

## Reliabilitätsanalyse

<!-- TODO(screenshot): Reliability analysis result with the confusion matrix -->

Misst, wie weit Codierer desselben Videos übereinstimmen.

1. Jeder Codierer exportiert
   [Annotationen Bild für Bild](/DataballPro/de/sharing/export/) als CSV.
2. Wähle, was verglichen wird: Label, Kategorie oder Unterkategorie.
3. Bei zwei Codierern lädst du die Dateien als **Bewerter A** und **Bewerter B** und klickst
   auf **Kappa berechnen**. Ab dreien öffnest du **Mehrere Bewerter — Fleiss' κ**, fügst alle
   Dateien hinzu und klickst auf **Berechnen**.

| Ergebnis                        | Bedeutung                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Kappa**                       | Übereinstimmung über den Zufall hinaus: Cohens κ mit 95-%-Konfidenzintervall bei zwei Codierern, Fleiss' κ bei mehr                                                                       |
| **Konfusionsmatrix**            | Welche Codes die beiden Codierer verwechseln                                                                                                                                              |
| **Ereigniserkennung**           | Ob überhaupt annotiert wurde, unabhängig vom Code. PABAK, Prävalenz und Bias erklären ein niedriges κ trotz hoher Übereinstimmung: eine Klasse überwiegt, oder ein Codierer markiert mehr |
| **Zeitliche Überlappung (IoU)** | Wie gut die markierten Zeiten der beiden Codierer übereinanderliegen                                                                                                                      |

Ein Bild ohne jede Annotation zählt als Übereinstimmung, bei totem Ball aber gar nicht. Das
steht in der Spalte `ball_status`, die der Export schreibt, wenn die Tracking-Daten einen
Ballstatus haben. Fehlt sie, exportiere die Datei neu. Widersprechen sich die Dateien, prüfe,
ob alle Projekte dieselben Tracking-Daten und dieselbe Synchronisierung verwenden.
