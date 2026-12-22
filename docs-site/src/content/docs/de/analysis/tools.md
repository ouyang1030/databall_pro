---
title: 'Analysewerkzeuge'
description: 'Reliabilitätsanalyse, deskriptive Statistik, Ereignis-Explorer, physische Kennzahlen und Heatmaps.'
---

Deskriptive Statistik, Ereignis-Explorer, Physische Metriken, Spieler-Heatmap und Reliabilitätsanalyse stehen in der Titelleiste unter **Einstellungen & Werkzeuge**.

<!-- TODO(screenshot): Reliability analysis result with the confusion matrix -->

## Reliabilitätsanalyse

Bewertet die Übereinstimmung zwischen Beurteilern, die dasselbe Video annotiert haben. Exportiere die Arbeit jedes Beurteilers über **Data Export (annotations)** und lade die CSV-Dateien hier.

**Zwei Beurteiler — Cohens κ**

1. Ziehe die CSV jedes Beurteilers auf die Karte **Rater A** / **Rater B**. Eine geladene Karte zeigt ein Tabellensymbol und den Dateinamen; halte die Maus darüber und klicke auf das **✕** in der Ecke, um eine versehentlich ausgewählte Datei zu entfernen.
2. Wähle die **Zielspalte** für die Übereinstimmungsberechnung (label, category oder subcategory).
3. **Analyze agreement** meldet Cohens κ mit einem Bootstrap-95-%-Konfidenzintervall, die beobachtete Übereinstimmung, eine Konfusionsmatrix und eine Interpretationsstufe (von _poor_ bis _almost perfect_). Frames, die keiner der beiden Beurteiler in der Zielspalte annotiert hat, zählen als Übereinstimmung beim Hintergrund; bei totem Ball werden sie nicht berücksichtigt. Ein Frame, den nur ein Beurteiler annotiert hat, zählt als Abweichung, auch bei totem Ball.
4. Für Präsenz-vs.-Abwesenheit-Ereigniskodierung werden zusätzlich die **Ereigniserkennungs**-Kennzahlen angezeigt — PABAK, Prevalence und Bias —, die das „Kappa-Paradoxon“ diagnostizieren (eine hohe Prevalence bedeutet, dass die Hintergrundklasse dominiert; ein hoher Bias bedeutet, dass ein Beurteiler übermäßig markiert). Sie verwenden dieselben Frames wie κ. Außerdem wird die **zeitliche Überlappung (IoU)** zwischen den markierten Bereichen der beiden Beurteiler angezeigt.

Toter Ball, einschließlich der Halbzeitpause und der Zeit vor und nach dem Spiel, wird anhand der Spalte `ball_status` in den exportierten CSV-Dateien erkannt. Die Spalte ist vorhanden, wenn die Tracking-Daten des Projekts den Ballstatus enthalten, und hängt von der Video-Synchronisierung des Projekts ab. Dateien aus älteren Versionen enthalten sie möglicherweise nicht; exportiere sie in diesem Fall erneut. Das Ergebnis zeigt, wie viele Frames nicht berücksichtigt wurden. Du wirst gewarnt, wenn keine Datei die Spalte enthält oder wenn die Dateien nicht übereinstimmen. Prüfe bei Abweichungen, ob alle Projekte dieselben Tracking-Daten und dieselbe Synchronisierung verwenden.

**Drei oder mehr Beurteiler — Fleiss' κ**

Erweitere **Multiple raters — Fleiss' κ** und verwende **Choose CSV files**, um für dasselbe Video die Frame-genaue Annotations-CSV jedes Beurteilers hinzuzufügen. Ausgewählte Dateien erscheinen als gestapelte Dokumentkacheln in der Box (bei mehreren überlappend), mit der Anzahl daneben; das **✕** rechts leert die gesamte Auswahl. Du kannst Dateien nach und nach hinzufügen — sie sammeln sich an und werden nach Namen dedupliziert. Sobald mindestens drei Dateien geladen sind, berechnet **Compute** das um den Zufall bereinigte Fleiss' κ über alle Beurteiler hinweg. Frames bei totem Ball, die niemand annotiert hat, werden nicht berücksichtigt. Nutze die Kopieren-Schaltfläche am Ergebnis, um die Werte in die Zwischenablage zu legen.

