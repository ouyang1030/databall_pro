---
title: 'Die Zeitleiste'
description: 'Nach Quelle, Team, Zeitraum und Zusatzmerkmalen filtern, Clips aus der Matrix oder einem Diagramm abspielen, Tags ändern und Überlappungen prüfen.'
---

## Funktionen der Zeitleiste

- **Playhead**: Eine rote vertikale Linie, die die aktuelle Bildposition anzeigt
- **Annotationsspuren**: Annotationsclips werden standardmäßig nach Kategorie
  gruppiert. Die Überschrift über der linken Spurliste nennt die Gruppierung.
  Ein Klick wechselt zwischen Kategorie- und Unterkategorie-Zeilen, wenn dein
  Schema Unterkategorien hat: wenn das Code Window Tag-Schaltflächen mit
  Kategorie und Unterkategorie hat oder Annotationen des Projekts schon eine
  Unterkategorie haben, etwa nachdem ein Layout mit nur einer Ebene geladen
  wurde. Jedes Projekt merkt sich seine Wahl. Mit nur einer Ebene zeigt die
  Überschrift **Kategorie** und wechselt nicht. Das Wechseln der Zeilenansicht
  ändert weder das Annotationslabel noch den Bildbereich. Eine importierte
  FIFA-Zeitleiste bringt eigene Zeilen mit, die unverändert bleiben (siehe
  „FIFA-Zeilen“ unten).
- **Lineal**: Anzeige der Bildnummer-/Zeitskala
- **Zoom**: Anpassung der Zoomstufe der Zeitleiste
- **Lückenebene**: Zeigt Lücken in den Tracking-Daten an (gelbe Markierungen)
- **Überlappungserkennung**: Optionale blaue Balken markieren zeitliche
  Überlappungen der Annotationen eines Codierers, innerhalb einer Zeile und
  zwischen verschiedenen Zeilen.
- **Suchen und filtern**: Springt zu einer Bildnummer und zeigt nur die
  gewählten Annotationen (siehe „Suchen und filtern“ unten).
- **Matrix**: Zählt die Zusatzmerkmale jeder Zeile in einem eigenen Fenster
  und spielt die Annotationen hinter einer Zahl ab (siehe „Clips aus der
  Matrix abspielen“ unten).

Die Clip-Namen sind in diesem Screenshot ausgeblendet:

![Die Zeitleiste mit vier Annotationsspuren, dem roten Playhead und einem weiß umrandeten ausgewählten Clip](../../../../assets/timeline.png)

## Interaktionen

- Klick auf die Zeitleiste, um zu einem bestimmten Bild zu springen, oder gib
  die Bildnummer unter **Suchen und filtern** ein
- Annotationsclips per Drag & Drop ziehen, um ihren Zeitbereich anzupassen
- Klick auf einen Annotationsclip, um ihn auszuwählen und im Details Panel anzuzeigen

## FIFA-Zeilen

Enthält das Projekt eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/), stehen ihre Phasen in
Zeilen unter deinen eigenen Annotationen. Ereignisse und Spieler der FIFA sind
anfangs ausgeblendet: Wähle sie, auch mehrere zugleich, in **Suchen und
filtern** unter **Quellen**.

Eine FIFA-Zeile enthält eine Art für beide Teams:

- jede Phase hat eine Zeile, in der Reihenfolge der FIFA: zuerst die fünf mit
  Ball (BUILD UP, PROGRESSION, FINAL THIRD, COUNTER ATTACK, ATTACKING
  TRANSITION), dann die fünf ohne Ball (PRESS, BLOCK, COUNTER PRESS, DEFENSIVE
  TRANSITION, RECOVERY);
- jeder Ereignistyp hat eine Zeile, etwa THROW IN;
- jeder Spieler hat eine Zeile, benannt nach Rückennummer und Name, etwa
  `10 Ana`: zuerst die Spieler des Heimteams nach Nummer, dann die des
  Auswärtsteams.

Zuerst kommen die Phasen, dann die Ereignisse, dann die Spieler. Die
Gruppierungsüberschrift wechselt nur deine eigenen Zeilen.

### Warum sich die Phasen eines Teams überlappen

