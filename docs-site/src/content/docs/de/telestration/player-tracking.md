---
title: 'Spieler-Tracking'
description: 'Einen Effekt an einen KI-getrackten Spieler binden, damit er ihm durch den Clip folgt.'
---

<!-- TODO(screenshot): Effect bound to a player, shown across two frames of movement -->

## Spieler-Tracking (Follow)

Wenn ein ausgewählter Effekt an einen oder mehrere Spieler gebunden ist, während das Video pausiert ist, erscheint an den Füßen jedes getrackten Spielers ein kleiner, nur im Editor sichtbarer weißer Punkt. Er folgt derselben interpolierten Spur und demselben kurzzeitigen Verblassen bei Trackingverlust wie der Effekt und ist nicht im Brennschnitt-Export enthalten. Erfolgreiches Tracking startet die Wiedergabe automatisch, und die Punkte verschwinden sofort, sobald die Wiedergabe beginnt.

Effekte, die Follow unterstützen, zeigen in ihrer schwebenden Symbolleiste eine **Tracking-Schaltfläche**. Wurde der Clip noch nicht getrackt, startet ein Klick darauf das KI-Tracking und zeigt den Bildfortschritt über dem Video an. Nach Abschluss klickst du auf den Spieler, um den Effekt zu binden; er interpoliert danach zwischen den Tracking-Bildern und überbrückt kurze Erkennungslücken von bis zu 500 ms, statt zu flackern. Ein erneuter Klick auf die Tracking-Schaltfläche entfernt die Bindung. Auf den Platz projizierte Effekte sowie jede numerische Distanzbeschriftung erfordern zunächst eine Kalibrierung des Clips.
