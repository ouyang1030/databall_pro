---
title: 'Erste Schritte'
description: 'Ein Projekt aus einer Videodatei oder einer Live-Aufnahmequelle erstellen und bestehende Projekte wieder öffnen.'
---

<!-- TODO(screenshot): Welcome screen with the Recent Projects list -->
<!-- TODO(screenshot): New Project dialog with name and video file selected -->
<!-- TODO(screenshot): Live Capture dialog showing the source picker and preview toggle -->

## Ein Projekt erstellen

1. Starte die App, um den Willkommensbildschirm zu sehen
2. Klicke auf **New Project** oder verwende `Cmd+N` / `Ctrl+N`
3. Gib einen Projektnamen ein
4. Wähle eine Videodatei aus (unterstützt MP4, MOV, AVI und weitere Formate)
5. Wähle ein Verzeichnis zum Speichern des Projekts
6. Klicke auf **Create**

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