Die Phasen eines Teams können sich über Zeilen hinweg überlappen, weil die FIFA
sie so kodiert. Nach einem Ballverlust ist ein Team oft zugleich in DEFENSIVE
TRANSITION und COUNTER PRESS, und eine Phase kann über einige Sekunden in die
nächste übergehen, etwa von PROGRESSION zu FINAL THIRD. Außerdem lässt die FIFA
vor und nach jeder Phase zwei Sekunden Puffer, die der Import entfernt; die
verbleibenden Überlappungen sind die Kodierung der FIFA und bleiben wie
geliefert. Die **Überlappungserkennung** findet sie: Sie vergleicht die Phasen
eines Teams miteinander, nicht mit denen des anderen Teams oder mit deinen
eigenen Annotationen.

### FIFA-Annotationen im alten Format

FIFA-Annotationen, die mit einer früheren Version von Databallpro importiert
wurden, tragen das Teamkürzel im Zeilennamen, etwa `AAA_BUILD UP`. Sie
erscheinen als gewöhnliche Zeilen, und ein bernsteinfarbenes **i** neben der
Überschrift weist darauf hin. Importiere die Tracking-Daten mit der
FIFA-Zeitleiste erneut: Der neue Import ersetzt sie, danach kannst du sie nach
Quelle und Team filtern.

## Teams

Eine Annotation kann zum Heimteam, zum Auswärtsteam oder zu keinem Team
gehören. FIFA-Annotationen erhalten ihr Team beim Import. Deine eigenen
erhalten es über eine Code-Window-Schaltfläche, die ein Team aufzeichnet, über
eine Team-Schaltfläche oder im Details Panel (siehe „Teams“ auf der Seite
[Code Window](/DataballPro/de/annotation/code-window/)).

Hat eine Annotation des Projekts ein Team, enthält **Suchen und filtern** eine
**Team**-Liste:

- wähle ein Team, um seine Annotationen zu sehen, benannt nach den Teams der
  Tracking-Daten, etwa **Heim (Ajax)**, oder wähle **Beide Teams**;
- eine Annotation ohne Team, etwa der Anstoß der FIFA oder eine eigene, die
  ohne Team aufgezeichnet wurde, erscheint bei beiden Teams.

Werden beide Teams gezeigt, nimmt ein Clip mit Team die Farbe seines Teams an,
Rot für Heim und Blau für Auswärts, wie auf dem Spielfeld; ein Clip ohne Team
behält die Farbe seines Tags. Eine Zeile kann Clips beider Teams enthalten;
fahre über einen Clip, um sein Team zu sehen.

## Suchen und filtern

Klicke in der Werkzeugleiste der Zeitleiste auf **Suchen und filtern**.

**Zu einem Bild springen**: Gib die Bildnummer ein und drücke **Enter**. Dafür
muss ein Video geladen sein.

**Annotationen filtern**: Durchsuche die Liste per Texteingabe oder wähle direkt
daraus. Oben legst du fest, was du sehen willst, soweit das Projekt es hat:

- **Quellen**, in einem Projekt mit importierter FIFA-Zeitleiste: **Meine
  Annotationen**, **FIFA-Phasen**, **FIFA-Ereignisse** und **FIFA-Spieler**.
  Wähle eine oder mehrere; anfangs sind deine Annotationen und die FIFA-Phasen
  gewählt.
- **Team**, wenn Annotationen ein Team haben (siehe „Teams“ oben).
- **Zeitfilter**, wenn die Tracking-Daten den Beginn beider Halbzeiten
  enthalten: eine Halbzeit oder eine Viertelstunde. Eine Annotation gehört zu
  dem Zeitraum, in dem sie beginnt.

Die Listen darunter enthalten die verbleibenden Annotationen:

- **Annotationen** zeigt die verwendeten Kategorien, Unterkategorien und Labels.
  Zuerst erscheinen nur die Kategorien: Klicke auf den Pfeil am Zeilenende oder
  drücke die Pfeiltaste nach rechts, um eine zu öffnen. Die Suche findet auch,
  was in geschlossenen steckt.
  Eine Kategorie oder Unterkategorie schließt alles darunter ein. Mit
  FIFA-Zeilen haben deine Annotationen und die der FIFA getrennte Listen.
- **Zusatzmerkmale** folgen der Reihenfolge der Zusatzmerkmal-Schaltflächen im
  Code Window. **(Keine)** findet Annotationen ohne Eintrag in dieser Gruppe.
- **Mit Notizen** und **Ohne Endframe** finden Annotationen, die du kommentiert
  oder nicht abgeschlossen hast.

