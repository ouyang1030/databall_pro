---
title: 'Tracking-Daten importieren'
description: 'Unterstützte Anbieter-Daten, der Importablauf und wie die Tracking-Zeit mit der Videozeit synchronisiert wird.'
---

<!-- TODO(screenshot): Import dialog showing detected provider data and its teams -->

## Tracking-Daten importieren

Der Importer akzeptiert folgende Anbieter-Datensätze:

| Datensatz            | Gemeinsam auswählen                                                                                                              | Tracking-Frequenz   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Canonical CSV        | Eine aufbereitete `.csv`                                                                                                         | Aus der CSV gelesen |
| Opta F24/F7 + TRACAB | F24-Ereignis-XML, F7-Kader-XML, TRACAB-Metadaten-XML und TRACAB-`.dat`-Tracking                                                  | 25 Hz               |
| Opta Match XML + TGV | Match-XML und die zugehörige TGV-`.txt`-Trackingdatei                                                                            | 10 Hz oder 25 Hz    |
| FIFA EFI             | Die Ereignisdatei, die Metadatendatei und das Zip der Tracking-Dokumente, oder der Lieferordner, der sie in Unterordnern enthält | 50 Hz               |

So importierst du:

1. Wähle in **Settings** **Import Tracking Data**, oder verwende die Schaltfläche in einem leeren Pitch Panel.
2. Wähle in demselben Dateiauswahl-Vorgang alle Dateien aus, die zum Spiel gehören. Du kannst stattdessen auch alle diese Dateien oder deren übergeordneten Ordner direkt auf das **Pitch Panel** ziehen.
3. Überprüfe vor der Bestätigung das erkannte Format, die Mannschaften, die Frequenz und die Dateianzahl. Mische keine Dateien aus unterschiedlichen Spielen; unvollständige oder nicht zusammenpassende Dateien werden abgelehnt.
4. Überprüfe bei F24/F7 + TRACAB alle Auswahlmöglichkeiten zur Spieleridentität. Übereinstimmungen mit hoher Konfidenz werden automatisch akzeptiert; wähle für jeden verbleibenden F7-Spieler den passenden TRACAB-Spieler oder markiere ihn ausdrücklich als nicht zugeordnet.
5. Bestätige den Import und warte, bis Parsen, Validierung, Synchronisation und Pitch-Aktualisierung abgeschlossen sind. Solange der Import noch im Vorbereitungsstadium ist, kannst du ihn abbrechen.

Bei Match XML + TGV wird die Frequenz aus den Tracking-Zeitstempeln gemessen und nicht aus dem Dateinamen abgeleitet. Sowohl 100-ms- (10 Hz) als auch 40-ms-Intervalle (25 Hz) werden unterstützt. Enthält der TGV-Dateiname einen 10/25-FPS-Hinweis, muss dieser mit der gemessenen Frequenz übereinstimmen.

Sind bereits Tracking-Daten geladen, fragt Pitch vor dem Ersetzen nach Bestätigung. Verhindern Vorprüfung, Validierung, Import oder ein Abbruch die Aktivierung, bleibt der bestehende Anbieter-Datensatz weiterhin verfügbar. Video-KI-Tracking und Telestration-Effekte werden nicht ersetzt. Prüfe nach der Aktivierung den Sync-Offset, falls die neuen Anbieter-Daten eine andere Zeitbasis verwenden.

Ist dieselbe canonical CSV (identifiziert per SHA-256-Hash) bereits geladen und bestehen die gespeicherten Daten die Integritätsprüfung, wird der erneute Import übersprungen, um doppelte Arbeit zu vermeiden.

## FIFA-Kodierzeitleisten

Eine FIFA-Lieferung kann auch die Zeitleisten enthalten, mit denen die FIFA das
Spielvideo kodiert hat: Spielphasen, Ereignisse und eine Zeile je Spieler, mit
ihren Labels. Findet der Importdialog sie, wählst du im Abschnitt **FIFA-Zeitleiste →
Annotationen**:

- die Zeitleiste: Die FIFA liefert eine vollständige und eine reduzierte, die
  sich nur darin unterscheiden, wie viele Label-Attribute sie behalten; die mit
  den meisten ist vorausgewählt;
- die **Zeilen**: **Phasen**, **Ereignisse** und **Spieler**. Zeilen ohne
  Teamkürzel, etwa Anstöße, zählen zu den Ereignissen;
- die **Teams**: jedes Teamkürzel der FIFA mit seiner Seite, Heim oder
  Auswärts, benannt nach den Teams der Tracking-Daten, etwa **Heim (Ajax)**. Der
  Dialog setzt jede Seite nach den Spielern, die die Zeilen des Kürzels nennen;
  prüfe sie und ändere sie bei Bedarf. Zwei Kürzel können nicht dieselbe Seite
  haben, und solange ein angehaktes Kürzel keine hat, ist kein Import möglich.

Die Zeitleiste wird nach den Tracking-Daten importiert, als Annotationen des
Codierers `FIFA`. Jede hat ihr Team und sieht aus, als hätte eine Schaltfläche
einer [FIFA-Vorlage](/DataballPro/de/annotation/code-window/) sie
aufgezeichnet:

- eine Phase wird unter In Possession oder Out of Possession abgelegt, mit der
  Phase, etwa BUILD UP, als Unterkategorie;
- ein Ereignis wird unter seiner Art abgelegt, etwa THROW IN; eines ohne
  Teamkürzel, etwa ein Anstoß, hat kein Team;
- ein Spieler wird unter dem Teamnamen abgelegt, mit Rückennummer und Namen in
  der Schreibweise der Tracking-Daten, etwa `10 Ana Lopez`;
- die Labels der FIFA und ihre Attribute werden zu
  [Zusatzmerkmalen](/DataballPro/de/annotation/annotating/);
- jeder Moment, den die FIFA in einer Spieler- oder Ereigniszeile gelabelt hat,
  wird eine Punktannotation;
- die FIFA lässt vor und nach jeder Phase zwei Sekunden Puffer, und der Import
  entfernt sie.

Die Zeiten der FIFA folgen der Uhr des Videos, das die FIFA kodiert hat, und
das muss nicht dein Video sein. Der Import platziert sie über die Daten: Er
ordnet die Spielerlabels den Ereignissen der Spieler zu und folgt dann deiner
Video-Synchronisierung. Importiere also zuerst die Tracking-Daten und
[richte das Video aus](/DataballPro/de/tracking/importing/); bis dahin wählt der
Dialog **Nicht importieren** vor und sagt warum. Lege die Anbieter-Dateien danach erneut
ab, um die Zeitleiste zu importieren. Die Annotationen folgen einer späteren
Änderung der Synchronisierung nicht: Importiere die Dateien erneut, um sie neu zu
platzieren. Speicherst du eine geänderte Synchronisierung, erinnert eine
Meldung daran.

Eine Meldung nennt dann, wie viele Annotationen importiert wurden, wie viele
Spielerlabels zu einem Ereignis passten und wie viele Momente außerhalb des
Videos lagen. Passen weniger als 90 % der Spielerlabels zu einem Ereignis, wird
der Import abgelehnt. Ein erneuter Import ersetzt die früheren
FIFA-Annotationen, auch die einer früheren Version von Databallpro, und lässt
die aller anderen Codierer unberührt; ein einziges
Rückgängig entfernt den Import. In der
[Zeitleiste](/DataballPro/de/annotation/timeline/) kannst du die FIFA-Zeilen nach
Quelle und Team filtern.

### FIFA-Ereignisse und Ereignisdaten

Die Lieferung hält das Spiel zweimal fest, und die Software hält beides
getrennt:

|                 | FIFA-Ereignisse                                                                                            | Ereignisdaten                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Quelle          | die Kodierzeitleiste                                                                                       | die Ereignisdatei der Tracking-Daten                                                                        |
| Inhalt          | die Kodierung der FIFA an ihrem Video: Zeilen für Phasen, Ereignistypen und Spieler, mit Labels            | ein Eintrag je Aktion, etwa Pass, Schuss oder Tackling, mit Team, Spieler, Empfänger, Position und Ergebnis |
| In der Software | Annotationen des Codierers `FIFA`, die du wie deine eigenen bearbeiten kannst                              | schreibgeschützte Daten des Datensatzes                                                                     |
| Uhr             | einmal beim Import über die Synchronisierung platziert                                                     | folgt der Synchronisierung, wenn du sie änderst                                                             |
| Zu sehen in     | Zeitleiste, Matrix und Deskriptive Statistik als **FIFA-Phasen**, **FIFA-Ereignisse** und **FIFA-Spieler** | Pitch-Panel, Ereignis-Explorer, Deskriptive Statistik als **Ereignisdaten** und Export **Ereignisdaten**    |

Der Import nutzt die Ereignisdaten nur, um die Zeiten der FIFA auf dein Video
zu legen. Dieselbe Aktion kann in beiden vorkommen, etwa ein Pass in den
Ereignisdaten und das Label des Passgebers in seiner FIFA-Spielerzeile. Die
Software ordnet sie einander nicht zu; zähle sie deshalb getrennt.

## Datennormalisierung

Beim Import normalisiert das System alle Zeitstempel anhand des frühesten Bildes im Datensatz:

```
stored_timestamp = original_absolute_timestamp - earliest_timestamp
```

Dies vermeidet Fließkomma-Präzisionsprobleme, die durch große absolute Unix-Zeitstempel entstehen.

## Sync-Parameter

Tracking-Daten und Video werden mithilfe zweier Parameter synchronisiert:

- **Sync Offset**: Zeitversatz zwischen Tracking-Daten und Video (in Sekunden)
- **Drift Rate**: Ausgleich für Unterschiede in der Taktrate (Standardwert 1,0)

Sync-Formel:

```
T_data = T_video × Drift Rate + Sync Offset
T_video = (T_data - Sync Offset) / Drift Rate
```

## Ausrichtung

In den Sync Controls:

- Offset und Drift Rate manuell anpassen
- Mit der Funktion **Align** die Tracking-Daten automatisch an der aktuellen Videozeit ausrichten

![Die Sync Controls mit Datenzeit, Offset und Drift Rate](../../../../assets/sync_controls.png)
