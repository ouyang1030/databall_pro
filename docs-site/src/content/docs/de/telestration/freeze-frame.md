---
title: 'Freeze-Frame-Zeichnung'
description: 'Ein angehaltenes Bild in die Zeitleiste einfügen und darauf zeichnen, ohne die Wiedergabe zu unterbrechen.'
---

<!-- TODO(screenshot): Timeline showing an inserted hold segment -->
<!-- TODO(screenshot): The frozen frame with drawings on it -->

## Freeze-Frame-Zeichnung

Bette ein annotiertes, eingefrorenes Einzelbild direkt in die Zeitleiste deines Clips ein:

1. **Pausiere** das Video an dem Moment, den du analysieren möchtest.
2. **Zeichne** einen beliebigen Effekt aus der Bibliothek. Die erste Zeichnung auf einem pausierten Bild erzeugt automatisch ein _Freeze_ (Standarddauer 3 Sekunden) an diesem Bild; weitere Zeichnungen auf demselben Bild werden diesem Freeze hinzugefügt.
   **Move player** (Tactics) ist für Freezes konzipiert: Drücke auf einen erkannten Spieler und ziehe ihn zur vorgeschlagenen Position. Beim Loslassen entsteht eine statische, transparente Kopie an der Zielposition plus ein roter Pfeil von der ursprünglichen Position aus. Der erfasste Spieler wird zusammen mit dem Effekt gespeichert und bleibt daher während Wiedergabe und Export unverändert. Die Erfassung entfernt angrenzenden Rasen und Platzmarkierungen, während weiße und farbige Trikotdetails auf dem nativen Pixelraster des Videos erhalten und leicht geschärft werden, ohne einen zweiten Glättungsdurchgang. Der Pfeil verwendet dieselbe visuelle Gestaltung wie Basic Arrow, jedoch mit geringerer Strichstärke, und enthält stets einen kompakten Glanzeffekt, der sich langsam, dann schnell, dann wieder langsam bewegt und kurz vor dem eingefügten Spieler stoppt, statt ihn zu überdecken. Der Glanz animiert weiter während Wiedergabe, pausiertem Bearbeiten und Export.
3. **Passe die Freeze-Dauer** über den bernsteinfarbenen Freeze-Block auf der Zeitleiste an, oder über das Feld _Freeze duration_ in den Effekteigenschaften.
4. **Wiedergabe**: Die Wiedergabe hält bei diesem Bild für die gewählte Dauer an, wobei deine Zeichnungen angezeigt werden, und wird danach automatisch fortgesetzt. Drücke während eines Freeze die Leertaste, um dort anzuhalten und weiter zu bearbeiten; Scrubben überspringt den Freeze.
5. **Export**: Der Brennschnitt-Export erzeugt ein Video, das der Vorschau entspricht — die Ausgabe ist um die gesamte Freeze-Zeit länger als die Quelle, und der Ton ist während der Freezes stumm. Der Speicherdialog schlägt standardmäßig `<source-name>_databallpro.mp4` vor.

Jede Zeichnung auf einem Freeze bietet in ihren Eigenschaften drei Sichtbarkeitsbereiche:

- **This freeze only** (Standard) — nur sichtbar, während das Bild angehalten ist.
- **Freeze + afterwards** — bleibt zusätzlich für ein einstellbares Zeitfenster sichtbar, nachdem die Wiedergabe fortgesetzt wurde.
- **Whole clip** — löst die Zeichnung vom Freeze.

Ein Klick auf einen Freeze-Block in der Zeitleiste springt zur genauen Bildposition zurück, um weiter zu bearbeiten. Das Löschen eines Freeze entfernt auch dessen Zeichnungen (ein Rückgängig stellt alles wieder her). Clips ohne Freezes werden exakt wie zuvor exportiert.