## Deskriptive Statistik

Fasst die Annotationen der Zeitleiste oder die Ereignisdaten des Anbieters
zusammen. Wähle eine **Datenquelle**: **Meine Annotationen**, **FIFA-Phasen**,
**FIFA-Ereignisse** oder **FIFA-Spieler** unter **Annotationen der Zeitleiste**,
oder **Ereignisdaten** unter **Anbieter-Daten**. Den Unterschied erklärt
„FIFA-Ereignisse und Ereignisdaten“ unter
[Tracking-Daten importieren](/DataballPro/de/tracking/importing/).

Die Diagramme zählen die Annotationen, die der Filter der Zeitleiste durchlässt.
**Filter ändern** öffnet ihn; jede Änderung gilt auch für die Zeitleiste. Zur
Wahl stehen nur die dort gewählten Annotationsquellen. Für Ereignisdaten gelten
nur Team und Zeitraum des Filters; die übrigen Bedingungen sind gestrichelt
umrandet, sie beeinflussen dieses Ergebnis nicht. Siehe „Suchen und filtern“ unter
[Die Zeitleiste](/DataballPro/de/annotation/timeline/).

- **Verteilung** (Sunburst) zeigt, wie viel jede Gruppe ausmacht, z. B. Category → Subcategory → Label. Die Liste daneben ist nach Größe geordnet. Klicke auf eine Gruppe, um sie zu öffnen; der Pfad darüber nennt die Anzahl jeder Ebene, und auf die letzte beziehen sich die Anteile. Ein Klick auf den Pfad oder die Mitte führt zurück.
- **Übergänge** (Sankey) zeigt, was worauf folgt. Die Liste ist nach Ausgangspunkt gruppiert, und die Anteile jeder Gruppe ergeben 100 %. Sie ist immer vollständig, das Diagramm zeichnet die häufigsten. Ihre Anzahl, den größten Abstand und das Zusammenfassen gleicher Zustände änderst du über die Schaltfläche mit dem Abstand.
- Bei einzelnen Abschnitten angekommen, spielst du sie unter der Liste ab, während das Diagramm stehen bleibt.

![Ein Sunburst-Diagramm der Spielannotationen mit den Kategorien innen und den Labels außen](../../../../assets/sunburst.png)

![Ein Sankey-Diagramm der Übergänge zwischen den vier Spielphasen](../../../../assets/transition_sankey.png)

## Ereignis-Explorer

Zeigt, wo Pässe, Schüsse, Dribblings und Tacklings stattfinden, und welche Pässe ihr Ziel erreichen. Grundlage sind die Ereignisse deiner Tracking-Daten.

Die erste Ansicht zeichnet die vier Typen in eigenen Farben. Die Zahlen darüber sind zugleich Schalter: Ein Klick blendet den Typ aus oder ein. Die Liste rechts enthält alle Ereignisse, auch die ohne Position, deren Anzahl unter dem Platz steht.

Klicke auf einen Punkt oder eine Zeile der Liste, um das Ereignis mit bis zu 3 Sekunden davor und danach anzusehen. Das geht bei allen vier Typen.

![Die Ereignisverteilung mit Pässen, Schüssen, Dribblings und Tacklings auf dem Platz und ihrer Anzahl darüber](../../../../assets/event_distribution.png)

Über **Filter ändern** wählst du Team, Zeit, Annotationen oder Zusatzlabels. Es ist der eine Filter des Projekts, die Zeitleiste ändert sich also mit.

### Wessen Annotationen zählen

Mit **Nur passende Annotationen** bleiben die Ereignisse, die während dieser Annotationen stattfinden. Die Option erscheint, sobald der Filter eine Annotation oder ein Zusatzlabel nennt. Solange sie aus ist, sind diese Bedingungen gestrichelt umrandet und beeinflussen das Ergebnis nicht. Wähle dann, wessen Annotationen zählen:

- **Eigenes Team**: die Annotationen des Teams am Ball und die ohne Team.
- **Gegner**: nur die Annotationen des anderen Teams. Wähle zum Beispiel das Heimteam und den Block des Gegners, um zu sehen, wie das Heimteam dagegen passt.
- **Beide Teams**: alle.

