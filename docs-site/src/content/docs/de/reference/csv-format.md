---
title: 'CSV-Formatspezifikation'
description: 'Spaltengenaue Referenz für die kanonische Tracking-CSV im databallpy-Format.'
---

## CSV-Formatspezifikation (databallpy-Format)

Die Tracking-Daten-CSV verwendet ein **breites Format** — eine Zeile pro Bild, mit Spalten für jede Koordinate. Der Parser erkennt Spalten automatisch anhand des Namensmusters.

### Erforderliche Spalte

| Spaltenname             | Beschreibung                                    |
| ----------------------- | ----------------------------------------------- |
| `frame` oder `frame_id` | Bildnummer (Ganzzahl). **Muss vorhanden sein.** |

### Zeitstempelspalte (optional, aber empfohlen)

Einer der folgenden Spaltennamen wird als Zeitstempel erkannt:

| Spaltenname | Beschreibung                                                         |
| ----------- | -------------------------------------------------------------------- |
| `datetime`  | ISO-8601-Datumszeit-String, z. B. `2023-11-11 19:00:09.040000+01:00` |
| `timestamp` | Fließkommazahl (Sekunden) oder ISO-Datumszeit-String                 |
| `time`      | Fließkommazahl (Sekunden) oder ISO-Datumszeit-String                 |

Wird keine Zeitstempelspalte gefunden, werden die Zeitstempel mit 25 Hz geschätzt (`frame_id × 0.04`).

### Ballspalten (optional)

| Spaltenname | Beschreibung                      |
| ----------- | --------------------------------- |
| `ball_x`    | X-Koordinate des Balls            |
| `ball_y`    | Y-Koordinate des Balls            |
| `ball_z`    | Z-Koordinate des Balls (optional) |

### Spielerspalten (optional)

Spielerspalten folgen dem Namensmuster `{team}_{playerNumber}_{axis}`:

| Muster       | Beispiel    | Beschreibung                       |
| ------------ | ----------- | ---------------------------------- |
| `home_{N}_x` | `home_1_x`  | X-Koordinate von Heimspieler N     |
| `home_{N}_y` | `home_1_y`  | Y-Koordinate von Heimspieler N     |
| `away_{N}_x` | `away_16_x` | X-Koordinate von Auswärtsspieler N |
| `away_{N}_y` | `away_16_y` | Y-Koordinate von Auswärtsspieler N |

- `{team}` muss `home` oder `away` sein (Groß-/Kleinschreibung wird ignoriert)
- `{N}` ist die Spielernummer (beliebige Ganzzahl)
- `{axis}` muss `x` oder `y` sein

### Zusätzliche Spalten

Jede Spalte, die keinem der obigen Muster entspricht, wird als **Attribut** beibehalten und zusammen mit jedem Bild gespeichert. Diese Attribute erscheinen im Export der fusionierten Daten.

### Beispiel-CSV

```csv
frame,datetime,ball_x,ball_y,ball_z,home_1_x,home_1_y,home_2_x,home_2_y,away_1_x,away_1_y
0,2023-11-11 19:00:09.040000+01:00,0.11,0.16,0.0,-46.01,1.15,-30.5,12.3,13.65,4.11
1,2023-11-11 19:00:09.080000+01:00,0.15,0.18,0.1,-45.98,1.20,-30.4,12.4,13.70,4.15
2,2023-11-11 19:00:09.120000+01:00,0.20,0.22,0.08,-45.90,1.25,-30.3,12.5,13.75,4.20
```

### Hinweise zum Parsen

- `NaN`-Werte und leere Zellen werden übersprungen (Spieler/Ball fehlen für dieses Bild)
- Doppelte Bilder (gleiche `frame_id`) werden automatisch dedupliziert
- Jede Abtastrate wird unterstützt (10 Hz, 25 Hz usw.)
- Die Spaltenreihenfolge spielt keine Rolle — die Erkennung erfolgt ausschließlich über den Spaltennamen
