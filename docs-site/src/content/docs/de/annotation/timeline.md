---
title: 'Die Zeitleiste'
description: 'Annotationen auf der Zeitleiste ändern, filtern und wieder ansehen.'
---

Jede Annotation ist ein Clip, mit einer Zeile pro Kategorie. Ein Klick auf die Zeitskala setzt
den Playhead dorthin. Ein Klick auf einen Clip wählt ihn aus und öffnet ihn unter Details.

![Die Zeitleiste mit vier Zeilen; die Namen der Clips sind ausgeblendet](../../../../assets/timeline.png)

Gibt es Unterkategorien, wechselt die Kopfzeile über den Zeilennamen zwischen Zeilen nach
**Kategorie** und **Unterkategorie**. Sind beide Teams zu sehen, sind die Clips des Heimteams rot
und die des Auswärtsteams blau. Gelbe und rote Bereiche hinter den Zeilen zeigen fehlende
Tracking-Daten: gelb bis zu einer halben Sekunde, rot darüber.

## Einen Clip ändern

| Ziel                    | So geht es                                                                |
| ----------------------- | ------------------------------------------------------------------------- |
| Verschieben             | An der Mitte ziehen                                                       |
| Anfang oder Ende ändern | Am Rand ziehen, oder mit `[` oder `]` auf den Playhead setzen             |
| Tag ändern              | Siehe [Den Tag einer Annotation ändern](#den-tag-einer-annotation-ändern) |
| Löschen                 | `Entf` oder `Rücktaste` drücken                                           |
| Rückgängig machen       | `Cmd/Strg + Z` drücken                                                    |

Bei angehaltenem Video rastet ein Rand am Playhead ein, sobald er ihm nahe kommt. Halte
**Alt / Option**, um das Einrasten auszusetzen; **Esc** bricht das Ziehen ab.

### Den Tag einer Annotation ändern

1. Wähle im Modus **Verwenden** des Code Window eine abgeschlossene Annotation aus.
2. Klicke in der Werkzeugleiste auf **Tag ändern**, das Symbol mit den zwei Pfeilen.
3. Klicke auf den richtigen Tag oder drücke seine Taste. Der Clip zeigt ihn als Vorschau, und
   du kannst neu wählen.
4. Klicke noch einmal auf das Symbol oder drücke **Enter**, um zu speichern. **Esc**
   bricht ab.

Kategorie, Unterkategorie und Label ändern sich gemeinsam, das Team ebenfalls, wenn der neue Tag
eines hat. Zeiten, Notizen und Zusatzmerkmale bleiben.

## Suchen und filtern

**Suchen und filtern** in der Werkzeugleiste springt zu einer Bildnummer und legt fest,
welche Annotationen du siehst.

| Filter                             | Behält                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Quellen**                        | Deine Annotationen, FIFA-Phasen, -Ereignisse oder -Spieler. Nur mit importierter FIFA-Zeitleiste          |
| **Team**                           | Die Annotationen eines Teams und die ohne Team. Nur, wenn eine Annotation ein Team hat                    |
| **Zeitfilter**                     | Annotationen, die in einer Halbzeit oder Viertelstunde beginnen. Nur mit Tracking-Daten beider Halbzeiten |
| **Annotationen**                   | Kategorien, Unterkategorien und Labels, jeweils mit allem darunter                                        |
| **Zusatzmerkmale**                 | Die Werte einer Gruppe, oder **(Keine)** für Annotationen ohne einen Wert                                 |
| **Mit Notizen**, **Ohne Endframe** | Annotationen mit Notiz oder ohne Ende                                                                     |

Mehrere Angaben unter **Annotationen** oder in einer Gruppe von Zusatzmerkmalen zeigen mehr
Clips. Alle anderen Bedingungen müssen zugleich zutreffen.

Eine Zeile über den Spuren nennt deine Auswahl. Das × entfernt einen Eintrag, **Filter
zurücksetzen** unter **Suchen und filtern** alle. Der ausgewählte Clip bleibt sichtbar,
auch wenn er nicht passt.

Matrix, Analysewerkzeuge und Exporte nutzen denselben Filter. Jedes Projekt merkt sich seinen
eigenen.

## Clips aus der Matrix abspielen

![Das Matrix-Fenster](../../../../assets/matrix_window.png)

**Matrix öffnen**, in der Werkzeugleiste oder im Menü **Code**, zählt die Zusatzmerkmale jeder
Zeile. Klicke auf eine Zahl, um die gezählten Clips im Hauptfenster abzuspielen. Die Leiste dort
hat Pfeile für den nächsten und vorigen Clip und ein × zum Beenden. Auch wenn du den Playhead vom
Clip wegbewegst, endet die Liste.

Eine Annotation kann in mehreren Spalten zählen, in **Gesamt** aber nur einmal. Deine Annotationen
und die der FIFA haben getrennte Summen. **Gruppen** blendet Spalten aus, **Kopieren** legt die
Tabelle in die Zwischenablage.

Eine Annotation ohne Ende läuft von 3 Sekunden davor bis 3 Sekunden danach. Der laufende Clip ist
ausgewählt, du kannst also seine Zusatzmerkmale beim Ansehen korrigieren.

## FIFA-Zeilen

Eine importierte [FIFA-Zeitleiste](/DataballPro/de/tracking/importing/#fifa-zeitleisten) hat eigene
Zeilen unter deinen: eine pro Phase, eine pro Art von Ereignis, etwa THROW IN, und eine pro
Spieler, das Heimteam zuerst. Phasen und Ereignisse beider Teams teilen sich eine Zeile.

Anfangs sind nur die Phasen zu sehen. Die anderen wählst du unter **Quellen** in
[Suchen und filtern](#suchen-und-filtern).

Phasen eines Teams können sich überlappen, weil die FIFA so codiert.

Ein bernsteinfarbenes **i** kennzeichnet FIFA-Annotationen aus einer älteren Version der App.
Importiere die FIFA-Zeitleiste erneut, um sie zu ersetzen.

## Überlappende Annotationen finden

Schalte **Überlappungserkennung** ein, das Ebenen-Symbol. Blaue Balken über der Zeitskala zeigen
dann, wo sich Annotationen eines Codierers überlappen, in derselben oder in verschiedenen Zeilen.
Ein Klick auf die Zahl am Symbol springt zur nächsten Stelle. Ein Klick auf einen Balken listet
seine Annotationen auf, ein Klick auf eine davon wählt sie aus.

Deine Annotationen werden nicht mit denen der FIFA verglichen, die eines Teams nicht mit
denen des anderen.