Die Zahl hinter jeder Auswahl sagt, wie viele Annotationen sie umfasst. Mit einer Annotation des Gegners im Filter kann die Zeitleiste melden, dass nichts passt, weil sie nur das gewählte Team zeigt.

### Pässe

Wechsle zu **Pässe**, um Startpunkte, Endpunkte oder Wege zu sehen. Beide Teams greifen nach rechts an.

1. Die Schaltflächen **Von** und **Nach** nennen ihre aktuelle Bedingung. Dort wählst du ein Drittel, einen Kanal oder einen Strafraum, gibst Koordinaten ein oder zeichnest einen Bereich auf den Platz. **Außerhalb** kehrt die Auswahl um. Die Schaltflächen darunter enthalten häufige Fragen, etwa Pässe ins Angriffsdrittel; sie setzen Von und Nach, ein zweiter Klick nimmt das zurück.
2. Die Tabelle zählt angekommene, fehlgeschlagene und unbekannte Pässe. Die **Passquote** ist der Anteil der angekommenen an den Pässen mit bekanntem Ausgang. Abseitspässe zählen hier als fehlgeschlagen; die Deskriptive Statistik und die Exporte behalten den Wert des Anbieters. Bei weniger als 10 bekannten Ausgängen ist die Passquote blasser. **Abgedeckte Zeit** ist die Spielzeit des gewählten Bereichs ohne Halbzeitpause; **Pässe pro Minute** teilt alle Pässe durch sie, ohne gewähltes Team die beider Teams. Beide fehlen, wenn die Daten Beginn und Ende der Halbzeiten nicht nennen.
3. Klicke auf eine Zahl, um nur diese Pässe auf der Karte, in der Liste und im Video zu sehen. Die Zahlen bleiben gleich.
4. Klicke auf einen Pass in der Liste oder auf der Karte, um ihn mit bis zu 3 Sekunden davor und danach anzusehen. **Raumgewinn nach vorn** gibt an, um wie viele Meter der Ball der gegnerischen Torlinie näher kam; ein Minus ist ein Rückpass.

### Vergleichen

**Vergleichen** hält die aktuellen Bedingungen als Zeile A fest. Der Filter öffnet sich, und was du dort änderst, ist B. Passgeber und Bereiche gelten für beide, und die letzte Spalte zeigt B − A. **Durch B ersetzen** übernimmt die jetzigen Bedingungen für A. Das × in Zeile A beendet den Vergleich, die Bedingungen von B bleiben.

### Was deine Daten beantworten können

| Daten             | Ausgang                                             | Endpunkte                            |
| ----------------- | --------------------------------------------------- | ------------------------------------ |
| Opta F24, FIFA    | angekommen, fehlgeschlagen, unbekannt               | ja, soweit erfasst                   |
| Match-XML mit TGV | nur angenommen oder geblockt, daher keine Passquote | nur bei angenommenen Pässen          |
| CSV               | keiner                                              | keine; nur gezeichnete Startbereiche |

Eine CSV nennt kein Team für einen Pass. Das Team ergibt sich bei Pässen und Dribblings aus dem **Ballbesitz** und bei Schüssen aus der **Angriffsrichtung**.

## Physische Kennzahlen

Berechnet physische Leistungskennzahlen der Spieler (zurückgelegte Distanz, Geschwindigkeit usw.) auf Basis der Tracking-Daten. **Spieler** zeigt für jeden Spieler die Gesamtdistanz, die Distanz in fünf Geschwindigkeitszonen sowie die höchste und die mittlere Geschwindigkeit in km/h. Die höchste Geschwindigkeit ist die höchste, die eine halbe Sekunde lang gehalten wurde; eine von einem Bild zum nächsten korrigierte Position zählt daher nicht als Sprint. Die größte Gesamtdistanz steht zuerst; ein Klick auf eine Überschrift sortiert danach. **Geschwindigkeitszonen** vergleicht die Zonen im Diagramm, **Distanzdifferenz** zeigt, welches Team mehr gelaufen ist und um wie viel, über das Spiel und alle 5 Minuten. Dafür braucht es beide Teams und das ganze Spiel.
Es zählt nur die Spielzeit: Halbzeitpause sowie die Zeit vor und nach dem Spiel bleiben außen vor, sofern die Anbieter-Daten sie kennzeichnen. In Datenlücken wird keine Distanz ergänzt.

