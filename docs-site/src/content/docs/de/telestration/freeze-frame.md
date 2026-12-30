---
title: 'Freeze-Frame-Zeichnung'
description: 'Das Video bei einem Bild anhalten und darauf zeichnen.'
---

<!-- TODO(screenshot): The frozen frame with drawings on it -->

1. Halte den Clip bei dem Bild an, das du erklären willst.
2. [Zeichne](/DataballPro/de/telestration/effects/) darauf. Die erste Zeichnung erzeugt ein
   Standbild von 3 Sekunden, weitere Zeichnungen auf diesem Bild kommen dazu.
3. Spiele den Clip ab. Er bleibt bei dem Bild stehen, zeigt die Zeichnungen und läuft dann
   weiter. Drücke währenddessen die `Leertaste`, um dort zu bleiben.

Um das Standbild zu entfernen, lösche seine Zeichnungen. Blaue Punkte auf der Zeitleiste stehen
für Zeichnungen. Klicke einen an, um zu seinem Bild zu springen.

Eine Zeichnung, die
[einem Spieler folgt](/DataballPro/de/telestration/player-tracking/#eine-zeichnung-einem-spieler-folgen-lassen),
verlässt das Standbild und bewegt sich mit dem Video. Ein **Timer** und ein **Namensschild**
gehören nie zu einem Standbild, und der Timer zählt es nicht mit.

Das exportierte Video ist um seine Standbilder länger als der Clip. Sie haben keinen Ton.

## Festlegen, wann eine Zeichnung zu sehen ist

Wähle eine Zeichnung aus und klicke auf die Uhr, **Anzeigezeit**:

| Einstellung              | Wirkung                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------- |
| **Nur dieses Standbild** | Die Zeichnung verschwindet am Ende des Standbilds                                                   |
| **Standbild + danach**   | Sie bleibt danach so viele Sekunden, wie in **Nach dem Standbild (s)** steht                        |
| **Ganzer Clip**          | Sie verlässt das Standbild und ist im ganzen Clip zu sehen, oder von **Start (s)** bis **Ende (s)** |
| **Standbilddauer (s)**   | So lange dauert das Standbild, für alle seine Zeichnungen                                           |
| **Aktuelle Zeit**        | Trägt die Zeit des angezeigten Bilds ein                                                            |

## Zeichnungen nacheinander zeigen

Die Zeichnungen eines Standbilds erscheinen in der Reihenfolge, in der du sie gezeichnet
hast, im Abstand von 0,3 Sekunden. Um das zu ändern, wähle eine Zeichnung aus und klicke auf
die Funken, **Einblendung**:

| Einstellung                      | Wirkung                                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Stil**                         | **Aufbauen** zeichnet sie Schritt für Schritt, etwa einen Pfeil vom Ende zur Spitze. **Überblenden** blendet sie ein. **Keine** zeigt sie sofort |
| **Einblenddauer (s)**            | Wie lange das dauert                                                                                                                             |
| **Verzögerung (s)**              | Wie lange die Zeichnung nach Beginn des Standbilds wartet                                                                                        |
| **Einblendung erneut abspielen** | Zeigt sie noch einmal, während das Video angehalten ist                                                                                          |

Passt die Einblendung nicht in das Standbild, läuft sie schneller.

## Einen Spieler verschieben

**Spieler verschieben** zeigt, wo ein Spieler hätte stehen sollen. Ziehe einen Spieler an die
bessere Position. Dort erscheint eine Kopie des Spielers, mit einem roten
Pfeil von seiner alten Position.
