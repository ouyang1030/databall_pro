---
title: 'Spieler-Tracking'
description: 'Das Spielfeld kalibrieren, Zeichnungen Spielern folgen lassen und Namensschilder zeigen.'
---

<!-- TODO(screenshot): Effect bound to a player, shown across two frames of movement -->

Eine Zeichnung kann einem Spieler durch den Clip folgen. Dafür muss die App zuerst wissen, wo
im Bild das Spielfeld liegt, und dann die Spieler finden.

## Das Spielfeld kalibrieren

Im Panel rechts, unter **Kalibrierung**:

- **Bewegt sich die Kamera**, klicke auf **Auto-Zuordnung**. Sie findet das Spielfeld in jedem
  Bild.
- **Steht die Kamera still**, klicke auf **Manuelle Zuordnung**. Wähle einen Punkt im Diagramm
  und klicke dieselbe Stelle im Bild an. Mach das für mindestens vier Punkte, dann speichere.

**Spielfeld-Überlagerung anzeigen** zeichnet die Linien des Spielfelds über das Video. So
siehst du, ob sie passen. Um ein Bild zu korrigieren, halte dort an und ziehe die Punkte, oder
wähle neue unter **Spielfeldpunkte**. **Kamera-Keyframes** listet deine Korrekturen auf und die
Bilder, die du prüfen solltest.

Kalibrierungen und verfolgte Spieler aus Versionen vor 0.9 werden nicht mehr geladen. Kalibriere
diese Clips neu; deine Zeichnungen sind noch da.

## Die Spieler verfolgen

Das Tracking beginnt von selbst, sobald die Kalibrierung zu mindestens 90 % sicher ist.
Andernfalls verbessere die Kalibrierung, oder öffne **KI-Tracking** und klicke auf
**Spielererkennung trotzdem starten**. Das Ergebnis kann dann ungenauer sein.

Führst du die **Auto-Zuordnung** erneut aus, werden auch die Spieler neu verfolgt, und
Zeichnungen verlieren die Spieler, denen sie gefolgt sind. Lass sie dann wie unten wieder
folgen.

## Eine Zeichnung einem Spieler folgen lassen

Wähle die Zeichnung aus und klicke darüber auf **Spieler verfolgen**. Ab diesem Bild folgt sie
dem Spieler, auf dem sie liegt. Ist dort keiner, klicke einen Spieler an. Ein weiterer Klick
auf die Schaltfläche beendet das Folgen.

Das geht mit **Halo**, **Spotlight**, **Lupe**, **Text**, **Zone**, **Verbundene Ringe**,
**Formationsfläche** und **Manndeckung**. Hat ein Effekt mehrere Punkte, folgt jeder seinem
eigenen Spieler. Mit **Spur** zeigen Halo und Spotlight auch den Weg des Spielers in den
letzten drei Sekunden.

Solange das Video angehalten ist, markieren weiße Punkte die Füße der verfolgten Spieler. Sie
werden nicht exportiert. Verliert die App einen Spieler für mehr als eine halbe Sekunde,
blendet sie die Zeichnung aus, bis sie ihn wiederfindet.

## Namensschilder

Ein **Namensschild** zeigt Nummer, Nachname und Tempo eines Spielers und folgt ihm. Wähle es
aus und klicke einen Spieler an.

Die App sucht den Spieler in den Tracking-Daten des Spiels. Dafür braucht sie:

- die [Tracking-Daten](/DataballPro/de/tracking/importing/) in deinem Projekt,
  [synchron](/DataballPro/de/tracking/importing/#mit-dem-video-synchronisieren) mit dem Video
- einen kalibrierten Clip, den du mit **Clip erstellen** gemacht und nicht umbenannt hast

Fehlen die Namen in den Daten, zeigt das Namensschild Nummer und Tempo. Öffne das
Telestration-Fenster neu, nachdem du die Synchronisierung geändert hast.
