---
title: 'Analysewerkzeuge'
description: 'Reliabilitätsanalyse, deskriptive Statistik, Ereignisverteilung, physische Kennzahlen und Heatmaps.'
---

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

Fasst die Annotationen der Zeitleiste oder die Ereignisdaten des Pakets
zusammen. Wähle eine **Datenquelle**: **Meine Annotationen**, **FIFA-Phasen**,
**FIFA-Ereignisse** oder **FIFA-Spieler** unter **Annotationen der Zeitleiste**,
oder **Ereignisdaten** unter **Daten aus dem Paket**. Den Unterschied erklärt
„FIFA-Ereignisse und Ereignisdaten“ unter
[Tracking-Daten importieren](/DataballPro/de/tracking/importing/).

- **Sunburst Chart**: Visualisiert die hierarchische Verteilung deiner Annotationen (z. B. Category → Subcategory → Label) mit interaktiven Tooltips und Anteilsaufschlüsselungen.
- **Sankey Diagram**: Verfolgt chronologische Zustandsübergänge und Ereignisabläufe über das gesamte Spiel hinweg, um taktische Muster und sequenzielle Abhängigkeiten zu erkennen.
- Beide Visualisierungen unterstützen interaktive Knoten/Verbindungen und können als hochauflösende PNG- oder SVG-Dateien exportiert werden.

![Ein Sunburst-Diagramm der Spielannotationen mit den Kategorien innen und den Labels außen](../../../../assets/sunburst.png)

![Ein Sankey-Diagramm der Übergänge zwischen den vier Spielphasen](../../../../assets/transition_sankey.png)

## Ereignisverteilung

Visualisiert die räumliche Verteilung der primären Tracking-Ereignisse (`pass`, `shot`, `dribble`, `tackle`) aus den `databallpy_event`-Feldern:

- **Schematische Platzabbildung**: Zeichnet einen horizontalen schematischen Platz mit Streupunkten der Ereignisse, farblich nach Ereignistyp codiert.
- **Häufigkeiten**: Zeigt die Häufigkeit jedes der vier primären Ereignistypen an.
- **Interaktiver Tooltip**: Beim Überfahren eines Ereignispunkts werden Ereignistyp, Mannschaft, Spieler und Zeit (`MM:SS`) angezeigt.
- **Interaktive Legende**: Ein Klick auf einen Ereignistyp in der Legende schaltet dessen Sichtbarkeit auf der Platzabbildung um, deaktivierte Beschriftungen werden abgedunkelt.
- **Filter**: Ereignisse nach Team, Category, Subcategory und Label filtern, um die Analyse einzugrenzen.
- **Team-Zuordnung**: Wenn die Daten den beteiligten Spieler benennen, wird das Ereignis an dessen Position platziert und ihm zugeschrieben. Andernfalls wird es am Ball platziert und der wahrscheinlichsten Mannschaft zugeschrieben — bei Pässen und Dribblings anhand des **Ballbesitzes**, bei Torschüssen anhand der **Angriffsrichtung (Spielfeldseite)** — und anschließend dem nächstgelegenen Spieler dieser Mannschaft. So wird vermieden, dass ein Ereignis in umkämpften Momenten fälschlich dem näheren Gegenspieler zugeschrieben wird.

![Die Ereignisverteilung mit Pässen, Schüssen, Dribblings und Tacklings auf dem Platz und ihrer Anzahl darüber](../../../../assets/event_distribution.png)

## Physische Kennzahlen

Berechnet physische Leistungskennzahlen der Spieler (zurückgelegte Distanz, Geschwindigkeit usw.) auf Basis der Tracking-Daten.

## Spieler-Heatmap

Erzeugt Aktivitätszonen-Heatmaps für Spieler auf Basis der Tracking-Daten.

![Eine Spieler-Heatmap mit dem Schieberegler Bandwidth oben rechts](../../../../assets/player_heatmap.png)