Von den gewählten Kategorien, Unterkategorien und Labels genügt ein Treffer,
ebenso innerhalb einer Zusatzmerkmal-Gruppe. Alles andere muss gemeinsam
zutreffen. Wähle zum Beispiel **Spielaufbau**, in der Gruppe **Seite** die Werte
**Links** und **Rechts** und unter **Ergebnis** den Wert **Erfolgreich**: So
findest du den erfolgreichen Spielaufbau auf beiden Seiten.

Solange ein Filter aktiv ist, zeigt ein Zähler am Symbol, wie viele Einträge du
gewählt hast, und eine Zeile über den Spuren nennt sie. Mit × entfernst du einen
einzelnen Eintrag, mit **Alle entfernen** den ganzen Filter.

Die Matrix und die Überlappungserkennung berücksichtigen nur passende
Annotationen. Ein ausgewählter Clip oder eine laufende Aufnahme kann trotz
des Filters sichtbar bleiben. Zeilen ohne passenden Clip werden ausgeblendet;
passt kein Clip, sagt es die Spurliste. Jedes Projekt merkt sich seinen Filter.

## Clips aus der Matrix abspielen

<!-- TODO(screenshot): Matrix window with a filter, a highlighted number and the playlist bar -->

1. Klicke in der Werkzeugleiste der Zeitleiste auf das Rastersymbol
   (**Matrix öffnen**) oder wähle **Code → Matrix öffnen**. Die Matrix öffnet
   sich in einem eigenen Fenster, das du auf einen zweiten Bildschirm legen
   kannst. Sie teilt Gruppierung und Filter mit der Zeitleiste: Änderst du sie in
   der Matrix, über die Überschrift oben links oder über **Suchen und
   filtern**, ändert sich auch die Zeitleiste.
2. Lies in einer Zeile ab, wie viele Annotationen das jeweilige Zusatzmerkmal
   tragen. Die Spalten stehen unter ihrer Gruppe, in der Reihenfolge im Code
   Window; eine leere Zelle bedeutet null. Ein Clip kann in mehreren Spalten
   vorkommen. Unter **Gesamt** zählt er in seiner Zeile nur einmal; die
   unterste Zeile summiert jede Spalte. Stehen FIFA-Zeilen neben deinen,
   erhalten deine Annotationen und die der FIFA je eine eigene, nach ihnen
   benannte Summenzeile und werden nie zusammengezählt. Unter **Gruppen** blendest du Spalten
   ein oder aus; jedes Projekt merkt sich die Wahl. Mit **Kopieren** übernimmst
   du die sichtbare Tabelle in die Zwischenablage, etwa für eine
   Tabellenkalkulation. Die Matrix aktualisiert sich, während du annotierst.
3. Klicke auf eine Zahl, um die zugehörigen Clips im Hauptfenster in zeitlicher
   Reihenfolge abzuspielen; die laufende Zahl ist hervorgehoben. Die
   Zeilensumme spielt die ganze Zeile ab, eine Zahl einer Summenzeile ein
   Zusatzmerkmal über die summierten Zeilen. In beiden Fenstern zeigt die Leiste der
   Wiedergabeliste, wo du bist, etwa 2 / 7; ihre Pfeile wechseln zum vorherigen
   oder nächsten Clip, × beendet die Liste.

Jeder Clip läuft von seinem Anfang bis zu seinem Ende. Eine Annotation ohne
Ende läuft von drei Sekunden davor bis drei Sekunden danach. Der laufende Clip
ist ausgewählt: Das Details Panel zeigt ihn, und die
Zusatzmerkmal-Schaltflächen wirken auf ihn. So korrigierst du seine
Zusatzmerkmale beim Ansehen. Die Liste behält die Clips, mit denen sie
begonnen hat; die Zahlen aktualisieren sich.

Nach dem letzten Clip pausiert das Video. Pausieren beendet die Liste nicht.
Sie endet, wenn du den Playhead mehr als eine Sekunde vom Clip wegbewegst,
eine Tag-Änderung beginnst oder ein anderes Projekt öffnest. Ist eine Zahl
ausgegraut, prüfe, ob das Video geladen ist, und schließe eine laufende
Tag-Änderung ab.

## Vom Diagramm zur Zeitleiste springen

