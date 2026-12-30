---
title: 'Erste Schritte'
description: 'Ein Projekt aus einem Video oder einer Live-Quelle anlegen, wieder öffnen und auf einen anderen Computer übertragen.'
---

![Der Willkommensbildschirm mit Neues Projekt, Projekt öffnen und der Liste der letzten Projekte](../../../../assets/welcome_screen.png)

Ein Projekt ist ein Ordner auf deinem Computer. Er enthält deine Annotationen, Clips und
Tracking-Daten und merkt sich, wo das Spielvideo liegt.

## Ein Projekt anlegen

1. Klicke auf **Neues Projekt** oder drücke `Cmd/Strg + N`.
2. Wähle die **Videodatei** (MP4, MOV, AVI, MKV, WebM oder M4V) und gib einen
   **Projektnamen** ein.
3. Um die Schaltflächen eines anderen Projekts zu übernehmen, wähle unter
   **Code-Window-Layout** die Datei `code-window.json` aus dessen Ordner.
4. Wähle einen **Projektstandort**. Dort bekommt das Projekt einen eigenen Ordner mit
   seinem Namen.
5. Klicke auf **Projekt erstellen**.

![Der Dialog Neues Projekt mit Feldern für Projektname, Videodatei, Code-Window-Layout und Projektstandort](../../../../assets/new_project.png)

Halte Namen einfach, vor allem unter Windows: Buchstaben ohne Umlaute und Akzente,
Ziffern, `_` und `-`, etwa `2026-05-08_heim_gast`, in einem Ordner mit kurzem Pfad.
Andere Namen können bei Aufnahme und Wiedergabe Probleme machen.

## Ein Spiel live aufnehmen

![Der Dialog Neues Live-Projekt mit der Quellenauswahl für Web-Player, Stream-URL und Aufnahmegerät sowie dem Vorschau-Schalter](../../../../assets/live_capture.png)

1. Klicke auf **Neues Projekt** und dann auf **Live**.
2. Gib wie oben Name und Standort an und wähle die Quelle:

   | Quelle            | So geht es                                                                                                                                      |
   | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
   | **Web-Player**    | Gib die **Seiten-URL** ein und klicke auf **Browser öffnen**. Melde dich dort an und starte die Wiedergabe; der Stream wird automatisch erfasst |
   | **Stream-URL**    | Gib eine Adresse mit RTSP, RTMP oder HTTP (HLS) ein, etwa die einer IP-Kamera                                                                   |
   | **Aufnahmegerät** | Wähle eine Kamera oder Capture-Karte, die an diesem Computer angeschlossen ist                                                                  |

3. Bei einer Stream-URL oder einem Gerät zeigt dir **Vorschau** das Bild.
4. Klicke auf **Aufnahme starten & Projekt erstellen**.

Du kannst schon während der Aufnahme annotieren. Springe zurück, um etwas noch einmal zu
sehen, und klicke auf **LIVE**, um zum aktuellen Moment zurückzukehren. Die Aufnahme ist
eine MP4 im Projektordner und endet, wenn du das Projekt oder die App schließt.

Bricht die Verbindung ab, versucht die App dreimal, sie wiederherzustellen, und nimmt dann
weiter auf. Die Zeit dazwischen fehlt. Kommt die Verbindung nicht zurück, klicke auf
**Aufnahme stoppen**, um die Datei abzuschließen.

Für YouTube brauchst du zusätzlich [yt-dlp](https://github.com/yt-dlp/yt-dlp) auf deinem
Computer.

## Ein Projekt öffnen

Klicke es im Willkommensbildschirm unter **Letzte Projekte** an, oder klicke auf
**Projekt öffnen** und wähle seinen Ordner. Liegt das Video nicht mehr an seinem Platz,
klicke auf **Video auswählen** und gib es neu an.

## Ein Projekt auf einen anderen Computer übertragen

Auf dem anderen Computer sollten dasselbe Betriebssystem und dieselbe oder eine neuere
Version der App laufen.

1. Öffne das Projekt einmal mit der aktuellen Version und beende dann die App. Das Projekt
   nur zu schließen reicht nicht, weil seine Datenbanken geöffnet bleiben.
2. Kopiere den ganzen Ordner, am besten als ZIP-Datei, damit versteckte Dateien
   mitkommen. Kopiere auch das Spielvideo, wenn es außerhalb des Ordners liegt.
3. Klicke auf dem anderen Computer auf **Projekt öffnen** und wähle den Ordner.

Die App findet ein Video von selbst, wenn es beim Auswählen im Projektordner lag.

Das bleibt zurück: die Liste der letzten Projekte, der Filter der Zeitleiste, die
Reihenfolge, die du den Clips im Telestration-Fenster gegeben hast, sowie Zeichnungen,
Kalibrierungen und verfolgte Spieler auf Clips von außerhalb des Projekts.