### Ein Spieler nach Spielsituation

Klicke in der Tabelle auf den Namen eines Spielers. Neben dem Titel kannst du zu einem anderen Spieler wechseln, und **‹ Physische Metriken** führt zur unveränderten Tabelle zurück.

1. Zu Beginn gilt das ganze Spiel. Mit **Filter ändern** wählst du Team, Zeit, Annotationen oder Zusatzmerkmale. Es ist der gemeinsame Filter des Projekts, die Zeitleiste ändert sich also mit.
2. Aktiviere **Nur passende Annotationen**, um nur die Zeit dieser Annotationen zu zählen, mit einer Zeile je Kategorie oder Unterkategorie. Die Option erscheint, sobald der Filter eine Annotation oder ein Zusatzmerkmal enthält. Eine Annotation mit Team zählt nur für die Spieler dieses Teams.
3. **Gültige Zeit** ist die Zeit, in der der Spieler tatsächlich erfasst wurde. Distanzen lassen sich zwischen Metern pro gültiger Minute (m/min) und Gesamtmetern umschalten. Beispiel: 120 m HSR und Sprint in 8 Minuten sind 15 m/min, 60 m in 2 Minuten sind 30 m/min.
4. Zeilen können sich zeitlich überschneiden. Die Gesamtzeile zählt gemeinsame Zeit einmal, daher ergibt die Summe der Zeilen nicht die Gesamtzeile.
5. Wie du mit einer anderen Zeit oder einem anderen Spieler vergleichst, steht unten unter „Zeiträume oder Spieler vergleichen“.

Klicke auf den Namen einer Zeile, um ihre Abschnitte zu sehen, oder auf eine Anzahl, um jede Aktion anzusehen. Eine Vorschau zeigt bis zu 3 Sekunden vor und nach der Spitze.

### Zeiträume oder Spieler vergleichen

Ist ein Spieler geöffnet, stehen oben rechts **Zeiträume vergleichen** und **Spieler vergleichen**, auch in der Spieler-Heatmap. Das Ergebnis erscheint, sobald du gewählt hast; Esc bricht ab.

- **Zeiträume vergleichen** stellt zwei Zeiten oder zwei Arten von Annotationen desselben Spielers nebeneinander. **Erste gegen zweite Halbzeit** stellt auch die Zeitleiste auf die zweite Halbzeit. **Andere Zeit oder Annotation…** behält die jetzigen Bedingungen und öffnet **Filter ändern** für die andere Seite, der die Zeitleiste folgt. Bei Annotationen zählt nur deren Zeit, wenn **Nur passende Annotationen** aktiviert ist.
- **Spieler vergleichen** listet die Spieler des Spiels; suche nach Name oder Nummer. Für beide gilt derselbe Filter, und die Auswahl ändert die Zeitleiste nie. Nennt der Filter nur ein Team, klicke am Ende der Liste auf **Beide Teams zeigen**, um einen Gegner zu wählen; die Zeitleiste zeigt dann ebenfalls beide Teams.

Jede Zeile des Ergebnisses ist eine Messgröße. Die letzte Spalte ist die zweite Seite minus die erste, und ihre Überschrift nennt das auch so, zum Beispiel Wu Chen − Lin Yuan. **Pro gültiger Minute** vergleicht die Intensität, **Gesamt** den Umfang. Beispiel: Lin Yuan läuft 4.600 m in 40 Minuten, Wu Chen 3.600 m in 30. Wu Chen läuft insgesamt 1.000 m weniger, pro gültiger Minute aber 5 m mehr.