Öffne **Einstellungen & Werkzeuge → Deskriptive Statistik**. Die Diagramme
folgen dem Filter der Zeitleiste; **Filter ändern** öffnet dieselbe Auswahl.
Wähle eine **Datenquelle**. Die Liste gruppiert sie: **Annotationen der
Zeitleiste** enthält die im Filter gewählten Quellen, etwa **Meine
Annotationen** oder **FIFA-Phasen**, **Anbieter-Daten** enthält
**Ereignisdaten**. Für Ereignisdaten gelten nur Team und Zeitraum des Filters.
**Ereignisdaten** und
**FIFA-Ereignisse** können dieselbe Aktion beschreiben. Werte die Zahlen
deshalb getrennt aus; siehe „FIFA-Ereignisse und Ereignisdaten“ unter
[Tracking-Daten importieren](/DataballPro/de/tracking/importing/).

- In der **Verteilung** (Sunburst) kannst du bis zu drei Ebenen wählen. Stelle zum
  Beispiel **Ergebnis → Spieler → Ereignistyp** ein. Klicke unter den
  erfolgreichen Aktionen eines Spielers auf den Sektor für Klärungsaktionen,
  um genau diese Clips zu sehen.
- Wähle bei den **Übergängen** (Sankey) eine Ebene und klicke auf eine
  Verbindung. Jeder Clip zeigt einen Übergang von der ersten bis
  zur zweiten Aktion.

Klicke für die Vorschau auf einen Clip. Mit **Fortlaufend abspielen** läuft die
Liste der Reihe nach durch. Bei Punktereignissen siehst du bis zu drei Sekunden
vor und nach dem Ereignis. **Zur Zeitleiste** schließt das Diagramm und hält
das Hauptvideo beim Ereignis, am Anfang der Annotation oder bei der ersten
Aktion des Übergangs an. Eine laufende Wiedergabeliste der Matrix endet dabei.

## Eine Kante am Playhead einrasten lassen

Das Video am gewünschten Bild pausieren und die linke oder rechte Kante einer
abgeschlossenen Annotation ziehen. Innerhalb von 8 px zur roten Linie rastet
die Kante ein; **An Bild N eingerastet** erscheint. Die rechte Kante nach rechts
ziehen, um die Annotation zu verlängern, oder zu einem Bild innerhalb der
Annotation, um sie zu verkürzen. Die linke Kante funktioniert entsprechend; die andere bleibt fest.

Mehr als 12 px von der Linie wegziehen, um die Kante zu lösen, oder **Alt / Option**
gedrückt halten, um das Einrasten vorübergehend auszusetzen. Loslassen speichert
einen einzelnen Undo-Schritt; **Esc** bricht ab. Mindestens ein Bild bleibt erhalten.
Während der Wiedergabe rastet nichts ein.

Wird die Mitte einer Annotation gezogen, verschiebt sich die ganze Annotation
bei gleicher Länge. Kommt ihr Anfang oder Ende der pausierten roten Linie auf
8 px nahe, rastet diese Kante ein und die Annotation folgt: Eine Annotation
über die Bilder 100–200 wird zu 260–360, wenn ihr Anfang an Bild 260
einrastet, oder zu 160–260, wenn ihr Ende einrastet. Eine Punktannotation
rastet direkt auf dem Bild ein. Eine Kante rastet nicht ein, wenn die
verschobene Annotation vor dem ersten Bild beginnen oder nach dem letzten
enden würde.

Wechselt der Playhead das Bild oder beginnt die Wiedergabe während des Ziehens,
wird ohne Einrasten weitergearbeitet. Eine neue Ziehbewegung verwendet das neue
pausierte Bild. Horizontales Scrollen ist beim Ziehen möglich; eine Zoomänderung
verwirft die ungespeicherte Anpassung.

## Den Tag einer Annotation ändern

**Tag ändern** korrigiert Kategorie, Unterkategorie und Label gemeinsam anhand
der vorhandenen Tags im [Code Window](/DataballPro/de/annotation/code-window/).
Das Tauschsymbol erscheint nach der Auswahl einer Annotation. Bei laufenden
Annotationen, im Edit-Modus oder ohne verwendbaren Tag ist es deaktiviert.

1. Eine abgeschlossene Annotation in der Zeitleiste auswählen (Code Window im
   **Use**-Modus).
