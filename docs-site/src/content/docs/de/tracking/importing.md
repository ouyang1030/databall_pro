---
title: 'Tracking-Daten importieren'
description: 'Unterstützte Anbieter-Datenpakete, der Importablauf und wie die Tracking-Zeit mit der Videozeit synchronisiert wird.'
---

<!-- TODO(screenshot): Import dialog showing a detected provider bundle and its teams -->

## Tracking-Daten importieren

Der Importer akzeptiert folgende Anbieter-Datensätze:

| Datensatz            | Gemeinsam auswählen                                                             | Tracking-Frequenz   |
| -------------------- | ------------------------------------------------------------------------------- | ------------------- |
| Canonical CSV        | Eine aufbereitete `.csv`                                                        | Aus der CSV gelesen |
| Opta F24/F7 + TRACAB | F24-Ereignis-XML, F7-Kader-XML, TRACAB-Metadaten-XML und TRACAB-`.dat`-Tracking | 25 Hz               |
| Opta Match XML + TGV | Match-XML und die zugehörige TGV-`.txt`-Trackingdatei                           | 10 Hz oder 25 Hz    |

So importierst du:

1. Wähle in **Settings** **Import Tracking Data**, oder verwende die Schaltfläche in einem leeren Pitch Panel.
2. Wähle in demselben Dateiauswahl-Vorgang alle Dateien aus, die zum Spiel gehören. Du kannst stattdessen auch alle Dateien des Datenpakets oder deren übergeordneten Ordner direkt auf das **Pitch Panel** ziehen.
3. Überprüfe vor der Bestätigung das erkannte Format, die Mannschaften, die Frequenz und die Dateianzahl. Mische keine Dateien aus unterschiedlichen Spielen; unvollständige oder nicht zusammenpassende Datenpakete werden abgelehnt.
4. Überprüfe bei F24/F7 + TRACAB alle Auswahlmöglichkeiten zur Spieleridentität. Übereinstimmungen mit hoher Konfidenz werden automatisch akzeptiert; wähle für jeden verbleibenden F7-Spieler den passenden TRACAB-Spieler oder markiere ihn ausdrücklich als nicht zugeordnet.
5. Bestätige den Import und warte, bis Parsen, Validierung, Synchronisation und Pitch-Aktualisierung abgeschlossen sind. Solange der Import noch im Vorbereitungsstadium ist, kannst du ihn abbrechen.

Bei Match XML + TGV wird die Frequenz aus den Tracking-Zeitstempeln gemessen und nicht aus dem Dateinamen abgeleitet. Sowohl 100-ms- (10 Hz) als auch 40-ms-Intervalle (25 Hz) werden unterstützt. Enthält der TGV-Dateiname einen 10/25-FPS-Hinweis, muss dieser mit der gemessenen Frequenz übereinstimmen.

Sind bereits Tracking-Daten geladen, fragt Pitch vor dem Ersetzen nach Bestätigung. Verhindern Vorprüfung, Validierung, Import oder ein Abbruch die Aktivierung, bleibt der bestehende Anbieter-Datensatz weiterhin verfügbar. Video-KI-Tracking und Telestration-Effekte werden nicht ersetzt. Prüfe nach der Aktivierung den Sync-Offset, falls das neue Anbieterpaket eine andere Zeitbasis verwendet.

Ist dieselbe canonical CSV (identifiziert per SHA-256-Hash) bereits geladen und bestehen die gespeicherten Daten die Integritätsprüfung, wird der erneute Import übersprungen, um doppelte Arbeit zu vermeiden.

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
