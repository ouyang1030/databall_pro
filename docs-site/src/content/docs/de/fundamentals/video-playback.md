---
title: 'Videowiedergabe'
description: 'Wiedergabesteuerung, bildgenaues Schrittsteuern und Wiedergabegeschwindigkeit.'
---

## Grundlegende Steuerung

| Aktion                             | Tastenkürzel                          |
| ---------------------------------- | ------------------------------------- |
| Abspielen/Pause                    | `Space`                               |
| Ein Bild vorwärts springen         | `→` (Pfeiltaste rechts)               |
| Ein Bild rückwärts springen        | `←` (Pfeiltaste links)                |
| Wiedergabegeschwindigkeit anpassen | Geschwindigkeitsregler im Video Panel |

## Funktionen des Video Panels

- Anzeige von Videozeit und Bildnummer
- Zurück-Schaltfläche und Vorwärts-Schaltfläche
- Anpassung der Wiedergabegeschwindigkeit (0,25x – 2x)
- Fortschrittsleiste zum Scrubben, mit einer Bildvorschau über der Leiste,
  während du mit der Maus darüberfährst oder ziehst
- Klick auf die Zeitleiste, um zu einer bestimmten Position zu springen

Die Spielaufnahme ist in diesem Screenshot unkenntlich gemacht:

![Das Video Panel mit der Wiedergabesteuerung über dem Video und der Fortschrittsleiste darunter](../../../../assets/video_playback.png)

## Flüssige 4K-Wiedergabe

Für große Clips wird beim ersten Öffnen eine leichtere Kopie für die Wiedergabe
erstellt. Sie entsteht im Hintergrund – die Kopfzeile zeigt währenddessen einen
kleinen Prozentwert – und das Original läuft so lange weiter, es wird also
nichts blockiert. Sobald die Kopie fertig ist, übernimmt sie beim nächsten
Pausieren, ohne dass sich deine Position ändert.

Das betrifft nur die Wiedergabe. Zeichnungen, Kalibrierung und Exporte
verwenden weiterhin den Original-Clip in voller Auflösung.
