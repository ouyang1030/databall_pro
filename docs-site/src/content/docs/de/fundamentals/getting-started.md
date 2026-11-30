---
title: 'Erste Schritte'
description: 'Ein Projekt aus einer Videodatei oder einer Live-Aufnahmequelle erstellen und bestehende Projekte wieder öffnen.'
---

<!-- TODO(screenshot): Welcome screen with the Recent Projects list -->
<!-- TODO(screenshot): Live Capture dialog showing the source picker and preview toggle -->

## Ein Projekt erstellen

1. Starte die App, um den Willkommensbildschirm zu sehen
2. Klicke auf **New Project** oder verwende `Cmd+N` / `Ctrl+N`
3. Gib einen Projektnamen ein
4. Wähle eine Videodatei aus (unterstützt MP4, MOV, AVI und weitere Formate)
5. (Optional) Wähle eine Layout-Datei für das Code Window
6. Wähle ein Verzeichnis zum Speichern des Projekts
7. Klicke auf **Create Project**

![Der Dialog New Project mit Feldern für Projektname, Videodatei, Code-Window-Layout und Speicherort](../../../../assets/new_project.png)

Im gewählten Verzeichnis wird ein Projektordner erstellt, der `project.sqlite` (Annotationsdatenbank) und Konfigurationsdateien enthält.

## Ein Live-Aufnahmeprojekt erstellen

1. Starte die App und klicke im Willkommensbildschirm auf **Live Capture**
2. Gib einen Projektnamen ein und wähle ein Basisverzeichnis
3. Wähle deine Videoquelle:
   - **Network**: Gib eine Stream-URL ein (z. B. RTSP, HTTP), um eine Live-Übertragung oder IP-Kamera aufzuzeichnen
   - **Device**: Wähle eine lokal angeschlossene Kamera oder Capture-Karte
4. (Optional) Aktiviere **Preview**, um den Feed vor dem Start zu überprüfen
5. Klicke auf **Start Capture & Create**, um die Aufnahme des Streams direkt in dein neues Projektverzeichnis zu starten und den Arbeitsbereich zu öffnen

## Ein bestehendes Projekt öffnen

- Klicke im Willkommensbildschirm auf ein Projekt aus der Liste **Recent Projects**
- Oder klicke auf **Open Project** und wähle einen Projektordner aus

Wenn sich der Pfad zur Videodatei geändert hat, fordert dich das System auf, die Videodatei erneut zu verknüpfen.

## Ein Projekt auf einen anderen Computer übertragen

Ein Projekt ist ein Ordner. So arbeitest du auf einem anderen Computer mit demselben Betriebssystem weiter:

1. Öffne das Projekt einmal mit der aktuellen Version an seinem ursprünglichen Speicherort, damit ältere Dateipfade aktualisiert werden. Beende danach die Anwendung. Nur das Projekt zu schließen reicht nicht aus, weil seine Datenbanken geöffnet bleiben.
2. Kopiere den **gesamten** Projektordner — komprimiere ihn vorher, damit auch versteckte Dateien mitkommen.
3. Wenn das Spielvideo außerhalb des Projektordners liegt, kopiere es ebenfalls. Live-Aufnahmen werden im Projektordner gespeichert.
4. Klicke auf dem anderen Computer im Willkommensbildschirm auf **Open Project** und wähle den Ordner aus. Ein verknüpftes Video im Projektordner wird automatisch gefunden. Verknüpfe das Video erneut, wenn du dazu aufgefordert wirst.

Damit du das Video bei künftigen Übertragungen nicht erneut verknüpfen musst, lege es zuerst in den Projektordner und verknüpfe es dann erneut.

Was mit dem Ordner mitkommt: Annotationen und ihre Clips, Provider-Tracking und Events, KI-Tracking und Spielfeldkalibrierung sowie die Telestration-Effekte und Standbilder auf Clips im Ordner `clips` des Projekts.

Was zurückbleibt: die Liste **Recent Projects**, die manuelle Reihenfolge der Clips in der Telestration-Liste und Effekte auf Clips, die aus einem Ordner außerhalb des Projekts geöffnet wurden.

Auf dem anderen Computer muss dieselbe oder eine neuere Version der Anwendung installiert sein.

## Benennung des Projektordners

Für maximale plattformübergreifende Zuverlässigkeit — insbesondere unter Windows, wo nachgelagerte Werkzeuge wie FFmpeg, SQLite und DuckDB bei nicht standardmäßigen Pfaden inkonsistent reagieren können — solltest du bei der Wahl eines Projektordnernamens die folgenden Konventionen beachten.

**Empfohlene Zeichen**: ASCII-Buchstaben (`A–Z`, `a–z`), Ziffern (`0–9`), Unterstrich (`_`) und Bindestrich (`-`).

### Empfohlene Namensmuster

| Beispiel                  | Muster                       |
| ------------------------- | ---------------------------- |
| `2026-05-08_BVB_vs_FCB`   | Datum + Mannschaftskürzel    |
| `season_2025_26_match_12` | Saison + Spielnummer         |
| `u17_training_session_03` | Team + Aktivitätstyp + Index |

### Praktische Tipps

1. **Behalte die UI in deiner bevorzugten Sprache** (Deutsch, Französisch, Spanisch, Chinesisch usw.) — nur der Projektordnername muss ASCII-Zeichen verwenden. Lokalisierte UI-Texte und Annotationsinhalte sind davon nicht betroffen.
2. **Halte die Ordnertiefe gering.** Lege Projekte unter einem kurzen Stammverzeichnis wie `E:\databallpro\` oder `~/databallpro/` ab. So bleibt innerhalb des Projekts genügend Spielraum für lange Videodateinamen.
3. **Verwende auch für Videodateinamen ASCII-Zeichen.** Manche FFmpeg-Builds unter Windows verarbeiten Nicht-ASCII-Dateinamen unzuverlässig; die Beschränkung auf ASCII beseitigt eine häufige Ursache für Aufnahme- und Wiedergabefehler.