- Klicke auf den Namen der zweiten Seite, um Spieler oder Zeit zu wechseln. **Als Bezug verwenden…** macht die zweite Seite zur ersten und lässt dich eine andere wählen.
- Klicke auf eine gültige Zeit oder eine Anzahl, um die Abschnitte dieser Seite anzusehen. Die Zeilen nach Annotation stehen unter der Tabelle, für jede Seite einzeln.
- Lässt sich eine Seite nicht messen, stehen dort ein Strich und der Grund, und es gibt keine Differenz.
- Zwei Spieler verschiedener Teams verwenden beim Vergleich nach Annotationen jeweils die ihres eigenen Teams und die ohne Team. Ein Hinweis sagt dir, wenn sich die Zeiten unterscheiden.
- **Vergleich beenden** führt zum ersten Spieler zurück, der Filter bleibt, wie er ist. Der Vergleich endet auch, wenn du das Fenster schließt oder die Tracking-Daten wechselst.

### Beschleunigungen, Abbremsungen und Richtungswechsel

Diese drei Zählungen sind **experimentell** und wurden noch nicht mit einer unabhängigen Messung verglichen. Prüfe sie am Video und vergleiche damit keine Anbieter oder Geräte.

- **ACC / DEC**: Die Laufgeschwindigkeit ändert sich mindestens 0,5 s lang um mehr als +3 oder weniger als −3 m/s². Eine gleichmäßige Kurve zählt nicht.
- **COD-Kandidaten**: Die Laufrichtung ändert sich innerhalb von etwa 2 Sekunden um mehr als 45°, mit mindestens 3 m/s davor und 2 m/s danach. Version 1.1 verfeinert Winkel und Zeitpunkt anhand der Laufbahn jeweils eine Sekunde vor und nach der Wende. Bei erneuter Berechnung kann die Anzahl steigen. Bogenläufe können enthalten sein, ein Stopp mit anschließender Drehung kann fehlen.

Fahre über **Experimentell**, um Methode und Abtastrate zu sehen, und über eine Anzahl, um die auswertbare Zeit zu sehen. Ein Strich bedeutet, dass keine Auswertung möglich war. Der Grund steht dahinter: keine gültigen Trackingdaten, eine zu niedrige Abtastrate (nötig sind mindestens 10 Hz) oder eine zu kurze Zeit. Eine 0 bedeutet, dass nichts gefunden wurde.

CSV-Dateien enthalten keine Einheit. Nach jedem Öffnen dieser Ansicht bestätigst du deshalb zuerst, dass die Positionen in Metern vorliegen.

## Spieler-Heatmap

Links stehen die Spieler nach Team. Klicke auf einen, um die Heatmap zu sehen, oder wechsle mit den Pfeiltasten nach oben und unten. Beide Teams greifen nach rechts an. **Glättung** bestimmt, wie fein die Karte ist, **Kopieren** und **Speichern** exportieren das Bild.

**Bereiche** misst, wie lange sich ein Spieler in einem Bereich aufhält. Zuerst ist der Kanal gewählt, in dem der Spieler am längsten war. Klicke auf Kanäle neben oder auf dem Platz und ziehe eigene Bereiche auf; ohne Bereich gilt der ganze Platz. Der große Anteil gilt für alle Bereiche zusammen und bezieht sich auf die gültige Zeit; Zeit in zwei überlappenden Bereichen zählt einmal. Darunter steht der Anteil jedes Bereichs. Ein Klick auf den großen Anteil zeigt jeden Aufenthalt, × entfernt einen Bereich. Koordinaten und Videobilder gibst du unter **Genauer Bereich** ein.

**Zeiträume vergleichen** und **Spieler vergleichen** gibt es unter **Heatmap** und **Bereiche**; siehe oben „Zeiträume oder Spieler vergleichen“. Hier vergleichen sie den Zeitanteil im Bereich. Für beide Karten gelten dieselben Bereiche, dieselbe Glättung und dieselben Farben. Du siehst sie nebeneinander oder als Differenz; deren Legende sagt, welche Farbe mehr von wem bedeutet. Unter **Bereiche** kannst du auch zwei Abschnitte von Videobildern vergleichen. Nennen die Daten die Angriffsrichtung eines Spielers nicht, lässt sich seine Karte nicht an der des anderen ausrichten: Du siehst beide Karten, aber keine Anteile und keine Differenz.

![Eine Spieler-Heatmap mit dem Schieberegler Bandwidth oben rechts](../../../../assets/player_heatmap.png)
