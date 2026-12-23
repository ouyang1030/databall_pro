---
title: 'Tracking-Daten importieren'
description: 'Welche Dateien du brauchst, wie du sie importierst und mit dem Video synchronisierst.'
---

<!-- TODO(screenshot): Import dialog showing recognised provider data and its teams -->

Tracking-Daten kannst du aus diesen Quellen importieren:

| Quelle                                       | Dateien                                                                                       | Bilder pro Sekunde |
| -------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------ |
| [CSV](/DataballPro/de/reference/csv-format/) | Eine `.csv`                                                                                   | Beliebig           |
| Opta F24/F7 + TRACAB                         | F24-Ereignisse, F7-Spieler und TRACAB-Metadaten, alle `.xml`, und das TRACAB-Tracking, `.dat` | 25                 |
| Opta Match XML + TGV                         | Das Spiel, `.xml`, und das TGV-Tracking, `.txt`                                               | 10 oder 25         |
| FIFA EFI                                     | Die Ereignisdatei, die Metadatendatei und die `.zip` mit dem Tracking                         | 50                 |

1. Klicke im leeren Pitch-Panel auf **Trackingdaten importieren** und wähle alle Dateien des
   Spiels zusammen aus. Oder ziehe die Dateien oder ihren Ordner auf das Panel. Behalte die
   Dateinamen des Anbieters bei.
2. Prüfe die Teams. Bei einer CSV klicke auf die Namen, um sie einzugeben.
3. Fragt der Dialog nach der Spielerzuordnung (**Spielerzuordnung bestätigen**), wähle aus, wer
   jeder Spieler ist, oder **Nicht zugeordnet lassen**.
4. Klicke auf **Daten importieren**. Danach zeigt **Qualität der Importdaten** Lücken und andere
   Probleme in den Daten.
5. [Synchronisiere](#mit-dem-video-synchronisieren) die Daten mit dem Video.

Um die Daten zu ersetzen, ziehe die neuen Dateien auf das Panel und klicke auf **Tracking
ersetzen**. Die alten Daten bleiben, bis die neuen bereit sind. Annotationen und Zeichnungen
ändern sich nicht.

## Mit dem Video synchronisieren

Das Video und die Tracking-Daten haben verschiedene Uhren. Die Sync-Steuerung erscheint unten im
Pitch-Panel, wenn du die Maus darüber bewegst.

![Die Sync-Steuerung mit Datenzeit, Versatz und Drift](../../../../assets/sync_controls.png)

1. Halte das Video an der Stelle an, an der die Daten beginnen, zum Beispiel beim Anstoß, und
   klicke auf das Fadenkreuz, **Datenbeginn an die aktuelle Videozeit anpassen**.
2. Vergleiche das Spielfeld mit dem Video. Sind die Spieler zu früh oder zu spät, ändere den
   **Versatz**. Er steht in Sekunden.
3. Vergleiche gegen Ende des Spiels noch einmal. Laufen beide auseinander, ändere die
   **Drift** und prüfe dann den Anfang erneut.
4. Klicke auf **Synchronisierung speichern**.

**Zurücksetzen** stellt den Versatz auf 0 und die Drift auf 1.

## FIFA-Zeitleisten

Eine FIFA-Lieferung kann auch die Zeitleisten enthalten, in denen die FIFA das Spiel codiert
hat: Spielphasen, Ereignisse und eine Zeile pro Spieler. Die App kann eine davon als
Annotationen des Codierers `FIFA` importieren. Deren Zeiten ergeben sich aus der
Synchronisierung, also mach diese zuerst:

1. Importiere die Tracking-Daten, mit **Nicht importieren** unter **FIFA-Zeitleiste →
   Annotationen**.
2. [Synchronisiere](#mit-dem-video-synchronisieren) sie mit dem Video und speichere.
3. Ziehe dieselben Dateien noch einmal auf das Panel. Wähle die Zeitleiste, die **Zeilen** und
   die **Teams**, und prüfe, welches Team Heim ist. Gibt es eine volle und eine kleinere
   Zeitleiste, ist die volle vorausgewählt.

Änderst du die Synchronisierung später, importiere die Dateien erneut. Die Annotationen bleiben,
wo sie sind.

| Zeile          | Wird zu                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------ |
| **Phasen**     | In Possession oder Out of Possession, mit der Phase als Unterkategorie, etwa BUILD UP            |
| **Ereignisse** | Die Art des Ereignisses, etwa THROW IN                                                           |
| **Spieler**    | Das Team, mit Nummer und Name, etwa `10 Ana Lopez`. Jede Aktion ist ein Punkt auf der Zeitleiste |

Die Labels der FIFA werden zu
[Zusatzmerkmalen](/DataballPro/de/annotation/code-window/#zusatzmerkmale). Um die Annotationen zu
korrigieren oder zu ergänzen, nimm die
[FIFA-Vorlagen](/DataballPro/de/annotation/code-window/#fifa-vorlagen).

Ein neuer Import ersetzt die früheren FIFA-Annotationen und keine anderen. `Cmd/Strg + Z` nimmt
ihn zurück. Der Import bricht ab, wenn weniger als 90 % der Spielerlabels zu einem Ereignis in den
Daten passen, denn dann gehören die Dateien wahrscheinlich nicht zusammen.

### FIFA-Ereignisse und Ereignisdaten

Die Lieferung beschreibt das Spiel zweimal, und die App hält beides auseinander:

|                                  | FIFA-Ereignisse                                                                                                | Ereignisdaten                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Inhalt                           | Was die FIFA codiert hat: Phasen, Ereignisse und Spielerzeilen, mit Labels                                     | Ein Eintrag pro Aktion, etwa ein Pass, mit Spieler, Position und Ergebnis                           |
| Wo du es siehst                  | Zeitleiste, Matrix und **FIFA-Phasen**, **FIFA-Ereignisse** und **FIFA-Spieler** in der deskriptiven Statistik | Ereignis-Explorer, **Ereignisdaten** in der deskriptiven Statistik und der Export **Ereignisdaten** |
| Kannst du es ändern?             | Ja, wie deine eigenen Annotationen                                                                             | Nein                                                                                                |
| Nach geänderter Synchronisierung | Bleibt, wo es ist                                                                                              | Wandert mit                                                                                         |

Derselbe Pass kann in beiden stehen. Die App ordnet sie einander nicht zu, zähle sie also
getrennt.