2. Auf das Tauschsymbol links vom Zoom klicken. Beim Überfahren
   oder Fokussieren erscheint **Tag ändern**. Bei Bedarf wird Code Window im
   Arbeitsbereich eingeblendet.
3. Einen Code-Window-Tag anklicken oder sein Tastenkürzel drücken. Mehrere
   Auswahlen sind möglich; die letzte erscheint als ungespeicherte Vorschau.
4. Dasselbe Symbol erneut anklicken oder **Enter** drücken, um zu speichern.
   **Esc** bricht ab.

ID, Bildbereich, Notizen und Clip bleiben erhalten. Erst nach dem Speichern
wechselt die Spur; die Annotation bleibt ausgewählt. Die Änderung ist ein
einzelner Undo-Schritt. Ohne Auswahl oder mit dem ursprünglichen Tag wird nur
der Modus beendet. Vor dem Auswählen einer anderen Annotation speichern oder
abbrechen;
Ziehen, Größenänderung, Löschen und Annotations-Undo sind währenddessen gesperrt.
Der Wechsel in Edit oder das Schließen von Code Window verwirft die Vorschau.
Danach funktionieren normale Annotationen wieder. Im unabhängigen Fenster sind
Klicks und Tastenkürzel ebenfalls verfügbar; bei Verbindungsproblemen warten
oder **Erneut versuchen** anklicken.

Schlägt das Speichern fehl, bleibt die ungespeicherte Auswahl verfügbar.
Folge der Meldung, um erneut zu speichern, einen Tag zu wählen oder abzubrechen
und die Annotation erneut auszuwählen.
Textfelder, Dialoge und die Befehlspalette behalten ihre Tastatursteuerung;
außerhalb dieser Elemente speichert Enter ohne Zusatztasten die Änderung.

## Überlappende Annotationen finden

**Überlappungserkennung** über das Ebenensymbol zwischen **Tag ändern** und dem
Zoom einschalten; es erscheint, sobald das Projekt mindestens eine Annotation
enthält. Blaue Balken oben am Lineal zeigen, wo sich gespeicherte Annotationen
eines Codierers in den gefilterten Zeilen überlappen, auch zwischen Angriff und
Verteidigung. Deine Annotationen werden nicht mit denen der FIFA verglichen,
und die eines Teams nicht mit denen des anderen; fallen Überlappungen zweier
Codierer in dieselbe Zeit, hat jede ihren eigenen Balken. Kategorie oder
Unterkategorie ändert nur die Darstellung.
Sich berührende Endpunkte, Punktannotationen und laufende Aufnahmen zählen nicht.
Solange die Erkennung aktiv ist, zeigt ein Zähler oben rechts am Symbol die Anzahl
der Überlappungsbereiche (`0`, wenn keine gefunden wurden). Ein Klick auf den
Zähler springt zur nächsten Überlappung nach dem Playhead und beginnt nach der
letzten wieder bei der ersten.

Überfahren oder Fokussieren zeigt Zeit, Bildbereich und Tags. Ein Klick springt
zum Beginn der Überlappung und öffnet die Liste beteiligter Annotationen.
Eine Annotation auswählen, um ihre Zeile einzublenden und den Clip auszuwählen.
Nahe kurze Balken teilen sich bei geringer Vergrößerung eine Liste; dort den
gewünschten Bereich zum Anspringen wählen. Vor der Auswahl einer anderen
Annotation eine laufende Tag-Änderung speichern oder abbrechen.

Die Anzeige aktualisiert sich nach erfolgreichem Speichern, Löschen, Undo,
Redo und Code-Window-Aktualisierungen. Ungespeicherte Vorschauen ändern sie nicht.
Die Erkennung ist standardmäßig aus und wird beim Projektwechsel zurückgesetzt.
Sie verändert keine Annotationen und verhindert kein Speichern.

Beispiel: Eine Angriffsannotation von 12–26 Sekunden und eine
Verteidigungsannotation von 23–37 Sekunden erzeugen einen blauen Balken von
23–26 Sekunden. Die Liste zeigt den vollständigen Tag-Pfad und die aktuelle
Zeile. Eine Tag-Änderung kann die Annotation in eine andere Zeile verschieben; der Überlappungsbereich bleibt gleich,
weil der Bildbereich erhalten bleibt. Die Balken kennzeichnen gleichzeitige
Annotationen zur Prüfung, nicht automatisch einen Fehler.
