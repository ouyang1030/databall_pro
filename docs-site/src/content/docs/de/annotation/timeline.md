---
title: 'Die Zeitleiste'
description: 'Annotationen auf der Zeitleiste ändern, filtern und wieder ansehen.'
---

Jede Annotation ist ein Clip auf der Zeitleiste, mit einer Zeile pro Kategorie. Ein
Klick auf die Zeitskala setzt den Playhead dorthin. Ein Klick auf einen Clip wählt ihn
aus und öffnet ihn unter Details.

![Die Zeitleiste mit vier Annotationsspuren, dem roten Playhead und einem weiß umrandeten ausgewählten Clip; die Namen der Clips sind ausgeblendet](../../../../assets/timeline.png)

Die Kopfzeile über den Zeilennamen wechselt zwischen Zeilen nach **Kategorie** und
**Unterkategorie**, sobald deine Schaltflächen oder Annotationen Unterkategorien haben.
Farbige Bereiche hinter den Zeilen zeigen fehlende Tracking-Daten: gelb bis zu einer
halben Sekunde, rot darüber.

## Einen Clip ändern

| Ziel                    | So geht es                                                                |
| ----------------------- | ------------------------------------------------------------------------- |
| Verschieben             | An der Mitte ziehen                                                       |
| Anfang oder Ende ändern | Am Rand ziehen, oder mit `[` oder `]` auf den Playhead setzen             |
| Tag ändern              | Siehe [Den Tag einer Annotation ändern](#den-tag-einer-annotation-ändern) |
| Löschen                 | `Entf` oder `Rücktaste` drücken                                           |
| Rückgängig machen       | `Cmd/Strg + Z` drücken                                                    |

Bei pausiertem Video rastet ein Rand am Playhead ein, sobald er ihm nahe kommt. So
endet ein Clip genau auf dem Bild, das du siehst. Beim Verschieben rastet der Anfang
oder das Ende ein. Halte **Alt / Option**, um das Einrasten auszusetzen; **Esc** bricht
das Ziehen ab.

### Den Tag einer Annotation ändern

1. Wähle im Modus **Verwenden** des Code Window eine abgeschlossene Annotation aus.
2. Klicke in der Werkzeugleiste auf **Tag ändern**, das Symbol mit den zwei Pfeilen.
   Bei Bedarf öffnet sich das Code Window.
3. Klicke auf den richtigen Tag oder drücke sein Tastenkürzel. Der Clip zeigt ihn als
   Vorschau, und du kannst neu wählen.
4. Klicke noch einmal auf das Symbol oder drücke **Enter**, um zu speichern. **Esc**
   bricht ab.

Kategorie, Unterkategorie und Label ändern sich gemeinsam, das Team ebenfalls, wenn die
neue Schaltfläche eines festhält. Zeiten, Notizen und Zusatzmerkmale bleiben.

## Suchen und filtern

**Suchen und filtern** in der Werkzeugleiste springt zu einer Bildnummer und legt fest,
welche Annotationen du siehst.

| Filter                             | Behält                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Quellen**                        | Deine Annotationen, FIFA-Phasen, -Ereignisse oder -Spieler. Nur mit importierter FIFA-Zeitleiste          |
| **Team**                           | Die Annotationen eines Teams und die ohne Team. Nur, wenn eine Annotation ein Team hat                    |
| **Zeitfilter**                     | Annotationen, die in einer Halbzeit oder Viertelstunde beginnen. Nur mit Tracking-Daten beider Halbzeiten |
| **Annotationen**                   | Kategorien, Unterkategorien und Labels. Eine Auswahl umfasst alles darunter                               |
| **Zusatzmerkmale**                 | Die Werte einer Gruppe, oder **(Keine)** für Annotationen ohne einen Wert                                 |
| **Mit Notizen**, **Ohne Endframe** | Annotationen mit Notiz oder ohne Ende                                                                     |

Mehrere Angaben unter **Annotationen** oder in einer Gruppe von Zusatzmerkmalen ergänzen
sich; alles andere muss zugleich zutreffen. Beispiel: **Spielaufbau**, dazu **Links** und
**Rechts** unter Seite und **Erfolgreich** unter Ergebnis, ergibt die erfolgreichen
Aufbauten über beide Seiten.

Eine Zeile über den Spuren nennt deine Auswahl. Das × entfernt einen Eintrag, **Filter
zurücksetzen** unter **Suchen und filtern** alle. Der ausgewählte Clip bleibt sichtbar,
auch wenn er nicht passt.

Das Projekt hat nur diesen einen Filter. Matrix, Analysewerkzeuge und Exporte nutzen ihn
ebenfalls, und jedes Projekt merkt sich seinen.

## Clips aus der Matrix abspielen

![Das Matrix-Fenster mit Zählungen nach Kategorie und Zusatzmerkmal sowie Schaltflächen für Filter, Gruppen und Kopieren](../../../../assets/matrix_window.png)

**Matrix öffnen**, in der Werkzeugleiste oder im Menü **Code**, zählt in einem eigenen
Fenster die Zusatzmerkmale jeder Zeile.

- **Klicke auf eine Zahl**, um die gezählten Clips im Hauptfenster abzuspielen. Die
  Leiste zeigt die Position, etwa 2 / 7; die Pfeile blättern, das × beendet.
- Eine Annotation kann in mehreren Spalten zählen, in **Gesamt** aber nur einmal. Deine
  Annotationen und die der FIFA haben getrennte Summen.
- **Gruppen** blendet Spalten aus, **Kopieren** legt die Tabelle in die Zwischenablage.

Eine Annotation ohne Ende läuft von 3 Sekunden davor bis 3 Sekunden danach. Der laufende
Clip ist ausgewählt, sodass du seine Zusatzmerkmale beim Ansehen korrigieren kannst.
Bewegst du den Playhead vom Clip weg, endet die Liste.

## Teams

Eine Annotation gehört zum Heimteam, zum Auswärtsteam oder zu keinem. Deine bekommen ihr
Team über eine [Schaltfläche im Code Window](/DataballPro/de/annotation/code-window/#teams)
oder unter Details, die der FIFA beim Import.

Sind beide Teams zu sehen, sind ihre Clips wie auf dem Spielfeld gefärbt: Heim rot,
Auswärts blau. Zeige auf einen Clip, um sein Team zu sehen.

## FIFA-Zeilen

Eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/#fifa-ereignisse-und-ereignisdaten)
hat eigene Zeilen unter deinen. Jede enthält einen Typ für beide Teams:

- **Phasen**: BUILD UP, PROGRESSION, FINAL THIRD, COUNTER ATTACK und ATTACKING TRANSITION
  mit Ball; PRESS, BLOCK, COUNTER PRESS, DEFENSIVE TRANSITION und RECOVERY ohne Ball.
- **Ereignisse**: eine Zeile pro Typ, etwa THROW IN.
- **Spieler**: eine Zeile pro Spieler, etwa `10 Ana`, das Heimteam zuerst.

Anfangs sind nur die Phasen zu sehen. Die anderen wählst du unter **Quellen** in
[Suchen und filtern](#suchen-und-filtern).

Phasen eines Teams können sich überlappen, weil die FIFA so kodiert: Nach einem Ballverlust
ist ein Team oft zugleich in DEFENSIVE TRANSITION und COUNTER PRESS.

Ein bernsteinfarbenes **i** kennzeichnet FIFA-Annotationen aus einem älteren Import, deren
Zeilen noch den Teamcode tragen, etwa `AAA_BUILD UP`. Importiere die FIFA-Zeitleiste erneut,
um sie zu ersetzen.

## Überlappende Annotationen finden

Schalte **Überlappungserkennung** ein, das Ebenen-Symbol. Blaue Balken über der Zeitskala
zeigen, wo sich Annotationen eines Codierers überlappen, in derselben oder in verschiedenen
Zeilen. Die Zahl am Symbol zählt sie; ein Klick darauf springt zur nächsten Stelle. Ein
Klick auf einen Balken listet seine Annotationen auf, ein Klick auf eine davon wählt sie aus.

Deine Annotationen werden nicht mit denen der FIFA verglichen, die eines Teams nicht mit
denen des anderen. Die Balken ändern nichts und sind keine Fehler: Überlappungen können
gewollt sein.
